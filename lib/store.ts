import { BlobError, BlobPreconditionFailedError, del, get, list, put } from "@vercel/blob"
import { randomBytes } from "node:crypto"
import { config } from "./config"

export type Status = "active" | "expired" | "burned"

export type Address = {
  id: string
  owner: string
  channel: string
  root: string
  card?: string
  link?: string
  label?: string
  createdAt: number
  expiresAt: number
  status: Status
  count: number
  mails: number[]
}

export type BanKind = "users" | "domains"

export type Attachment = { id: string; name: string; size: number; type: string }

export type Mail = {
  ref: string
  key?: string
  n: number
  resendId: string
  address: string
  from: string
  fromName?: string
  subject: string
  receivedAt: number
  ts?: string
  code?: string
  link?: string
  auth: Record<string, string>
  attachments: Attachment[]
}

const path = {
  addr: (id: string) => `addresses/${id}.json`,
  mail: (ref: string) => `mail/${ref}.json`,
  mails: (id: string) => `mail/${id}/`,
  root: (channel: string, ts: string) => `roots/${channel}/${ts}.json`,
  owner: (user: string, id = "") => `owners/${user}/${id}`,
  active: (id = "") => `active/${id}`,
  purge: (id = "") => `purge/${id}`,
  seen: (id = "") => `seen/${id}`,
  ban: (kind: BanKind, key = "") => `bans/${kind}/${key}`,
}

const opts = { access: "private" as const, addRandomSuffix: false, contentType: "application/json" }

async function read<T>(pathname: string) {
  const res = await get(pathname, { access: "private", useCache: false })
  if (res?.statusCode !== 200) return null
  return { value: (await new Response(res.stream).json()) as T, etag: res.blob.etag }
}

const write = (pathname: string, value: unknown, ifMatch?: string) =>
  put(pathname, JSON.stringify(value), { ...opts, allowOverwrite: true, ifMatch })

async function create(pathname: string, value: unknown) {
  try {
    await put(pathname, JSON.stringify(value), opts)
    return true
  } catch (err) {
    if (err instanceof BlobError && /already exists/i.test(err.message)) return false
    throw err
  }
}

async function listAll(prefix: string) {
  const blobs: { pathname: string; uploadedAt: Date }[] = []
  let cursor: string | undefined
  do {
    const page = await list({ prefix, cursor, limit: 1000 })
    blobs.push(...page.blobs)
    cursor = page.hasMore ? page.cursor : undefined
  } while (cursor)
  return blobs
}

const idsUnder = async (prefix: string) => (await listAll(prefix)).map((b) => b.pathname.slice(prefix.length))

export function randomId(length: number) {
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789"
  return Array.from(randomBytes(length), (b) => chars[b % chars.length]).join("")
}

export async function createAddress(init: Pick<Address, "owner" | "channel" | "root" | "label">) {
  const now = Date.now()
  for (let i = 0; i < 5; i++) {
    const a: Address = { ...init, id: randomId(6), createdAt: now, expiresAt: now + config.lifetimeMs, status: "active", count: 0, mails: [] }
    if (!(await create(path.addr(a.id), a))) continue
    await Promise.all([write(path.root(a.channel, a.root), a.id), write(path.owner(a.owner, a.id), 1), write(path.active(a.id), 1)])
    return a
  }
  throw new Error("could not find a free address")
}

// read-modify-write guarded by the blob etag, so concurrent webhooks and clicks can't clobber each other
export async function update(id: string, change: (a: Address) => void) {
  for (let attempt = 0; attempt < 12; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 50 + Math.random() * 100 * attempt))
    const current = await read<Address>(path.addr(id))
    if (!current) return null
    const a = current.value
    const before = a.status
    change(a)
    try {
      await write(path.addr(id), a, current.etag)
    } catch (err) {
      if (err instanceof BlobPreconditionFailedError) continue
      throw err
    }
    if (before !== a.status) {
      if (a.status === "active") await Promise.all([write(path.active(id), 1), del(path.purge(id))])
      else await Promise.all([del(path.active(id)), write(path.purge(id), 1)])
    }
    return a
  }
  throw new Error(`address ${id} kept changing underneath us`)
}

export const getAddress = async (id: string) => (/^[a-z0-9]{6}$/.test(id) ? (await read<Address>(path.addr(id)))?.value ?? null : null)

export async function addressByRoot(channel: string, ts: string) {
  const id = (await read<string>(path.root(channel, ts)))?.value
  return id ? getAddress(id) : null
}

export async function userAddresses(user: string, limit = 20) {
  const ids = await idsUnder(path.owner(user))
  const found = await Promise.all(ids.map(getAddress))
  const gone = ids.filter((_, i) => !found[i])
  if (gone.length) await del(gone.map((id) => path.owner(user, id)))
  return found
    .filter((a): a is Address => !!a)
    .sort((x, y) => y.createdAt - x.createdAt)
    .slice(0, limit)
}

export const activeIds = () => idsUnder(path.active())

export async function purgeExpired(now: number) {
  const cutoff = now - config.purgeAfterS * 1000
  const due = (await listAll(path.purge())).filter((b) => b.uploadedAt.getTime() < cutoff)
  for (const b of due) {
    const id = b.pathname.slice(path.purge().length)
    const a = await getAddress(id)
    const mails = (await listAll(path.mails(id))).map((m) => m.pathname)
    const paths = [path.addr(id), path.purge(id), path.active(id), ...mails]
    if (a) paths.push(path.root(a.channel, a.root), path.owner(a.owner, id))
    await del(paths)
  }
  const staleSeen = (await listAll(path.seen())).filter((b) => b.uploadedAt.getTime() < now - 86400_000)
  if (staleSeen.length) await del(staleSeen.map((b) => b.pathname))
  return due.length
}

export const saveMail = (m: Mail) => write(path.mail(m.ref), m)

export const getMail = async (ref: string) => (/^[a-z0-9]{6}\/\d+$/.test(ref) ? (await read<Mail>(path.mail(ref)))?.value ?? null : null)

export async function inbox(a: Address, limit = config.inboxSize) {
  const mails = await Promise.all(a.mails.slice(0, limit).map((n) => getMail(`${a.id}/${n}`)))
  return mails.filter((m): m is Mail => !!m)
}

export async function deleteMail(m: Mail) {
  await del(path.mail(m.ref))
  return update(m.address, (a) => {
    a.mails = a.mails.filter((n) => n !== m.n)
  })
}

export const claimWebhook = (emailId: string) => create(path.seen(emailId), 1)
export const releaseWebhook = (emailId: string) => del(path.seen(emailId))

const countSince = async (prefix: string, since: number) => (await listAll(prefix)).filter((b) => b.uploadedAt.getTime() >= since).length

export const addressesSince = (since: number) => countSince("owners/", since)
export const mailSince = (since: number) => countSince("mail/", since)

export const ban = (kind: BanKind, key: string, by: string) => write(path.ban(kind, key), { by, at: Date.now() })
export const unban = (kind: BanKind, key: string) => del(path.ban(kind, key))
export const bans = (kind: BanKind) => idsUnder(path.ban(kind))
export const isBanned = async (kind: BanKind, key: string) => !!(await read(path.ban(kind, key)))

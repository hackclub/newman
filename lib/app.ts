import { addressOf, config } from "./config"
import { authResults, bodyMarkdown, displayName, findCode, findLink, resend, stripHtml } from "./mail"
import { slack } from "./slack"
import * as store from "./store"
import type { Address, Mail } from "./store"
import { addressMessage, expiredNotice, homeView, mailFallback, mailMessage, named, sealed } from "./views"

const quiet = { unfurl_links: false, unfurl_media: false }

const cardFallback = (a: Address) => (sealed(a) ? `Howdy <@${a.owner}>! Your address is ready.` : `Howdy <@${a.owner}>! Here's your address: ${addressOf(a.id)}`)

export async function newAddress(init: { owner: string; channel: string; root: string; label?: string }) {
  const created = await store.createAddress(init)
  const posted = await slack.chat.postMessage({ channel: created.channel, thread_ts: created.root, text: cardFallback(created), blocks: addressMessage(created), ...quiet })
  const link = (await slack.chat.getPermalink({ channel: created.channel, message_ts: created.root }).catch(() => null))?.permalink
  const a = await store.update(created.id, (x) => {
    x.card = posted.ts
    x.link = link
  })
  await publishHome(created.owner)
  return a ?? created
}

export async function refreshCard(a: Address) {
  if (a.card) await slack.chat.update({ channel: a.channel, ts: a.card, text: cardFallback(a), blocks: addressMessage(a) })
}

export async function extend(id: string) {
  let wasExpired = false
  const a = await store.update(id, (x) => {
    if (x.status === "burned") return
    wasExpired = x.status === "expired"
    x.status = "active"
    x.expiresAt = Date.now() + config.lifetimeMs
  })
  if (!a || a.status === "burned") return
  await refreshCard(a)
  if (wasExpired) {
    await slack.reactions.remove({ channel: a.channel, timestamp: a.root, name: "clock1" }).catch(() => {})
    await slack.chat.postMessage({ channel: a.channel, thread_ts: a.root, text: `:mailbox_with_mail: ${named(a)} is back on my route for another 24 hours` })
  }
  await publishHome(a.owner)
}

export async function burn(id: string, why: string) {
  let changed = false
  const a = await store.update(id, (x) => {
    changed = x.status !== "burned"
    x.status = "burned"
  })
  if (!a || !changed) return
  await refreshCard(a)
  await slack.chat.postMessage({ channel: a.channel, thread_ts: a.root, text: `:fire: ${why}, so ${named(a)} is burned. I won't deliver another letter to it.` })
  await publishHome(a.owner)
}

async function expire(id: string, now: number) {
  let changed = false
  const a = await store.update(id, (x) => {
    changed = x.status === "active" && x.expiresAt <= now
    if (changed) x.status = "expired"
  })
  if (!a || !changed) return false
  await refreshCard(a)
  await slack.reactions.add({ channel: a.channel, timestamp: a.root, name: "clock1" }).catch(() => {})
  await slack.chat.postMessage({ channel: a.channel, thread_ts: a.root, text: `${named(a)} went 24 hours without mail, so Newman took it off his route`, blocks: expiredNotice(a) })
  await publishHome(a.owner)
  return true
}

export async function sweep() {
  const now = Date.now()
  let expired = 0
  for (const id of await store.activeIds()) {
    const a = await store.getAddress(id)
    if (a && a.expiresAt <= now && (await expire(id, now))) expired++
  }
  return { expired, purged: await store.purgeExpired(now) }
}

export async function banUser(user: string, by: string) {
  await store.ban("users", user, by)
  const live = (await store.userAddresses(user, 1000)).filter((a) => a.status !== "burned")
  for (const a of live) await burn(a.id, "You've been banned from Newman")
  return live.length
}

export function senderDomain(from: string) {
  const address = from.match(/<([^<>]+)>\s*$/)?.[1] ?? from
  return address.slice(address.lastIndexOf("@") + 1).trim().toLowerCase() || undefined
}

async function blockedSender(from: string) {
  const domain = senderDomain(from)
  if (!domain) return false
  return (await store.bans("domains")).some((d) => domain === d || domain.endsWith(`.${d}`))
}

type Received = { email_id: string; from: string; to: string[]; cc?: string[]; received_for?: string[] }

export async function deliver(event: Received) {
  const suffix = `@${config.domain}`.toLowerCase()
  const recipients = event.received_for?.length ? event.received_for : [...event.to, ...(event.cc ?? [])]
  const ids = [...new Set(recipients.map((r) => r.toLowerCase().match(/<?([^<>\s]+)>?$/)?.[1] ?? "").filter((r) => r.endsWith(suffix)).map((r) => r.slice(0, -suffix.length)))]

  const targets = (await Promise.all(ids.map(store.getAddress))).filter((a): a is Address => a?.status === "active")
  if (!targets.length) return 0
  if (await blockedSender(event.from)) return 0

  const { data: email, error } = await resend().emails.receiving.get(event.email_id)
  if (!email) throw new Error(`resend get ${event.email_id}: ${error?.message}`)

  const body = bodyMarkdown(email.html, email.text)
  const plain = email.text ?? (email.html ? stripHtml(email.html) : "")
  const shared = {
    resendId: email.id,
    from: email.from,
    fromName: displayName(email.headers?.from),
    subject: email.subject ?? "",
    receivedAt: Date.parse(email.created_at) || Date.now(),
    code: findCode(email.subject ?? "", plain),
    link: findLink(email.html, email.text),
    auth: authResults(email),
    attachments: email.attachments
      .filter((x) => x.content_disposition !== "inline")
      .map((x) => ({ id: x.id, name: x.filename ?? "attachment", size: x.size, type: x.content_type })),
  }

  for (const target of targets) {
    let n = 0
    const a = await store.update(target.id, (x) => {
      n = x.count + 1
      x.count = n
      x.mails = [n, ...x.mails].slice(0, config.inboxSize)
      x.expiresAt = Date.now() + config.lifetimeMs
    })
    if (!a) continue
    const m: Mail = { ...shared, ref: `${a.id}/${n}`, key: store.randomId(32), n, address: a.id }
    const posted = await slack.chat.postMessage({ channel: a.channel, thread_ts: a.root, text: mailFallback(m, a), blocks: mailMessage(m, body, a), ...quiet })
    m.ts = posted.ts
    await store.saveMail(m)
    await refreshCard(a)
    await publishHome(a.owner)
  }
  return targets.length
}

export async function fetchEmail(m: Mail) {
  const { data } = await resend().emails.receiving.get(m.resendId)
  return { body: data ? bodyMarkdown(data.html, data.text) : "", headers: data?.headers ?? null }
}

export async function publishHome(user: string) {
  const addresses = await store.userAddresses(user)
  const mails = (await Promise.all(addresses.filter((a) => a.status !== "burned").map((a) => store.inbox(a, 10)))).flat()
  mails.sort((x, y) => y.receivedAt - x.receivedAt)
  await slack.views.publish({ user_id: user, view: homeView(addresses, mails) as never }).catch((e) => console.error("home", e))
}

import { config } from "../../lib/config"
import { burn, extend, fetchEmail, newAddress, publishHome, refreshCard } from "../../lib/app"
import { slack, verifySlack } from "../../lib/slack"
import { addressByRoot, deleteMail, getAddress, getMail, inbox, isBanned } from "../../lib/store"
import type { Address } from "../../lib/store"
import { addressModal, bannedModal, headersModal, inboxModal, linkModal, newAddressModal, readModal } from "../../lib/views"

type Action = { action_id: string; value?: string; selected_option?: { value: string } }

type Payload = {
  type: string
  trigger_id: string
  user: { id: string }
  channel?: { id: string }
  container?: { type: string; message_ts?: string; thread_ts?: string }
  message?: { ts: string; thread_ts?: string }
  view?: { type: string; callback_id?: string; state?: { values: Record<string, Record<string, { value?: string | null; selected_option?: { value: string } }>> } }
  actions?: Action[]
}

async function openView(p: Payload, view: object) {
  if (p.view?.type === "modal") await slack.views.push({ trigger_id: p.trigger_id, view: view as never })
  else await slack.views.open({ trigger_id: p.trigger_id, view: view as never })
}

async function owns(p: Payload, a: Address | null) {
  if (a?.owner === p.user.id) return true
  if (a && p.channel)
    await slack.chat.postEphemeral({
      channel: p.channel.id,
      user: p.user.id,
      thread_ts: p.message?.thread_ts ?? p.message?.ts,
      text: "that's not your mail. tampering with the mail is a federal offense. :face_with_raised_eyebrow:",
    })
  return false
}

function threadAddress(p: Payload) {
  const root = p.container?.thread_ts ?? p.message?.thread_ts
  return p.channel && root ? addressByRoot(p.channel.id, root) : Promise.resolve(null)
}

const addressFor = (p: Payload, value: string) => (value ? getAddress(value) : threadAddress(p))

async function mailFor(p: Payload, value: string) {
  if (value.includes("/")) return getMail(value)
  const a = /^\d+$/.test(value) ? await threadAddress(p) : null
  return a ? getMail(`${a.id}/${value}`) : null
}

async function onAction(p: Payload, action: Action) {
  const id = action.action_id
  const value = action.selected_option?.value ?? action.value ?? ""

  if (id === "new_address") return openView(p, (await isBanned("users", p.user.id)) ? bannedModal() : newAddressModal())

  if (id === "extend" || id === "burn") {
    const a = await addressFor(p, value)
    if (!a || !(await owns(p, a))) return
    return id === "burn" ? burn(a.id, "You hit the burn button") : extend(a.id)
  }

  if (id === "show_address" || id === "open_inbox") {
    const a = await addressFor(p, value)
    if (!a || !(await owns(p, a))) return
    return openView(p, id === "show_address" ? addressModal(a) : inboxModal(a, await inbox(a)))
  }

  if (id === "read_mail" || id === "mail_headers" || id === "show_link") {
    const m = await mailFor(p, value)
    const a = m ? await getAddress(m.address) : null
    if (!m || !a || !(await owns(p, a))) return
    if (id === "show_link") return openView(p, linkModal(m))
    const { body, headers } = await fetchEmail(m)
    return openView(p, id === "mail_headers" ? headersModal(m, headers) : readModal(m, body, headers))
  }

  if (id === "delete_mail") {
    const m = await mailFor(p, value)
    const a = m ? await getAddress(m.address) : null
    if (!m || !a || !(await owns(p, a))) return
    if (m.ts) await slack.chat.delete({ channel: a.channel, ts: m.ts }).catch(() => {})
    const updated = await deleteMail(m)
    if (updated) await refreshCard(updated)
    return publishHome(a.owner)
  }
}

async function onSubmit(p: Payload) {
  if (p.view?.callback_id !== "new_address" || (await isBanned("users", p.user.id))) return
  const values = p.view.state?.values ?? {}
  const label = values.label?.value?.value?.trim() || undefined
  const dm = values.where?.value?.selected_option?.value !== "channel"
  const owner = p.user.id
  const channel = dm ? owner : config.channel
  const root = await slack.chat.postMessage({
    channel,
    text: dm ? `:mailbox_with_mail: Fresh address${label ? ` for _${label}_` : ""}. Mail shows up in this thread.` : `:mailbox_with_mail: <@${owner}> picked up a new address from my home tab`,
  })
  await newAddress({ owner, channel: root.channel!, root: root.ts!, label })
}

export async function POST(req: Request) {
  const raw = await req.text()
  if (!verifySlack(req, raw)) return new Response("bad signature", { status: 401 })
  const p: Payload = JSON.parse(new URLSearchParams(raw).get("payload") ?? "{}")

  try {
    if (p.type === "block_actions") for (const action of p.actions ?? []) await onAction(p, action)
    if (p.type === "view_submission") await onSubmit(p)
  } catch (err) {
    console.error("interaction", err)
  }
  return new Response(null, { status: 200 })
}

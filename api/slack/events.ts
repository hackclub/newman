import { config } from "../../lib/config"
import { burn, newAddress, publishHome } from "../../lib/app"
import { escape, slack, verifySlack } from "../../lib/slack"
import { addressByRoot } from "../../lib/store"

type MessageEvent = {
  type: string
  subtype?: string
  channel: string
  channel_type?: string
  user?: string
  bot_id?: string
  text?: string
  ts: string
  thread_ts?: string
  tab?: string
  deleted_ts?: string
  message?: { subtype?: string; ts?: string }
  previous_message?: { ts?: string }
}

async function onEvent(e: MessageEvent) {
  if (e.type === "app_home_opened") {
    if (e.tab === "home" && e.user) await publishHome(e.user)
    return
  }
  if (e.type !== "message" || (e.channel !== config.channel && e.channel_type !== "im")) return

  if (e.subtype === "message_deleted" || (e.subtype === "message_changed" && e.message?.subtype === "tombstone")) {
    const ts = e.previous_message?.ts ?? e.deleted_ts ?? e.message?.ts
    const a = ts ? await addressByRoot(e.channel, ts) : null
    if (a && a.status !== "burned") await burn(a.id, "You deleted your message")
    return
  }

  if (e.subtype || e.bot_id || e.thread_ts || !e.user) return
  const text = (e.text ?? "").trim()
  const gib = text.match(/gib\s+e-?mail\b(.*)/is)
  if (gib) {
    await slack.reactions.add({ channel: e.channel, timestamp: e.ts, name: "okay-1" }).catch(() => {})
    const label = gib[1].replace(/^\s*(for|pls|please)\b/i, "").trim().slice(0, 60) || undefined
    await newAddress({ owner: e.user, channel: e.channel, root: e.ts, label })
  } else if (/^gib\s/i.test(text)) {
    const what = escape(text.replace(/^gib\s+/i, "").slice(0, 100))
    await slack.chat.postMessage({ channel: e.channel, thread_ts: e.ts, text: `No _"${what}"_ for you! I only carry mail... try _"gib email"_.` })
  }
}

export async function POST(req: Request) {
  const body = await req.text()
  const payload = JSON.parse(body)
  if (payload.type === "url_verification") return Response.json({ challenge: payload.challenge })
  if (!verifySlack(req, body)) return new Response("bad signature", { status: 401 })
  if (req.headers.get("x-slack-retry-num")) return new Response(null, { status: 200 })
  if (payload.type === "event_callback") await onEvent(payload.event).catch((err) => console.error("event", err))
  return new Response(null, { status: 200 })
}

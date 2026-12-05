import { config } from "../../lib/config"
import { banUser, burn, newAddress, publishHome } from "../../lib/app"
import { escape, slack, verifySlack } from "../../lib/slack"
import { addressByRoot, ban, bans, isBanned, unban } from "../../lib/store"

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

const DOMAIN = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/

function banTarget(raw: string) {
  const user = raw.match(/^<@([UW][A-Z0-9]+)(?:\|[^>]*)?>$/)?.[1] ?? raw.match(/^[UW][A-Z0-9]{6,}$/)?.[0]
  if (user) return { kind: "users" as const, key: user, shown: `<@${user}>` }
  const domain = raw.replace(/^<(?:https?:\/\/)?([^|>]+)(?:\|([^>]+))?>$/, (_, url, label) => label ?? url).replace(/^@/, "").replace(/\/$/, "").toLowerCase()
  if (DOMAIN.test(domain)) return { kind: "domains" as const, key: domain, shown: `\`${domain}\`` }
}

async function adminCommand(e: MessageEvent & { user: string }, text: string) {
  const cmd = text.match(/^(ban|unban|bans)\b\s*(\S*)/i)
  if (!cmd || e.channel_type !== "im" || !config.admins.includes(e.user)) return false
  const reply = (t: string) => slack.chat.postMessage({ channel: e.channel, thread_ts: e.ts, text: t })
  const verb = cmd[1].toLowerCase()

  if (verb === "bans") {
    const [users, domains] = await Promise.all([bans("users"), bans("domains")])
    await reply(`*Banned people:* ${users.map((u) => `<@${u}>`).join(", ") || "nobody"}\n*Banned sender domains:* ${domains.map((d) => `\`${d}\``).join(", ") || "none"}`)
    return true
  }

  const target = banTarget(cmd[2])
  if (!target) {
    await reply(`Try \`${verb} @someone\` or \`${verb} example.com\`, or \`bans\` to see the list.`)
    return true
  }

  if (verb === "unban") {
    await unban(target.kind, target.key)
    await reply(`:mailbox_with_mail: ${target.shown} is off the ban list.`)
  } else if (target.kind === "users") {
    const burned = await banUser(target.key, e.user)
    await reply(`:no_entry: ${target.shown} is banned${burned ? ` and I burned ${burned} of their address${burned === 1 ? "" : "es"}` : ""}.`)
  } else {
    await ban(target.kind, target.key, e.user)
    await reply(`:no_entry: I won't deliver mail from ${target.shown} or its subdomains anymore.`)
  }
  return true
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
  if (await adminCommand({ ...e, user: e.user }, text)) return
  const gib = text.match(/gib\s+e-?mail\b(.*)/is)
  if (gib) {
    if (await isBanned("users", e.user)) {
      await slack.chat.postMessage({ channel: e.channel, thread_ts: e.ts, text: ":no_entry: No mail for you! You've been banned from Newman." })
      return
    }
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

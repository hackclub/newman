import { WebClient } from "@slack/web-api"
import { createHmac, timingSafeEqual } from "node:crypto"
import { need } from "./config"

export const slack = new WebClient(process.env.SLACK_BOT_TOKEN)

export function verifySlack(req: Request, body: string) {
  const ts = req.headers.get("x-slack-request-timestamp")
  const sig = req.headers.get("x-slack-signature")
  if (!ts || !sig || Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false
  const mac = "v0=" + createHmac("sha256", need("SLACK_SIGNING_SECRET")).update(`v0:${ts}:${body}`).digest("hex")
  return mac.length === sig.length && timingSafeEqual(Buffer.from(mac), Buffer.from(sig))
}

export const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")

// email content must never be able to ping people
export const defang = (s: string) =>
  s.replace(/<([!@#^])/g, "<\u200b$1").replace(/(^|[^\w.])@(channel|here|everyone)\b/gi, "$1@\u200b$2")

export const slackDate = (ms: number, format = "{date_short_pretty} at {time}") =>
  `<!date^${Math.floor(ms / 1000)}^${format}|${new Date(ms).toUTCString()}>`

export const clip = (s: string, max: number) => (s.length > max ? s.slice(0, max - 3) + "..." : s)

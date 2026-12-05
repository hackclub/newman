import { Resend } from "resend"
import TurndownService from "turndown"
import { need } from "./config"

let client: Resend | undefined
export const resend = () => (client ??= new Resend(need("RESEND_API_KEY")))

const turndown = new TurndownService({ headingStyle: "atx", bulletListMarker: "-", codeBlockStyle: "fenced" })
turndown.remove(["style", "script", "head", "title"] as TurndownService.Filter)
turndown.addRule("img", { filter: "img", replacement: () => "" })

const decode = (s: string) =>
  s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, " ")

export const stripHtml = (html: string) =>
  decode(html.replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim()

export function bodyMarkdown(html: string | null, text: string | null) {
  const raw = text?.trim() ? text : html ? turndown.turndown(html) : ""
  return raw.replace(/\r/g, "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim()
}

const CODE_HINT = /(code|otp|pin|passcode|verification|verify|one[- ]time|security|log ?in|sign[- ]?in|2fa)/i
const CODE = /\b(\d{3}[- ]\d{3}|\d{4,8}|(?=[A-Z0-9]*\d)(?=[A-Z0-9]*[A-Z])[A-Z0-9]{5,8})\b/g

export function findCode(subject: string, body: string) {
  for (const source of [subject, body.slice(0, 5000)]) {
    for (const m of source.matchAll(CODE)) {
      const before = source.slice(Math.max(0, m.index - 80), m.index)
      if (!CODE_HINT.test(before) && !(source === subject && CODE_HINT.test(subject))) continue
      if (/^(19|20)\d\d$/.test(m[1])) continue
      return m[1]
    }
  }
}

const LINK_HINT = /(verify|verification|confirm|activate|validate|magic|sign[ -]?in|log[ -]?in|reset|accept|invite|get started)/i
const LINK_NOPE = /(unsubscribe|preferences|privacy|terms|help|support)/i

export function findLink(html: string | null, text: string | null) {
  const links: { url: string; label: string }[] = []
  for (const m of (html ?? "").matchAll(/<a\b[^>]*?href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi))
    links.push({ url: decode(m[1]), label: stripHtml(m[2]) })
  for (const m of (text ?? "").matchAll(/https?:\/\/[^\s<>()"']+/g)) links.push({ url: m[0], label: "" })

  let best: string | undefined
  let bestScore = 0
  for (const { url, label } of links) {
    if (!/^https?:\/\//i.test(url) || url.length > 3000 || LINK_NOPE.test(label + url)) continue
    const score = (LINK_HINT.test(label) ? 2 : 0) + (LINK_HINT.test(url) ? 1 : 0)
    if (score > bestScore) [best, bestScore] = [url, score]
  }
  return best
}

export function displayName(header: string | undefined) {
  const name = header?.match(/^\s*"?([^"<]*?)"?\s*<[^>]+>/)?.[1]?.trim()
  return name || undefined
}

export function authResults(email: object) {
  const auth = (email as { authentication?: Record<string, unknown> }).authentication ?? {}
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(auth)) {
    const result = typeof v === "string" ? v : (v as { result?: string; status?: string })?.result ?? (v as { status?: string })?.status
    if (result) out[k] = String(result).toLowerCase()
  }
  return out
}

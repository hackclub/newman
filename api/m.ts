import { timingSafeEqual } from "node:crypto"
import { resend } from "../lib/mail"
import { escape } from "../lib/slack"
import { getMail } from "../lib/store"

// the html is attacker-controlled, so it renders sandboxed with no scripts
const SANDBOX = "sandbox allow-popups allow-popups-to-escape-sandbox; default-src 'none'; img-src * data:; style-src 'unsafe-inline' *; font-src * data:"

const keyMatches = (want?: string, got?: string | null) =>
  !!want && !!got && want.length === got.length && timingSafeEqual(Buffer.from(want), Buffer.from(got))

export async function GET(req: Request) {
  const url = new URL(req.url)
  const m = await getMail(`${url.searchParams.get("addr")}/${url.searchParams.get("n")}`)
  if (!m || !keyMatches(m.key, url.searchParams.get("k"))) return new Response("404: no such letter. it may have been burned.", { status: 404 })

  const attachment = url.searchParams.get("a")
  if (attachment) {
    const { data } = await resend().emails.receiving.attachments.get({ emailId: m.resendId, id: attachment })
    return data ? Response.redirect(data.download_url, 302) : new Response("that attachment isn't in the bag", { status: 404 })
  }

  const { data: email } = await resend().emails.receiving.get(m.resendId)
  if (!email) return new Response("something went wrong at the sorting facility", { status: 502 })

  if (url.searchParams.has("raw")) {
    return email.raw?.download_url ? Response.redirect(email.raw.download_url, 302) : new Response("no original copy on file", { status: 404 })
  }

  const headers = { "content-security-policy": SANDBOX, "referrer-policy": "no-referrer", "x-robots-tag": "noindex" }
  if (email.html) return new Response(email.html, { headers: { ...headers, "content-type": "text/html; charset=utf-8" } })
  return new Response(`<pre style="white-space:pre-wrap;font:14px ui-monospace,monospace">${escape(email.text ?? "empty envelope, nothing inside")}</pre>`, {
    headers: { ...headers, "content-type": "text/html; charset=utf-8" },
  })
}

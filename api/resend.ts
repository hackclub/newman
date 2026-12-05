import { need } from "../lib/config"
import { deliver } from "../lib/app"
import { resend } from "../lib/mail"
import { claimWebhook, releaseWebhook } from "../lib/store"

export async function POST(req: Request) {
  const payload = await req.text()
  let event
  try {
    event = resend().webhooks.verify({
      payload,
      headers: {
        id: req.headers.get("svix-id") ?? "",
        timestamp: req.headers.get("svix-timestamp") ?? "",
        signature: req.headers.get("svix-signature") ?? "",
      },
      webhookSecret: need("RESEND_WEBHOOK_SECRET"),
    })
  } catch {
    return new Response("bad signature", { status: 401 })
  }

  if (event.type !== "email.received") return new Response(null, { status: 204 })
  if (!(await claimWebhook(event.data.email_id))) return new Response(null, { status: 200 })

  try {
    await deliver(event.data)
  } catch (err) {
    await releaseWebhook(event.data.email_id)
    throw err
  }
  return new Response(null, { status: 200 })
}

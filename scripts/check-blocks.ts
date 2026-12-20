import type { Address, Mail } from "../lib/store"
import { addressMessage, addressModal, bannedModal, linkModal, expiredNotice, headersModal, homeView, inboxModal, mailMessage, newAddressModal, readModal } from "../lib/views"

const now = Date.now()
const base: Address = { id: "x7k2pq", owner: "U0123ABCD", channel: "C0123ABCD", root: "1733350000.000100", label: "steam signup", createdAt: now, expiresAt: now + 864e5, status: "active", count: 2, mails: [2, 1] }
const dm: Address = { ...base, channel: "D0123ABCD" }
const mail: Mail = {
  ref: "x7k2pq/1",
  key: "k".repeat(32),
  n: 1,
  resendId: "4ef9a417-02e9-4d39-ad75-9611e0fcc33c",
  address: base.id,
  from: "noreply@steampowered.com",
  fromName: "Steam",
  subject: "Your Steam account: verify your email <@U999> @channel",
  receivedAt: now,
  code: "K7Q2X",
  link: "https://store.steampowered.com/account/newaccountverification?stoken=abc",
  auth: { spf: "pass", dkim: "pass", dmarc: "fail" },
  attachments: Array.from({ length: 11 }, (_, i) => ({ id: `att_${i}`, name: `receipt-${i}.pdf`, size: 48213 * (i + 1), type: "application/pdf" })),
}
const body = "# Hi there\n\nUse **K7Q2X** to verify. <!channel> [Verify](https://example.com)\n\n- one\n- two\n\n" + "lorem ipsum ".repeat(400)
const headers = { from: "Steam <noreply@steampowered.com>", "reply-to": "help@steampowered.com", "message-id": "<abc@steam>", received: "from mx ".repeat(100) }

const cases: [string, "blocks" | "view", unknown][] = [
  ["card active", "blocks", addressMessage(base)],
  ["card expired", "blocks", addressMessage({ ...base, status: "expired" })],
  ["card burned", "blocks", addressMessage({ ...base, status: "burned", label: undefined })],
  ["card dm", "blocks", addressMessage(dm)],
  ["card dm expired", "blocks", addressMessage({ ...dm, status: "expired" })],
  ["expired notice", "blocks", expiredNotice(base)],
  ["mail full", "blocks", mailMessage(mail, body, base)],
  ["mail bare", "blocks", mailMessage({ ...mail, fromName: undefined, code: undefined, link: undefined, auth: {}, attachments: [], subject: "" }, "", base)],
  ["mail dm", "blocks", mailMessage(mail, body, dm)],
  ["read modal", "view", readModal(mail, body, headers)],
  ["address modal", "view", addressModal(base)],
  ["link modal", "view", linkModal(mail)],
  ["headers modal", "view", headersModal(mail, headers)],
  ["headers modal empty", "view", headersModal({ ...mail, auth: {} }, null)],
  ["inbox modal", "view", inboxModal(base, [mail, { ...mail, ref: "x7k2pq/2", n: 2 }])],
  ["inbox modal empty", "view", inboxModal(base, [])],
  ["banned modal", "view", bannedModal()],
  ["new address modal", "view", newAddressModal()],
  ["home", "view", homeView([base, { ...base, id: "aaaaaa", status: "expired" }, { ...base, id: "bbbbbb", status: "burned" }], [mail, { ...mail, ref: "x7k2pq/2", n: 2, subject: "" }])],
  ["home empty", "view", homeView([], [])],
]

let failed = 0
for (const [name, kind, payload] of cases) {
  let json: { ok: boolean; error?: string }
  do {
    const res = await fetch("https://slack.com/api/blocks.validate", { method: "POST", body: new URLSearchParams({ [kind]: JSON.stringify(payload) }) })
    json = await res.json()
    if (json.error === "ratelimited") await new Promise((r) => setTimeout(r, Number(res.headers.get("retry-after") ?? 5) * 1000))
  } while (json.error === "ratelimited")
  if (!json.ok) failed++
  console.log(json.ok ? "ok  " : "FAIL", name, json.ok ? "" : JSON.stringify(json, null, 1))
}
process.exit(failed ? 1 : 0)

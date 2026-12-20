import { addressOf, config, mailUrl } from "./config"
import { clip, defang, escape, slackDate } from "./slack"
import type { Address, Mail } from "./store"

export type Block = { type: string; [k: string]: unknown }

const pt = (text: string) => ({ type: "plain_text", text, emoji: true })
const md = (text: string) => ({ type: "mrkdwn", text, verbatim: true })
const context = (...texts: string[]) => ({ type: "context", elements: texts.map(md) })

function button(text: string, action_id: string, extra: Record<string, unknown> = {}) {
  return { type: "button", text: pt(text), action_id, ...extra }
}

function confirm(title: string, text: string, yes: string) {
  return { title: pt(title), text: pt(text), confirm: pt(yes), deny: pt("Serenity now"), style: "danger" }
}

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`

export const sealed = (a: Address) => !a.channel.startsWith("D")
export const named = (a: Address) => (sealed(a) ? "your address" : `\`${addressOf(a.id)}\``)

function seal(text: string, a: Address) {
  if (!sealed(a)) return text
  return text.replace(new RegExp(`${a.id}(@|%40)${config.domain.replace(/\./g, "\\.")}`, "gi"), "(sealed address)")
}

function statusLine(a: Address) {
  if (a.status === "active") return `:mailbox_with_mail: on my route until ${slackDate(a.expiresAt)}, as long as the mail keeps coming`
  if (a.status === "expired") return `:clock1: no mail for 24 hours, so I stopped delivering. reactivate before ${slackDate(a.expiresAt + config.purgeAfterS * 1000, "{date_short_pretty}")} or it's gone for good`
  return ":fire: burned. I don't deliver here anymore"
}

// thread buttons carry no address id: every client gets the full payload, hidden buttons included
function addressActions(a: Address, inThread: boolean) {
  const mine = inThread ? { visible_to_user_ids: [a.owner] } : { value: a.id }
  const which = inThread && sealed(a) ? "This address" : addressOf(a.id)
  const inboxButton = button("Open Inbox", "open_inbox", mine)
  if (a.status === "active")
    return [
      button("Burn", "burn", { style: "danger", confirm: confirm("Burn this address?", `${which} comes off my route for good. There's no un-burning it.`, "Burn It"), ...mine }),
      inboxButton,
      button("Extend 24h", "extend", { style: "primary", ...mine }),
    ]
  if (a.status === "expired") return [inboxButton, button("Reactivate 24h", "extend", { style: "primary", ...mine })]
  return [inboxButton]
}

function addressCard(a: Address, inThread: boolean) {
  return {
    type: "card",
    block_id: inThread ? `card_${a.status}` : `card_${a.id}_${a.status}`,
    title: pt(inThread && sealed(a) ? "For your eyes only" : addressOf(a.id)),
    subtitle: md(clip(`${plural(a.count, "message")}${a.label ? ` · ${escape(a.label)}` : ""}`, 150)),
    body: md(statusLine(a)),
    actions: addressActions(a, inThread),
  }
}

export function addressMessage(a: Address): Block[] {
  const blocks: Block[] = [
    {
      type: "section",
      text: md(
        sealed(a)
          ? `Hello, <@${a.owner}>. Your address${a.label ? ` for _${escape(a.label)}_` : ""} is hidden, and only you can open it. :closed_lock_with_key:`
          : `Hello, <@${a.owner}>. Here's your address${a.label ? ` for _${escape(a.label)}_` : ""}. :mailbox_with_mail:`,
      ),
      ...(sealed(a) && a.status !== "burned" ? { accessory: button("Show Address", "show_address", { style: "primary", visible_to_user_ids: [a.owner] }) } : {}),
    },
    addressCard(a, true),
  ]
  if (a.status === "active")
    blocks.push(context(`${sealed(a) ? "nobody else sees the address · " : ""}the mail never stops, it all lands in this thread · every letter buys another 24 hours · delete your \`gib email\` message and I burn it on the spot`))
  return blocks
}

export function expiredNotice(a: Address): Block[] {
  return [
    { type: "section", text: md(`:clock1: <@${a.owner}>, ${named(a)} went 24 hours without a single letter, so I took it off my route.`) },
    { type: "actions", elements: [button("Get Another 24 Hours", "extend", { style: "primary", visible_to_user_ids: [a.owner] })] },
  ]
}

function authTags(m: Mail) {
  return Object.entries(m.auth).map(([k, v]) => ({
    type: "tag",
    text: `${k.toUpperCase()} ${v}`,
    color: v === "pass" ? "green" : v === "none" || v === "neutral" ? "gray" : "red",
  }))
}

function fromLine(m: Mail, a: Address) {
  const elements: Record<string, unknown>[] = []
  if (m.fromName) elements.push({ type: "text", text: seal(m.fromName, a), style: { bold: true } }, { type: "text", text: ` <${seal(m.from, a)}>` })
  else elements.push({ type: "text", text: seal(m.from, a), style: { bold: true } })
  if (!sealed(a)) elements.push({ type: "text", text: `  to ${addressOf(m.address)}` })
  return { type: "rich_text_section", elements }
}

function codeBlock(code: string): Block {
  return {
    type: "rich_text",
    elements: [
      { type: "rich_text_section", elements: [{ type: "emoji", name: "key" }, { type: "text", text: " verification code", style: { bold: true } }] },
      { type: "rich_text_preformatted", elements: [{ type: "text", text: code }] },
    ],
  }
}

function attachmentRow(m: Mail, i: number, download: boolean) {
  const a = m.attachments[i]
  return {
    type: "section",
    text: md(`:paperclip: *${escape(clip(a.name, 200))}*\n${formatSize(a.size)} · ${escape(a.type)}`),
    ...(download ? { accessory: button("Download", `download_${i}`, { url: mailUrl(m, `/a/${a.id}`) }) } : {}),
  }
}

function bodyText(body: string, max: number) {
  if (!body) return "_empty envelope, there's no text in this one_"
  const text = defang(body)
  return text.length > max ? `${text.slice(0, max)}\n\n_...that's all that fit in the mail bag. open it in the browser for the rest_` : text
}

export function mailMessage(m: Mail, body: string, a: Address): Block[] {
  const mine = { visible_to_user_ids: [a.owner] }
  const tags = [...authTags(m)]
  if (m.attachments.length) tags.push({ type: "tag", text: plural(m.attachments.length, "attachment"), color: "blue" })
  const blocks: Block[] = [
    { type: "header", text: pt(clip(defang(seal(m.subject, a) || "(no subject)"), 150)) },
    {
      type: "rich_text",
      elements: [fromLine(m, a), ...(tags.length ? [{ type: "rich_text_section", elements: tags.flatMap((t) => [t, { type: "text", text: " " }]) }] : [])],
    },
  ]
  if (m.code) blocks.push(codeBlock(m.code))
  blocks.push({ type: "markdown", text: bodyText(seal(body, a), 2800) })

  if (m.attachments.length) {
    const shown: Block[] = m.attachments.slice(0, 9).map((_, i) => attachmentRow(m, i, !sealed(a)))
    if (sealed(a)) shown.push(context("hit *Read in Slack* to download these"))
    else if (m.attachments.length > 9) shown.push({ type: "section", text: md(`and ${m.attachments.length - 9} more, open the message in the browser to see them`) })
    blocks.push({ type: "container", title: pt(`Attachments (${m.attachments.length})`), is_collapsible: true, default_collapsed: true, child_blocks: shown })
  }

  const n = String(m.n)
  const actions: Record<string, unknown>[] = []
  if (m.link) actions.push(button("Open Verification Link", sealed(a) ? "show_link" : "open_link", { ...(sealed(a) ? { value: n } : { url: m.link }), style: "primary", ...mine }))
  actions.push(button("Read in Slack", "read_mail", { value: n, ...mine }))
  if (!sealed(a)) actions.push(button("View in Browser", "view_browser", { url: mailUrl(m), ...mine }))
  actions.push(
    button("Delete", "delete_mail", {
      value: n,
      style: "danger",
      confirm: confirm("Delete this message?", "Off to the dead letter office. It leaves the thread and the inbox.", "Delete"),
      ...mine,
    }),
  )
  blocks.push({ type: "actions", block_id: `mail_${n}`, elements: actions })
  blocks.push(context(`received ${slackDate(m.receivedAt)}`))
  return blocks
}

export function mailFallback(m: Mail, a: Address) {
  return `mail call${sealed(a) ? "" : ` for ${addressOf(m.address)}`} from ${defang(escape(seal(m.fromName ?? m.from, a)))}: ${defang(escape(seal(m.subject, a))) || "(no subject)"}`
}

export function linkModal(m: Mail) {
  const blocks: Block[] = [
    {
      type: "section",
      text: md(`*${escape(clip(m.subject || "(no subject)", 200))}*\nfrom ${escape(m.fromName ?? m.from)}`),
      accessory: button("Open Link", "open_link", { url: m.link, style: "primary" }),
    },
  ]
  if (m.code) blocks.push(codeBlock(m.code))
  return { type: "modal", title: pt("Verification link"), close: pt("Close"), blocks }
}

export function addressModal(a: Address) {
  const blocks: Block[] = [
    {
      type: "rich_text",
      elements: [{ type: "rich_text_preformatted", elements: [{ type: "text", text: addressOf(a.id) }] }],
    },
    context(`${a.label ? `for _${escape(a.label)}_ · ` : ""}${statusLine(a)}`),
    context("only you can see this. keep it to yourself, loose lips sink ships"),
  ]
  return { type: "modal", title: pt("Your address"), close: pt("Close"), blocks }
}

export function readModal(m: Mail, body: string, headers: Record<string, string> | null) {
  const blocks: Block[] = [
    { type: "header", text: pt(clip(m.subject || "(no subject)", 150)) },
    {
      type: "section",
      fields: [
        md(`*From*\n${escape(m.fromName ? `${m.fromName} <${m.from}>` : m.from)}`),
        md(`*To*\n${addressOf(m.address)}`),
        md(`*Received*\n${slackDate(m.receivedAt)}`),
        md(`*Reply-To*\n${escape(headers?.["reply-to"] ?? "-")}`),
      ],
    },
  ]
  if (m.code) blocks.push(codeBlock(m.code))
  blocks.push({ type: "markdown", text: bodyText(body, 10000) })
  m.attachments.slice(0, 20).forEach((_, i) => blocks.push(attachmentRow(m, i, true)))
  const actions: Record<string, unknown>[] = [
    button("View in Browser", "view_browser", { url: mailUrl(m) }),
    button("Headers", "mail_headers", { value: m.ref }),
    button("Original .eml", "download_raw", { url: mailUrl(m, "/raw") }),
  ]
  if (m.link) actions.unshift(button("Open Verification Link", "open_link", { url: m.link }))
  blocks.push({ type: "actions", elements: actions })
  return { type: "modal", title: pt("Message"), close: pt("Close"), blocks }
}

export function headersModal(m: Mail, headers: Record<string, string> | null) {
  const rows = [[cell("Header"), cell("Value")]]
  let budget = 9000
  for (const [k, v] of Object.entries(headers ?? {})) {
    const value = clip(String(v), 400)
    budget -= k.length + value.length
    if (budget < 0 || rows.length >= 100) break
    rows.push([cell(k), cell(value)])
  }
  const blocks: Block[] = [{ type: "header", text: pt(clip(m.subject || "(no subject)", 150)) }]
  const auth = Object.entries(m.auth)
  if (auth.length) blocks.push({ type: "section", fields: auth.map(([k, v]) => md(`*${k.toUpperCase()}*\n${v === "pass" ? ":verified:" : ":warn:"} ${escape(v)}`)) })
  if (rows.length > 1) blocks.push({ type: "table", column_settings: [{ align: "left" }, { is_wrapped: true }], rows })
  else blocks.push(context("no headers on this one. who sends a letter without a return address?"))
  return { type: "modal", title: pt("Headers"), close: pt("Close"), blocks }
}

const cell = (text: string) => ({ type: "raw_text", text: text || "-" })

function mailRow(m: Mail): Block {
  return {
    type: "section",
    text: md(`*${escape(clip(m.subject || "(no subject)", 120))}*\n${escape(m.fromName ?? m.from)} · ${slackDate(m.receivedAt)}${m.code ? ` · :key: \`${m.code}\`` : ""}${m.attachments.length ? " · :paperclip:" : ""}`),
    accessory: button("Read", "read_mail", { value: m.ref }),
  }
}

export function inboxModal(a: Address, mails: Mail[]) {
  const blocks: Block[] = [
    { type: "header", text: pt(addressOf(a.id)) },
    context(`${plural(a.count, "message")} received · ${statusLine(a)}`),
    { type: "divider" },
  ]
  if (!mails.length) blocks.push({ type: "section", text: md("nothing yet. but the mail never stops, it'll show up here and in the thread.") })
  for (const m of mails.slice(0, 40)) blocks.push(mailRow(m))
  return { type: "modal", title: pt("Inbox"), close: pt("Close"), blocks }
}

export function bannedModal() {
  return {
    type: "modal",
    title: pt("No mail for you"),
    close: pt("Close"),
    blocks: [{ type: "section", text: md("You've been banned from Newman, so I won't hand you any more addresses.") }],
  }
}

export function newAddressModal() {
  return {
    type: "modal",
    callback_id: "new_address",
    title: pt("New address"),
    submit: pt("Create Address"),
    close: pt("Cancel"),
    blocks: [
      {
        type: "input",
        block_id: "label",
        optional: true,
        label: pt("What's it for?"),
        hint: pt("So you remember where you gave it out."),
        element: { type: "plain_text_input", action_id: "value", max_length: 60, placeholder: pt("steam signup") },
      },
      {
        type: "input",
        block_id: "where",
        label: pt("Where should mail show up?"),
        element: {
          type: "radio_buttons",
          action_id: "value",
          initial_option: { text: pt("In a DM with me (private)"), value: "dm" },
          options: [
            { text: pt("In a DM with me (private)"), value: "dm" },
            { text: pt("In the channel thread (public)"), value: "channel" },
          ],
        },
      },
    ],
  }
}

export function homeView(addresses: Address[], recent: Mail[]) {
  const blocks: Block[] = [
    { type: "header", text: pt("Newman") },
    {
      type: "section",
      text: md(`Hello. When you control the mail, you control information. I hand out throwaway \`@${config.domain}\` addresses and take them off my route after 24 hours without mail. Say *gib email* in <#${config.channel}>, DM me, or get one right here.`),
      accessory: button("New Address", "new_address", { style: "primary" }),
    },
  ]

  const live = addresses.filter((a) => a.status !== "burned").slice(0, 10)
  if (live.length) {
    blocks.push({ type: "header", text: pt("Your addresses") })
    blocks.push({ type: "carousel", elements: live.map((a) => addressCard(a, false)) })
  } else {
    blocks.push(context("nothing on your route right now"))
  }

  if (recent.length) {
    blocks.push({ type: "header", text: pt("The mail keeps coming") })
    blocks.push({
      type: "data_table",
      caption: "Recent mail across your addresses",
      page_size: 10,
      rows: [
        [cell("From"), cell("Subject"), cell("To"), cell("Received"), cell("Open")],
        ...recent.slice(0, 50).map((m) => [
          cell(clip(m.fromName ?? m.from, 80)),
          cell(clip(m.subject || "(no subject)", 120)),
          cell(m.address),
          { type: "raw_number", value: m.receivedAt, text: new Date(m.receivedAt).toISOString().slice(0, 16).replace("T", " ") + " UTC" },
          { type: "action_cell", element: button("Read", "read_mail", { value: m.ref }), fallback: cell("-") },
        ]),
      ],
    })
  }

  const burned = addresses.filter((a) => a.status === "burned")
  if (burned.length) blocks.push(context(`burned: ${burned.map((a) => `\`${addressOf(a.id)}\``).join(", ")}`))
  return { type: "home", blocks }
}

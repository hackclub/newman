export function need(name: string) {
  const value = process.env[name]
  if (!value) throw new Error(`missing env ${name}`)
  return value
}

export const config = {
  domain: process.env.MAIL_DOMAIN ?? "hack.club",
  channel: process.env.SLACK_CHANNEL ?? "",
  appUrl: (process.env.APP_URL ?? "").replace(/\/$/, ""),
  lifetimeMs: 24 * 60 * 60 * 1000,
  purgeAfterS: 7 * 24 * 60 * 60,
  inboxSize: 50,
  admins: (process.env.ADMIN_USERS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
}

export const addressOf = (id: string) => `${id}@${config.domain}`
export const mailUrl = (m: { ref: string; key?: string }, extra = "") => `${config.appUrl}/${m.ref}/${m.key}${extra}`

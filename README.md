# Newman

![addresses in 24h](https://img.shields.io/endpoint?url=https%3A%2F%2Fm.hack.club%2Fbadge%2Fcreated) ![mail in 24h](https://img.shields.io/endpoint?url=https%3A%2F%2Fm.hack.club%2Fbadge%2Fmail)

[Newman](https://en.wikipedia.org/wiki/Newman_(Seinfeld)) is a Slack bot that hands out throwaway `@hack.club` addresses on the Hack Club Slack. Say `gib email` in the  (or `gib email for steam` to label it), DM the bot, or use the App Home, and you get a random address. Each email lands in your thread with its sender, auth results, any verification code or link, and attachments. An address burns after 24 hours without mail, or right away if you delete your `gib email` message.

It runs on [Vercel Functions](https://vercel.com/docs/functions) with [Resend](https://resend.com/home) for inbound mail and a private [Vercel Blob store](https://vercel.com/storage/blob) for easy state handlings!

## Bans

Admins (the Slack IDs in `ADMIN_USERS`) can DM Newman `ban @someone` to stop them from getting addresses and burn the ones they have, or `ban example.com` to drop all mail from that sender domain and its subdomains. `unban` undoes either one, and `bans` lists everything.

## Running it yourself

This project is highly specialized to run for Hack Club so running this yourself will likely have little use to you. If you still want to, figure it out urself lol im not writing a guide for this.

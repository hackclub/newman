import { addressesSince, mailSince } from "../lib/store"

const badges: Record<string, (since: number) => Promise<{ label: string; message: string }>> = {
  created: async (since) => ({ label: "addresses in 24h", message: String(await addressesSince(since)) }),
  mail: async (since) => ({ label: "mail in 24h", message: String(await mailSince(since)) }),
}

export async function GET(req: Request) {
  const badge = badges[new URL(req.url).searchParams.get("kind") ?? ""]
  if (!badge) return Response.json({ error: "try /badge/created or /badge/mail?" }, { status: 404 })
  return Response.json(
    { schemaVersion: 1, color: "ec3750", cacheSeconds: 300, ...(await badge(Date.now() - 86400_000)) },
    { headers: { "cache-control": "public, s-maxage=300, stale-while-revalidate=600" } },
  )
}

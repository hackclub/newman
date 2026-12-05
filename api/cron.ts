import { need } from "../lib/config"
import { sweep } from "../lib/app"

export async function GET(req: Request) {
  if (req.headers.get("authorization") !== `Bearer ${need("CRON_SECRET")}`) return new Response("nope", { status: 401 })
  return Response.json(await sweep())
}

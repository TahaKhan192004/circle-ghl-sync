import { isAuthorized, unauthorized } from "../../../lib/auth";

export const dynamic = "force-dynamic";

/** Shows which settings are present. Makes no Circle or GHL calls, so it costs nothing. */
export async function GET(req: Request) {
  if (!isAuthorized(req)) return unauthorized();
  const has = (name: string) => Boolean(process.env[name]?.trim());
  return Response.json({
    ok: true,
    CIRCLE_ADMIN_TOKEN: has("CIRCLE_ADMIN_TOKEN"),
    GHL_TOKEN: has("GHL_TOKEN"),
    CRON_SECRET: has("CRON_SECRET"),
    tag: process.env.GHL_TAG?.trim() || "joined-community",
    order: process.env.CIRCLE_ORDER?.trim() || "newest_first",
    latestCount: process.env.LATEST_COUNT?.trim() || "25",
  });
}

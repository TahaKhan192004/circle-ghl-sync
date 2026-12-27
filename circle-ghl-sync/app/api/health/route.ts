import { isAuthorized, unauthorized } from "../../../lib/auth";
import { loadAccessGroups } from "../../../lib/accessGroups";
import { circleRequest } from "../../../lib/circleHttp";

export const dynamic = "force-dynamic";

/**
 * Shows which settings are present. Makes no Circle or GHL calls, so it costs nothing.
 * With ?check=access it also reads each configured access group from Circle (1 call per group).
 */
export async function GET(req: Request) {
  if (!isAuthorized(req)) return unauthorized();
  const has = (name: string) => Boolean(process.env[name]?.trim());
  const url = new URL(req.url);
  let accessGroups: unknown;
  if (url.searchParams.get("check") === "access") {
    accessGroups = [];
    for (const g of Object.values(loadAccessGroups())) {
      try {
        const r = await circleRequest("GET", `/access_groups/${g.id}`);
        accessGroups = [...(accessGroups as object[]), { key: g.key, id: g.id, name: r.body?.name, status: r.body?.status, space_ids: r.body?.space_ids, space_group_ids: r.body?.space_group_ids }];
      } catch (err) {
        accessGroups = [...(accessGroups as object[]), { key: g.key, id: g.id, error: (err as Error).message }];
      }
    }
  }
  return Response.json({
    ok: true,
    CIRCLE_ADMIN_TOKEN: has("CIRCLE_ADMIN_TOKEN"),
    GHL_TOKEN: has("GHL_TOKEN"),
    CRON_SECRET: has("CRON_SECRET"),
    INVITE_SECRET: has("INVITE_SECRET"),
    tag: process.env.GHL_TAG?.trim() || "joined-community",
    order: process.env.CIRCLE_ORDER?.trim() || "newest_first",
    latestCount: process.env.LATEST_COUNT?.trim() || "25",
    ...(accessGroups ? { accessGroups } : {}),
  });
}

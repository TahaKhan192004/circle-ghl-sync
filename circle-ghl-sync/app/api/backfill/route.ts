import { isAuthorized, unauthorized } from "../../../lib/auth";
import { CircleError, fetchMembersPage } from "../../../lib/circle";
import { tagMembers } from "../../../lib/sync";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * One-off: tag everyone who is already in the community.
 * Handles ONE Circle page per request (1 Circle API call), so it never times out.
 *
 *   /api/backfill?secret=...&page=1
 *   then follow "nextUrl" until it says done.
 */
export async function GET(req: Request) {
  if (!isAuthorized(req)) return unauthorized();

  const params = new URL(req.url).searchParams;
  const page = Math.max(1, Number.parseInt(params.get("page") ?? "1", 10) || 1);
  const perPage = Math.min(100, Math.max(1, Number.parseInt(params.get("per_page") ?? "100", 10) || 100));

  try {
    const data = await fetchMembersPage({ page, perPage });
    const summary = await tagMembers(data.records);
    for (const e of summary.errors) console.error("[backfill] member failed:", JSON.stringify(e));

    const nextUrl = data.has_next_page
      ? `/api/backfill?secret=YOUR_SECRET&page=${page + 1}&per_page=${perPage}`
      : null;

    return Response.json(
      {
        ok: summary.failed === 0,
        circleCalls: 1,
        page,
        pageCount: data.page_count,
        totalMembers: data.count,
        done: !data.has_next_page,
        nextUrl,
        ...summary,
      },
      { status: summary.failed === 0 ? 200 : 500 },
    );
  } catch (err) {
    const status = err instanceof CircleError ? 502 : 500;
    return Response.json({ ok: false, error: (err as Error).message }, { status });
  }
}

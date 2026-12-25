import { isAuthorized, unauthorized } from "../../../lib/auth";
import { CircleError, detectOrder, fetchMembersPage } from "../../../lib/circle";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * Run this ONCE after deploying (1 Circle API call).
 * It tells you whether Circle lists newest members first, and what to set in CIRCLE_ORDER.
 */
export async function GET(req: Request) {
  if (!isAuthorized(req)) return unauthorized();

  try {
    const data = await fetchMembersPage({ page: 1, perPage: 10 });
    const order = detectOrder(data.records);
    const first = data.records[0];
    const last = data.records[data.records.length - 1];

    const recommendation =
      order === "newest_first"
        ? "Keep CIRCLE_ORDER=newest_first. The scheduled job costs 1 Circle API call per run."
        : order === "oldest_first"
          ? "Set CIRCLE_ORDER=oldest_first. Each run then costs 2 to 3 Circle calls, so use a longer interval (see README, budget section)."
          : "Could not tell (fewer than 2 members with a created_at, or all the same time). Add a test member and run this again.";

    return Response.json({
      ok: true,
      circleCalls: 1,
      totalMembers: data.count,
      pageCount: data.page_count,
      orderDetected: order,
      firstRecordCreatedAt: first?.created_at ?? null,
      lastRecordCreatedAt: last?.created_at ?? null,
      fieldsInEachRecord: first ? Object.keys(first) : [],
      recommendation,
    });
  } catch (err) {
    const status = err instanceof CircleError ? 502 : 500;
    return Response.json({ ok: false, error: (err as Error).message }, { status });
  }
}

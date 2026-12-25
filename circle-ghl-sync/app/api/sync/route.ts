import { isAuthorized, unauthorized } from "../../../lib/auth";
import { CircleError } from "../../../lib/circle";
import { runSync } from "../../../lib/sync";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Called by cron-job.org on a schedule.
 * 200: everything handled. 500: at least one member failed (cron-job.org will flag it). 502: Circle itself failed.
 */
export async function GET(req: Request) {
  if (!isAuthorized(req)) return unauthorized();

  try {
    const result = await runSync();
    console.log("[sync]", JSON.stringify({ ...result, errors: result.errors.length }));
    for (const e of result.errors) console.error("[sync] member failed:", JSON.stringify(e));
    return Response.json(result, { status: result.ok ? 200 : 500 });
  } catch (err) {
    const message = (err as Error).message;
    console.error("[sync] failed:", message);
    const status = err instanceof CircleError ? 502 : 500;
    return Response.json({ ok: false, error: message }, { status });
  }
}

// cron-job.org can also be set to POST.
export const POST = GET;

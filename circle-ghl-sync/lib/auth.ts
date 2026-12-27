import { timingSafeEqual } from "node:crypto";

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * The caller must present CRON_SECRET in one of:
 *   Authorization: Bearer <secret>   (use this in cron-job.org)
 *   x-cron-secret: <secret>
 *   ?secret=<secret>                 (handy for a manual test in the browser)
 */
export function isAuthorized(req: Request): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return false;

  const auth = req.headers.get("authorization") ?? "";
  const bearer = /^bearer\s+/i.test(auth) ? auth.replace(/^bearer\s+/i, "").trim() : "";
  const header = req.headers.get("x-cron-secret") ?? "";
  let query = "";
  try {
    query = new URL(req.url).searchParams.get("secret") ?? "";
  } catch {
    query = "";
  }

  return [bearer, header, query].some((candidate) => candidate !== "" && safeEqual(candidate, secret));
}

export function unauthorized(): Response {
  return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
}

/**
 * Same as isAuthorized, but for /api/invite and /api/revoke.
 * Uses INVITE_SECRET, and falls back to CRON_SECRET when INVITE_SECRET is empty.
 */
export function isInviteAuthorized(req: Request): boolean {
  const secret = (process.env.INVITE_SECRET?.trim() || process.env.CRON_SECRET?.trim()) ?? "";
  if (!secret) return false;

  const auth = req.headers.get("authorization") ?? "";
  const bearer = /^bearer\s+/i.test(auth) ? auth.replace(/^bearer\s+/i, "").trim() : "";
  const header = req.headers.get("x-cron-secret") ?? "";
  let query = "";
  try {
    query = new URL(req.url).searchParams.get("secret") ?? "";
  } catch {
    query = "";
  }

  return [bearer, header, query].some((candidate) => candidate !== "" && safeEqual(candidate, secret));
}

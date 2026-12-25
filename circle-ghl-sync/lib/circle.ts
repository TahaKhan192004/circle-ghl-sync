import { env } from "./env";

export type CircleMember = {
  id: number | string;
  email?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  name?: string | null;
  created_at?: string | null;
};

export type CirclePage = {
  page: number;
  per_page: number;
  has_next_page: boolean;
  count: number;
  page_count: number;
  records: CircleMember[];
};

export class CircleError extends Error {
  constructor(message: string, public status?: number) {
    super(message);
    this.name = "CircleError";
  }
}

/**
 * One call to GET /api/admin/v2/community_members.
 * Every call here counts against the Circle Admin API quota.
 */
export async function fetchMembersPage(opts: { page: number; perPage: number }): Promise<CirclePage> {
  const base = env("CIRCLE_BASE_URL", "https://app.circle.so").replace(/\/+$/, "");
  const url = new URL(`${base}/api/admin/v2/community_members`);
  url.searchParams.set("page", String(opts.page));
  url.searchParams.set("per_page", String(opts.perPage));

  const extra = process.env.CIRCLE_EXTRA_QUERY?.trim();
  if (extra) {
    for (const [key, value] of new URLSearchParams(extra.replace(/^\?/, ""))) {
      url.searchParams.set(key, value);
    }
  }

  let res: Response;
  try {
    res = await fetch(url, {
      headers: {
        Authorization: `Bearer ${env("CIRCLE_ADMIN_TOKEN")}`,
        Accept: "application/json",
      },
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
  } catch (err) {
    throw new CircleError(`Circle request failed: ${(err as Error).message}`);
  }

  const text = await res.text();
  if (!res.ok) {
    throw new CircleError(`Circle returned ${res.status}: ${text.slice(0, 300)}`, res.status);
  }

  let body: Partial<CirclePage>;
  try {
    body = JSON.parse(text);
  } catch {
    throw new CircleError("Circle returned a response that is not JSON");
  }
  if (!Array.isArray(body.records)) {
    throw new CircleError(`Circle response has no "records" array: ${text.slice(0, 300)}`);
  }

  return {
    page: body.page ?? opts.page,
    per_page: body.per_page ?? opts.perPage,
    has_next_page: Boolean(body.has_next_page),
    count: body.count ?? body.records.length,
    page_count: body.page_count ?? 1,
    records: body.records,
  };
}

export type Order = "newest_first" | "oldest_first" | "unknown";

/** Work out which end of a page holds the newest member, using created_at. */
export function detectOrder(records: CircleMember[]): Order {
  const stamps = records
    .map((r) => (r.created_at ? Date.parse(r.created_at) : Number.NaN))
    .filter((n) => Number.isFinite(n));
  if (stamps.length < 2) return "unknown";
  const first = stamps[0];
  const last = stamps[stamps.length - 1];
  if (first > last) return "newest_first";
  if (first < last) return "oldest_first";
  return "unknown";
}

/** "jane@example.com" becomes "j***@example.com", so logs and JSON responses carry no full emails. */
export function maskEmail(email: string | null | undefined): string {
  if (!email) return "(no email)";
  const [local, domain] = email.split("@");
  if (!domain) return "***";
  return `${local.slice(0, 1)}***@${domain}`;
}

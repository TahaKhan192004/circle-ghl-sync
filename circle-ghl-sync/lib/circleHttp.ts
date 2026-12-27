import { env, envInt } from "./env";

/** A non-2xx answer from Circle (or no answer at all, when status is undefined). */
export class CircleHttpError extends Error {
  constructor(message: string, public status?: number) {
    super(message);
    this.name = "CircleHttpError";
  }
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Delay before the one retry. 1s by default; tests shrink it with CIRCLE_RETRY_MS. */
export const retryDelayMs = () => envInt("CIRCLE_RETRY_MS", 1000, 0, 5000);

/** Circle error bodies look like { success, message, error_details }. */
function messageFrom(text: string): string {
  try {
    const body = JSON.parse(text);
    if (typeof body?.message === "string" && body.message) return body.message;
  } catch {
    // not JSON, fall through
  }
  return text.slice(0, 200);
}

/**
 * One Circle Admin API v2 call. Retries once after a short wait on 429 and 5xx.
 * `counter.calls` goes up for every real HTTP request, so the caller can report quota use.
 */
export async function circleRequest(
  method: "GET" | "POST" | "DELETE",
  path: string,
  opts: { body?: unknown; counter?: { calls: number } } = {},
): Promise<{ status: number; message: string; body: any }> {
  const base = env("CIRCLE_BASE_URL", "https://app.circle.so").replace(/\/+$/, "");

  for (let attempt = 1; ; attempt++) {
    if (opts.counter) opts.counter.calls++;
    let res: Response;
    try {
      res = await fetch(`${base}/api/admin/v2${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${env("CIRCLE_ADMIN_TOKEN")}`,
          Accept: "application/json",
          ...(opts.body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
        cache: "no-store",
        signal: AbortSignal.timeout(20_000),
      });
    } catch (err) {
      throw new CircleHttpError(`Circle request failed: ${(err as Error).message}`);
    }

    const text = await res.text();
    if ((res.status === 429 || res.status >= 500) && attempt < 2) {
      await sleep(retryDelayMs());
      continue;
    }
    const message = messageFrom(text);
    if (!res.ok) throw new CircleHttpError(`Circle returned ${res.status}: ${message}`, res.status);
    let body: any = null;
    try {
      body = JSON.parse(text);
    } catch {
      // some answers have no JSON body
    }
    return { status: res.status, message, body };
  }
}

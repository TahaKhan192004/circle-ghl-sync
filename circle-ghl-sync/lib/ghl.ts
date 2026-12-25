import { env, envInt } from "./env";

export class GhlError extends Error {
  constructor(message: string, public status?: number) {
    super(message);
    this.name = "GhlError";
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function ghl(path: string, init: { method: string; body?: unknown }): Promise<any> {
  const base = env("GHL_BASE_URL", "https://services.leadconnectorhq.com").replace(/\/+$/, "");
  const retryBase = envInt("GHL_RETRY_BASE_MS", 500, 1, 10_000);
  const maxAttempts = 4;

  for (let attempt = 1; ; attempt++) {
    let res: Response;
    try {
      res = await fetch(`${base}${path}`, {
        method: init.method,
        headers: {
          Authorization: `Bearer ${env("GHL_TOKEN")}`,
          Version: env("GHL_API_VERSION", "2021-07-28"),
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        cache: "no-store",
        signal: AbortSignal.timeout(20_000),
      });
    } catch (err) {
      if (attempt < maxAttempts) {
        await sleep(retryBase * 2 ** (attempt - 1));
        continue;
      }
      throw new GhlError(`GHL request failed: ${(err as Error).message}`);
    }

    // Rate limited or a temporary GHL problem: wait and try again.
    if ((res.status === 429 || res.status >= 500) && attempt < maxAttempts) {
      const retryAfter = Number(res.headers.get("retry-after"));
      const wait = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : retryBase * 2 ** (attempt - 1);
      await sleep(Math.min(wait, 5_000));
      continue;
    }

    const text = await res.text();
    if (!res.ok) {
      throw new GhlError(`GHL ${init.method} ${path.split("?")[0]} returned ${res.status}: ${text.slice(0, 300)}`, res.status);
    }
    return text ? JSON.parse(text) : {};
  }
}

export type UpsertResult = { id: string; tags: string[]; isNew: boolean };

/**
 * Find-or-create a contact by email.
 * Notes on the GHL upsert endpoint:
 *  - with a sub-account token do NOT send locationId (GHL answers 422); with an agency-level token
 *    locationId IS required, so set GHL_LOCATION_ID
 *  - do NOT send "tags": upsert replaces the tag list, so we add the tag in a separate call
 */
export async function upsertContact(input: {
  email: string;
  firstName?: string;
  lastName?: string;
}): Promise<UpsertResult> {
  const body: Record<string, string> = { email: input.email, source: "Circle community" };
  if (input.firstName) body.firstName = input.firstName;
  if (input.lastName) body.lastName = input.lastName;
  const locationId = process.env.GHL_LOCATION_ID?.trim();
  if (locationId) body.locationId = locationId;

  const data = await ghl("/contacts/upsert", { method: "POST", body });
  const contact = data?.contact;
  if (!contact?.id) {
    throw new GhlError(`GHL upsert response has no contact id: ${JSON.stringify(data).slice(0, 200)}`);
  }
  return {
    id: String(contact.id),
    tags: Array.isArray(contact.tags) ? contact.tags.map(String) : [],
    isNew: Boolean(data.new),
  };
}

/** Adds tags without touching the contact's other tags. GHL creates the tag if it does not exist yet. */
export async function addTags(contactId: string, tags: string[]): Promise<void> {
  await ghl(`/contacts/${encodeURIComponent(contactId)}/tags`, { method: "POST", body: { tags } });
}

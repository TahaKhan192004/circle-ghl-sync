import { detectOrder, fetchMembersPage, maskEmail, type CircleMember, type Order } from "./circle";
import { addTags, upsertContact } from "./ghl";
import { env, envInt } from "./env";

export type Summary = {
  processed: number;
  tagged: number;
  alreadyTagged: number;
  skipped: number;
  failed: number;
  errors: { member: string; step: "upsert" | "tag"; message: string }[];
};

export type SyncResult = Summary & {
  ok: boolean;
  circleCalls: number;
  fetched: number;
  warnings: string[];
};

// Members handled successfully by this warm serverless instance.
// This only saves GHL calls. Correctness never depends on it, because upsert and add-tag are safe to repeat.
const handled = new Set<string>();

export function _resetHandledForTests() {
  handled.clear();
}

async function pool<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      await fn(items[index]);
    }
  });
  await Promise.all(workers);
}

function splitName(member: CircleMember): { firstName?: string; lastName?: string } {
  const first = member.first_name?.trim();
  const last = member.last_name?.trim();
  if (first || last) return { firstName: first || undefined, lastName: last || undefined };
  const full = member.name?.trim();
  if (!full) return {};
  const [firstName, ...rest] = full.split(/\s+/);
  return { firstName, lastName: rest.join(" ") || undefined };
}

/** For each Circle member: find-or-create the GHL contact, then add the tag if it is missing. */
export async function tagMembers(members: CircleMember[]): Promise<Summary> {
  const tag = env("GHL_TAG", "joined-community");
  const concurrency = envInt("GHL_CONCURRENCY", 4, 1, 10);
  const summary: Summary = { processed: 0, tagged: 0, alreadyTagged: 0, skipped: 0, failed: 0, errors: [] };

  await pool(members, concurrency, async (member) => {
    const email = member.email?.trim().toLowerCase();
    const key = String(member.id);
    if (!email) {
      summary.skipped++;
      return;
    }
    if (handled.has(key)) {
      summary.skipped++;
      return;
    }

    let step: "upsert" | "tag" = "upsert";
    try {
      const contact = await upsertContact({ email, ...splitName(member) });
      if (contact.tags.some((t) => t.toLowerCase() === tag.toLowerCase())) {
        summary.alreadyTagged++;
      } else {
        step = "tag";
        await addTags(contact.id, [tag]);
        summary.tagged++;
      }
      summary.processed++;
      handled.add(key);
    } catch (err) {
      summary.failed++;
      summary.errors.push({ member: `${key} ${maskEmail(email)}`, step, message: (err as Error).message });
    }
  });

  return summary;
}

/**
 * The scheduled job. Costs 1 Circle API call when Circle lists newest members first.
 * If it lists oldest first (CIRCLE_ORDER=oldest_first) it costs 2 to 3 calls, see the README.
 */
export async function runSync(): Promise<SyncResult> {
  const latest = envInt("LATEST_COUNT", 25, 1, 100);
  const order = env("CIRCLE_ORDER", "newest_first") as Order;
  const warnings: string[] = [];
  let circleCalls = 0;
  let members: CircleMember[] = [];

  if (order === "oldest_first") {
    // Find the total, then read the last page(s), where the newest members sit.
    const probe = await fetchMembersPage({ page: 1, perPage: latest });
    circleCalls++;
    const lastPageNumber = Math.max(1, probe.page_count);
    if (lastPageNumber === 1) {
      members = probe.records;
    } else {
      const last = await fetchMembersPage({ page: lastPageNumber, perPage: latest });
      circleCalls++;
      members = last.records;
      if (members.length < latest) {
        const before = await fetchMembersPage({ page: lastPageNumber - 1, perPage: latest });
        circleCalls++;
        members = [...before.records.slice(-(latest - members.length)), ...members];
      }
    }
  } else {
    const page = await fetchMembersPage({ page: 1, perPage: latest });
    circleCalls++;
    members = page.records;
    if (detectOrder(members) === "oldest_first") {
      warnings.push(
        "Circle returned the oldest members first, so the newest ones are being missed. Set CIRCLE_ORDER=oldest_first (see README).",
      );
    }
  }

  const summary = await tagMembers(members);
  return { ok: summary.failed === 0, circleCalls, fetched: members.length, warnings, ...summary };
}

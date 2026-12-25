import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { runSync, _resetHandledForTests } from "../lib/sync";
import { isAuthorized } from "../lib/auth";
import { detectOrder, maskEmail } from "../lib/circle";

type Call = { method: string; url: string; body?: any };
let calls: Call[] = [];
const realFetch = globalThis.fetch;

function json(data: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", ...headers } });
}

function member(id: number, email: string, createdAt: string, first = "Test", last = "User") {
  return { id, email, first_name: first, last_name: last, name: `${first} ${last}`, created_at: createdAt };
}

/** A fake Circle + GHL. `ghlContacts` maps email -> existing tags. */
function installFetch(opts: {
  circlePages: Record<string, any>;
  ghlContacts?: Record<string, string[]>;
  ghlFlaky?: { upsertFailsOnce?: boolean; tagFails?: boolean };
}) {
  const ghlContacts = opts.ghlContacts ?? {};
  let flakyUsed = false;
  globalThis.fetch = (async (input: any, init: any = {}) => {
    const url = String(input);
    const method = (init.method ?? "GET").toUpperCase();
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method, url, body });

    if (url.includes("/api/admin/v2/community_members")) {
      const u = new URL(url);
      assert.equal(init.headers.Authorization, "Bearer circle-token");
      const key = `${u.searchParams.get("page")}:${u.searchParams.get("per_page")}`;
      const page = opts.circlePages[key];
      if (!page) return json({ error: `no fake page for ${key}` }, 404);
      return json(page);
    }

    if (url.endsWith("/contacts/upsert")) {
      assert.equal(init.headers.Authorization, "Bearer ghl-token");
      assert.ok(init.headers.Version);
      assert.equal(body.locationId, undefined, "must not send locationId");
      assert.equal(body.tags, undefined, "must not send tags to upsert");
      if (opts.ghlFlaky?.upsertFailsOnce && !flakyUsed) {
        flakyUsed = true;
        return json({ message: "rate limited" }, 429, { "retry-after": "0" });
      }
      const isNew = !(body.email in ghlContacts);
      ghlContacts[body.email] ??= [];
      return json({ new: isNew, contact: { id: `c_${body.email}`, email: body.email, tags: ghlContacts[body.email] } });
    }

    const tagMatch = url.match(/\/contacts\/(.+)\/tags$/);
    if (tagMatch) {
      if (opts.ghlFlaky?.tagFails) return json({ message: "boom" }, 400);
      const email = decodeURIComponent(tagMatch[1]).replace(/^c_/, "");
      ghlContacts[email] = [...(ghlContacts[email] ?? []), ...body.tags];
      return json({ tags: ghlContacts[email], tagsAdded: body.tags });
    }

    return json({ error: "unexpected url " + url }, 500);
  }) as typeof fetch;
  return ghlContacts;
}

beforeEach(() => {
  calls = [];
  _resetHandledForTests();
  process.env.CIRCLE_ADMIN_TOKEN = "circle-token";
  process.env.GHL_TOKEN = "ghl-token";
  process.env.CRON_SECRET = "s3cret";
  process.env.GHL_RETRY_BASE_MS = "1";
  delete process.env.CIRCLE_ORDER;
  delete process.env.LATEST_COUNT;
  delete process.env.GHL_TAG;
  delete process.env.CIRCLE_EXTRA_QUERY;
  delete process.env.GHL_LOCATION_ID;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

const circleCalls = () => calls.filter((c) => c.url.includes("community_members"));

test("newest_first: exactly 1 Circle call, new contact gets upserted and tagged", async () => {
  const contacts = installFetch({
    circlePages: {
      "1:25": {
        page: 1, per_page: 25, has_next_page: true, count: 100, page_count: 4,
        records: [member(3, "Amy@Example.com", "2026-12-24T10:00:00Z", "Amy", "Lee"), member(2, "bo@example.com", "2026-12-23T10:00:00Z")],
      },
    },
  });
  const result = await runSync();
  assert.equal(result.circleCalls, 1);
  assert.equal(circleCalls().length, 1);
  assert.equal(result.tagged, 2);
  assert.equal(result.failed, 0);
  assert.equal(result.ok, true);
  assert.deepEqual(contacts["amy@example.com"], ["joined-community"]);
  assert.equal(result.warnings.length, 0);
});

test("contact that already has the tag: no tag call, counted as alreadyTagged", async () => {
  installFetch({
    circlePages: {
      "1:25": { page: 1, per_page: 25, has_next_page: false, count: 1, page_count: 1, records: [member(1, "old@example.com", "2026-12-01T00:00:00Z")] },
    },
    ghlContacts: { "old@example.com": ["Joined-Community", "other"] },
  });
  const result = await runSync();
  assert.equal(result.alreadyTagged, 1);
  assert.equal(result.tagged, 0);
  assert.equal(calls.filter((c) => c.url.endsWith("/tags")).length, 0);
});

test("existing GHL tags are kept: tag call only adds ours", async () => {
  const contacts = installFetch({
    circlePages: {
      "1:25": { page: 1, per_page: 25, has_next_page: false, count: 1, page_count: 1, records: [member(1, "keep@example.com", "2026-12-01T00:00:00Z")] },
    },
    ghlContacts: { "keep@example.com": ["lead", "ig-dm"] },
  });
  await runSync();
  assert.deepEqual(contacts["keep@example.com"], ["lead", "ig-dm", "joined-community"]);
  const tagCall = calls.find((c) => c.url.endsWith("/tags"))!;
  assert.deepEqual(tagCall.body, { tags: ["joined-community"] });
});

test("warm instance skips members it already handled", async () => {
  installFetch({
    circlePages: {
      "1:25": { page: 1, per_page: 25, has_next_page: false, count: 1, page_count: 1, records: [member(1, "a@example.com", "2026-12-01T00:00:00Z")] },
    },
  });
  await runSync();
  const ghlAfterFirst = calls.filter((c) => c.url.includes("contacts")).length;
  const second = await runSync();
  assert.equal(second.skipped, 1);
  assert.equal(calls.filter((c) => c.url.includes("contacts")).length, ghlAfterFirst);
});

test("GHL 429 is retried and then succeeds", async () => {
  installFetch({
    circlePages: {
      "1:25": { page: 1, per_page: 25, has_next_page: false, count: 1, page_count: 1, records: [member(1, "a@example.com", "2026-12-01T00:00:00Z")] },
    },
    ghlFlaky: { upsertFailsOnce: true },
  });
  const result = await runSync();
  assert.equal(result.failed, 0);
  assert.equal(result.tagged, 1);
  assert.equal(calls.filter((c) => c.url.endsWith("/contacts/upsert")).length, 2);
});

test("a failed tag call is reported, masked, and makes ok=false", async () => {
  installFetch({
    circlePages: {
      "1:25": { page: 1, per_page: 25, has_next_page: false, count: 1, page_count: 1, records: [member(1, "jane@example.com", "2026-12-01T00:00:00Z")] },
    },
    ghlFlaky: { tagFails: true },
  });
  const result = await runSync();
  assert.equal(result.ok, false);
  assert.equal(result.failed, 1);
  assert.equal(result.errors[0].step, "tag");
  assert.ok(!JSON.stringify(result.errors).includes("jane@example.com"), "email must be masked");
});

test("members without an email are skipped, not sent to GHL", async () => {
  installFetch({
    circlePages: {
      "1:25": { page: 1, per_page: 25, has_next_page: false, count: 1, page_count: 1, records: [{ id: 9, email: null, created_at: "2026-12-01T00:00:00Z" }] },
    },
  });
  const result = await runSync();
  assert.equal(result.skipped, 1);
  assert.equal(calls.filter((c) => c.url.includes("contacts")).length, 0);
});

test("newest_first setting but Circle returns oldest first: a warning is raised", async () => {
  installFetch({
    circlePages: {
      "1:25": {
        page: 1, per_page: 25, has_next_page: true, count: 99, page_count: 4,
        records: [member(1, "a@example.com", "2026-01-01T00:00:00Z"), member(2, "b@example.com", "2026-02-01T00:00:00Z")],
      },
    },
  });
  const result = await runSync();
  assert.equal(result.warnings.length, 1);
});

test("oldest_first: reads the last page, tops up from the page before when it is short", async () => {
  process.env.CIRCLE_ORDER = "oldest_first";
  process.env.LATEST_COUNT = "3";
  const rec = (n: number) => member(n, `m${n}@example.com`, `2026-12-${String(n).padStart(2, "0")}T00:00:00Z`);
  const contacts = installFetch({
    circlePages: {
      "1:3": { page: 1, per_page: 3, has_next_page: true, count: 7, page_count: 3, records: [rec(1), rec(2), rec(3)] },
      "3:3": { page: 3, per_page: 3, has_next_page: false, count: 7, page_count: 3, records: [rec(7)] },
      "2:3": { page: 2, per_page: 3, has_next_page: true, count: 7, page_count: 3, records: [rec(4), rec(5), rec(6)] },
    },
  });
  const result = await runSync();
  assert.equal(result.circleCalls, 3);
  assert.equal(result.fetched, 3);
  assert.deepEqual(Object.keys(contacts).sort(), ["m5@example.com", "m6@example.com", "m7@example.com"]);
});

test("GHL_LOCATION_ID set: locationId is sent on upsert only; unset: never sent", async () => {
  const page = {
    page: 1, per_page: 25, has_next_page: false, count: 1, page_count: 1,
    records: [member(1, "a@example.com", "2026-12-01T00:00:00Z")],
  };
  const upsertBodies: any[] = [];
  globalThis.fetch = (async (input: any, init: any = {}) => {
    const url = String(input);
    const method = (init.method ?? "GET").toUpperCase();
    if (url.includes("community_members")) return json(page);
    if (method === "POST" && url.includes("/contacts/upsert")) {
      upsertBodies.push(JSON.parse(init.body));
      return json({ new: true, contact: { id: "c1", tags: [] } });
    }
    return json({ tags: ["joined-community"] });
  }) as typeof fetch;

  process.env.GHL_LOCATION_ID = "loc_123";
  await runSync();
  assert.equal(upsertBodies[0].locationId, "loc_123");

  _resetHandledForTests();
  delete process.env.GHL_LOCATION_ID;
  await runSync();
  assert.equal(upsertBodies[1].locationId, undefined);
});

test("auth: bearer header, x-cron-secret and ?secret all work; wrong or missing fail", () => {
  const mk = (headers: Record<string, string> = {}, qs = "") => new Request(`https://x.test/api/sync${qs}`, { headers });
  assert.equal(isAuthorized(mk({ authorization: "Bearer s3cret" })), true);
  assert.equal(isAuthorized(mk({ "x-cron-secret": "s3cret" })), true);
  assert.equal(isAuthorized(mk({}, "?secret=s3cret")), true);
  assert.equal(isAuthorized(mk({ authorization: "Bearer nope" })), false);
  assert.equal(isAuthorized(mk()), false);
  delete process.env.CRON_SECRET;
  assert.equal(isAuthorized(mk({ authorization: "Bearer s3cret" })), false, "no secret configured means closed");
});

test("helpers: detectOrder and maskEmail", () => {
  assert.equal(detectOrder([{ id: 1, created_at: "2026-02-01T00:00:00Z" }, { id: 2, created_at: "2026-01-01T00:00:00Z" }]), "newest_first");
  assert.equal(detectOrder([{ id: 1, created_at: "2026-01-01T00:00:00Z" }, { id: 2, created_at: "2026-02-01T00:00:00Z" }]), "oldest_first");
  assert.equal(detectOrder([{ id: 1 }]), "unknown");
  assert.equal(maskEmail("jane@example.com"), "j***@example.com");
});

import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { POST as invite } from "../app/api/invite/route";
import { POST as revoke } from "../app/api/revoke/route";
import { GET as health } from "../app/api/health/route";
import { isInviteAuthorized } from "../lib/auth";
import { resolveGroup } from "../lib/accessGroups";

type Call = { method: string; url: string; body?: any };
type Reply = [number, any];
let calls: Call[] = [];
let logs: string[] = [];
const realFetch = globalThis.fetch;
const real = { log: console.log, error: console.error, warn: console.warn };

/** Queue of replies per route key. Route key: "<METHOD> <path after /api/admin/v2>". The last reply repeats. */
function installFetch(replies: Record<string, Reply[]>) {
  globalThis.fetch = (async (input: any, init: any = {}) => {
    const url = new URL(String(input));
    const key = `${(init.method ?? "GET").toUpperCase()} ${url.pathname.replace("/api/admin/v2", "")}`;
    calls.push({ method: (init.method ?? "GET").toUpperCase(), url: String(input), body: init.body ? JSON.parse(init.body) : undefined });
    const queue = replies[key];
    if (!queue) return new Response(JSON.stringify({ message: "unexpected " + key }), { status: 500 });
    const [status, body] = queue.length > 1 ? queue.shift()! : queue[0];
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
}

const ADD = "POST /access_groups/184536/community_members";
const CREATE = "POST /community_members";
const ok = (message = "ok"): Reply => [201, { message }];
const notMember = (): Reply => [422, { success: false, message: "Invalid member identifier" }];

function req(body: unknown, opts: { secret?: string | null; type?: string; url?: string } = {}) {
  const headers: Record<string, string> = { "content-type": opts.type ?? "application/json" };
  if (opts.secret !== null) headers.authorization = `Bearer ${opts.secret ?? "s3cret"}`;
  const raw = typeof body === "string" ? body : JSON.stringify(body);
  return new Request(opts.url ?? "https://x.test/api/invite", { method: "POST", headers, body: raw });
}

beforeEach(() => {
  calls = [];
  logs = [];
  const grab = (...a: unknown[]) => void logs.push(a.map(String).join(" "));
  console.log = console.error = console.warn = grab as any;
  process.env.CIRCLE_ADMIN_TOKEN = "circle-token";
  process.env.CRON_SECRET = "cron-secret";
  process.env.INVITE_SECRET = "s3cret";
  process.env.CIRCLE_RETRY_MS = "1";
  process.env.ACCESS_GROUPS = JSON.stringify({ "ai-fluent": { id: 184536, invite_url: "https://x.test/join?invitation_token=fake" } });
  delete process.env.DEFAULT_ACCESS_GROUP;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  Object.assign(console, real);
});

test("existing member: one call, body is exactly { email }, status added", async () => {
  installFetch({ [ADD]: [ok()] });
  const res = await invite(req({ email: "jane@example.com", group: "ai-fluent" }));
  const json = await res.json();
  assert.equal(res.status, 200);
  assert.equal(json.status, "added");
  assert.equal(json.circleCalls, 1);
  assert.equal(json.access_group_id, 184536);
  assert.match(json.fallback_invite_url, /invitation_token=/);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].body, { email: "jane@example.com" });
  assert.equal(calls[0].method, "POST");
});

test("new person: add 422, create, add again: status invited, 3 calls, name only when given", async () => {
  installFetch({ [ADD]: [notMember(), ok()], [CREATE]: [ok()] });
  const res = await invite(req({ email: "new@example.com" }));
  const json = await res.json();
  assert.equal(json.status, "invited");
  assert.equal(json.circleCalls, 3);
  assert.deepEqual(calls[1].body, { email: "new@example.com", skip_invitation: false });

  calls = [];
  installFetch({ [ADD]: [notMember(), ok()], [CREATE]: [ok()] });
  await invite(req({ email: "new@example.com", name: "New Person" }));
  assert.deepEqual(calls[1].body, { email: "new@example.com", skip_invitation: false, name: "New Person" });
});

test("new person: second add returns 422 once, then 201: retried, 4 calls", async () => {
  installFetch({ [ADD]: [notMember(), notMember(), ok()], [CREATE]: [ok()] });
  const json = await (await invite(req({ email: "new@example.com" }))).json();
  assert.equal(json.status, "invited");
  assert.equal(json.circleCalls, 4);
});

test("Circle answers 404 Missing record: user for an email with no account: treated as new person", async () => {
  installFetch({ [ADD]: [[404, { message: "Missing record: user" }], ok()], [CREATE]: [ok()] });
  const json = await (await invite(req({ email: "new@example.com" }))).json();
  assert.equal(json.status, "invited");
  assert.equal(json.circleCalls, 3);
});

test("already in the group: already_had_access and create is never called", async () => {
  installFetch({ [ADD]: [[422, { message: "Member is already in this access group" }]], [CREATE]: [ok()] });
  const res = await invite(req({ email: "jane@example.com" }));
  const json = await res.json();
  assert.equal(res.status, 200);
  assert.equal(json.status, "already_had_access");
  assert.equal(calls.filter((c) => c.url.endsWith("/community_members") && !c.url.includes("access_groups")).length, 0);
});

test("email is trimmed and lowercased; an invalid email gives 400 and no Circle call", async () => {
  installFetch({ [ADD]: [ok()] });
  await invite(req({ email: "  Jane@Example.COM " }));
  assert.deepEqual(calls[0].body, { email: "jane@example.com" });

  calls = [];
  const res = await invite(req({ email: "not-an-email" }));
  assert.equal(res.status, 400);
  assert.equal(calls.length, 0);
});

test("unknown group gives 400 and no Circle call; 'AI Fluent' resolves to ai-fluent", async () => {
  installFetch({ [ADD]: [ok()] });
  const res = await invite(req({ email: "a@example.com", group: "vip-secret" }));
  assert.equal(res.status, 400);
  assert.equal(calls.length, 0);
  assert.equal(resolveGroup("AI Fluent")?.key, "ai-fluent");
  assert.equal(resolveGroup("ai_fluent")?.id, 184536);
});

test("missing group uses DEFAULT_ACCESS_GROUP", async () => {
  process.env.ACCESS_GROUPS = JSON.stringify({ other: { id: 555, invite_url: "https://x.test/o" } });
  process.env.DEFAULT_ACCESS_GROUP = "other";
  installFetch({ "POST /access_groups/555/community_members": [ok()] });
  const json = await (await invite(req({ email: "a@example.com" }))).json();
  assert.equal(json.group, "other");
  assert.equal(json.access_group_id, 555);
});

test("auth: wrong secret is 401; CRON_SECRET rejected when INVITE_SECRET is set, accepted when not", async () => {
  installFetch({ [ADD]: [ok()] });
  assert.equal((await invite(req({ email: "a@example.com" }, { secret: "nope" }))).status, 401);
  assert.equal((await invite(req({ email: "a@example.com" }, { secret: null }))).status, 401);
  assert.equal((await invite(req({ email: "a@example.com" }, { secret: "cron-secret" }))).status, 401);
  assert.equal(calls.length, 0);

  delete process.env.INVITE_SECRET;
  assert.equal((await invite(req({ email: "a@example.com" }, { secret: "cron-secret" }))).status, 200);

  const mk = (headers: Record<string, string> = {}, qs = "") => new Request(`https://x.test/api/invite${qs}`, { headers });
  assert.equal(isInviteAuthorized(mk({ "x-cron-secret": "cron-secret" })), true);
  assert.equal(isInviteAuthorized(mk({}, "?secret=cron-secret")), true);
});

test("create fails with 500 twice: 502 with step create", async () => {
  installFetch({ [ADD]: [notMember()], [CREATE]: [[500, { message: "boom" }]] });
  const res = await invite(req({ email: "new@example.com" }));
  const json = await res.json();
  assert.equal(res.status, 502);
  assert.equal(json.step, "create");
  assert.match(json.fallback_invite_url, /^https:/);
});

test("add after create fails: 502 with step add_after_create", async () => {
  installFetch({ [ADD]: [notMember(), [404, { message: "gone" }]], [CREATE]: [ok()] });
  const res = await invite(req({ email: "new@example.com" }));
  const json = await res.json();
  assert.equal(res.status, 502);
  assert.equal(json.step, "add_after_create");
});

test("429 on the first add, then 201: retried once, status added", async () => {
  installFetch({ [ADD]: [[429, { message: "slow down" }], ok()] });
  const json = await (await invite(req({ email: "a@example.com" }))).json();
  assert.equal(json.status, "added");
  assert.equal(json.circleCalls, 2);
});

test("a 4xx other than 422 on the first add is a 502 with step add and is not retried", async () => {
  installFetch({ [ADD]: [[404, { message: "Access group not found" }]] });
  const res = await invite(req({ email: "a@example.com" }));
  assert.equal(res.status, 502);
  assert.equal((await res.json()).step, "add");
  assert.equal(calls.length, 1);
});

test("query string and form body both work; bad JSON is 400", async () => {
  installFetch({ [ADD]: [ok()] });
  const q = new Request("https://x.test/api/invite?email=q@example.com&group=ai-fluent", {
    method: "POST",
    headers: { authorization: "Bearer s3cret" },
  });
  assert.equal((await invite(q)).status, 200);
  assert.equal(calls[0].body.email, "q@example.com");

  const f = req("email=f%40example.com&group=ai-fluent", { type: "application/x-www-form-urlencoded" });
  assert.equal((await invite(f)).status, 200);
  assert.equal(calls[1].body.email, "f@example.com");

  assert.equal((await invite(req("{oops", { type: "application/json" }))).status, 400);
});

test("responses and console output never contain the full email", async () => {
  installFetch({ [ADD]: [notMember()], [CREATE]: [[500, { message: "failed for secret.person@example.com" }]] });
  const res = await invite(req({ email: "secret.person@example.com" }));
  const text = await res.text();
  assert.ok(!text.includes("secret.person@example.com"), text);
  assert.ok(text.includes("s***@example.com") || !text.includes("secret.person"));

  installFetch({ [ADD]: [ok()] });
  const okText = await (await invite(req({ email: "secret.person@example.com" }))).text();
  assert.ok(!okText.includes("secret.person@example.com"));
  assert.ok(logs.length > 0);
  assert.ok(!logs.join("\n").includes("secret.person@example.com"), logs.join("\n"));
});

test("invalid ACCESS_GROUPS JSON falls back to the built-in default with a warning", () => {
  process.env.ACCESS_GROUPS = "{not json";
  assert.equal(resolveGroup("ai-fluent")?.id, 184536);
  assert.ok(logs.some((l) => l.includes("ACCESS_GROUPS")));
});

test("revoke: removed, and not_in_group", async () => {
  installFetch({ "DELETE /access_groups/184536/community_members": [[200, { message: "ok" }]] });
  const json = await (await revoke(req({ email: "a@example.com" }, { url: "https://x.test/api/revoke" }))).json();
  assert.equal(json.status, "removed");
  assert.match(calls[0].url, /email=a%40example\.com/);

  installFetch({ "DELETE /access_groups/184536/community_members": [[422, { message: "Member not found in access group" }]] });
  const json2 = await (await revoke(req({ email: "a@example.com" }, { url: "https://x.test/api/revoke" }))).json();
  assert.equal(json2.status, "not_in_group");
});

test("health: plain call makes no Circle call; ?check=access reads each group", async () => {
  installFetch({ "GET /access_groups/184536": [[200, { name: "ai fluent paid", status: "active", space_ids: [1], space_group_ids: [2] }]] });
  const plain = await health(new Request("https://x.test/api/health", { headers: { authorization: "Bearer cron-secret" } }));
  assert.equal(calls.length, 0);
  assert.equal((await plain.json()).accessGroups, undefined);

  const res = await health(new Request("https://x.test/api/health?check=access", { headers: { authorization: "Bearer cron-secret" } }));
  const json = await res.json();
  assert.equal(calls.length, 1);
  assert.equal(json.accessGroups[0].name, "ai fluent paid");
  assert.equal(json.accessGroups[0].status, "active");
});

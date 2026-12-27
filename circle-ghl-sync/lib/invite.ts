import { resolveGroup, type AccessGroup } from "./accessGroups";
import { maskEmail } from "./circle";
import { CircleHttpError, circleRequest, retryDelayMs, sleep } from "./circleHttp";

export type InviteStep = "add" | "create" | "add_after_create";

export class InviteError extends Error {
  constructor(
    message: string,
    public status: number,
    public step?: InviteStep,
    public group?: AccessGroup,
  ) {
    super(message);
    this.name = "InviteError";
  }
}

export type GrantResult = {
  status: "added" | "invited" | "already_had_access";
  email: string;
  group: string;
  access_group_id: number;
  circleCalls: number;
  fallback_invite_url: string;
};

export type RevokeResult = {
  status: "removed" | "not_in_group";
  email: string;
  group: string;
  access_group_id: number;
  circleCalls: number;
  fallback_invite_url: string;
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Validates group key and email. Throws InviteError(400). */
export function validate(input: { email?: unknown; group?: unknown }): { email: string; group: AccessGroup } {
  const group = resolveGroup(typeof input.group === "string" ? input.group : undefined);
  if (!group) throw new InviteError("Unknown group", 400);
  const email = typeof input.email === "string" ? input.email.trim().toLowerCase() : "";
  if (!EMAIL_RE.test(email)) throw new InviteError("A valid email is required", 400, undefined, group);
  return { email, group };
}

/** Circle error text must never carry a full email into responses or logs. */
function clean(message: string, email: string): string {
  return message.split(email).join(maskEmail(email));
}

const alreadyInGroup = (e: unknown) =>
  e instanceof CircleHttpError && (e.status === 422 || e.status === 409) && /already/i.test(e.message);

// Circle answers 422 "Invalid member identifier" in its docs, but a real email with no account at all
// gets 404 "Missing record: user". Both mean "not a community member yet". A missing group says something else.
const notAMember = (e: unknown) =>
  e instanceof CircleHttpError && (e.status === 422 || (e.status === 404 && /missing record:\s*(user|community_member|member)/i.test(e.message)));

function fail(e: unknown, step: InviteStep, email: string, group: AccessGroup, extra = ""): never {
  if (e instanceof CircleHttpError) {
    throw new InviteError(clean(e.message, email) + extra, 502, step, group);
  }
  throw e;
}

/**
 * Puts an email into an access group. Works for existing members and for people with no account yet.
 * Circle calls: 1 (existing member), 3 (new person), 4 (new person, Circle slow to show the new member).
 */
export async function grantAccess(input: { email?: unknown; group?: unknown; name?: unknown }): Promise<GrantResult> {
  const { email, group } = validate(input);
  const name = typeof input.name === "string" ? input.name.trim() : "";
  const counter = { calls: 0 };
  const addPath = `/access_groups/${group.id}/community_members`;
  const done = (status: GrantResult["status"]): GrantResult => ({
    status,
    email: maskEmail(email),
    group: group.key,
    access_group_id: group.id,
    circleCalls: counter.calls,
    fallback_invite_url: group.invite_url,
  });

  // 1. Existing member?
  try {
    await circleRequest("POST", addPath, { body: { email }, counter });
    return done("added");
  } catch (e) {
    if (alreadyInGroup(e)) return done("already_had_access");
    if (!notAMember(e)) fail(e, "add", email, group);
  }

  // 2. Not a member yet: create the account and send Circle's invitation email.
  try {
    await circleRequest("POST", "/community_members", {
      body: { email, skip_invitation: false, ...(name ? { name } : {}) },
      counter,
    });
  } catch (e) {
    fail(e, "create", email, group);
  }

  // 3. Add to the group. A just-created member can take a moment to appear, so retry once on 422.
  const addAgain = () => circleRequest("POST", addPath, { body: { email }, counter });
  try {
    try {
      await addAgain();
    } catch (e) {
      if (!notAMember(e) || alreadyInGroup(e)) throw e;
      await sleep(retryDelayMs());
      await addAgain();
    }
  } catch (e) {
    if (!alreadyInGroup(e)) fail(e, "add_after_create", email, group, " (the member was created but not added to the group)");
  }
  return done("invited");
}

/** Removes an email from an access group (refunds). The person stays in the community. */
export async function revokeAccess(input: { email?: unknown; group?: unknown }): Promise<RevokeResult> {
  const { email, group } = validate(input);
  const counter = { calls: 0 };
  const done = (status: RevokeResult["status"]): RevokeResult => ({
    status,
    email: maskEmail(email),
    group: group.key,
    access_group_id: group.id,
    circleCalls: counter.calls,
    fallback_invite_url: group.invite_url,
  });
  try {
    await circleRequest("DELETE", `/access_groups/${group.id}/community_members?email=${encodeURIComponent(email)}`, { counter });
    return done("removed");
  } catch (e) {
    // Unverified against real Circle: assumed to answer 404 or 422 when the person is not in the group.
    if (e instanceof CircleHttpError && (e.status === 404 || e.status === 422) && /member|not in|not found/i.test(e.message)) {
      return done("not_in_group");
    }
    fail(e, "add", email, group);
  }
}

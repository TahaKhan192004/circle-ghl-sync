import { revokeAccess } from "../../../lib/invite";
import { handle } from "../../../lib/inviteRoute";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** POST /api/revoke  { "email": "...", "group": "ai-fluent" }. Removes paid access (refunds). The person stays in the community. */
export async function POST(req: Request) {
  return handle(req, "revoke", (input) => revokeAccess(input));
}

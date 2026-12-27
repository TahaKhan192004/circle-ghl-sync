import { grantAccess } from "../../../lib/invite";
import { handle } from "../../../lib/inviteRoute";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * POST /api/invite  { "email": "...", "group": "ai-fluent", "name": "optional" }
 * Adds the email to a Circle access group. Creates and invites the person first if they have no account.
 * Called by a GHL workflow "Custom Webhook" after an AI Fluent purchase.
 */
export async function POST(req: Request) {
  return handle(req, "invite", (input) => grantAccess(input));
}

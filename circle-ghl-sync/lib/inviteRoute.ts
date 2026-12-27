import { isInviteAuthorized, unauthorized } from "./auth";
import { InviteError } from "./invite";
import { maskEmail } from "./circle";

/** Reads email, group and name from JSON body, form body or query string. JSON wins, then form, then query. */
export async function readInput(req: Request): Promise<Record<string, string | undefined>> {
  const query = Object.fromEntries(new URL(req.url).searchParams);
  const text = await req.text();
  const type = req.headers.get("content-type") ?? "";
  let json: Record<string, unknown> = {};
  let form: Record<string, string> = {};

  if (text.trim()) {
    if (/json/i.test(type) || text.trim().startsWith("{")) {
      try {
        const parsed = JSON.parse(text);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) json = parsed;
        else throw new Error("not an object");
      } catch {
        throw new InviteError("Request body is not valid JSON", 400);
      }
    } else {
      form = Object.fromEntries(new URLSearchParams(text));
    }
  }

  const pick = (k: string) => {
    for (const src of [json, form, query] as Record<string, unknown>[]) {
      if (typeof src[k] === "string" && (src[k] as string).trim() !== "") return src[k] as string;
    }
    return undefined;
  };
  return { email: pick("email"), group: pick("group"), name: pick("name") };
}

/** Shared by /api/invite and /api/revoke: auth, input, error mapping, masked logging. */
export async function handle(req: Request, tag: string, run: (input: Record<string, string | undefined>) => Promise<object>) {
  if (!isInviteAuthorized(req)) return unauthorized();
  let input: Record<string, string | undefined> = {};
  try {
    input = await readInput(req);
    const result = await run(input);
    console.log(`[${tag}]`, JSON.stringify(result));
    return Response.json({ ok: true, ...result });
  } catch (err) {
    const masked = input.email ? maskEmail(input.email.trim().toLowerCase()) : undefined;
    if (err instanceof InviteError) {
      console.error(`[${tag}] failed:`, JSON.stringify({ email: masked, status: err.status, step: err.step, error: err.message }));
      return Response.json(
        {
          ok: false,
          error: err.message,
          ...(err.step ? { step: err.step } : {}),
          ...(err.group ? { fallback_invite_url: err.group.invite_url } : {}),
        },
        { status: err.status },
      );
    }
    const message = (err as Error).message;
    console.error(`[${tag}] failed:`, message);
    return Response.json({ ok: false, error: message }, { status: 500 });
  }
}

export type AccessGroup = { key: string; id: number; invite_url: string };

const BUILT_IN: Record<string, { id: number; invite_url: string }> = {
  "ai-fluent": {
    id: 184536,
    // The invite link holds a secret token, so it is not in the code. Set it in ACCESS_GROUPS.
    invite_url: "",
  },
};

/** "AI Fluent", "ai_fluent" and "ai-fluent" are the same key. */
export function normalizeKey(key: string): string {
  return key.trim().toLowerCase().replace(/[\s_]+/g, "-");
}

/** Reads ACCESS_GROUPS (JSON: key -> { id, invite_url }). Empty or invalid falls back to the built-in default. */
export function loadAccessGroups(): Record<string, AccessGroup> {
  const raw = process.env.ACCESS_GROUPS?.trim();
  let source: Record<string, { id: number; invite_url: string }> = BUILT_IN;

  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      const entries = Object.entries(parsed as Record<string, any>);
      const valid = entries.every(([, v]) => v && Number.isInteger(Number(v.id)) && Number(v.id) > 0);
      if (!parsed || typeof parsed !== "object" || entries.length === 0 || !valid) throw new Error("bad shape");
      source = parsed;
    } catch {
      console.warn("[invite] ACCESS_GROUPS is not valid JSON of { key: { id, invite_url } }, using the built-in default");
    }
  } else {
    console.warn("[invite] ACCESS_GROUPS is empty, using the built-in default");
  }

  const out: Record<string, AccessGroup> = {};
  for (const [key, v] of Object.entries(source)) {
    const k = normalizeKey(key);
    out[k] = { key: k, id: Number(v.id), invite_url: String(v.invite_url ?? "") };
  }
  return out;
}

/** Looks a group up by key. No key means DEFAULT_ACCESS_GROUP. Returns null for an unknown key. */
export function resolveGroup(key?: string | null): AccessGroup | null {
  const wanted = normalizeKey(key?.trim() || process.env.DEFAULT_ACCESS_GROUP?.trim() || "ai-fluent");
  return loadAccessGroups()[wanted] ?? null;
}

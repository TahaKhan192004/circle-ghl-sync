/** Read an env var at call time (not import time) so tests and Vercel previews behave. */
export function env(name: string, fallback?: string): string {
  const value = process.env[name];
  if (value && value.trim()) return value.trim();
  if (fallback !== undefined) return fallback;
  throw new Error(`Missing environment variable ${name}`);
}

export function envInt(name: string, fallback: number, min = 1, max = 1000): number {
  const raw = process.env[name];
  if (!raw || !raw.trim()) return fallback;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

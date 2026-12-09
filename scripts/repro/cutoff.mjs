/** ISO-8601 instant with an explicit zone -> epoch seconds. Replaces GNU `date -u -d` for new runners. */
export function toEpochSeconds(iso) {
  if (!/(Z|[+-]\d\d:\d\d)$/.test(iso)) throw new Error(`cutoff ${iso} has no explicit zone`);
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) throw new Error(`cutoff ${iso} is not a valid instant`);
  return Math.floor(ms / 1000);
}

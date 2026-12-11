function assertNode22(version = process.version) {
  const match = /^v(\d+)\./.exec(version);
  if (!match || Number(match[1]) !== 22) throw new Error(`perfectman reproduction requires Node 22.x (see .nvmrc); current runtime is ${version}`);
}
assertNode22();
/** ISO-8601 instant with an explicit zone -> epoch seconds. Replaces GNU `date -u -d` for new runners. */
export function toEpochSeconds(iso) {
  if (!/(Z|[+-]\d\d:\d\d)$/.test(iso)) throw new Error(`cutoff ${iso} has no explicit zone`);
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) throw new Error(`cutoff ${iso} is not a valid instant`);
  return Math.floor(ms / 1000);
}

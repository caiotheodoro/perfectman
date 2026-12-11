function assertNode22(version = process.version) {
  const match = /^v(\d+)\./.exec(version);
  if (!match || Number(match[1]) !== 22) throw new Error(`perfectman reproduction requires Node 22.x (see .nvmrc); current runtime is ${version}`);
}
assertNode22();

const ISO_INSTANT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|([+-])(\d{2}):(\d{2}))$/;

/**
 * Strict ISO-8601 calendar date-time instant with an explicit zone -> epoch
 * seconds. This deliberately does not delegate recognition to Date.parse:
 * host parsers normalize impossible calendar dates and accept implementation-
 * defined forms. Fractional digits of any precision are accepted; because they
 * are positive fractions of a second, they never change floored epoch seconds.
 */
export function toEpochSeconds(iso) {
  if (typeof iso !== "string" || !ISO_INSTANT.test(iso)) {
    if (typeof iso === "string" && !/(Z|[+-]\d\d:\d\d)$/.test(iso)) throw new Error(`cutoff ${iso} has no explicit zone`);
    throw new Error(`cutoff ${iso} is not a valid instant`);
  }
  const m = ISO_INSTANT.exec(iso);
  const [, ys, mos, ds, hs, mis, ss, , zone, sign, zhS, zmS] = m;
  const [year, month, day, hour, minute, second] = [ys, mos, ds, hs, mis, ss].map(Number);
  const zoneHour = Number(zhS ?? 0);
  const zoneMinute = Number(zmS ?? 0);
  if (hour > 23 || minute > 59 || second > 59 || zoneHour > 23 || zoneMinute > 59) throw new Error(`cutoff ${iso} is not a valid instant`);

  const utc = new Date(0);
  utc.setUTCFullYear(year, month - 1, day);
  utc.setUTCHours(hour, minute, second, 0);
  if (
    utc.getUTCFullYear() !== year || utc.getUTCMonth() !== month - 1 || utc.getUTCDate() !== day
  ) throw new Error(`cutoff ${iso} is not a valid instant`);

  const offsetMinutes = zone === "Z" ? 0 : (zoneHour * 60 + zoneMinute) * (sign === "-" ? -1 : 1);
  return Math.floor((utc.getTime() - offsetMinutes * 60_000) / 1000);
}

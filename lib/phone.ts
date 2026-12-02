/**
 * Phone link targets. Numbers written the local way (022-212-1129, 020 7946 0000,
 * (212) 555-0100) get the trip country's code, so tapping them also works from a foreign SIM.
 * Numbers already starting with + or 00 are left as they are.
 */

/** Country calling code for a trip, from its time zone (default Japan, as before). */
export function countryCodeForTimezone(tz?: string): string {
  if (!tz) return "81";
  if (tz === "Asia/Tokyo") return "81";
  if (tz === "Europe/London" || tz === "Europe/Belfast") return "44";
  if (tz === "Asia/Hong_Kong") return "852";
  if (tz === "Asia/Macau") return "853";
  if (tz === "Asia/Taipei") return "886";
  if (tz === "Asia/Seoul") return "82";
  if (tz === "Asia/Shanghai") return "86";
  if (tz === "Asia/Singapore") return "65";
  if (tz === "Asia/Bangkok") return "66";
  if (tz === "Europe/Paris") return "33";
  if (tz === "Europe/Berlin") return "49";
  if (tz === "Europe/Dublin") return "353";
  if (tz.startsWith("Australia/")) return "61";
  if (tz === "Pacific/Auckland") return "64";
  if (/^America\/(New_York|Chicago|Denver|Phoenix|Los_Angeles|Anchorage|Detroit|Toronto|Vancouver|Edmonton|Winnipeg|Halifax)/.test(tz) || tz === "Pacific/Honolulu")
    return "1";
  return "81";
}

/** Countries whose local numbers have no leading 0 to drop. */
const NO_TRUNK_ZERO = new Set(["1", "852", "853", "65"]);

export function telE164(p: string, countryCode = "81"): string {
  const digits = p.replace(/[^\d+]/g, "");
  if (digits.startsWith("+")) return digits;
  if (digits.startsWith("00")) return `+${digits.slice(2)}`;
  if (countryCode === "1") {
    // North America: 10 digits, sometimes written with a leading 1
    const d = digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
    return d.length === 10 ? `+1${d}` : digits;
  }
  if (NO_TRUNK_ZERO.has(countryCode)) return `+${countryCode}${digits}`;
  if (digits.startsWith("0")) return `+${countryCode}${digits.slice(1)}`;
  return digits;
}

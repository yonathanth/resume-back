import type { WorkplaceType } from "./types";

// Turns employers' free-text locations ("San Francisco, CA", "Remote (US)",
// "Berlin, Germany", "EMEA") into ISO country codes, plus two pseudo-codes:
// "EU" = anywhere in Europe, "WW" = anywhere in the world.

// GoMoxie's market: the US, Canada, the UK and Europe (EU + EEA + Switzerland).
const EU_MEMBERS = ["AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU", "IE", "IT", "LV", "LT", "LU", "MT", "NL", "PL", "PT", "RO", "SK", "SI", "ES", "SE"];
export const MARKET_COUNTRIES = new Set(["US", "CA", "GB", "IS", "NO", "LI", "CH", ...EU_MEMBERS, "EU", "WW"]);

const US_STATES = new Set("AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY".split(" "));
const CA_PROVINCES = new Set("AB BC MB NB NL NS NT NU ON PE QC SK YT".split(" "));

// Names that aren't Intl's English country names, or are spelled other ways.
const ALIASES: Record<string, string> = {
  "united states of america": "US", "united states": "US", usa: "US", "u.s.": "US", "u.s.a.": "US", america: "US",
  "united kingdom": "GB", "great britain": "GB", britain: "GB", england: "GB", scotland: "GB", wales: "GB", "northern ireland": "GB",
  deutschland: "DE", holland: "NL", "the netherlands": "NL", czechia: "CZ", "czech republic": "CZ", espana: "ES", "españa": "ES",
  suisse: "CH", schweiz: "CH", österreich: "AT", polska: "PL", italia: "IT", "south korea": "KR", korea: "KR", "uae": "AE",
  "türkiye": "TR", turkey: "TR", "hong kong": "HK", "russia": "RU", "vietnam": "VN",
  // Places people name instead of the country.
  "san francisco": "US", "new york": "US", nyc: "US", "bay area": "US", seattle: "US", austin: "US", boston: "US", chicago: "US",
  "los angeles": "US", denver: "US", atlanta: "US", miami: "US", "washington dc": "US", "washington, d.c.": "US", "silicon valley": "US",
  california: "US", texas: "US", florida: "US", massachusetts: "US", illinois: "US", colorado: "US", "new jersey": "US", virginia: "US",
  "north carolina": "US", pennsylvania: "US", ohio: "US", michigan: "US", arizona: "US", oregon: "US", utah: "US",
  london: "GB", manchester: "GB", edinburgh: "GB", cambridge: "GB", oxford: "GB", bristol: "GB", glasgow: "GB", belfast: "GB",
  berlin: "DE", munich: "DE", münchen: "DE", hamburg: "DE", frankfurt: "DE", cologne: "DE", köln: "DE", stuttgart: "DE", düsseldorf: "DE",
  paris: "FR", lyon: "FR", amsterdam: "NL", rotterdam: "NL", utrecht: "NL", "the hague": "NL", eindhoven: "NL", dublin: "IE", cork: "IE",
  madrid: "ES", barcelona: "ES", valencia: "ES", lisbon: "PT", lisboa: "PT", porto: "PT", milan: "IT", milano: "IT", rome: "IT",
  stockholm: "SE", gothenburg: "SE", copenhagen: "DK", oslo: "NO", helsinki: "FI", warsaw: "PL", krakow: "PL", kraków: "PL", wroclaw: "PL",
  prague: "CZ", vienna: "AT", wien: "AT", zurich: "CH", zürich: "CH", geneva: "CH", basel: "CH", brussels: "BE", antwerp: "BE",
  tallinn: "EE", vilnius: "LT", riga: "LV", bucharest: "RO", budapest: "HU", athens: "GR", sofia: "BG", zagreb: "HR", ljubljana: "SI",
  toronto: "CA", vancouver: "CA", montreal: "CA", montréal: "CA", ottawa: "CA", calgary: "CA", waterloo: "CA",
  "washington d.c.": "US", "ivory coast": "CI", "cote d'ivoire": "CI",
  tokyo: "JP", osaka: "JP", singapore: "SG", shanghai: "CN", beijing: "CN", shenzhen: "CN", taipei: "TW", manila: "PH", jakarta: "ID",
  "kuala lumpur": "MY", bangkok: "TH", "ho chi minh": "VN", chennai: "IN", noida: "IN", karachi: "PK", lagos: "NG", nairobi: "KE",
  cairo: "EG", riyadh: "SA", "buenos aires": "AR", "bogota": "CO", "bogotá": "CO", santiago: "CL", lima: "PE", istanbul: "TR", bangalore: "IN", bengaluru: "IN", hyderabad: "IN", mumbai: "IN", pune: "IN", "new delhi": "IN", gurgaon: "IN",
  sydney: "AU", melbourne: "AU", "tel aviv": "IL", "são paulo": "BR", "sao paulo": "BR", "mexico city": "MX", dubai: "AE", seoul: "KR",
};

const REGIONS: [RegExp, string][] = [
  // "Anywhere in Spain" / "Anywhere in the US" is that place, not the world.
  [/\b(worldwide|anywhere(?!\s+in\b)|global(ly)?|international)\b/i, "WW"],
  [/\b(europe|european union|emea|eea)\b/i, "EU"],
  [/\bnorth america\b|\bamericas\b|\bn?amer\b/i, "US"],
  // Asia-Pacific / Latin America: outside our market, so these jobs are dropped.
  [/\bapac\b|\basia[- ]pacific\b/i, "AP"],
  [/\blatam\b|\blatin america\b/i, "LA"],
];

// Region codes Intl names that aren't countries (or are obsolete).
const NOT_COUNTRIES = new Set(["EU", "EZ", "UN", "QO", "XA", "XB", "ZZ", "AC", "CP", "DG", "EA", "IC", "TA", "CQ", "FX", "DD", "UK", "SU", "YU", "CS", "TP", "ZR", "BU", "NT", "AN"]);

function buildNameTable(): Map<string, string> {
  const names = new Map<string, string>();
  const display = new Intl.DisplayNames(["en"], { type: "region" });
  for (let a = 65; a <= 90; a++) {
    for (let b = 65; b <= 90; b++) {
      const code = String.fromCharCode(a, b);
      let name: string | undefined;
      try {
        name = display.of(code);
      } catch {
        continue;
      }
      // Unknown codes come back as themselves. The first code to claim a
      // name keeps it, so "France" stays FR, not FX (Metropolitan France).
      if (name && name !== code && !NOT_COUNTRIES.has(code) && !names.has(name.toLowerCase())) names.set(name.toLowerCase(), code);
    }
  }
  for (const [name, code] of Object.entries(ALIASES)) names.set(name, code);
  // Too short or too ambiguous to find inside free text.
  for (const skip of ["georgia", "jersey", "guernsey", "chad", "niger", "jordan", "world", "europe", "european union", "eurozone", "united nations"]) names.delete(skip);
  return names;
}

const NAMES = buildNameTable();
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// Longest first, so "united states" wins over "states" style overlaps.
const NAME_PATTERN = new RegExp(
  `(?<![\\p{L}])(${[...NAMES.keys()].sort((x, y) => y.length - x.length).map(escape).join("|")})(?![\\p{L}])`,
  "giu",
);

/** Country codes for one free-text location. */
export function countriesIn(location: string): string[] {
  const found = new Set<string>();
  for (const [pattern, code] of REGIONS) if (pattern.test(location)) found.add(code);
  for (const match of location.matchAll(NAME_PATTERN)) {
    const code = NAMES.get(match[1].toLowerCase());
    if (code) found.add(code);
  }
  // Abbreviations only count as whole uppercase words.
  if (/\b(US|USA|U\.S\.)\b/.test(location)) found.add("US");
  if (/\bUK\b/.test(location)) found.add("GB");
  if (/\bEU\b/.test(location)) found.add("EU");
  // "Austin, TX", "Remote - DC", "FL - Jacksonville", "Toronto, ON": a US
  // state or Canadian province code, when nothing else named a country.
  if (found.size === 0 || (found.size === 1 && found.has("WW"))) {
    for (const m of location.matchAll(/\b([A-Z]{2})\b/g)) {
      if (US_STATES.has(m[1])) found.add("US");
      else if (CA_PROVINCES.has(m[1])) found.add("CA");
    }
  }
  return [...found];
}

/** Country codes for all of a job's locations, plus any codes the board gave directly. */
export function countriesForJob(locations: (string | null | undefined)[], knownCodes: (string | null | undefined)[] = []): string[] {
  const all = new Set<string>();
  for (const code of knownCodes) {
    if (!code) continue;
    const c = code.trim();
    if (/^[A-Za-z]{2}$/.test(c)) all.add(c.toUpperCase());
    else countriesIn(c).forEach((x) => all.add(x));
  }
  for (const loc of locations) if (loc) countriesIn(loc).forEach((x) => all.add(x));
  return [...all].map((c) => (c === "UK" ? "GB" : c)).sort();
}

/**
 * Whether a job belongs in our market. Jobs we can't place anywhere are kept
 * (better shown than lost to a location we couldn't read); jobs placed only
 * outside the market are dropped.
 */
export function isInMarket(countryCodes: string[]): boolean {
  return countryCodes.length === 0 || countryCodes.some((c) => MARKET_COUNTRIES.has(c));
}

/** remote / hybrid / onsite from free text, when the board doesn't say. */
export function workplaceFromText(...texts: (string | null | undefined)[]): WorkplaceType {
  const text = texts.filter(Boolean).join(" ").toLowerCase();
  if (/\bhybrid\b/.test(text)) return "hybrid";
  if (/\bremote\b|\bwork from home\b|\bwfh\b|\banywhere\b/.test(text)) return "remote";
  if (/\bon-?site\b|\bin[- ]office\b/.test(text)) return "onsite";
  return "unknown";
}

export function normalizeWorkplace(value: string | null | undefined): WorkplaceType | null {
  const v = (value ?? "").toLowerCase().replace(/[^a-z]/g, "");
  if (v === "remote" || v === "fullyremote") return "remote";
  if (v === "hybrid") return "hybrid";
  if (v === "onsite" || v === "inoffice" || v === "office") return "onsite";
  return null;
}

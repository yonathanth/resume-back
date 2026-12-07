// Cities people can narrow their matches to (JobPreferences.metros). A job is
// in a metro when its country codes include the metro's country and its
// location text names the city or one of its suburbs. The country check keeps
// "Paris, TX" out of Paris and "London, Ontario" out of London.
//
// Names that are common elsewhere in the same country carry their state
// ("Portland, OR", "Columbus, OH"). Matching is a case-insensitive substring.

export interface Metro {
  key: string;
  name: string;
  /** ISO 3166 alpha-2. */
  country: string;
  places: string[];
}

export const METROS: Metro[] = [
  // United States
  { key: "us-nyc", name: "New York City area", country: "US", places: ["New York", "NYC", "Brooklyn", "Manhattan", "Queens, NY", "Bronx", "Jersey City", "Hoboken", "Newark, NJ", "Stamford, CT", "White Plains"] },
  { key: "us-sf", name: "San Francisco Bay Area", country: "US", places: ["San Francisco", "Bay Area", "Oakland", "San Jose", "Palo Alto", "Mountain View", "Menlo Park", "Sunnyvale", "Redwood City", "Santa Clara", "Cupertino", "San Mateo", "Berkeley, CA", "Fremont, CA", "Emeryville", "Foster City", "Burlingame", "San Carlos, CA", "Milpitas"] },
  { key: "us-la", name: "Los Angeles area", country: "US", places: ["Los Angeles", "Santa Monica", "Culver City", "Pasadena, CA", "Burbank", "Irvine", "Long Beach", "El Segundo", "Hawthorne, CA", "Torrance", "Glendale, CA", "Playa Vista", "Venice, CA", "Costa Mesa", "Anaheim", "Newport Beach"] },
  { key: "us-seattle", name: "Seattle area", country: "US", places: ["Seattle", "Bellevue, WA", "Redmond", "Kirkland", "Tacoma", "Everett, WA", "Bothell"] },
  { key: "us-boston", name: "Boston area", country: "US", places: ["Boston", "Cambridge, MA", "Cambridge, Massachusetts", "Somerville, MA", "Waltham", "Burlington, MA", "Quincy, MA", "Lexington, MA", "Woburn", "Needham"] },
  { key: "us-dc", name: "Washington, DC area", country: "US", places: ["Washington, DC", "Washington, D.C", "Washington DC", "Washington D.C", "District of Columbia", "Arlington, VA", "Arlington, Virginia", "Alexandria, VA", "Bethesda", "Reston", "McLean", "Tysons", "Herndon", "Rockville", "Silver Spring", "Chantilly", "Fairfax"] },
  { key: "us-chicago", name: "Chicago area", country: "US", places: ["Chicago", "Evanston", "Naperville", "Schaumburg", "Oak Brook", "Deerfield, IL"] },
  { key: "us-austin", name: "Austin area", country: "US", places: ["Austin", "Round Rock"] },
  { key: "us-dallas", name: "Dallas–Fort Worth", country: "US", places: ["Dallas", "Fort Worth", "Ft. Worth", "Plano", "Irving, TX", "Frisco, TX", "Arlington, TX", "Richardson, TX", "Addison, TX", "Denton, TX"] },
  { key: "us-houston", name: "Houston area", country: "US", places: ["Houston", "The Woodlands", "Sugar Land", "Katy, TX", "Pasadena, TX", "Pearland"] },
  { key: "us-san-antonio", name: "San Antonio", country: "US", places: ["San Antonio"] },
  { key: "us-denver", name: "Denver area", country: "US", places: ["Denver", "Boulder", "Aurora, CO", "Englewood, CO", "Lakewood, CO", "Broomfield", "Golden, CO", "Littleton, CO"] },
  { key: "us-atlanta", name: "Atlanta area", country: "US", places: ["Atlanta", "Alpharetta", "Marietta, GA", "Sandy Springs", "Duluth, GA"] },
  { key: "us-miami", name: "Miami area", country: "US", places: ["Miami", "Fort Lauderdale", "Ft. Lauderdale", "Boca Raton", "West Palm Beach", "Coral Gables", "Doral", "Hialeah"] },
  { key: "us-orlando", name: "Orlando", country: "US", places: ["Orlando"] },
  { key: "us-tampa", name: "Tampa Bay area", country: "US", places: ["Tampa", "St. Petersburg, FL", "Clearwater"] },
  { key: "us-phoenix", name: "Phoenix area", country: "US", places: ["Phoenix", "Scottsdale", "Tempe", "Mesa, AZ", "Chandler", "Glendale, AZ", "Gilbert, AZ"] },
  { key: "us-las-vegas", name: "Las Vegas", country: "US", places: ["Las Vegas", "Henderson, NV"] },
  { key: "us-philadelphia", name: "Philadelphia area", country: "US", places: ["Philadelphia", "King of Prussia", "Camden, NJ", "Wilmington, DE"] },
  { key: "us-pittsburgh", name: "Pittsburgh", country: "US", places: ["Pittsburgh"] },
  { key: "us-baltimore", name: "Baltimore", country: "US", places: ["Baltimore", "Columbia, MD"] },
  { key: "us-san-diego", name: "San Diego", country: "US", places: ["San Diego", "Carlsbad, CA", "La Jolla"] },
  { key: "us-sacramento", name: "Sacramento", country: "US", places: ["Sacramento", "Roseville, CA"] },
  { key: "us-portland", name: "Portland, OR area", country: "US", places: ["Portland, OR", "Portland, Oregon", "Beaverton", "Hillsboro, OR"] },
  { key: "us-salt-lake", name: "Salt Lake City area", country: "US", places: ["Salt Lake", "Lehi", "Provo", "Draper, UT", "Sandy, UT", "South Jordan"] },
  { key: "us-minneapolis", name: "Minneapolis–St. Paul", country: "US", places: ["Minneapolis", "St. Paul, MN", "Saint Paul", "Bloomington, MN", "Eden Prairie"] },
  { key: "us-detroit", name: "Detroit area", country: "US", places: ["Detroit", "Ann Arbor", "Dearborn", "Troy, MI", "Southfield"] },
  { key: "us-milwaukee", name: "Milwaukee", country: "US", places: ["Milwaukee"] },
  { key: "us-nashville", name: "Nashville area", country: "US", places: ["Nashville", "Franklin, TN", "Brentwood, TN"] },
  { key: "us-charlotte", name: "Charlotte", country: "US", places: ["Charlotte"] },
  { key: "us-raleigh", name: "Raleigh–Durham", country: "US", places: ["Raleigh", "Durham, NC", "Research Triangle", "Cary, NC", "Chapel Hill", "Morrisville, NC"] },
  { key: "us-columbus", name: "Columbus, OH", country: "US", places: ["Columbus, OH", "Columbus, Ohio", "Dublin, OH"] },
  { key: "us-cincinnati", name: "Cincinnati", country: "US", places: ["Cincinnati"] },
  { key: "us-cleveland", name: "Cleveland", country: "US", places: ["Cleveland"] },
  { key: "us-indianapolis", name: "Indianapolis", country: "US", places: ["Indianapolis", "Carmel, IN"] },
  { key: "us-kansas-city", name: "Kansas City", country: "US", places: ["Kansas City", "Overland Park"] },
  { key: "us-st-louis", name: "St. Louis", country: "US", places: ["St. Louis", "Saint Louis"] },
  { key: "us-omaha", name: "Omaha", country: "US", places: ["Omaha"] },
  { key: "us-new-orleans", name: "New Orleans", country: "US", places: ["New Orleans"] },
  // Canada
  { key: "ca-toronto", name: "Toronto area", country: "CA", places: ["Toronto", "Mississauga", "Markham", "Waterloo, ON", "Kitchener"] },
  { key: "ca-vancouver", name: "Vancouver area", country: "CA", places: ["Vancouver", "Burnaby", "Richmond, BC"] },
  { key: "ca-montreal", name: "Montreal", country: "CA", places: ["Montreal", "Montréal"] },
  { key: "ca-calgary", name: "Calgary", country: "CA", places: ["Calgary"] },
  { key: "ca-ottawa", name: "Ottawa", country: "CA", places: ["Ottawa"] },
  // United Kingdom and Ireland
  { key: "gb-london", name: "London", country: "GB", places: ["London"] },
  { key: "gb-manchester", name: "Manchester", country: "GB", places: ["Manchester"] },
  { key: "gb-edinburgh", name: "Edinburgh", country: "GB", places: ["Edinburgh"] },
  { key: "gb-birmingham", name: "Birmingham", country: "GB", places: ["Birmingham"] },
  { key: "gb-bristol", name: "Bristol", country: "GB", places: ["Bristol"] },
  { key: "gb-cambridge", name: "Cambridge, UK", country: "GB", places: ["Cambridge"] },
  { key: "ie-dublin", name: "Dublin", country: "IE", places: ["Dublin"] },
  // Rest of Europe
  { key: "de-berlin", name: "Berlin", country: "DE", places: ["Berlin"] },
  { key: "de-munich", name: "Munich", country: "DE", places: ["Munich", "München", "Muenchen"] },
  { key: "de-hamburg", name: "Hamburg", country: "DE", places: ["Hamburg"] },
  { key: "de-frankfurt", name: "Frankfurt", country: "DE", places: ["Frankfurt"] },
  { key: "de-cologne", name: "Cologne / Düsseldorf", country: "DE", places: ["Cologne", "Köln", "Koeln", "Düsseldorf", "Duesseldorf", "Dusseldorf"] },
  { key: "de-stuttgart", name: "Stuttgart", country: "DE", places: ["Stuttgart"] },
  { key: "fr-paris", name: "Paris area", country: "FR", places: ["Paris", "La Défense", "Boulogne-Billancourt", "Issy-les-Moulineaux"] },
  { key: "fr-lyon", name: "Lyon", country: "FR", places: ["Lyon"] },
  { key: "nl-amsterdam", name: "Amsterdam", country: "NL", places: ["Amsterdam"] },
  { key: "nl-rotterdam", name: "Rotterdam / The Hague", country: "NL", places: ["Rotterdam", "The Hague", "Den Haag"] },
  { key: "es-madrid", name: "Madrid", country: "ES", places: ["Madrid"] },
  { key: "es-barcelona", name: "Barcelona", country: "ES", places: ["Barcelona"] },
  { key: "pt-lisbon", name: "Lisbon", country: "PT", places: ["Lisbon", "Lisboa"] },
  { key: "it-milan", name: "Milan", country: "IT", places: ["Milan", "Milano"] },
  { key: "it-rome", name: "Rome", country: "IT", places: ["Rome", "Roma"] },
  { key: "be-brussels", name: "Brussels", country: "BE", places: ["Brussels", "Bruxelles", "Brussel"] },
  { key: "ch-zurich", name: "Zurich", country: "CH", places: ["Zurich", "Zürich"] },
  { key: "at-vienna", name: "Vienna", country: "AT", places: ["Vienna", "Wien"] },
  { key: "se-stockholm", name: "Stockholm", country: "SE", places: ["Stockholm"] },
  { key: "dk-copenhagen", name: "Copenhagen", country: "DK", places: ["Copenhagen", "København"] },
  { key: "no-oslo", name: "Oslo", country: "NO", places: ["Oslo"] },
  { key: "fi-helsinki", name: "Helsinki", country: "FI", places: ["Helsinki"] },
  { key: "pl-warsaw", name: "Warsaw", country: "PL", places: ["Warsaw", "Warszawa"] },
  { key: "pl-krakow", name: "Kraków", country: "PL", places: ["Krakow", "Kraków"] },
  { key: "cz-prague", name: "Prague", country: "CZ", places: ["Prague", "Praha"] },
];

const BY_KEY = new Map(METROS.map((m) => [m.key, m]));

export function isMetroKey(key: string): boolean {
  return BY_KEY.has(key);
}

/** The metros for these keys, unknown ones left out. */
export function resolveMetros(keys: string[]): Metro[] {
  return keys.map((k) => BY_KEY.get(k)).filter((m): m is Metro => Boolean(m));
}

/** Whether a job is in the metro (the same test the matching SQL runs). */
export function jobInMetro(job: { locationText: string | null; countryCodes: string[] }, metro: Metro): boolean {
  if (!job.locationText || !job.countryCodes.includes(metro.country)) return false;
  const text = job.locationText.toLowerCase();
  return metro.places.some((p) => text.includes(p.toLowerCase()));
}

/** ILIKE patterns for a metro's places (no place contains % or _). */
export function metroPatterns(metro: Metro): string[] {
  return metro.places.map((p) => `%${p}%`);
}

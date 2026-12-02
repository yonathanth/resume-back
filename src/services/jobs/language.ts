// Which language a posting (or a CV) is written in, from its most common
// short words. Good enough to tell English from German, French, Spanish and
// the other languages our employers post in; anything unclear is null.

const STOPWORDS: Record<string, string[]> = {
  en: ["the", "and", "you", "with", "for", "our", "are", "will", "your", "this", "that", "have", "from", "we"],
  de: ["und", "die", "der", "mit", "für", "sie", "wir", "ihre", "das", "eine", "ist", "bei", "auf", "zu", "den", "oder"],
  fr: ["et", "les", "des", "vous", "pour", "une", "dans", "nous", "avec", "est", "sur", "votre", "aux", "du", "le", "la"],
  es: ["y", "los", "las", "para", "con", "una", "que", "del", "por", "nuestro", "tu", "el", "en", "es"],
  nl: ["en", "het", "van", "een", "voor", "met", "je", "wij", "jouw", "zijn", "op", "bij", "naar", "de"],
  it: ["e", "il", "di", "per", "con", "una", "che", "della", "nel", "sono", "lavoro", "gli", "le"],
  pt: ["e", "os", "das", "para", "com", "uma", "que", "você", "nosso", "na", "no", "em"],
  pl: ["i", "w", "na", "z", "do", "się", "oraz", "dla", "jest", "pracy", "nas", "jako"],
  sv: ["och", "att", "för", "med", "som", "vi", "du", "är", "på", "av", "till", "din"],
  da: ["og", "at", "for", "med", "som", "vi", "du", "er", "på", "af", "til", "din", "det"],
};

const LOOKUP = new Map<string, string[]>();
for (const [lang, words] of Object.entries(STOPWORDS)) {
  for (const w of words) LOOKUP.set(w, [...(LOOKUP.get(w) ?? []), lang]);
}

/** ISO 639-1 code of the text's language, or null when it's too short or unclear. */
export function detectLanguage(text: string): string | null {
  const words = text
    .toLowerCase()
    .replace(/<[^>]+>/g, " ")
    .split(/[^\p{L}]+/u)
    .slice(0, 600);
  const counts = new Map<string, number>();
  for (const w of words) for (const lang of LOOKUP.get(w) ?? []) counts.set(lang, (counts.get(lang) ?? 0) + 1);
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  const [best, second] = ranked;
  if (!best || best[1] < 5) return null;
  // A clear winner only: mixed-language postings stay unknown.
  if (second && second[1] > best[1] * 0.75) return null;
  return best[0];
}

// What people write in a CV's languages section → ISO 639-1.
const LANGUAGE_NAMES: Record<string, string> = {
  english: "en", englisch: "en", anglais: "en", inglés: "en", ingles: "en",
  german: "de", deutsch: "de", allemand: "de", alemán: "de",
  french: "fr", français: "fr", francais: "fr", französisch: "fr", francés: "fr",
  spanish: "es", español: "es", espanol: "es", spanisch: "es", espagnol: "es",
  dutch: "nl", nederlands: "nl", niederländisch: "nl",
  italian: "it", italiano: "it", italienisch: "it",
  portuguese: "pt", português: "pt", portugues: "pt",
  polish: "pl", polski: "pl",
  swedish: "sv", svenska: "sv",
  danish: "da", dansk: "da",
};

/** The languages a CV lists (by name or code), as ISO 639-1 codes. */
export function cvLanguages(languages: unknown): string[] {
  if (!Array.isArray(languages)) return [];
  const codes = new Set<string>();
  for (const entry of languages) {
    const name = typeof entry === "string" ? entry : entry && typeof entry === "object" ? (entry as { language?: unknown }).language : null;
    if (typeof name !== "string") continue;
    const key = name.trim().toLowerCase().split(/[\s(,]/)[0];
    const code = LANGUAGE_NAMES[key] ?? (/^[a-z]{2}$/.test(key) ? key : null);
    if (code) codes.add(code);
  }
  return [...codes];
}

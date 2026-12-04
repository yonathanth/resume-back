import sanitizeHtml from "sanitize-html";

// Job descriptions come from employers' boards as arbitrary HTML. We keep only
// structure (paragraphs, lists, headings, links), so the frontend can render it
// as is and it can't carry scripts, styles or tracking pixels.
const MAX_DESCRIPTION_CHARS = 60_000;

const OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: ["p", "br", "ul", "ol", "li", "strong", "b", "em", "i", "u", "h2", "h3", "h4", "a", "blockquote", "table", "thead", "tbody", "tr", "th", "td"],
  // target / rel are the ones the a transform below sets.
  allowedAttributes: { a: ["href", "target", "rel"] },
  allowedSchemes: ["http", "https", "mailto"],
  transformTags: {
    h1: "h2",
    h5: "h4",
    h6: "h4",
    a: sanitizeHtml.simpleTransform("a", { target: "_blank", rel: "noopener noreferrer nofollow" }),
  },
  // Drop empty paragraphs and list items left behind by stripped markup.
  exclusiveFilter: (frame) => ["p", "li", "strong", "b", "em", "h2", "h3", "h4"].includes(frame.tag) && !frame.text.trim() && !frame.mediaChildren?.length,
  nonTextTags: ["style", "script", "textarea", "option", "noscript", "iframe", "svg"],
};

/** Greenhouse sends its HTML entity-escaped ("&lt;p&gt;"). */
export function decodeEntities(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, "&");
}

// Emoji employers decorate postings with (🚀 👉 💰 ➡️, flags, skin tones and
// the joiners between them). Text symbols that belong to names stay: © ® ™.
const EMOJI = /(?![\u00A9\u00AE\u2122])\p{Extended_Pictographic}|[\u{1F1E6}-\u{1F1FF}\u{1F3FB}-\u{1F3FF}\uFE0F\u200D\u20E3]/gu;

/** Text without emoji, and without the gap one leaves at the start of a line. */
export function stripEmoji(text: string): string {
  return text.replace(EMOJI, "").replace(/[ \t]{2,}/g, " ");
}

// A heading with nothing under it (its section was only images, or empty):
// followed straight by another heading, or by the end.
const EMPTY_HEADING = /<h([2-4])>[^<]*<\/h\1>(?=\s*(?:<h[2-4]>|$))/g;

function dropEmptyHeadings(html: string): string {
  for (let prev = ""; prev !== html; ) {
    prev = html;
    html = html.replace(EMPTY_HEADING, "");
  }
  return html;
}

export function cleanDescriptionHtml(html: string): string {
  const clean = dropEmptyHeadings(stripEmoji(sanitizeHtml(html, OPTIONS)).trim())
    // A heading or item that started with an emoji starts with a space now.
    .replace(/(<(?:p|li|h[2-4]|td|th)>)\s+/g, "$1")
    .replace(/ /g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .replace(/(<br \/>\s*){3,}/g, "<br /><br />")
    .trim();
  return clean.length > MAX_DESCRIPTION_CHARS ? clean.slice(0, MAX_DESCRIPTION_CHARS) : clean;
}

/** Plain text of cleaned HTML (for matching and search), paragraphs on their own lines. */
export function htmlToText(html: string): string {
  return sanitizeHtml(html.replace(/<\/(p|li|h[2-4]|tr)>|<br \/>/g, "$&\n"), { allowedTags: [], allowedAttributes: {} })
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*/g, "\n")
    .trim();
}

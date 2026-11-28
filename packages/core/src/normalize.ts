/**
 * Text normalization used for evidence matching and carry-over.
 *
 * "Verbatim" here means: the same character sequence after undoing differences
 * that PDF text extraction and LLM copying introduce without changing meaning —
 * Unicode compatibility forms (NFKC: ligatures, full-width), curly vs straight
 * quotes, en/em dashes vs hyphen, zero-width characters and soft hyphens, and
 * runs of whitespace (line breaks inside a sentence). No case folding and no
 * fuzzy matching: a quote with a different word or digit does not match.
 */

const QUOTES: Record<string, string> = {
  "‘": "'",
  "’": "'",
  "‚": "'",
  "‛": "'",
  "′": "'",
  "“": '"',
  "”": '"',
  "„": '"',
  "‟": '"',
  "″": '"',
};

const DASHES = /[‐‑‒–—―−]/;
// Soft hyphen, zero-width space/non-joiner/joiner, word joiner, BOM.
const INVISIBLE = new Set([0x00ad, 0x200b, 0x200c, 0x200d, 0x2060, 0xfeff]);
const WHITESPACE = /\s/;

export interface NormalizedText {
  /** The normalized string. */
  text: string;
  /** map[i] is the index in the raw string of the character that produced text[i]. */
  map: number[];
}

/** Normalizes and keeps an index map back to the raw text, so a match can be highlighted exactly. */
export function normalizeWithMap(raw: string): NormalizedText {
  let text = "";
  const map: number[] = [];
  let pendingSpace = -1;

  for (let index = 0; index < raw.length; ) {
    const codePoint = raw.codePointAt(index) ?? 0;
    const char = String.fromCodePoint(codePoint);
    const width = char.length;

    if (INVISIBLE.has(codePoint)) {
      index += width;
      continue;
    }
    if (WHITESPACE.test(char)) {
      if (text.length > 0 && pendingSpace < 0) pendingSpace = index;
      index += width;
      continue;
    }

    if (pendingSpace >= 0) {
      text += " ";
      map.push(pendingSpace);
      pendingSpace = -1;
    }

    let replacement = QUOTES[char] ?? (DASHES.test(char) ? "-" : char.normalize("NFKC"));
    // NFKC can itself produce whitespace (e.g. no-break space); collapse it too.
    replacement = replacement.replace(/\s+/g, " ");
    for (const piece of replacement) {
      text += piece;
      map.push(index);
    }
    index += width;
  }

  return { text, map };
}

export function normalize(raw: string): string {
  return normalizeWithMap(raw).text;
}

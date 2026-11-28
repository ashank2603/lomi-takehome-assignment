import { extractText, getDocumentProxy } from "unpdf";

/** Text of every page joined with newlines. These fixtures are text PDFs; scans would need OCR. */
export async function parsePdfText(bytes: Uint8Array): Promise<string> {
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  const { text } = await extractText(pdf, { mergePages: true });
  const merged = Array.isArray(text) ? text.join("\n") : text;
  if (merged.trim().length === 0) throw new Error("PDF has no extractable text (scanned image?)");
  return merged;
}

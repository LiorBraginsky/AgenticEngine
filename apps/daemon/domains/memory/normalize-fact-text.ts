const REMEMBERED_LABEL_LOWER = "[remembered] ";

export function normalizeFactText(s: string): string {
  let n = s.normalize("NFKC");
  n = n.toLowerCase();
  if (n.startsWith(REMEMBERED_LABEL_LOWER)) {
    n = n.slice(REMEMBERED_LABEL_LOWER.length);
  }
  n = n.replace(/\s+/g, " ").trim();
  n = n.replace(/[.!?;,]+$/, "");
  n = n.replace(/^["']+|["']+$/g, "");
  n = n.trim();
  return n;
}

const DEDUP_CONNECTOR_WORDS = new Set([
  "a", "an", "the", "is", "are", "am", "was", "were", "be", "been", "being",
]);

export function dedupConnectorKey(text: string): string {
  const norm = normalizeFactText(text);
  if (norm === "") return "";
  return norm
    .split(" ")
    .filter((w) => w !== "" && !DEDUP_CONNECTOR_WORDS.has(w))
    .join(" ");
}

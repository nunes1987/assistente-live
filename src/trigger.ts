const WORD_CHAR = /[\p{L}\p{N}_]/u;
const PUNCT_AFTER_TRIGGER = /[\s,:!?]/;
const LEADING_PUNCT = /^\s*[,:!?]?\s*/;

/**
 * Returns the prompt when the message calls the bot, otherwise null.
 */
export function extractPrompt(text: string, triggers: string[]): string | null {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  const lower = trimmed.toLowerCase();

  for (const trigger of triggers) {
    if (trigger === "") continue;
    const needle = trigger.toLowerCase();

    if (needle.startsWith("@")) {
      let index = lower.indexOf(needle);
      while (index !== -1) {
        const before = index === 0 ? "" : lower[index - 1];
        const after = lower[index + needle.length] ?? "";
        if (!WORD_CHAR.test(before) && !WORD_CHAR.test(after)) {
          const rest = (trimmed.slice(0, index) + " " + trimmed.slice(index + needle.length))
            .replace(/\s+/g, " ")
            .trim();
          return rest === "" ? null : rest;
        }
        index = lower.indexOf(needle, index + 1);
      }
      continue;
    }

    if (!lower.startsWith(needle)) continue;
    const next = lower[needle.length] ?? "";
    if (next !== "" && !PUNCT_AFTER_TRIGGER.test(next)) continue;
    const rest = trimmed.slice(needle.length).replace(LEADING_PUNCT, "").trim();
    return rest === "" ? null : rest;
  }

  return null;
}

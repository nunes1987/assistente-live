export interface ModerationConfig {
  maxInputChars: number;
  userCooldownSec: number;
  globalCooldownSec: number;
  maxQueue: number;
  blocklist: string[];
  antiSpam: boolean;
}

export interface ModerationSubject {
  platform: string;
  userId: string;
  isMod: boolean;
  isBroadcaster: boolean;
}

export type CheckResult =
  | { ok: true }
  | {
      ok: false;
      reason: "too_long" | "blocked" | "user_cooldown" | "global_cooldown" | "link" | "caps" | "repeated" | "flood";
    };

export const SPAM_CAPS_MIN_LETTERS = 10;
export const SPAM_CAPS_RATIO = 0.7;
export const SPAM_REPEAT_WINDOW_MS = 300_000;
export const SPAM_FLOOD_WINDOW_MS = 30_000;
export const SPAM_FLOOD_MAX = 5;
export const SPAM_HISTORY_MAX = 6;

const SPAM_MAX_USERS = 1000;
const LINK_PATTERN =
  /https?:\/\/|www\.|\b[\p{L}\p{N}-]+\.(com|net|org|tv|gg|io|br|xyz|ly|me|co|app|link|site|live)\b/iu;
const LEET_MAP: Record<string, string> = {
  "0": "o",
  "1": "i",
  "3": "e",
  "4": "a",
  "5": "s",
  "7": "t",
  "@": "a",
  $: "s",
};

interface SpamEntry {
  at: number;
  text: string;
}

const OUTPUT_LIMITS: Record<string, number> = {
  twitch: 500,
  kick: 500,
  youtube: 200,
  teste: 500,
};

export function normalizeForMatch(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase();
}

export function fold(text: string): string {
  const leet = normalizeForMatch(text).replace(/[013457@$]/g, (ch) => LEET_MAP[ch]);
  const tokens = leet.replace(/(?<=\p{L})[^\p{L}\s]+(?=\p{L})/gu, "").split(/\s+/).filter((token) => token !== "");
  const merged: string[] = [];
  let run = "";
  for (const token of tokens) {
    if (token.length === 1) {
      run += token;
      continue;
    }
    if (run !== "") {
      merged.push(run);
      run = "";
    }
    merged.push(token);
  }
  if (run !== "") merged.push(run);
  return merged.join(" ").replace(/(\p{L})\1+/gu, "$1");
}

export function createModeration(config: ModerationConfig, now: () => number = Date.now) {
  let source: string[] | null = null;
  let blocklist: string[] = [];
  let foldedBlocklist: string[] = [];
  const lastByUser = new Map<string, number>();
  const spamHistory = new Map<string, SpamEntry[]>();
  let lastGlobal = Number.NEGATIVE_INFINITY;

  function hitsBlocklist(text: string): boolean {
    // A saved change replaces the array; refold only then, not at every message.
    if (config.blocklist !== source) {
      source = config.blocklist;
      blocklist = source.map(normalizeForMatch).filter((item) => item !== "");
      foldedBlocklist = blocklist.map(fold).filter((item) => item !== "");
    }
    const normalized = normalizeForMatch(text);
    if (blocklist.some((entry) => normalized.includes(entry))) return true;
    const folded = fold(text);
    return foldedBlocklist.some((entry) => folded.includes(entry));
  }

  function checkSpam(msg: ModerationSubject, text: string): CheckResult {
    if (!config.antiSpam || msg.isBroadcaster || msg.isMod || msg.platform === "teste") return { ok: true };

    const time = now();
    const key = `${msg.platform}:${msg.userId}`;
    const normalized = normalizeForMatch(text).trim();
    const history = (spamHistory.get(key) ?? []).filter((entry) => time - entry.at < SPAM_REPEAT_WINDOW_MS);
    const previous = history.slice(-3);
    history.push({ at: time, text: normalized });
    if (history.length > SPAM_HISTORY_MAX) history.splice(0, history.length - SPAM_HISTORY_MAX);
    spamHistory.set(key, history);

    if (spamHistory.size > SPAM_MAX_USERS) {
      let oldestKey: string | null = null;
      let oldestAt = Number.POSITIVE_INFINITY;
      for (const [candidate, entries] of spamHistory) {
        const lastAt = entries[entries.length - 1]?.at ?? Number.NEGATIVE_INFINITY;
        if (lastAt < oldestAt) {
          oldestAt = lastAt;
          oldestKey = candidate;
        }
      }
      if (oldestKey !== null) spamHistory.delete(oldestKey);
    }

    if (LINK_PATTERN.test(text)) return { ok: false, reason: "link" };

    const collapsed = text.replace(/(\p{L})\1{2,}/giu, "$1");
    const letters = collapsed.match(/\p{L}/gu);
    if (letters && letters.length >= SPAM_CAPS_MIN_LETTERS) {
      const upper = letters.filter((letter) => /\p{Lu}/u.test(letter)).length;
      if (upper / letters.length >= SPAM_CAPS_RATIO) return { ok: false, reason: "caps" };
    }

    if (previous.some((entry) => entry.text === normalized)) return { ok: false, reason: "repeated" };

    const floodCount = history.filter((entry) => time - entry.at < SPAM_FLOOD_WINDOW_MS).length;
    if (floodCount > SPAM_FLOOD_MAX) return { ok: false, reason: "flood" };

    return { ok: true };
  }

  function spamHistorySize(key: string): number {
    return spamHistory.get(key)?.length ?? 0;
  }

  function checkInput(msg: ModerationSubject, prompt: string): CheckResult {
    if (prompt.length > config.maxInputChars) return { ok: false, reason: "too_long" };
    if (hitsBlocklist(prompt)) return { ok: false, reason: "blocked" };

    const time = now();
    if (!msg.isBroadcaster && !msg.isMod) {
      const key = `${msg.platform}:${msg.userId}`;
      const last = lastByUser.get(key);
      if (last !== undefined && time - last < config.userCooldownSec * 1000) {
        return { ok: false, reason: "user_cooldown" };
      }
      if (time - lastGlobal < config.globalCooldownSec * 1000) {
        return { ok: false, reason: "global_cooldown" };
      }
    }

    lastByUser.set(`${msg.platform}:${msg.userId}`, time);
    lastGlobal = time;
    return { ok: true };
  }

  function checkOutput(text: string): CheckResult {
    if (hitsBlocklist(text)) return { ok: false, reason: "blocked" };
    return { ok: true };
  }

  function truncate(text: string, platform: string): string {
    const limit = OUTPUT_LIMITS[platform] ?? 500;
    if (text.length <= limit) return text;
    const slice = text.slice(0, limit - 1);
    const lastSpace = slice.search(/\s\S*$/);
    const cut = lastSpace > 0 ? slice.slice(0, lastSpace).trimEnd() : slice;
    return `${cut}…`;
  }

  return { checkInput, checkOutput, checkSpam, spamHistorySize, truncate };
}

export type Moderation = ReturnType<typeof createModeration>;

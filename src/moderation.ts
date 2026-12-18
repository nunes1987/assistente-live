export interface ModerationConfig {
  maxInputChars: number;
  userCooldownSec: number;
  globalCooldownSec: number;
  maxQueue: number;
  blocklist: string[];
}

export interface ModerationSubject {
  platform: string;
  userId: string;
  isMod: boolean;
  isBroadcaster: boolean;
}

export type CheckResult =
  | { ok: true }
  | { ok: false; reason: "too_long" | "blocked" | "user_cooldown" | "global_cooldown" };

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

export function createModeration(config: ModerationConfig, now: () => number = Date.now) {
  const blocklist = config.blocklist.map(normalizeForMatch).filter((item) => item !== "");
  const lastByUser = new Map<string, number>();
  let lastGlobal = Number.NEGATIVE_INFINITY;

  function hitsBlocklist(text: string): boolean {
    const normalized = normalizeForMatch(text);
    return blocklist.some((entry) => normalized.includes(entry));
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

  return { checkInput, checkOutput, truncate };
}

export type Moderation = ReturnType<typeof createModeration>;

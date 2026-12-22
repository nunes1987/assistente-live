import type { ChatMessage, Platform } from "./pipeline.ts";

export interface Chatter {
  platform: Platform;
  userId: string;
  user: string;
  login?: string;
  isMod: boolean;
  isBroadcaster: boolean;
}

export type ResolveResult =
  | { ok: true; chatter: Chatter }
  | { ok: false; motivo: "ambiguo"; opcoes: string[] }
  | { ok: false; motivo: "nao_encontrado" }
  | { ok: false; motivo: "protegido" };

export interface ChatterDirectory {
  record(msg: ChatMessage): void;
  list(): Chatter[];
  resolve(query: string): ResolveResult;
}

export function normalizeChatterName(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

export interface ChattersOptions {
  botName?: string;
  ignoreUsers?: string[];
  limit?: number;
}

export function createChatters(options: ChattersOptions = {}): ChatterDirectory {
  const limit = options.limit ?? 50;
  // Read at use: the app passes getters over the live config.
  const botName = () => normalizeChatterName(options.botName ?? "");
  const ignored = () => new Set((options.ignoreUsers ?? []).map(normalizeChatterName).filter((n) => n !== ""));
  const entries: Chatter[] = [];

  function isProtected(chatter: Chatter): boolean {
    if (chatter.isBroadcaster || chatter.isMod) return true;
    const name = normalizeChatterName(chatter.user);
    const bot = botName();
    const skip = ignored();
    if (bot !== "" && name === bot) return true;
    if (skip.has(name)) return true;
    if (chatter.login !== undefined && skip.has(normalizeChatterName(chatter.login))) return true;
    return false;
  }

  function record(msg: ChatMessage): void {
    if (msg.platform === "teste") return;
    const name = normalizeChatterName(msg.user);
    if (name === "") return;
    const bot = botName();
    const skip = ignored();
    if (bot !== "" && name === bot) return;
    if (skip.has(name)) return;
    if (msg.login !== undefined && skip.has(normalizeChatterName(msg.login))) return;

    const key = `${msg.platform}:${msg.userId}`;
    const index = entries.findIndex((e) => `${e.platform}:${e.userId}` === key);
    const previous = index !== -1 ? entries.splice(index, 1)[0] : undefined;
    const entry: Chatter = {
      platform: msg.platform,
      userId: msg.userId,
      user: msg.user,
      isMod: msg.isMod || (previous?.isMod ?? false),
      isBroadcaster: msg.isBroadcaster || (previous?.isBroadcaster ?? false),
    };
    if (msg.login !== undefined && msg.login !== "") entry.login = msg.login;
    entries.unshift(entry);
    if (entries.length > limit) entries.length = limit;
  }

  function list(): Chatter[] {
    return entries.map((e) => ({ ...e }));
  }

  function names(chatter: Chatter): string[] {
    const out = [normalizeChatterName(chatter.user)];
    if (chatter.login !== undefined) out.push(normalizeChatterName(chatter.login));
    return out.filter((n) => n !== "");
  }

  function resolve(query: string): ResolveResult {
    const q = normalizeChatterName(query);
    if (q === "") return { ok: false, motivo: "nao_encontrado" };
    const bot = botName();
    if ((bot !== "" && q === bot) || ignored().has(q)) return { ok: false, motivo: "protegido" };

    const exact = entries.filter((c) => names(c).some((n) => n === q));
    if (exact.length === 1) {
      return isProtected(exact[0]) ? { ok: false, motivo: "protegido" } : { ok: true, chatter: { ...exact[0] } };
    }
    if (exact.length > 1) {
      return { ok: false, motivo: "ambiguo", opcoes: exact.slice(0, 3).map((c) => c.user) };
    }

    const partial = entries.filter((c) =>
      names(c).some((n) => n.includes(q) || q.includes(n)),
    );
    if (partial.length === 1) {
      return isProtected(partial[0]) ? { ok: false, motivo: "protegido" } : { ok: true, chatter: { ...partial[0] } };
    }
    if (partial.length > 1) {
      return { ok: false, motivo: "ambiguo", opcoes: partial.slice(0, 3).map((c) => c.user) };
    }
    return { ok: false, motivo: "nao_encontrado" };
  }

  return { record, list, resolve };
}

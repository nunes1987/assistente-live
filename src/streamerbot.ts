import { StreamerbotClient } from "@streamerbot/client";
import type { Config } from "./config.ts";
import type { ChatMessage, Platform } from "./pipeline.ts";

type Rec = Record<string, unknown>;

function asRecord(value: unknown): Rec | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Rec) : null;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function roleFlags(role: unknown): { isMod: boolean; isBroadcaster: boolean } {
  const value = typeof role === "number" ? role : 0;
  return { isMod: value === 3, isBroadcaster: value === 4 };
}

function normalizeNested(platform: Platform, message: Rec): ChatMessage | null {
  const userId = nonEmptyString(message.userId);
  const user = nonEmptyString(message.displayName) ?? nonEmptyString(message.username) ?? nonEmptyString(message.userName);
  const text = nonEmptyString(message.message);
  if (!userId || !user || !text) return null;
  const login = platform === "twitch" ? nonEmptyString(message.username) : null;
  const base = { platform, userId, user, text, ...roleFlags(message.role) };
  return login ? { ...base, login } : base;
}

function normalizeTwitch(data: Rec): ChatMessage | null {
  const message = asRecord(data.message);
  if (!message) return null;
  return normalizeNested("twitch", message);
}

function normalizeYoutube(data: Rec): ChatMessage | null {
  const text = nonEmptyString(data.message);
  if (text !== null) {
    const user = asRecord(data.user);
    if (!user) return null;
    const userId = nonEmptyString(user.id);
    const name = nonEmptyString(user.name) ?? nonEmptyString(user.login);
    if (!userId || !name) return null;
    return {
      platform: "youtube",
      userId,
      user: name,
      text,
      isMod: user.isModerator === true,
      isBroadcaster: user.isOwner === true,
    };
  }
  // v0.2.x legacy payload kept a nested message object; shape is a confirmar.
  const nested = asRecord(data.message);
  return nested ? normalizeNested("youtube", nested) : null;
}

function normalizeKick(data: Rec): ChatMessage | null {
  const text = nonEmptyString(data.text);
  if (text !== null) {
    const user = asRecord(data.user);
    if (!user) return null;
    const userId = nonEmptyString(user.id);
    const name = nonEmptyString(user.name) ?? nonEmptyString(user.login);
    if (!userId || !name) return null;
    return { platform: "kick", userId, user: name, text, ...roleFlags(user.role) };
  }
  // v0.2.x legacy payload kept a nested message object; shape is a confirmar.
  const nested = asRecord(data.message);
  return nested ? normalizeNested("kick", nested) : null;
}

export function normalize(source: string, payload: unknown): ChatMessage | null {
  const data = asRecord(payload);
  if (!data) return null;
  switch (source.toLowerCase()) {
    case "twitch":
      return normalizeTwitch(data);
    case "youtube":
      return normalizeYoutube(data);
    case "kick":
      return normalizeKick(data);
    default:
      return null;
  }
}

export type StreamerbotLog = (line: string) => void;

export type StreamerbotStatus = "connecting" | "connected" | "disconnected";
export type StreamerbotStatusEvent = "connect" | "disconnect" | "error";

export function nextStatus(current: StreamerbotStatus, event: StreamerbotStatusEvent): StreamerbotStatus {
  if (event === "connect") return "connected";
  if (event === "disconnect") return "disconnected";
  return current;
}

export interface StreamerbotConnection {
  reply(platform: "twitch" | "youtube" | "kick", text: string, user: string): Promise<void>;
  doAction(
    name: string,
    args: Record<string, unknown>,
    options?: { customEventResponse?: boolean },
  ): Promise<unknown>;
  disconnect(): Promise<void>;
  status(): StreamerbotStatus;
}

export interface StreamerbotHooks {
  listenAction?: string;
  onListen?(): void;
  onStreamStart?(startedAt: unknown): void;
  onStreamOffline?(): void;
}

const CHAT_EVENTS = ["Twitch.ChatMessage", "YouTube.Message", "Kick.ChatMessage"] as const;

export function listenActionMatches(name: unknown, listenAction: string): boolean {
  return typeof name === "string" && listenAction !== "" && name === listenAction;
}

export function extractStreamStart(source: string, payload: unknown): string | number | null {
  const data = asRecord(asRecord(payload)?.data);
  if (!data) return null;
  switch (source.toLowerCase()) {
    case "twitch": {
      const started = data.startedAt;
      if (typeof started === "string" && started.trim() !== "") return started;
      if (typeof started === "number" && Number.isFinite(started)) return started;
      return null;
    }
    case "youtube": {
      const started = asRecord(data.broadcast)?.actualStartTime;
      return typeof started === "string" && started.trim() !== "" ? started : null;
    }
    default:
      return null;
  }
}

export function connectStreamerbot(
  config: Config["streamerbot"],
  onMessage: (msg: ChatMessage) => void,
  log: StreamerbotLog = (line) => console.error(line),
  hooks: StreamerbotHooks = {},
): StreamerbotConnection {
  let client: StreamerbotClient | null = null;
  let currentStatus: StreamerbotStatus = "connecting";
  try {
    client = new StreamerbotClient({
      host: config.host,
      port: config.port,
      endpoint: config.endpoint,
      autoReconnect: true,
      retries: -1,
      immediate: true,
      subscribe: {},
      logLevel: "none",
      onConnect: (info) => {
        currentStatus = nextStatus(currentStatus, "connect");
        log(`Streamer.bot conectado (${info.name} ${info.version})`);
      },
      onDisconnect: () => {
        currentStatus = nextStatus(currentStatus, "disconnect");
        log("Streamer.bot desconectado");
      },
      onError: (error) => {
        currentStatus = nextStatus(currentStatus, "error");
        log(`Erro na conexão com o Streamer.bot: ${error.message}`);
      },
    });

    for (const eventName of CHAT_EVENTS) {
      void client.on(eventName, (payload: { event?: { source?: string }; data?: unknown }) => {
        const msg = normalize(payload?.event?.source ?? "", payload?.data);
        if (msg) onMessage(msg);
      });
    }

    const listenAction = hooks.listenAction ?? "";
    if (listenAction !== "") {
      void client.on("Raw.Action", (payload: unknown) => {
        const data = asRecord(asRecord(payload)?.data);
        if (data && listenActionMatches(data.name, listenAction)) hooks.onListen?.();
      });
    }
    void client.on("Twitch.StreamOnline", (payload: unknown) => {
      const startedAt = extractStreamStart("Twitch", payload);
      if (startedAt !== null) hooks.onStreamStart?.(startedAt);
    });
    void client.on("Twitch.StreamOffline", () => {
      hooks.onStreamOffline?.();
    });
    void client.on("YouTube.BroadcastStarted", (payload: unknown) => {
      const startedAt = extractStreamStart("YouTube", payload);
      if (startedAt !== null) hooks.onStreamStart?.(startedAt);
    });
  } catch (err) {
    currentStatus = nextStatus(currentStatus, "disconnect");
    log(`Não foi possível iniciar o cliente do Streamer.bot: ${err instanceof Error ? err.message : String(err)}`);
  }

  async function reply(platform: "twitch" | "youtube" | "kick", text: string, user: string): Promise<void> {
    if (!client) throw new Error("Cliente do Streamer.bot não iniciado");
    const actionName = config.replyActions[platform];
    if (!actionName) throw new Error(`Ação de resposta não configurada para ${platform}`);
    // In @streamerbot/client v2 doAction(string) treats the string as an action id; the name goes in the object form.
    await client.doAction({ name: actionName }, { message: text, user });
  }

  async function doAction(
    name: string,
    args: Record<string, unknown>,
    options?: { customEventResponse?: boolean },
  ): Promise<unknown> {
    if (!client) throw new Error("Cliente do Streamer.bot não iniciado");
    if (!name) throw new Error("Ação do Streamer.bot não configurada");
    if (options?.customEventResponse) {
      return client.doAction({ name }, args, { customEventResponse: true });
    }
    return client.doAction({ name }, args);
  }

  async function disconnect(): Promise<void> {
    try {
      await client?.disconnect();
    } catch (err) {
      log(`Erro ao desconectar do Streamer.bot: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return { reply, doAction, disconnect, status: () => currentStatus };
}

import { StreamerbotClient } from "@streamerbot/client";
import type { Alert, AlertKind, AlertPlatform } from "./alerts.ts";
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
  const text = nonEmptyString(data.text);
  if (text !== null) {
    const user = asRecord(data.user);
    if (!user) return null;
    const userId = nonEmptyString(user.id);
    const name = nonEmptyString(user.name) ?? nonEmptyString(user.login);
    if (!userId || !name) return null;
    const login = nonEmptyString(user.login);
    const base = { platform: "twitch" as const, userId, user: name, text, ...roleFlags(user.role) };
    return login ? { ...base, login } : base;
  }
  // v0.2.x legacy payload kept a nested message object.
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

function alertName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed.slice(0, 50);
}

function alertMessageValue(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

function positiveNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

function genericAlertName(data: Rec): string | null {
  const user = asRecord(data.user);
  const candidates = [
    user?.name,
    user?.login,
    data.displayName,
    data.userName,
    data.user_name,
    data.username,
    data.name,
  ];
  for (const candidate of candidates) {
    const name = alertName(candidate);
    if (name !== null) return name;
  }
  return null;
}

function makeAlert(
  platform: AlertPlatform,
  kind: AlertKind,
  user: string,
  amount?: number,
  message?: string,
): Alert {
  const alert: Alert = { platform, kind, user };
  if (amount !== undefined) alert.amount = amount;
  if (message !== undefined) alert.message = message;
  return alert;
}

function logNoName(eventName: string, data: Rec, log: (line: string) => void): null {
  log(`Alerta ${eventName} ignorado: sem nome (campos: ${Object.keys(data).join(", ")})`);
  return null;
}

const GENERIC_ALERT_EVENTS: Record<string, { platform: AlertPlatform; kind: AlertKind }> = {
  "YouTube.SuperChat": { platform: "youtube", kind: "superchat" },
  "YouTube.NewSponsor": { platform: "youtube", kind: "member" },
  "YouTube.MembershipGift": { platform: "youtube", kind: "giftmember" },
  "Kick.Follow": { platform: "kick", kind: "follow" },
  "Kick.Subscription": { platform: "kick", kind: "sub" },
  "Kick.Resubscription": { platform: "kick", kind: "resub" },
  "Kick.GiftSubscription": { platform: "kick", kind: "giftsub" },
  "Kick.MassGiftSubscription": { platform: "kick", kind: "giftbomb" },
};

export function normalizeAlert(
  eventName: string,
  payload: unknown,
  log: (line: string) => void = () => {},
): Alert | null {
  const data = asRecord(asRecord(payload)?.data);
  if (!data) return null;

  switch (eventName) {
    case "Twitch.Follow": {
      const user = alertName(data.user_name);
      return user ? makeAlert("twitch", "follow", user) : logNoName(eventName, data, log);
    }
    case "Twitch.Sub": {
      const user = alertName(data.displayName);
      return user
        ? makeAlert("twitch", "sub", user, undefined, alertMessageValue(data.message))
        : logNoName(eventName, data, log);
    }
    case "Twitch.ReSub": {
      const user = alertName(data.displayName);
      return user
        ? makeAlert("twitch", "resub", user, positiveNumber(data.cumulativeMonths), alertMessageValue(data.message))
        : logNoName(eventName, data, log);
    }
    case "Twitch.GiftSub": {
      if (data.fromSubBomb === true) return null;
      const user = data.isAnonymous === true ? "alguém" : alertName(data.displayName);
      return user ? makeAlert("twitch", "giftsub", user, 1) : logNoName(eventName, data, log);
    }
    case "Twitch.GiftBomb": {
      const user = genericAlertName(data);
      return user
        ? makeAlert("twitch", "giftbomb", user, positiveNumber(data.gifts))
        : logNoName(eventName, data, log);
    }
    case "Twitch.Cheer": {
      const user = data.isAnonymous === true ? "alguém" : alertName(data.displayName);
      return user
        ? makeAlert("twitch", "bits", user, positiveNumber(data.bits), alertMessageValue(data.message))
        : logNoName(eventName, data, log);
    }
    case "Twitch.Raid": {
      const user = alertName(data.from_broadcaster_user_name);
      return user
        ? makeAlert("twitch", "raid", user, positiveNumber(data.viewers))
        : logNoName(eventName, data, log);
    }
  }

  const mapped = GENERIC_ALERT_EVENTS[eventName];
  if (!mapped) return null;
  const user = genericAlertName(data);
  if (!user) return logNoName(eventName, data, log);
  const amount =
    eventName === "YouTube.MembershipGift" ? positiveNumber(data.count) : undefined;
  const message = eventName === "YouTube.SuperChat" ? alertMessageValue(data.message) : undefined;
  return makeAlert(mapped.platform, mapped.kind, user, amount, message);
}

export type StreamerbotLog = (line: string) => void;

export type StreamerbotStatus = "connecting" | "connected" | "disconnected";
export type StreamerbotStatusEvent = "connect" | "disconnect" | "error";

export function nextStatus(current: StreamerbotStatus, event: StreamerbotStatusEvent): StreamerbotStatus {
  if (event === "connect") return "connected";
  if (event === "disconnect") return "disconnected";
  return current;
}

export interface StreamerbotConnectionInfo {
  name?: string;
  version?: string;
  lastError?: string;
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
  info?(): StreamerbotConnectionInfo;
  getActions?(): Promise<string[]>;
}

export interface StreamerbotHooks {
  listenAction?: string;
  onListen?(): void;
  onStreamStart?(startedAt: unknown): void;
  onStreamOffline?(): void;
  onGameChange?(name: string | null): void;
  onAlert?(alert: Alert): void;
}

const CHAT_EVENTS = ["Twitch.ChatMessage", "YouTube.Message", "Kick.ChatMessage"] as const;

const ALERT_EVENTS = [
  "Twitch.Follow",
  "Twitch.Sub",
  "Twitch.ReSub",
  "Twitch.GiftSub",
  "Twitch.GiftBomb",
  "Twitch.Cheer",
  "Twitch.Raid",
  "YouTube.SuperChat",
  "YouTube.NewSponsor",
  "YouTube.MembershipGift",
  "Kick.Follow",
  "Kick.Subscription",
  "Kick.Resubscription",
  "Kick.GiftSubscription",
  "Kick.MassGiftSubscription",
] as const;

export function listenActionMatches(name: unknown, listenAction: string): boolean {
  return typeof name === "string" && listenAction !== "" && name === listenAction;
}

export interface SimilarActionName {
  expected: string;
  found: string;
}

const COPY_SUFFIX = / \(copy(?: \d+)?\)$/i;

export function similarActionNames(expectedNames: string[], actionNames: string[]): SimilarActionName[] {
  const similar: SimilarActionName[] = [];
  const seen = new Set<string>();
  for (const expected of expectedNames) {
    const target = expected.toLowerCase();
    for (const found of actionNames) {
      if (found === expected) continue;
      if (found.replace(COPY_SUFFIX, "").toLowerCase() !== target) continue;
      const key = `${expected}\u0000${found}`;
      if (seen.has(key)) continue;
      seen.add(key);
      similar.push({ expected, found });
    }
  }
  return similar;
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

export function extractGame(payload: unknown): string | null {
  const name = asRecord(asRecord(asRecord(payload)?.data)?.game)?.name;
  if (typeof name !== "string") return null;
  return name.trim().slice(0, 100) || null;
}

export function connectStreamerbot(
  config: Config["streamerbot"],
  onMessage: (msg: ChatMessage) => void,
  log: StreamerbotLog = (line) => console.error(line),
  hooks: StreamerbotHooks = {},
): StreamerbotConnection {
  let client: StreamerbotClient | null = null;
  let currentStatus: StreamerbotStatus = "connecting";
  let infoName: string | undefined;
  let infoVersion: string | undefined;
  let lastError: string | undefined;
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
        if (typeof info.name === "string" && info.name !== "") infoName = info.name;
        if (typeof info.version === "string" && info.version !== "") infoVersion = info.version;
        lastError = undefined;
        log(`Streamer.bot conectado (${info.name} ${info.version})`);
      },
      onDisconnect: () => {
        currentStatus = nextStatus(currentStatus, "disconnect");
        log("Streamer.bot desconectado");
      },
      onError: (error) => {
        currentStatus = nextStatus(currentStatus, "error");
        lastError = error.message;
        log(`Erro na conexão com o Streamer.bot: ${error.message}`);
      },
    });

    for (const eventName of CHAT_EVENTS) {
      void client.on(eventName, (payload: { event?: { source?: string }; data?: unknown }) => {
        const msg = normalize(payload?.event?.source ?? "", payload?.data);
        if (msg) onMessage(msg);
      });
    }

    if (hooks.onAlert) {
      const onAlert = hooks.onAlert;
      for (const eventName of ALERT_EVENTS) {
        void client.on(eventName, (payload: unknown) => {
          const alert = normalizeAlert(eventName, payload, log);
          if (alert) onAlert(alert);
        });
      }
    }

    // Always registered: the action name is read at each event (an empty one never matches).
    void client.on("Raw.Action", (payload: unknown) => {
      const data = asRecord(asRecord(payload)?.data);
      if (data && listenActionMatches(data.name, hooks.listenAction ?? "")) hooks.onListen?.();
    });
    void client.on("Twitch.StreamOnline", (payload: unknown) => {
      const startedAt = extractStreamStart("Twitch", payload);
      if (startedAt !== null) hooks.onStreamStart?.(startedAt);
    });
    void client.on("Twitch.StreamOffline", () => {
      hooks.onStreamOffline?.();
      hooks.onGameChange?.(null);
    });
    void client.on("Twitch.StreamUpdate", (payload: unknown) => {
      const game = extractGame(payload);
      if (game !== null) hooks.onGameChange?.(game);
    });
    void client.on("YouTube.BroadcastStarted", (payload: unknown) => {
      const startedAt = extractStreamStart("YouTube", payload);
      if (startedAt !== null) hooks.onStreamStart?.(startedAt);
    });
  } catch (err) {
    currentStatus = nextStatus(currentStatus, "disconnect");
    lastError = err instanceof Error ? err.message : String(err);
    log(`Não foi possível iniciar o cliente do Streamer.bot: ${lastError}`);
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

  function info(): StreamerbotConnectionInfo {
    const result: StreamerbotConnectionInfo = {};
    if (infoName !== undefined) result.name = infoName;
    if (infoVersion !== undefined) result.version = infoVersion;
    if (lastError !== undefined) result.lastError = lastError;
    return result;
  }

  async function getActions(): Promise<string[]> {
    if (!client) throw new Error("Cliente do Streamer.bot não iniciado");
    const response = await client.getActions();
    const actions = Array.isArray(response.actions) ? response.actions : [];
    const names: string[] = [];
    for (const action of actions) {
      const name = (action as { name?: unknown } | null)?.name;
      if (typeof name === "string" && name !== "") names.push(name);
    }
    return names;
  }

  return { reply, doAction, disconnect, status: () => currentStatus, info, getActions };
}

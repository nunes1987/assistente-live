import { createHash } from "node:crypto";
import type { Config } from "./config.ts";

export const OBS_POLL_MS = 10000;
export const OBS_REQUEST_TIMEOUT_MS = 5000;
export const HEALTH_WARN_COOLDOWN_MS = 120000;
export const OBS_RECONNECT_DELAYS_MS = [5000, 10000, 20000, 40000, 60000] as const;
export const OBS_PROTOCOL = "obswebsocket.json";
export const FRAME_DROP_MIN_DELTA = 100;
export const FRAME_DROP_RATIO = 0.05;

export type HealthKind = "reconectando" | "quadros" | "obs_caiu";
export type ObsStatus = "disabled" | "connecting" | "ok" | "auth_failed" | "offline";

export const HEALTH_LOG_TEXT: Record<HealthKind, string> = {
  reconectando: "Live reconectando",
  quadros: "Perdendo quadros (rede)",
  obs_caiu: "Conexão com o OBS caiu",
};

export interface SocketLike {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen?: ((event?: unknown) => void) | null;
  onmessage?: ((event: { data: unknown }) => void) | null;
  onclose?: ((event: { code?: number }) => void) | null;
  onerror?: ((event?: unknown) => void) | null;
}

export interface ObsHealthOptions {
  config: Config["obs"];
  onWarning(kind: HealthKind): void;
  onLog(text: string): void;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  createSocket?: (url: string, protocol: string) => SocketLike;
}

export interface ObsHealth {
  start(): void;
  stop(): void;
  status(): ObsStatus;
  setScene(sceneName: string): Promise<void>;
  setInputMute(inputName: string, muted: boolean): Promise<void>;
  saveReplay(): Promise<void>;
  listScenes(): Promise<string[]>;
  listInputs(): Promise<string[]>;
}

interface PendingRequest {
  resolve(data: unknown): void;
  reject(err: Error): void;
  timer: unknown;
}

function extractUniqueNames(raw: unknown, arrayKey: string, nameKey: string): string[] {
  if (typeof raw !== "object" || raw === null) return [];
  const list = (raw as Record<string, unknown>)[arrayKey];
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const names: string[] = [];
  for (const item of list) {
    if (typeof item !== "object" || item === null) continue;
    const value = (item as Record<string, unknown>)[nameKey];
    if (typeof value !== "string") continue;
    const trimmed = value.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    names.push(trimmed);
  }
  return names;
}

interface WebSocketCtor {
  new (url: string, protocols?: string | string[]): SocketLike;
}

function defaultCreateSocket(url: string, protocol: string): SocketLike {
  const holder = globalThis as unknown as { WebSocket?: WebSocketCtor };
  if (!holder.WebSocket) throw new Error("WebSocket indisponível neste runtime");
  return new holder.WebSocket(url, protocol);
}

function sha256Base64(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("base64");
}

export function computeObsAuth(password: string, salt: string, challenge: string): string {
  const secret = sha256Base64(password + salt);
  return sha256Base64(secret + challenge);
}

export function createObsHealth(opts: ObsHealthOptions): ObsHealth {
  const { config, onWarning, onLog } = opts;
  const now = opts.now ?? (() => Date.now());
  const scheduleTimer = opts.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const cancelTimer =
    opts.clearTimer ??
    ((handle: unknown) => clearTimeout(handle as Parameters<typeof clearTimeout>[0]));
  const createSocket = opts.createSocket ?? defaultCreateSocket;

  let currentStatus: ObsStatus = "disabled";
  let started = false;
  let socket: SocketLike | null = null;
  let pollTimer: unknown = null;
  let reconnectTimer: unknown = null;
  let reconnectAttempt = 0;
  let requestCounter = 0;
  const pending = new Map<string, PendingRequest>();
  let lastWarningAt: number | null = null;
  let lastReconnecting = false;
  let baseline: { total: number; skipped: number } | null = null;
  let lastOutputActive = false;

  function clearPollTimer(): void {
    if (pollTimer !== null) {
      cancelTimer(pollTimer);
      pollTimer = null;
    }
  }

  function clearReconnectTimer(): void {
    if (reconnectTimer !== null) {
      cancelTimer(reconnectTimer);
      reconnectTimer = null;
    }
  }

  function rejectAllPending(reason: string): void {
    for (const entry of pending.values()) {
      cancelTimer(entry.timer);
      entry.reject(new Error(reason));
    }
    pending.clear();
  }

  function sendRequest(requestType: string, requestData?: Record<string, unknown>): Promise<unknown> {
    if (currentStatus === "disabled") return Promise.reject(new Error("OBS desabilitado"));
    if (currentStatus === "auth_failed") return Promise.reject(new Error("OBS: senha recusada"));
    if (currentStatus !== "ok" || socket === null) {
      return Promise.reject(new Error("OBS não está conectado"));
    }
    requestCounter++;
    const requestId = String(requestCounter);
    const d = requestData !== undefined ? { requestType, requestId, requestData } : { requestType, requestId };
    const activeSocket = socket;
    return new Promise((resolve, reject) => {
      const timer = scheduleTimer(() => {
        if (!pending.delete(requestId)) return;
        reject(new Error("Tempo esgotado aguardando resposta do OBS"));
      }, OBS_REQUEST_TIMEOUT_MS);
      pending.set(requestId, { resolve, reject, timer });
      try {
        activeSocket.send(JSON.stringify({ op: 6, d }));
      } catch {
        pending.delete(requestId);
        cancelTimer(timer);
        reject(new Error("OBS não está conectado"));
      }
    });
  }

  function detach(target: SocketLike): void {
    target.onopen = null;
    target.onmessage = null;
    target.onclose = null;
    target.onerror = null;
  }

  function warn(kind: HealthKind): void {
    const at = now();
    if (lastWarningAt !== null && at - lastWarningAt < HEALTH_WARN_COOLDOWN_MS) {
      onLog(HEALTH_LOG_TEXT[kind]);
      return;
    }
    lastWarningAt = at;
    onWarning(kind);
  }

  function schedulePoll(): void {
    clearPollTimer();
    pollTimer = scheduleTimer(() => {
      pollTimer = null;
      if (!started || socket === null) return;
      requestCounter++;
      const frame = { op: 6, d: { requestType: "GetStreamStatus", requestId: String(requestCounter) } };
      try {
        socket.send(JSON.stringify(frame));
      } catch {
        // the close/error handler deals with a dead socket
      }
      schedulePoll();
    }, OBS_POLL_MS);
  }

  function handleResponseData(raw: unknown): void {
    if (typeof raw !== "object" || raw === null) return;
    const data = raw as Record<string, unknown>;
    const active = data.outputActive;
    const reconnecting = data.outputReconnecting;
    const skipped = data.outputSkippedFrames;
    const total = data.outputTotalFrames;
    if (typeof active !== "boolean" || typeof reconnecting !== "boolean") return;
    if (typeof skipped !== "number" || typeof total !== "number") return;
    if (!Number.isFinite(skipped) || !Number.isFinite(total)) return;

    if (reconnecting && !lastReconnecting) warn("reconectando");
    lastReconnecting = reconnecting;

    lastOutputActive = active;
    if (!active) {
      baseline = null;
      return;
    }
    if (baseline !== null) {
      const dTotal = total - baseline.total;
      const dSkipped = skipped - baseline.skipped;
      if (dTotal >= 0 && dSkipped >= 0 && dTotal >= FRAME_DROP_MIN_DELTA) {
        // The brief rule says "> 0.05" but its acceptance case (10/200) is exactly 5%, so the threshold is inclusive.
        if (dSkipped / dTotal >= FRAME_DROP_RATIO) warn("quadros");
      }
    }
    baseline = { total, skipped };
  }

  function handleMessage(source: SocketLike, rawData: unknown): void {
    if (source !== socket) return;
    if (typeof rawData !== "string") return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawData);
    } catch {
      return;
    }
    if (typeof parsed !== "object" || parsed === null) return;
    const frame = parsed as { op?: unknown; d?: unknown };
    const d = typeof frame.d === "object" && frame.d !== null ? (frame.d as Record<string, unknown>) : {};

    if (frame.op === 0) {
      const identify: { rpcVersion: number; eventSubscriptions: number; authentication?: string } = {
        rpcVersion: 1,
        eventSubscriptions: 0,
      };
      const auth = d.authentication;
      if (typeof auth === "object" && auth !== null) {
        const { challenge, salt } = auth as { challenge?: unknown; salt?: unknown };
        if (typeof challenge === "string" && typeof salt === "string" && config.password !== "") {
          identify.authentication = computeObsAuth(config.password, salt, challenge);
        }
      }
      try {
        source.send(JSON.stringify({ op: 1, d: identify }));
      } catch {
        // the close/error handler deals with a dead socket
      }
      return;
    }

    if (frame.op === 2) {
      currentStatus = "ok";
      reconnectAttempt = 0;
      schedulePoll();
      return;
    }

    if (frame.op === 7) {
      const requestStatus =
        typeof d.requestStatus === "object" && d.requestStatus !== null
          ? (d.requestStatus as Record<string, unknown>)
          : null;
      const reqId = typeof d.requestId === "string" ? d.requestId : null;
      if (reqId !== null) {
        const entry = pending.get(reqId);
        if (entry) {
          pending.delete(reqId);
          cancelTimer(entry.timer);
          if (requestStatus?.result === true) {
            entry.resolve(d.responseData);
          } else {
            const comment = requestStatus?.comment;
            const code = requestStatus?.code;
            const safeComment =
              typeof comment === "string" && comment.trim() !== ""
                ? config.password !== ""
                  ? comment.split(config.password).join("[redigido]")
                  : comment
                : "";
            const message =
              safeComment !== ""
                ? safeComment
                : `OBS recusou o comando (código ${String(code ?? "desconhecido")})`;
            entry.reject(new Error(message));
          }
          return;
        }
      }
      if (requestStatus?.result !== true) return;
      handleResponseData(d.responseData);
    }
  }

  function scheduleReconnect(): void {
    if (!started) return;
    clearReconnectTimer();
    const delay = OBS_RECONNECT_DELAYS_MS[Math.min(reconnectAttempt, OBS_RECONNECT_DELAYS_MS.length - 1)];
    reconnectAttempt++;
    reconnectTimer = scheduleTimer(() => {
      reconnectTimer = null;
      if (started) connect();
    }, delay);
  }

  function handleDisconnect(source: SocketLike, code: number | undefined): void {
    if (source !== socket) return;
    socket = null;
    detach(source);
    clearPollTimer();
    rejectAllPending("Conexão com o OBS encerrada");

    const wasActive = lastOutputActive;
    lastOutputActive = false;
    lastReconnecting = false;
    baseline = null;

    if (code === 4009) {
      started = false;
      currentStatus = "auth_failed";
      onLog("OBS: senha recusada");
      return;
    }

    currentStatus = "offline";
    if (wasActive) warn("obs_caiu");
    scheduleReconnect();
  }

  function connect(): void {
    if (!started) return;
    clearReconnectTimer();
    currentStatus = "connecting";
    let created: SocketLike;
    try {
      created = createSocket(`ws://${config.host}:${config.port}`, OBS_PROTOCOL);
    } catch {
      currentStatus = "offline";
      scheduleReconnect();
      return;
    }
    socket = created;
    created.onopen = () => {
      // Identify is sent when the Hello frame arrives.
    };
    created.onmessage = (event) => handleMessage(created, event?.data);
    created.onclose = (event) => handleDisconnect(created, event?.code);
    created.onerror = () => {
      handleDisconnect(created, undefined);
      try {
        created.close();
      } catch {
        // already closed
      }
    };
  }

  return {
    start() {
      if (!config.enabled || started) return;
      started = true;
      reconnectAttempt = 0;
      lastReconnecting = false;
      baseline = null;
      lastOutputActive = false;
      connect();
    },
    stop() {
      started = false;
      clearPollTimer();
      clearReconnectTimer();
      rejectAllPending("Conexão com o OBS encerrada");
      const active = socket;
      socket = null;
      if (active) {
        detach(active);
        try {
          active.close();
        } catch {
          // already closed
        }
      }
      currentStatus = "disabled";
    },
    status() {
      return currentStatus;
    },
    async setScene(sceneName: string) {
      await sendRequest("SetCurrentProgramScene", { sceneName });
    },
    async setInputMute(inputName: string, muted: boolean) {
      await sendRequest("SetInputMute", { inputName, inputMuted: muted });
    },
    async saveReplay() {
      await sendRequest("SaveReplayBuffer");
    },
    async listScenes() {
      return extractUniqueNames(await sendRequest("GetSceneList"), "scenes", "sceneName");
    },
    async listInputs() {
      return extractUniqueNames(await sendRequest("GetInputList"), "inputs", "inputName");
    },
  };
}

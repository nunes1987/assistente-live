import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import type { WebSocket } from "ws";
import type { Alert } from "./alerts.ts";
import { BEHAVIORS, ConfigFileError } from "./config.ts";
import type { Appearance, Config } from "./config.ts";
import { sanitizeTopic } from "./contexto.ts";
import type { LivePatch, LiveState } from "./contexto.ts";
import type { Expression } from "./llm.ts";
import type { ObsStatus } from "./obs.ts";
import type { ChatMessage, LogEntry, OverlayMessage } from "./pipeline.ts";
import { friendlyError, redact } from "./erros.ts";
import { ProfileError } from "./perfis-ia.ts";
import type { AiProfiles } from "./perfis-ia.ts";
import { TTS_PRESETS } from "./tts.ts";
import type { ViewerEntry } from "./viewers.ts";

const DEFAULT_OVERLAY_ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)), "..", "overlay");
const DEFAULT_SKIN_ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)), "..", "skin");
const MAX_BODY_BYTES = 16 * 1024;
const AUDIO_PATH = /^\/audio\/([0-9a-f-]{36})\.mp3$/;
const OVERLAY_TEST_TEXT = "Teste do overlay: se você está vendo isso no OBS, deu certo!";
const SKIN_SPRITE_PNG = /^sprites\/([A-Za-z0-9_-]+\.png)$/;
const DEFAULT_LIVE: LiveState = { behavior: "normal", replyInChat: true, callByName: true, topic: "", game: "" };

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ttf": "font/ttf",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".json": "application/json; charset=utf-8",
};

export interface ServerPipeline {
  handle(msg: ChatMessage): void;
  alert?(alert: Alert): void;
  setMuted(muted: boolean): void;
  setAfk(on: boolean): void;
  state(): { muted: boolean; afk: boolean; log: LogEntry[] };
}

export type AdminStreamerbotStatus = "disabled" | "connecting" | "connected" | "disconnected";

export interface AdminStreamerbotInfo {
  status: AdminStreamerbotStatus;
  host: string;
  port: number;
  name?: string;
  version?: string;
  lastError?: string;
}

export type ReplyPlatform = "twitch" | "youtube" | "kick";

export interface CheckActionsResult {
  connected: boolean;
  expected: Array<{ platform: ReplyPlatform; name: string }>;
  missing: string[];
  found: string[];
  message: string;
  similar: Array<{ expected: string; found: string }>;
}

export type TestReplyResult = { ok: true; action: string } | { ok: false; error: string; friendly: string };

export interface ObsResourcesResult {
  connected: boolean;
  status: ObsStatus;
  scenes: string[];
  sources: string[];
  message: string;
}

export interface ServerViewers {
  list(): ViewerEntry[];
  forget(key: string): boolean;
  clear(): void;
}

export interface ServerAdmin {
  configured(): boolean;
  streamerbotStatus(): AdminStreamerbotStatus;
  streamerbotInfo?(): AdminStreamerbotInfo;
  checkActions?(): Promise<CheckActionsResult>;
  testReply?(platform: ReplyPlatform): Promise<TestReplyResult>;
  obsStatus?(): ObsStatus;
  obsResources?(): Promise<ObsResourcesResult>;
  getConfig(): {
    config: Config;
    hasApiKey: boolean;
    hasObsPassword?: boolean;
    apiKeyFromEnv: boolean;
    searchKeyFromEnv: boolean;
    searchKeyStored?: boolean;
    configured: boolean;
  };
  saveConfig(
    input: unknown,
    clearApiKey: boolean,
    clearObsPassword: boolean,
    clearSearchKey?: boolean,
  ): { panelUrl: string; restarting?: boolean; revision?: string };
  /** Changes when another tab saved something the general form would overwrite. */
  revision?(): string;
  testLlm(): Promise<{ ok: true; text: string; expression: Expression } | { ok: false; error: string }>;
  testTts?(preset?: string): Promise<{ ok: true; audio: string } | { ok: false; error: string }>;
  getPersona(): string;
  savePersona(text: unknown): void;
  viewers?: ServerViewers;
  profiles?: AiProfiles;
  liveSettings?(): LiveState;
  applyLiveSettings?(patch: LivePatch): LiveState;
  /** Restarts the process; only called when saveConfig did not apply the change (`restarting` not false). */
  onSaved(): void;
}

export interface ServerVoice {
  enabled(): boolean;
  /** Starts a voice command; returns null when another one is already running. */
  start(text: string): Promise<void> | null;
}

export interface ServerOptions {
  port: number;
  pipeline: ServerPipeline;
  overlayRoot?: string;
  skinDir?: string;
  admin?: ServerAdmin;
  audio?: { get(id: string): Buffer | undefined };
  appearance?: () => Appearance;
  voice?: ServerVoice;
}

export interface StartedServer {
  broadcast(msg: OverlayMessage): void;
  /** Sends { type: "listen" } to the most recently connected open panel socket. */
  listen(): boolean;
  close(): Promise<void>;
  port: number;
}

type BodyResult =
  | { ok: true; value: unknown }
  | { ok: false; status: 400 | 413 | 415; message: string };

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

function sendText(res: ServerResponse, status: number, text: string): void {
  res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8" });
  res.end(text);
}

function isJsonContentType(req: IncomingMessage): boolean {
  const header = req.headers["content-type"];
  if (typeof header !== "string") return false;
  return header.split(";")[0].trim().toLowerCase() === "application/json";
}

function readJsonBody(req: IncomingMessage): Promise<BodyResult> {
  if (!isJsonContentType(req)) {
    req.resume();
    return Promise.resolve({ ok: false, status: 415, message: "Content-Type deve ser application/json" });
  }
  const declared = Number(req.headers["content-length"] ?? "0");
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    req.resume();
    return Promise.resolve({ ok: false, status: 413, message: "Corpo maior que 16 KB" });
  }

  return new Promise((resolvePromise) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let done = false;

    const finish = (result: BodyResult) => {
      if (done) return;
      done = true;
      resolvePromise(result);
    };

    req.on("data", (chunk: Buffer) => {
      if (done) return;
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        finish({ ok: false, status: 413, message: "Corpo maior que 16 KB" });
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (done) return;
      const text = Buffer.concat(chunks).toString("utf8");
      let value: unknown;
      try {
        value = JSON.parse(text);
      } catch {
        finish({ ok: false, status: 400, message: "JSON inválido" });
        return;
      }
      if (typeof value !== "object" || value === null || Array.isArray(value)) {
        finish({ ok: false, status: 400, message: "Corpo deve ser um objeto JSON" });
        return;
      }
      finish({ ok: true, value });
    });
    req.on("error", () => finish({ ok: false, status: 400, message: "Falha ao ler o corpo" }));
  });
}

function parseLivePatch(fields: Record<string, unknown>): { patch: LivePatch } | { error: string } {
  const patch: LivePatch = {};
  if (fields.behavior !== undefined) {
    const behavior = BEHAVIORS.find((item) => item === fields.behavior);
    if (behavior === undefined) return { error: "Campo behavior deve ser normal, acido ou carinhoso" };
    patch.behavior = behavior;
  }
  for (const key of ["replyInChat", "callByName"] as const) {
    const value = fields[key];
    if (value === undefined) continue;
    if (typeof value !== "boolean") return { error: `Campo ${key} deve ser true ou false` };
    patch[key] = value;
  }
  if (fields.topic !== undefined) {
    const invalid = { error: "Campo topic deve ser um texto de até 100 caracteres" };
    if (typeof fields.topic !== "string") return invalid;
    try {
      patch.topic = sanitizeTopic(fields.topic);
    } catch {
      return invalid;
    }
  }
  if (Object.keys(patch).length === 0) return { error: "Informe behavior, replyInChat, callByName ou topic" };
  return { patch };
}

export async function startServer(options: ServerOptions): Promise<StartedServer> {
  const { pipeline, admin, audio } = options;
  const overlayRoot = resolve(options.overlayRoot ?? DEFAULT_OVERLAY_ROOT);
  const skinRoot = resolve(options.skinDir ?? DEFAULT_SKIN_ROOT);
  const wss = new WebSocketServer({ noServer: true });
  const panels = new Set<WebSocket>();
  wss.on("connection", (ws, req) => {
    if (options.appearance) ws.send(JSON.stringify({ type: "appearance", appearance: options.appearance() }));
    let isPanel = false;
    try {
      isPanel = new URL(req.url ?? "/", "http://localhost").searchParams.get("client") === "panel";
    } catch {
      isPanel = false;
    }
    if (isPanel) {
      panels.add(ws);
      ws.on("close", () => panels.delete(ws));
    }
  });
  let actualPort = options.port;
  let llmTestRunning = false;
  let ttsTestRunning = false;

  function hostAllowed(req: IncomingMessage): boolean {
    const host = (req.headers.host ?? "").toLowerCase();
    return host === `127.0.0.1:${actualPort}` || host === `localhost:${actualPort}`;
  }

  function originAllowed(req: IncomingMessage): boolean {
    const origin = req.headers.origin;
    if (origin === undefined) return true;
    const value = origin.toLowerCase();
    return value === `http://127.0.0.1:${actualPort}` || value === `http://localhost:${actualPort}`;
  }

  async function serveStatic(res: ServerResponse, pathname: string): Promise<void> {
    let relative: string;
    try {
      relative = decodeURIComponent(pathname.slice(1));
    } catch {
      sendText(res, 400, "URL inválida");
      return;
    }
    if (relative.includes("\0")) {
      sendText(res, 404, "Não encontrado");
      return;
    }
    const skinMatch = SKIN_SPRITE_PNG.exec(relative);
    if (skinMatch) {
      const skinTarget = resolve(skinRoot, skinMatch[1]);
      if (skinTarget.startsWith(skinRoot + sep)) {
        try {
          const realSkinRoot = realpathSync(skinRoot);
          const realTarget = realpathSync(skinTarget);
          if (!realTarget.startsWith(realSkinRoot + sep)) throw new Error("fora da skin");
          const data = await readFile(realTarget);
          res.writeHead(200, { "Content-Type": "image/png", "Content-Length": data.length });
          res.end(data);
          return;
        } catch {
          // sem override na skin (ou link para fora): cai para overlay/sprites
        }
      }
    }
    const target = resolve(overlayRoot, relative);
    if (target !== overlayRoot && !target.startsWith(overlayRoot + sep)) {
      sendText(res, 404, "Não encontrado");
      return;
    }
    const contentType = CONTENT_TYPES[extname(target).toLowerCase()];
    if (!contentType) {
      sendText(res, 404, "Não encontrado");
      return;
    }
    let data: Buffer;
    try {
      data = await readFile(target);
    } catch {
      sendText(res, 404, "Não encontrado");
      return;
    }
    res.writeHead(200, { "Content-Type": contentType, "Content-Length": data.length });
    res.end(data);
  }

  function overlayClientCount(): number {
    let count = 0;
    for (const client of wss.clients) {
      if (panels.has(client)) continue;
      if (client.readyState === client.OPEN) count++;
    }
    return count;
  }

  function llmContext(): { baseUrl?: string; model?: string } | undefined {
    if (!admin) return undefined;
    try {
      const llm = admin.getConfig().config.llm;
      return { baseUrl: llm.baseUrl, model: llm.model };
    } catch {
      return undefined;
    }
  }

  async function handleProfile(
    res: ServerResponse,
    profiles: AiProfiles,
    action: string,
    fields: Record<string, unknown>,
  ): Promise<void> {
    try {
      if (action === "save") return sendJson(res, 200, profiles.save(fields));
      if (action === "activate") return sendJson(res, 200, profiles.activate(fields));
      if (action === "delete") return sendJson(res, 200, profiles.remove(fields));
      if (action === "models") return sendJson(res, 200, await profiles.models(fields));
      // One AI test at a time, shared with /api/llm-test.
      if (llmTestRunning) return sendJson(res, 409, { error: "teste em andamento" });
      llmTestRunning = true;
      try {
        sendJson(res, 200, await profiles.test(fields));
      } finally {
        llmTestRunning = false;
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (err instanceof ProfileError) return sendJson(res, err.status, { error: message });
      // ConfigFileError messages have local paths: log only.
      if (!(err instanceof ConfigFileError) && message.startsWith("Configuração inválida")) {
        return sendJson(res, 400, { error: message });
      }
      console.error(redact(`Falha nos perfis de IA: ${message}`));
      sendJson(res, 500, { error: "Não foi possível salvar a configuração" });
    }
  }

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!hostAllowed(req)) {
      sendText(res, 403, "Host não permitido");
      return;
    }

    const method = req.method ?? "GET";
    let pathname: string;
    try {
      pathname = new URL(req.url ?? "/", "http://localhost").pathname;
    } catch {
      sendText(res, 400, "URL inválida");
      return;
    }

    if (pathname.startsWith("/api/") && !originAllowed(req)) {
      sendText(res, 403, "Origem não permitida");
      return;
    }

    if (method === "GET" && pathname.startsWith("/audio/")) {
      const match = AUDIO_PATH.exec(pathname);
      const data = match ? audio?.get(match[1]) : undefined;
      if (!data) {
        sendText(res, 404, "Não encontrado");
        return;
      }
      res.writeHead(200, {
        "Content-Type": "audio/mpeg",
        "Content-Length": data.length,
        "Cache-Control": "no-store",
      });
      res.end(data);
      return;
    }

    if (method === "GET" && pathname === "/api/state") {
      const state = pipeline.state();
      const streamerbotStatus = admin ? admin.streamerbotStatus() : "disabled";
      const streamerbotInfo: AdminStreamerbotInfo = admin?.streamerbotInfo
        ? admin.streamerbotInfo()
        : { status: streamerbotStatus, host: "", port: 0 };
      sendJson(res, 200, {
        muted: state.muted,
        afk: state.afk,
        log: state.log.slice(-50),
        configured: admin ? admin.configured() : true,
        streamerbot: streamerbotStatus,
        streamerbotInfo,
        overlayClients: overlayClientCount(),
        obs: admin?.obsStatus ? admin.obsStatus() : "disabled",
        live: admin?.liveSettings ? admin.liveSettings() : DEFAULT_LIVE,
        revision: admin?.revision?.(),
        activeProfile: admin?.profiles?.list().active,
      });
      return;
    }

    if (admin && method === "GET" && pathname === "/api/config") {
      const stored = admin.getConfig();
      const config = structuredClone(stored.config);
      config.llm.apiKey = "";
      for (const profile of config.llm.profiles ?? []) profile.apiKey = "";
      config.obs.password = "";
      config.search.apiKey = "";
      sendJson(res, 200, {
        config,
        hasApiKey: stored.hasApiKey,
        hasObsPassword: stored.hasObsPassword === true,
        apiKeyFromEnv: stored.apiKeyFromEnv,
        searchKeyFromEnv: stored.searchKeyFromEnv,
        searchKeyStored: stored.searchKeyStored === true,
        configured: stored.configured,
        revision: admin.revision?.(),
      });
      return;
    }

    if (admin && method === "POST" && pathname === "/api/config") {
      const body = await readJsonBody(req);
      if (!body.ok) {
        sendText(res, body.status, body.message);
        return;
      }
      const fields = body.value as Record<string, unknown>;
      const clearApiKey = fields.clearApiKey;
      if (clearApiKey !== undefined && typeof clearApiKey !== "boolean") {
        sendJson(res, 400, { error: "Campo clearApiKey deve ser booleano" });
        return;
      }
      const clearObsPassword = fields.clearObsPassword;
      if (clearObsPassword !== undefined && typeof clearObsPassword !== "boolean") {
        sendJson(res, 400, { error: "Campo clearObsPassword deve ser booleano" });
        return;
      }
      const clearSearchKey = fields.clearSearchKey;
      if (clearSearchKey !== undefined && typeof clearSearchKey !== "boolean") {
        sendJson(res, 400, { error: "Campo clearSearchKey deve ser booleano" });
        return;
      }
      if (fields.revision !== undefined && admin.revision && fields.revision !== admin.revision()) {
        sendJson(res, 409, {
          error: "As configurações mudaram em outra aba. Recarregue a página e refaça a alteração.",
        });
        return;
      }
      let result: ReturnType<ServerAdmin["saveConfig"]>;
      try {
        result = admin.saveConfig(
          fields.config,
          clearApiKey === true,
          clearObsPassword === true,
          clearSearchKey === true,
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (err instanceof ConfigFileError) {
          console.error(redact(`Falha ao salvar a configuração: ${message}`));
          sendJson(res, 500, { error: "Não foi possível salvar a configuração" });
          return;
        }
        sendJson(res, 400, { error: message });
        return;
      }
      const restarting = result.restarting !== false;
      if (restarting) res.on("finish", () => admin.onSaved());
      sendJson(res, 200, { restarting, panelUrl: result.panelUrl, revision: result.revision });
      return;
    }

    if (admin && method === "GET" && pathname === "/api/persona") {
      sendJson(res, 200, { text: admin.getPersona() });
      return;
    }

    if (admin && method === "POST" && pathname === "/api/persona") {
      const body = await readJsonBody(req);
      if (!body.ok) {
        sendText(res, body.status, body.message);
        return;
      }
      const fields = body.value as Record<string, unknown>;
      try {
        admin.savePersona(fields.text);
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
        return;
      }
      sendJson(res, 200, { ok: true });
      return;
    }

    if (admin?.applyLiveSettings && method === "POST" && pathname === "/api/live-settings") {
      const body = await readJsonBody(req);
      if (!body.ok) {
        sendText(res, body.status, body.message);
        return;
      }
      const parsed = parseLivePatch(body.value as Record<string, unknown>);
      if ("error" in parsed) {
        sendText(res, 400, parsed.error);
        return;
      }
      let live: LiveState;
      try {
        live = admin.applyLiveSettings(parsed.patch);
      } catch (err) {
        console.error(redact(`Falha ao salvar a configuração: ${err instanceof Error ? err.message : String(err)}`));
        sendText(res, 500, "Não foi possível salvar a configuração");
        return;
      }
      sendJson(res, 200, live);
      return;
    }

    if (admin && method === "GET" && pathname === "/api/obs/resources") {
      if (!admin.obsResources) {
        sendText(res, 404, "Não encontrado");
        return;
      }
      try {
        sendJson(res, 200, await admin.obsResources());
      } catch {
        sendJson(res, 200, {
          connected: false,
          status: "offline",
          scenes: [],
          sources: [],
          message: "Não consegui buscar cenas e fontes do OBS agora. Confira se o OBS está aberto e tente de novo.",
        } satisfies ObsResourcesResult);
      }
      return;
    }

    if (admin && method === "POST" && pathname === "/api/streamerbot/check-actions") {
      const body = await readJsonBody(req);
      if (!body.ok) {
        sendText(res, body.status, body.message);
        return;
      }
      if (!admin.checkActions) {
        sendText(res, 404, "Não encontrado");
        return;
      }
      try {
        sendJson(res, 200, await admin.checkActions());
      } catch {
        sendJson(res, 200, {
          connected: false,
          expected: [],
          missing: [],
          found: [],
          message: "Não consegui verificar as ações do Streamer.bot agora. Tente de novo.",
          similar: [],
        });
      }
      return;
    }

    if (admin && method === "POST" && pathname === "/api/streamerbot/test-reply") {
      const body = await readJsonBody(req);
      if (!body.ok) {
        sendText(res, body.status, body.message);
        return;
      }
      const fields = body.value as Record<string, unknown>;
      const platform = fields.platform;
      if (platform !== "twitch" && platform !== "youtube" && platform !== "kick") {
        sendJson(res, 400, { error: "Campo platform deve ser twitch, youtube ou kick" });
        return;
      }
      if (fields.confirm !== true) {
        sendJson(res, 400, { error: "Campo confirm deve ser true" });
        return;
      }
      if (!admin.testReply) {
        sendText(res, 404, "Não encontrado");
        return;
      }
      try {
        sendJson(res, 200, await admin.testReply(platform));
      } catch (err) {
        const raw = err instanceof Error ? err.message : String(err);
        sendJson(res, 200, { ok: false, error: redact(raw), friendly: friendlyError(raw) });
      }
      return;
    }

    if (admin && method === "POST" && pathname === "/api/overlay-test") {
      const body = await readJsonBody(req);
      if (!body.ok) {
        sendText(res, body.status, body.message);
        return;
      }
      broadcast({ type: "say", text: OVERLAY_TEST_TEXT, expression: "feliz" });
      sendJson(res, 200, { overlayClients: overlayClientCount() });
      return;
    }

    if (admin && method === "POST" && pathname === "/api/llm-test") {
      const body = await readJsonBody(req);
      if (!body.ok) {
        sendText(res, body.status, body.message);
        return;
      }
      if (llmTestRunning) {
        sendJson(res, 409, { error: "teste em andamento" });
        return;
      }
      llmTestRunning = true;
      try {
        const result = await admin.testLlm();
        if (result.ok) {
          sendJson(res, 200, result);
        } else {
          sendJson(res, 200, { ...result, error: redact(result.error), friendly: friendlyError(result.error, llmContext()) });
        }
      } catch (err) {
        const raw = err instanceof Error ? err.message : String(err);
        sendJson(res, 200, { ok: false, error: redact(raw), friendly: friendlyError(raw, llmContext()) });
      } finally {
        llmTestRunning = false;
      }
      return;
    }

    if (admin?.profiles && method === "GET" && pathname === "/api/llm-profiles") {
      sendJson(res, 200, admin.profiles.list());
      return;
    }

    const profileAction = /^\/api\/llm-profiles\/(save|activate|delete|models|test)$/.exec(pathname)?.[1];
    if (admin?.profiles && method === "POST" && profileAction !== undefined) {
      const body = await readJsonBody(req);
      if (!body.ok) {
        sendText(res, body.status, body.message);
        return;
      }
      await handleProfile(res, admin.profiles, profileAction, body.value as Record<string, unknown>);
      return;
    }

    if (admin && method === "POST" && pathname === "/api/tts-test") {
      const body = await readJsonBody(req);
      if (!body.ok) {
        sendText(res, body.status, body.message);
        return;
      }
      if (!admin.testTts) {
        sendText(res, 404, "Não encontrado");
        return;
      }
      const fields = body.value as Record<string, unknown>;
      const rawPreset = fields.preset;
      if (rawPreset !== undefined && (typeof rawPreset !== "string" || !Object.hasOwn(TTS_PRESETS, rawPreset))) {
        sendJson(res, 400, {
          error: `tts.preset deve ser um dos presets de voz: ${Object.keys(TTS_PRESETS).join(", ")}`,
        });
        return;
      }
      if (ttsTestRunning) {
        sendJson(res, 409, { error: "teste em andamento" });
        return;
      }
      ttsTestRunning = true;
      try {
        const result = await admin.testTts(typeof rawPreset === "string" ? rawPreset : undefined);
        sendJson(res, 200, result);
      } catch (err) {
        sendJson(res, 200, { ok: false, error: err instanceof Error ? err.message : String(err) });
      } finally {
        ttsTestRunning = false;
      }
      return;
    }

    if (method === "POST" && (pathname === "/api/voice" || pathname === "/api/voice/listening")) {
      const voice = options.voice;
      if (!admin || !voice || !voice.enabled()) {
        sendText(res, 404, "Não encontrado");
        return;
      }
      const body = await readJsonBody(req);
      if (!body.ok) {
        sendText(res, body.status, body.message);
        return;
      }
      const fields = body.value as Record<string, unknown>;
      if (pathname === "/api/voice/listening") {
        if (typeof fields.on !== "boolean") {
          sendJson(res, 400, { error: "Campo on deve ser booleano" });
          return;
        }
        broadcast({ type: "listening", on: fields.on });
        sendJson(res, 200, { ok: true });
        return;
      }
      const text = typeof fields.text === "string" ? fields.text.trim() : "";
      if (text.length < 1 || text.length > 500) {
        sendJson(res, 400, { error: "Campo text deve ser um texto de 1 a 500 caracteres" });
        return;
      }
      const started = voice.start(text);
      if (started === null) {
        sendJson(res, 409, { error: "Já existe um comando de voz em andamento" });
        return;
      }
      void started.catch((err) => {
        console.error(`Falha no comando de voz: ${err instanceof Error ? err.message : String(err)}`);
      });
      sendJson(res, 202, { ok: true });
      return;
    }

    if (admin?.viewers && method === "GET" && pathname === "/api/viewers") {
      sendJson(res, 200, { viewers: admin.viewers.list() });
      return;
    }

    if (admin?.viewers && method === "POST" && pathname === "/api/viewers/forget") {
      const body = await readJsonBody(req);
      if (!body.ok) {
        sendText(res, body.status, body.message);
        return;
      }
      const fields = body.value as Record<string, unknown>;
      if (typeof fields.key !== "string" || fields.key.trim() === "") {
        sendJson(res, 400, { error: "Campo key deve ser um texto não vazio" });
        return;
      }
      sendJson(res, 200, { ok: true, removed: admin.viewers.forget(fields.key) });
      return;
    }

    if (admin?.viewers && method === "POST" && pathname === "/api/viewers/clear") {
      const body = await readJsonBody(req);
      if (!body.ok) {
        sendText(res, body.status, body.message);
        return;
      }
      admin.viewers.clear();
      sendJson(res, 200, { ok: true });
      return;
    }

    if (method === "POST" && pathname === "/api/alert-test") {
      const body = await readJsonBody(req);
      if (!body.ok) {
        sendText(res, body.status, body.message);
        return;
      }
      if (!pipeline.alert) {
        sendText(res, 404, "Não encontrado");
        return;
      }
      if (pipeline.state().muted) {
        sendJson(res, 200, {
          ok: false,
          reason: "muted",
          message: "O assistente está silenciado. Desligue Silenciar para testar o alerta.",
        });
        return;
      }
      if (admin && !admin.getConfig().config.alerts.enabled) {
        sendJson(res, 200, {
          ok: false,
          reason: "alerts_off",
          message: "Os alertas estão desligados em Configurações. Ligue Alertas para testar.",
        });
        return;
      }
      pipeline.alert({
        platform: "twitch",
        kind: "sub",
        user: "Teste",
        message: "Testando os alertas!",
      });
      sendJson(res, 202, { ok: true });
      return;
    }

    if (method === "POST" && (pathname === "/api/mute" || pathname === "/api/afk" || pathname === "/api/test")) {
      const body = await readJsonBody(req);
      if (!body.ok) {
        sendText(res, body.status, body.message);
        return;
      }
      const fields = body.value as Record<string, unknown>;

      if (pathname === "/api/mute") {
        if (typeof fields.muted !== "boolean") {
          sendText(res, 400, "Campo muted deve ser booleano");
          return;
        }
        pipeline.setMuted(fields.muted);
        sendJson(res, 200, { muted: fields.muted });
        return;
      }

      if (pathname === "/api/afk") {
        if (typeof fields.afk !== "boolean") {
          sendText(res, 400, "Campo afk deve ser booleano");
          return;
        }
        pipeline.setAfk(fields.afk);
        sendJson(res, 200, { afk: fields.afk });
        return;
      }

      if (typeof fields.user !== "string" || typeof fields.text !== "string") {
        sendText(res, 400, "Campos user e text devem ser textos");
        return;
      }
      pipeline.handle({
        platform: "teste",
        userId: "painel",
        user: fields.user,
        text: fields.text,
        isMod: true,
        isBroadcaster: true,
      });
      sendJson(res, 202, {});
      return;
    }

    if (method === "GET") {
      if (pathname === "/overlay") {
        await serveStatic(res, "/index.html");
        return;
      }
      if (pathname === "/panel") {
        await serveStatic(res, "/panel.html");
        return;
      }
      await serveStatic(res, pathname);
      return;
    }

    sendText(res, 404, "Não encontrado");
  }

  const httpServer = createServer({ requireHostHeader: false }, (req, res) => {
    handleRequest(req, res).catch(() => {
      if (!res.headersSent) sendText(res, 500, "Erro interno");
      else res.end();
    });
  });

  httpServer.on("upgrade", (req, socket, head) => {
    if (!hostAllowed(req) || !originAllowed(req)) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    let pathname: string;
    try {
      pathname = new URL(req.url ?? "/", "http://localhost").pathname;
    } catch {
      socket.destroy();
      return;
    }
    if (pathname !== "/ws") {
      socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit("connection", ws, req);
    });
  });

  await new Promise<void>((resolvePromise, rejectPromise) => {
    const onError = (err: Error) => rejectPromise(err);
    httpServer.once("error", onError);
    httpServer.listen(options.port, "127.0.0.1", () => {
      httpServer.off("error", onError);
      const address = httpServer.address();
      if (address && typeof address === "object") actualPort = address.port;
      resolvePromise();
    });
  });

  function broadcast(msg: OverlayMessage): void {
    const data = JSON.stringify(msg);
    for (const client of wss.clients) {
      if (panels.has(client)) continue;
      if (client.readyState === client.OPEN) client.send(data);
    }
  }

  function listen(): boolean {
    const ordered = Array.from(panels);
    for (let i = ordered.length - 1; i >= 0; i--) {
      const ws = ordered[i];
      if (ws.readyState === ws.OPEN) {
        ws.send(JSON.stringify({ type: "listen" }));
        return true;
      }
    }
    return false;
  }

  async function close(): Promise<void> {
    for (const client of wss.clients) client.terminate();
    await new Promise<void>((resolvePromise) => wss.close(() => resolvePromise()));
    await new Promise<void>((resolvePromise) => {
      httpServer.close(() => resolvePromise());
      httpServer.closeAllConnections();
    });
  }

  return { broadcast, listen, close, port: actualPort };
}

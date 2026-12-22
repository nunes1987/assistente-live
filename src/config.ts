import { createHash } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { TTS_PRESETS } from "./tts.ts";
import type { TtsPreset } from "./tts.ts";

export interface ReplyActions {
  twitch: string;
  youtube: string;
  kick: string;
}

export type BubbleStyle = "pixel" | "nuvem" | "quadrinho" | "minimalista";
export type AppearanceFont = "pixelify" | "press-start" | "vt323" | "nunito";
export type BubbleSide = "direita" | "esquerda";
export type ReasoningEffort = "none" | "low" | "medium" | "high";
const REASONING_EFFORTS: readonly ReasoningEffort[] = ["none", "low", "medium", "high"];
export type Behavior = "normal" | "acido" | "carinhoso";
export const BEHAVIORS: readonly Behavior[] = ["normal", "acido", "carinhoso"];
// Switched live from the panel/voice; the panel form does not send them.
const LIVE_BOT_FIELDS = ["behavior", "replyInChat", "callByName"] as const;

export interface Appearance {
  bubbleStyle: BubbleStyle;
  bubbleSide: BubbleSide;
  font: AppearanceFont;
  fontSize: number;
  textColor: string;
  bubbleColor: string;
  borderColor: string;
  typingSpeed: number;
  holdSeconds: number;
  mascotScale: number;
}

export interface Voice {
  enabled: boolean;
  listenAction: string;
  clipAction: string;
  timeoutActions: ReplyActions;
  timeoutSeconds: number;
  sceneAction: string;
  scenes: string[];
  sourceAction: string;
  sources: string[];
  replayAction: string;
}

export interface Search {
  enabled: boolean;
  cooldownSeconds: number;
  apiKey: string;
}

export interface Alerts {
  enabled: boolean;
  follows: boolean;
  minBits: number;
}

export interface Memory {
  enabled: boolean;
  notes: boolean;
}

export interface Spontaneous {
  enabled: boolean;
  intervalMinutes: number;
}

export interface Obs {
  enabled: boolean;
  host: string;
  port: number;
  password: string;
}

export interface LlmProfile {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
  apiKey: string;
  reasoningEffort?: ReasoningEffort;
}

/** The only profile that receives LLM_API_KEY; also the one an old config file becomes. */
export const DEFAULT_PROFILE_ID = "padrao";
export const MAX_PROFILES = 20;
const MAX_PROFILE_NAME_CHARS = 40;

/** A parsed llm section: the profile list is there. */
export type ProfiledLlm = Config["llm"] & { activeProfile: string; profiles: LlmProfile[] };

export interface Config {
  server: { port: number };
  streamerbot: {
    enabled: boolean;
    host: string;
    port: number;
    endpoint: string;
    replyActions: ReplyActions;
  };
  llm: {
    // Parsing always fills these two; optional only for llm sections built by hand.
    activeProfile?: string;
    profiles?: LlmProfile[];
    // baseUrl, model, apiKey and reasoningEffort are the active profile's (useActiveProfile).
    baseUrl: string;
    model: string;
    apiKey: string;
    timeoutMs: number;
    maxTokens: number;
    temperature: number;
    reasoningEffort?: ReasoningEffort;
  };
  bot: {
    name: string;
    triggers: string[];
    ignoreUsers: string[];
    behavior: Behavior;
    replyInChat: boolean;
    callByName: boolean;
  };
  moderation: {
    maxInputChars: number;
    userCooldownSec: number;
    globalCooldownSec: number;
    maxQueue: number;
    antiSpam: boolean;
    blocklist: string[];
  };
  tts: {
    enabled: boolean;
    preset: TtsPreset;
  };
  appearance: Appearance;
  voice: Voice;
  search: Search;
  alerts: Alerts;
  memory: Memory;
  spontaneous: Spontaneous;
  obs: Obs;
}

export const DEFAULT_CONFIG: Config = {
  server: { port: 3737 },
  streamerbot: {
    enabled: true,
    host: "127.0.0.1",
    port: 8080,
    endpoint: "/",
    replyActions: {
      twitch: "Mascote: Responder Twitch",
      youtube: "Mascote: Responder YouTube",
      kick: "Mascote: Responder Kick",
    },
  },
  llm: {
    // Empty until parsed: the four fields below become the "padrao" profile.
    activeProfile: DEFAULT_PROFILE_ID,
    profiles: [],
    baseUrl: "http://127.0.0.1:11434/v1",
    model: "qwen3:4b",
    apiKey: "",
    timeoutMs: 20000,
    maxTokens: 200,
    temperature: 0.8,
  },
  bot: {
    name: "Mascote",
    triggers: ["!mascote", "@mascote"],
    ignoreUsers: [],
    behavior: "normal",
    replyInChat: true,
    callByName: true,
  },
  moderation: {
    maxInputChars: 300,
    userCooldownSec: 30,
    globalCooldownSec: 5,
    maxQueue: 3,
    antiSpam: true,
    blocklist: [],
  },
  tts: {
    enabled: true,
    preset: "francisca-mascote",
  },
  appearance: {
    bubbleStyle: "pixel",
    bubbleSide: "direita",
    font: "pixelify",
    fontSize: 20,
    textColor: "#1b1f2a",
    bubbleColor: "#fffdf5",
    borderColor: "#2b3a2e",
    typingSpeed: 30,
    holdSeconds: 4,
    mascotScale: 3,
  },
  voice: {
    enabled: true,
    listenAction: "Mascote: Ouvir",
    clipAction: "Mascote: Clipe",
    timeoutActions: {
      twitch: "Mascote: Timeout Twitch",
      youtube: "Mascote: Timeout YouTube",
      kick: "Mascote: Timeout Kick",
    },
    timeoutSeconds: 600,
    sceneAction: "Mascote: Trocar Cena",
    scenes: [],
    sourceAction: "Mascote: Mutar Fonte",
    sources: [],
    replayAction: "Mascote: Salvar Replay",
  },
  search: {
    enabled: true,
    cooldownSeconds: 30,
    apiKey: "",
  },
  alerts: {
    enabled: true,
    follows: true,
    minBits: 100,
  },
  memory: {
    enabled: true,
    notes: true,
  },
  spontaneous: {
    enabled: false,
    intervalMinutes: 5,
  },
  obs: {
    enabled: false,
    host: "127.0.0.1",
    port: 4455,
    password: "",
  },
};

// First run (no config.json): optional features start OFF until the onboarding asks.
// DEFAULT_CONFIG stays untouched so existing files keep the same merge behavior.
function firstRunConfig(): Config {
  const config = structuredClone(DEFAULT_CONFIG);
  config.tts.enabled = false;
  config.voice.enabled = false;
  config.search.enabled = false;
  config.alerts.enabled = false;
  config.memory.enabled = false;
  config.memory.notes = false;
  config.spontaneous.enabled = false;
  config.obs.enabled = false;
  config.llm.profiles = normalizeProfiles(config.llm);
  return config;
}

function fail(message: string): never {
  throw new Error(`Configuração inválida: ${message}`);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function mergeSection<T extends object>(defaults: T, raw: unknown, name: string): T {
  if (raw === undefined) return { ...defaults };
  if (!isObject(raw)) fail(`${name} deve ser um objeto`);
  const base = defaults as Record<string, unknown>;
  const merged: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(raw)) {
    if (isObject(value) && isObject(base[key])) {
      merged[key] = mergeSection(base[key] as Record<string, unknown>, value, `${name}.${key}`);
    } else {
      merged[key] = value;
    }
  }
  return merged as T;
}

function requireInt(value: unknown, field: string, min: number, max?: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || (max !== undefined && value > max)) {
    fail(
      max !== undefined
        ? `${field} deve ser um inteiro entre ${min} e ${max}`
        : `${field} deve ser um inteiro maior ou igual a ${min}`,
    );
  }
  return value;
}

function requireNumber(value: unknown, field: string, min: number, max?: number): number {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < min ||
    (max !== undefined && value > max)
  ) {
    fail(
      max !== undefined
        ? `${field} deve ser um número entre ${min} e ${max}`
        : `${field} deve ser um número maior ou igual a ${min}`,
    );
  }
  return value;
}

function requireEnum<T extends string>(value: unknown, field: string, allowed: readonly T[]): T {
  if (typeof value !== "string" || !allowed.includes(value as T)) {
    fail(`${field} deve ser um de: ${allowed.join(", ")}`);
  }
  return value as T;
}

function requireColor(value: unknown, field: string): string {
  if (typeof value !== "string" || !/^#[0-9a-fA-F]{6}$/.test(value)) {
    fail(`${field} deve ser uma cor hexadecimal no formato #rrggbb`);
  }
  return value;
}

function requireString(value: unknown, field: string, optional = false): string {
  if (typeof value !== "string" || (!optional && value.trim() === "")) {
    fail(`${field} deve ser um texto${optional ? "" : " não vazio"}`);
  }
  return value;
}

function requireStringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    fail(`${field} deve ser uma lista de textos`);
  }
  return value as string[];
}

const MAX_VOICE_LIST_ITEMS = 30;
const MAX_VOICE_LIST_ITEM_CHARS = 100;

function requireNameList(value: unknown, field: string): string[] {
  const items = requireStringArray(value, field);
  if (items.length > MAX_VOICE_LIST_ITEMS) {
    fail(`${field} deve ter no máximo ${MAX_VOICE_LIST_ITEMS} itens`);
  }
  if (items.some((item) => item.length > MAX_VOICE_LIST_ITEM_CHARS)) {
    fail(`${field} deve ter itens de no máximo ${MAX_VOICE_LIST_ITEM_CHARS} caracteres`);
  }
  return items;
}

function trimNameList(value: unknown): unknown {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) return value;
  return (value as string[]).map((item) => item.trim()).filter((item) => item !== "");
}

function requireLlmUrl(value: unknown, field: string): string {
  const text = requireString(value, field);
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    fail(`${field} deve ser uma URL http(s) válida`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    fail(`${field} deve ser uma URL http(s) válida`);
  }
  if (parsed.username !== "" || parsed.password !== "") fail(`${field} não pode ter usuário ou senha`);
  return text;
}

export { requireLlmUrl };

function validateProfiles(profiles: LlmProfile[]): void {
  if (profiles.length > MAX_PROFILES) fail(`llm.profiles: o máximo é de ${MAX_PROFILES} perfis`);
  const ids = new Set<string>();
  const names = new Set<string>();
  profiles.forEach((profile, i) => {
    const field = `llm.profiles[${i}]`;
    requireString(profile.id, `${field}.id`);
    if (ids.has(profile.id)) fail(`${field}.id está repetido`);
    ids.add(profile.id);
    const name = requireString(profile.name, `${field}: o nome`);
    if (name.length > MAX_PROFILE_NAME_CHARS) {
      fail(`${field}: o nome deve ter no máximo ${MAX_PROFILE_NAME_CHARS} caracteres`);
    }
    if (names.has(name.toLowerCase())) fail(`${field}: o nome já está em outro perfil`);
    names.add(name.toLowerCase());
    requireLlmUrl(profile.baseUrl, `${field}.baseUrl`);
    requireString(profile.model, `${field}.model`);
    requireString(profile.apiKey, `${field}.apiKey`, true);
    if (profile.reasoningEffort !== undefined) {
      requireEnum(profile.reasoningEffort, `${field}.reasoningEffort`, REASONING_EFFORTS);
    }
  });
}

function validate(raw: Config): void {
  requireInt(raw.server.port, "server.port", 1, 65535);

  if (typeof raw.streamerbot.enabled !== "boolean") {
    fail("streamerbot.enabled deve ser true ou false");
  }
  requireString(raw.streamerbot.host, "streamerbot.host");
  requireInt(raw.streamerbot.port, "streamerbot.port", 1, 65535);
  requireString(raw.streamerbot.endpoint, "streamerbot.endpoint");
  requireString(raw.streamerbot.replyActions.twitch, "streamerbot.replyActions.twitch");
  requireString(raw.streamerbot.replyActions.youtube, "streamerbot.replyActions.youtube");
  requireString(raw.streamerbot.replyActions.kick, "streamerbot.replyActions.kick");

  requireLlmUrl(raw.llm.baseUrl, "llm.baseUrl");
  requireString(raw.llm.model, "llm.model");
  requireString(raw.llm.apiKey, "llm.apiKey", true);
  requireInt(raw.llm.timeoutMs, "llm.timeoutMs", 1);
  requireInt(raw.llm.maxTokens, "llm.maxTokens", 1);
  requireNumber(raw.llm.temperature, "llm.temperature", 0);
  if (raw.llm.reasoningEffort !== undefined) {
    if (
      typeof raw.llm.reasoningEffort !== "string" ||
      !REASONING_EFFORTS.includes(raw.llm.reasoningEffort as ReasoningEffort)
    ) {
      fail(`llm.reasoningEffort deve ser um de: ${REASONING_EFFORTS.join(", ")}`);
    }
  }

  validateProfiles(raw.llm.profiles ?? []);

  requireString(raw.bot.name, "bot.name");
  const triggers = requireStringArray(raw.bot.triggers, "bot.triggers");
  if (triggers.length === 0 || triggers.some((t) => t.trim() === "")) {
    fail("bot.triggers deve ser uma lista não vazia de textos não vazios");
  }
  requireStringArray(raw.bot.ignoreUsers, "bot.ignoreUsers");
  if (!BEHAVIORS.includes(raw.bot.behavior)) {
    fail("bot.behavior deve ser normal, acido ou carinhoso");
  }
  if (typeof raw.bot.replyInChat !== "boolean") {
    fail("bot.replyInChat deve ser true ou false");
  }
  if (typeof raw.bot.callByName !== "boolean") {
    fail("bot.callByName deve ser true ou false");
  }

  requireInt(raw.moderation.maxInputChars, "moderation.maxInputChars", 1);
  requireNumber(raw.moderation.userCooldownSec, "moderation.userCooldownSec", 0);
  requireNumber(raw.moderation.globalCooldownSec, "moderation.globalCooldownSec", 0);
  requireInt(raw.moderation.maxQueue, "moderation.maxQueue", 1);
  if (typeof raw.moderation.antiSpam !== "boolean") {
    fail("moderation.antiSpam deve ser true ou false");
  }
  requireStringArray(raw.moderation.blocklist, "moderation.blocklist");

  if (typeof raw.tts.enabled !== "boolean") {
    fail("tts.enabled deve ser true ou false");
  }
  if (!Object.hasOwn(TTS_PRESETS, raw.tts.preset)) {
    fail(`tts.preset deve ser um dos presets de voz: ${Object.keys(TTS_PRESETS).join(", ")}`);
  }

  requireEnum(raw.appearance.bubbleStyle, "appearance.bubbleStyle", [
    "pixel",
    "nuvem",
    "quadrinho",
    "minimalista",
  ]);
  requireEnum(raw.appearance.bubbleSide, "appearance.bubbleSide", ["direita", "esquerda"]);
  requireEnum(raw.appearance.font, "appearance.font", ["pixelify", "press-start", "vt323", "nunito"]);
  requireInt(raw.appearance.fontSize, "appearance.fontSize", 12, 48);
  requireColor(raw.appearance.textColor, "appearance.textColor");
  requireColor(raw.appearance.bubbleColor, "appearance.bubbleColor");
  requireColor(raw.appearance.borderColor, "appearance.borderColor");
  requireInt(raw.appearance.typingSpeed, "appearance.typingSpeed", 5, 120);
  requireNumber(raw.appearance.holdSeconds, "appearance.holdSeconds", 1, 30);
  requireInt(raw.appearance.mascotScale, "appearance.mascotScale", 1, 6);

  if (typeof raw.voice.enabled !== "boolean") {
    fail("voice.enabled deve ser true ou false");
  }
  requireString(raw.voice.listenAction, "voice.listenAction");
  requireString(raw.voice.clipAction, "voice.clipAction");
  requireString(raw.voice.timeoutActions.twitch, "voice.timeoutActions.twitch");
  requireString(raw.voice.timeoutActions.youtube, "voice.timeoutActions.youtube");
  requireString(raw.voice.timeoutActions.kick, "voice.timeoutActions.kick");
  requireInt(raw.voice.timeoutSeconds, "voice.timeoutSeconds", 1, 1209600);
  requireString(raw.voice.sceneAction, "voice.sceneAction");
  requireNameList(raw.voice.scenes, "voice.scenes");
  requireString(raw.voice.sourceAction, "voice.sourceAction");
  requireNameList(raw.voice.sources, "voice.sources");
  requireString(raw.voice.replayAction, "voice.replayAction");

  if (typeof raw.search.enabled !== "boolean") {
    fail("search.enabled deve ser true ou false");
  }
  requireInt(raw.search.cooldownSeconds, "search.cooldownSeconds", 5, 600);
  const searchKey = requireString(raw.search.apiKey, "search.apiKey", true);
  if (searchKey.length > 200) {
    fail("search.apiKey deve ter no máximo 200 caracteres");
  }
  if (/\s/.test(searchKey)) {
    fail("search.apiKey não deve conter espaços");
  }

  if (typeof raw.alerts.enabled !== "boolean") {
    fail("alerts.enabled deve ser true ou false");
  }
  if (typeof raw.alerts.follows !== "boolean") {
    fail("alerts.follows deve ser true ou false");
  }
  requireInt(raw.alerts.minBits, "alerts.minBits", 1, 1000000);

  if (typeof raw.memory.enabled !== "boolean") {
    fail("memory.enabled deve ser true ou false");
  }
  if (typeof raw.memory.notes !== "boolean") {
    fail("memory.notes deve ser true ou false");
  }

  if (typeof raw.spontaneous.enabled !== "boolean") {
    fail("spontaneous.enabled deve ser true ou false");
  }
  requireInt(raw.spontaneous.intervalMinutes, "spontaneous.intervalMinutes", 1, 60);

  if (typeof raw.obs.enabled !== "boolean") {
    fail("obs.enabled deve ser true ou false");
  }
  requireString(raw.obs.host, "obs.host");
  requireInt(raw.obs.port, "obs.port", 1, 65535);
  requireString(raw.obs.password, "obs.password", true);
}

// Keeps only the known profile fields; an old file (no profiles) becomes the "padrao" profile.
function normalizeProfiles(llm: Config["llm"]): LlmProfile[] {
  const list: unknown = llm.profiles ?? [];
  if (!Array.isArray(list)) fail("llm.profiles deve ser uma lista");
  const source: unknown[] =
    list.length > 0
      ? list
      : [
          {
            id: DEFAULT_PROFILE_ID,
            name: "Minha IA",
            baseUrl: llm.baseUrl,
            model: llm.model,
            apiKey: llm.apiKey,
            reasoningEffort: llm.reasoningEffort,
          },
        ];
  return source.map((item, i) => {
    if (!isObject(item)) fail(`llm.profiles[${i}] deve ser um objeto`);
    const profile = {
      id: item.id,
      name: typeof item.name === "string" ? item.name.trim() : item.name,
      baseUrl: item.baseUrl,
      model: item.model,
      apiKey: item.apiKey ?? "",
    } as LlmProfile;
    if (item.reasoningEffort !== undefined) profile.reasoningEffort = item.reasoningEffort as ReasoningEffort;
    return profile;
  });
}

/** The one place that fills the effective llm fields. `envKey` only reaches the "padrao" profile. */
function useActiveProfile(llm: Config["llm"], envKey = ""): void {
  const profiles = llm.profiles ?? [];
  const active = profiles.find((profile) => profile.id === llm.activeProfile) ?? profiles[0];
  if (active === undefined) return;
  llm.activeProfile = active.id;
  llm.baseUrl = active.baseUrl;
  llm.model = active.model;
  llm.apiKey = active.id === DEFAULT_PROFILE_ID && envKey !== "" ? envKey : active.apiKey;
  if (active.reasoningEffort === undefined) delete llm.reasoningEffort;
  else llm.reasoningEffort = active.reasoningEffort;
}

function mergeRaw(raw: Record<string, unknown>): Config {
  const merged: Config = {
    server: mergeSection(DEFAULT_CONFIG.server, raw.server, "server"),
    streamerbot: mergeSection(DEFAULT_CONFIG.streamerbot, raw.streamerbot, "streamerbot"),
    llm: mergeSection(DEFAULT_CONFIG.llm, raw.llm, "llm"),
    bot: mergeSection(DEFAULT_CONFIG.bot, raw.bot, "bot"),
    moderation: mergeSection(DEFAULT_CONFIG.moderation, raw.moderation, "moderation"),
    tts: mergeSection(DEFAULT_CONFIG.tts, raw.tts, "tts"),
    appearance: mergeSection(DEFAULT_CONFIG.appearance, raw.appearance, "appearance"),
    voice: mergeSection(DEFAULT_CONFIG.voice, raw.voice, "voice"),
    search: mergeSection(DEFAULT_CONFIG.search, raw.search, "search"),
    alerts: mergeSection(DEFAULT_CONFIG.alerts, raw.alerts, "alerts"),
    memory: mergeSection(DEFAULT_CONFIG.memory, raw.memory, "memory"),
    spontaneous: mergeSection(DEFAULT_CONFIG.spontaneous, raw.spontaneous, "spontaneous"),
    obs: mergeSection(DEFAULT_CONFIG.obs, raw.obs, "obs"),
  };
  // Only the known search fields are kept; the Tavily key is stored in config.json, trimmed.
  const rawSearchKey = merged.search.apiKey as unknown;
  merged.search = {
    enabled: merged.search.enabled,
    cooldownSeconds: merged.search.cooldownSeconds,
    apiKey: typeof rawSearchKey === "string" ? rawSearchKey.trim() : (rawSearchKey as string),
  };
  // Only the known alerts fields are kept.
  merged.alerts = {
    enabled: merged.alerts.enabled,
    follows: merged.alerts.follows,
    minBits: merged.alerts.minBits,
  };
  // Only the known memory fields are kept.
  merged.memory = { enabled: merged.memory.enabled, notes: merged.memory.notes };
  // Only the known spontaneous fields are kept.
  merged.spontaneous = {
    enabled: merged.spontaneous.enabled,
    intervalMinutes: merged.spontaneous.intervalMinutes,
  };
  // Only the known OBS fields are kept.
  merged.obs = {
    enabled: merged.obs.enabled,
    host: merged.obs.host,
    port: merged.obs.port,
    password: merged.obs.password,
  };
  merged.voice.scenes = trimNameList(merged.voice.scenes) as string[];
  merged.voice.sources = trimNameList(merged.voice.sources) as string[];
  if (isObject(raw.voice) && raw.voice.timeoutActions !== undefined) {
    merged.voice.timeoutActions = mergeSection(
      DEFAULT_CONFIG.voice.timeoutActions,
      raw.voice.timeoutActions,
      "voice.timeoutActions",
    );
  }
  if (isObject(raw.streamerbot)) {
    merged.streamerbot.replyActions = mergeSection(
      DEFAULT_CONFIG.streamerbot.replyActions,
      raw.streamerbot.replyActions,
      "streamerbot.replyActions",
    );
  }
  merged.llm.profiles = normalizeProfiles(merged.llm);
  useActiveProfile(merged.llm);
  // Legacy bot.personality now lives in personalidade.md; ignore it and drop it on save.
  delete (merged.bot as unknown as Record<string, unknown>).personality;
  return merged;
}

/** Env keys win in memory; they are never written to config.json. */
export function applyEnvKey(config: Config): void {
  useActiveProfile(config.llm, process.env.LLM_API_KEY ?? "");
  const envSearchKey = process.env.TAVILY_API_KEY;
  if (envSearchKey !== undefined && envSearchKey.trim() !== "") {
    config.search.apiKey = envSearchKey.trim();
  }
}

export function parseConfig(raw: unknown): Config {
  if (!isObject(raw)) {
    fail("o arquivo deve conter um objeto JSON");
  }
  const merged = mergeRaw(raw);
  validate(merged);
  return merged;
}

function readConfigText(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`Não foi possível ler o arquivo de configuração ${path}: ${(err as Error).message}`);
  }
}

function parseConfigText(text: string, path: string): Config {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new Error(`Configuração inválida: JSON malformado em ${path}: ${(err as Error).message}`);
  }
  if (!isObject(raw)) {
    throw new Error("Configuração inválida: o arquivo deve conter um objeto JSON");
  }
  const merged = mergeRaw(raw);
  validate(merged);
  applyEnvKey(merged);
  validate(merged);
  return merged;
}

export function loadConfig(path = "config.json"): Config {
  const text = readConfigText(path);
  if (text === null) {
    throw new Error(
      `Arquivo de configuração não encontrado: ${path}. Copie config.example.json para config.json e ajuste os valores.`,
    );
  }
  return parseConfigText(text, path);
}

export function loadConfigOrDefault(path = "config.json"): { config: Config; configured: boolean } {
  const text = readConfigText(path);
  if (text === null) {
    const config = firstRunConfig();
    applyEnvKey(config);
    validate(config);
    return { config, configured: false };
  }
  return { config: parseConfigText(text, path), configured: true };
}

function currentFileLlm(path: string): Record<string, unknown> {
  try {
    const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (isObject(raw) && isObject(raw.llm)) return raw.llm;
  } catch {
    // missing or malformed current file: nothing to preserve
  }
  return {};
}

/**
 * Short hash of what the general save writes, to refuse a stale panel tab. Keys, passwords, the AI
 * profiles and the live bot fields stay out: changing them must not block the next normal save.
 */
export function configRevision(config: Config): string {
  const { llm, bot, obs, search, ...rest } = config;
  const view = {
    ...rest,
    llm: { timeoutMs: llm.timeoutMs, maxTokens: llm.maxTokens, temperature: llm.temperature },
    bot: Object.fromEntries(Object.entries(bot).filter(([key]) => !(LIVE_BOT_FIELDS as readonly string[]).includes(key))),
    obs: { ...obs, password: "" },
    search: { ...search, apiKey: "" },
  };
  const sorted = JSON.stringify(view, (_, value) => (isObject(value) ? Object.fromEntries(Object.entries(value).sort()) : value));
  return createHash("sha256").update(sorted).digest("hex").slice(0, 16);
}

export function sameAddress(a: string, b: string): boolean {
  const clean = (url: string) => url.trim().replace(/\/+$/, "");
  return clean(a) === clean(b);
}

/**
 * The incoming llm section on top of the file's profiles: the loose baseUrl/model/apiKey apply to the
 * active profile (absent = unchanged), and profiles sent by the caller are ignored.
 */
function mergeIncomingLlm(path: string, incoming: Record<string, unknown>, clearApiKey: boolean) {
  const file = mergeSection(DEFAULT_CONFIG.llm, currentFileLlm(path), "llm");
  if (!REASONING_EFFORTS.includes(file.reasoningEffort as ReasoningEffort)) delete file.reasoningEffort;
  const profiles = normalizeProfiles(file);
  const active = profiles.find((profile) => profile.id === file.activeProfile) ?? profiles[0];
  const {
    activeProfile: _activeProfile,
    profiles: _profiles,
    baseUrl,
    model,
    apiKey,
    reasoningEffort,
    ...shared
  } = incoming;
  const next: Record<string, unknown> = { ...active };
  if (baseUrl !== undefined) next.baseUrl = baseUrl;
  if (model !== undefined) next.model = model;
  const same = typeof next.baseUrl === "string" && sameAddress(active.baseUrl, next.baseUrl);
  if (!same) delete next.reasoningEffort;
  if (reasoningEffort !== undefined) next.reasoningEffort = reasoningEffort;
  const typed = typeof apiKey === "string" ? apiKey.trim() : apiKey;
  next.apiKey = clearApiKey ? "" : typed === undefined || typed === "" ? (same ? active.apiKey : "") : typed;
  return { ...shared, activeProfile: active.id, profiles: profiles.map((p) => (p === active ? next : p)) };
}

function currentFileLiveFields(path: string): Record<string, unknown> {
  const kept: Record<string, unknown> = {};
  try {
    const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (isObject(raw) && isObject(raw.bot)) {
      for (const field of LIVE_BOT_FIELDS) {
        if (raw.bot[field] !== undefined) kept[field] = raw.bot[field];
      }
    }
  } catch {
    // missing or malformed current file: defaults apply
  }
  return kept;
}

function currentFileObsPassword(path: string): string {
  try {
    const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (isObject(raw) && isObject(raw.obs) && typeof raw.obs.password === "string") return raw.obs.password;
  } catch {
    // missing or malformed current file: no password to preserve
  }
  return "";
}

function currentFileSearchKey(path: string): string {
  try {
    const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (isObject(raw) && isObject(raw.search) && typeof raw.search.apiKey === "string") {
      return raw.search.apiKey.trim();
    }
  } catch {
    // missing or malformed current file: no key to preserve
  }
  return "";
}

export function saveConfig(
  path: string,
  input: unknown,
  clearApiKey: boolean,
  clearObsPassword = false,
  clearSearchKey = false,
): Config {
  const fileObsPassword = currentFileObsPassword(path);
  const fileSearchKey = currentFileSearchKey(path);
  const fileLiveFields = currentFileLiveFields(path);
  let blob: unknown = input;
  if (isObject(blob)) {
    const bot = blob.bot === undefined ? {} : blob.bot;
    if (isObject(bot)) blob = { ...blob, bot: { ...fileLiveFields, ...bot } };
  }
  if (isObject(blob)) {
    const withLlm: Record<string, unknown> = blob.llm === undefined ? { ...blob, llm: {} } : blob;
    blob = isObject(withLlm.llm)
      ? { ...withLlm, llm: mergeIncomingLlm(path, withLlm.llm, clearApiKey) }
      : withLlm;
  }
  if (isObject(blob)) {
    const withObs: Record<string, unknown> = blob.obs === undefined ? { ...blob, obs: {} } : blob;
    if (isObject(withObs.obs)) {
      const incoming = withObs.obs.password;
      const password =
        clearObsPassword ? "" : incoming === undefined || incoming === "" ? fileObsPassword : incoming;
      blob = { ...withObs, obs: { ...withObs.obs, password } };
    } else {
      blob = withObs;
    }
  }
  if (isObject(blob)) {
    const withSearch: Record<string, unknown> = blob.search === undefined ? { ...blob, search: {} } : blob;
    if (isObject(withSearch.search)) {
      const incoming = withSearch.search.apiKey;
      const incomingKey =
        incoming === undefined || (typeof incoming === "string" && incoming.trim() === "") ? undefined : incoming;
      const key = clearSearchKey ? "" : incomingKey === undefined ? fileSearchKey : incomingKey;
      blob = { ...withSearch, search: { ...withSearch.search, apiKey: key } };
    } else {
      blob = withSearch;
    }
  }
  const cfg = parseConfig(blob);
  writeConfigFile(path, cfg);
  return cfg;
}

/** Reading or writing config.json failed; the message has local paths and is only for the log. */
export class ConfigFileError extends Error {}

// The effective llm fields are not written: the file only has the profiles (and never an env key).
function writeConfigFile(path: string, config: Config): void {
  const { timeoutMs, maxTokens, temperature, activeProfile, profiles } = config.llm;
  const file = { ...config, llm: { timeoutMs, maxTokens, temperature, activeProfile, profiles } };
  try {
    const tmp = `${path}.tmp`;
    writeFileSync(tmp, JSON.stringify(file, null, 2) + "\n", "utf8");
    renameSync(tmp, path);
  } catch (err) {
    throw new ConfigFileError(err instanceof Error ? err.message : String(err));
  }
}

/** Changes the saved profiles, starting from the file (not from memory, which may hold env keys). */
export function updateProfiles(path: string, change: (llm: ProfiledLlm) => void): Config {
  let config: Config;
  try {
    config = parseConfig(JSON.parse(readFileSync(path, "utf8")));
  } catch (err) {
    throw new ConfigFileError(err instanceof Error ? err.message : String(err));
  }
  change(config.llm as ProfiledLlm);
  useActiveProfile(config.llm);
  validate(config);
  writeConfigFile(path, config);
  return config;
}

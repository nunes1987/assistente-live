interface LogEntry {
  time: string;
  kind: "in" | "out" | "drop" | "error" | "voice";
  platform: string;
  user: string;
  text: string;
}

type SbStatus = "disabled" | "connecting" | "connected" | "disconnected";
type ObsStatus = "disabled" | "connecting" | "ok" | "auth_failed" | "offline";
type PainelSecaoId = "ao-vivo" | "personalidade" | "memoria" | "configuracoes" | "ajuda";
type PainelLogFiltro = "all" | "in" | "out" | "drop" | "error";
type PainelMascoteExpr = "neutro" | "feliz" | "bravo" | "pensando";

interface StateResponse {
  muted: boolean;
  afk?: boolean;
  log: LogEntry[];
  configured?: boolean;
  streamerbot?: SbStatus;
  obs?: ObsStatus;
}

interface ConfigData {
  server: { port: number };
  streamerbot: {
    enabled: boolean;
    host: string;
    port: number;
    endpoint: string;
    replyActions: { twitch: string; youtube: string; kick: string };
  };
  llm: {
    baseUrl: string;
    model: string;
    apiKey: string;
    timeoutMs: number;
    maxTokens: number;
    temperature: number;
  };
  bot: {
    name: string;
    triggers: string[];
    ignoreUsers: string[];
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
    preset: string;
  };
  voice: {
    enabled: boolean;
    listenAction: string;
    clipAction: string;
    timeoutActions: { twitch: string; youtube: string; kick: string };
    timeoutSeconds: number;
    sceneAction: string;
    scenes: string[];
    sourceAction: string;
    sources: string[];
    replayAction: string;
  };
  search: {
    enabled: boolean;
    cooldownSeconds: number;
  };
  alerts: {
    enabled: boolean;
    follows: boolean;
    minBits: number;
  };
  memory: {
    enabled: boolean;
    notes: boolean;
  };
  spontaneous: {
    enabled: boolean;
    intervalMinutes: number;
  };
  obs: {
    enabled: boolean;
    host: string;
    port: number;
    password: string;
  };
  appearance: PanelAppearance;
}

interface ViewerEntry {
  key: string;
  platform: string;
  userId: string;
  user: string;
  firstSeen: number;
  lastSeen: number;
  lives: number;
  messages: number;
  notes: string[];
}

interface PanelAppearance {
  bubbleStyle: string;
  bubbleSide: string;
  font: string;
  fontSize: number;
  textColor: string;
  bubbleColor: string;
  borderColor: string;
  typingSpeed: number;
  holdSeconds: number;
  mascotScale: number;
}

interface ConfigResponse {
  config: ConfigData;
  hasApiKey: boolean;
  hasObsPassword?: boolean;
  apiKeyFromEnv: boolean;
  searchKeyFromEnv: boolean;
  configured: boolean;
}

interface Preset {
  baseUrl: string;
  model?: string;
}

const PRESETS: Record<string, Preset> = {
  ollama: { baseUrl: "http://127.0.0.1:11434/v1", model: "qwen3:4b" },
  openrouter: { baseUrl: "https://openrouter.ai/api/v1" },
  groq: { baseUrl: "https://api.groq.com/openai/v1" },
  openai: { baseUrl: "https://api.openai.com/v1" },
};

const KIND_LABELS: Record<LogEntry["kind"], string> = {
  in: "recebido",
  out: "resposta",
  drop: "descartado",
  error: "erro",
  voice: "voz",
};

const SB_LABELS: Record<SbStatus, string> = {
  disabled: "Streamer.bot: desligado",
  connecting: "Streamer.bot: conectando…",
  connected: "Streamer.bot: conectado",
  disconnected: "Streamer.bot: desconectado",
};

const SB_DOT_CLASS: Record<SbStatus, string> = {
  disabled: "dot-off",
  connecting: "dot-warn",
  connected: "dot-on",
  disconnected: "dot-error",
};

const OBS_LABELS: Record<ObsStatus, string> = {
  disabled: "OBS: desligado",
  connecting: "OBS: conectando…",
  ok: "OBS: conectado",
  auth_failed: "OBS: senha recusada",
  offline: "OBS: sem conexão",
};

const OBS_DOT_CLASS: Record<ObsStatus, string> = {
  disabled: "dot-off",
  connecting: "dot-warn",
  ok: "dot-on",
  auth_failed: "dot-error",
  offline: "dot-error",
};

const TTS_AUDIO_PATH = /^\/audio\/[0-9a-f-]{36}\.mp3$/;
const MAX_PERSONA_CHARS = 8000;
const REFRESH_MS = 2000;
const RESTART_POLL_MS = 1000;
const RESTART_POLL_ATTEMPTS = 30;

function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Elemento do painel não encontrado: ${id}`);
  return el as T;
}

const muteInput = byId<HTMLInputElement>("mute");
const muteStatus = byId<HTMLParagraphElement>("mute-state");
const afkInput = byId<HTMLInputElement>("afk");
const afkStatus = byId<HTMLParagraphElement>("afk-state");
const testForm = byId<HTMLFormElement>("test-form");
const userInput = byId<HTMLInputElement>("test-user");
const textInput = byId<HTMLTextAreaElement>("test-text");
const testStatus = byId<HTMLParagraphElement>("test-status");
const logList = byId<HTMLUListElement>("log");

const sbDot = byId<HTMLSpanElement>("sb-dot");
const sbStatusText = byId<HTMLSpanElement>("sb-status");
const aiStatusText = byId<HTMLSpanElement>("ai-status");
const obsDot = byId<HTMLSpanElement>("obs-dot");
const obsStatusText = byId<HTMLSpanElement>("obs-status");
const welcomeCard = byId<HTMLElement>("welcome-card");
const overlayUrlEl = byId<HTMLElement>("overlay-url");
const copyButton = byId<HTMLButtonElement>("copy-overlay-url");
const copyStatus = byId<HTMLSpanElement>("copy-status");

const configForm = byId<HTMLFormElement>("config-form");
const sbEnabled = byId<HTMLInputElement>("sb-enabled");
const sbHost = byId<HTMLInputElement>("sb-host");
const sbPort = byId<HTMLInputElement>("sb-port");
const sbEndpoint = byId<HTMLInputElement>("sb-endpoint");
const actionTwitch = byId<HTMLInputElement>("sb-action-twitch");
const actionYoutube = byId<HTMLInputElement>("sb-action-youtube");
const actionKick = byId<HTMLInputElement>("sb-action-kick");
const presetSelect = byId<HTMLSelectElement>("llm-preset");
const llmBaseUrl = byId<HTMLInputElement>("llm-base-url");
const llmModel = byId<HTMLInputElement>("llm-model");
const apiKeyInput = byId<HTMLInputElement>("llm-api-key");
const clearKeyInput = byId<HTMLInputElement>("llm-clear-key");
const keyNote = byId<HTMLParagraphElement>("llm-key-note");
const llmTimeout = byId<HTMLInputElement>("llm-timeout");
const llmMaxTokens = byId<HTMLInputElement>("llm-max-tokens");
const llmTemperature = byId<HTMLInputElement>("llm-temperature");
const botName = byId<HTMLInputElement>("bot-name");
const botTriggers = byId<HTMLInputElement>("bot-triggers");
const botIgnore = byId<HTMLInputElement>("bot-ignore");
const personaForm = byId<HTMLFormElement>("persona-form");
const personaText = byId<HTMLTextAreaElement>("persona-text");
const personaCount = byId<HTMLParagraphElement>("persona-count");
const savePersonaButton = byId<HTMLButtonElement>("save-persona");
const personaStatus = byId<HTMLParagraphElement>("persona-status");
const modMaxChars = byId<HTMLInputElement>("mod-max-chars");
const modUserCooldown = byId<HTMLInputElement>("mod-user-cooldown");
const modGlobalCooldown = byId<HTMLInputElement>("mod-global-cooldown");
const modMaxQueue = byId<HTMLInputElement>("mod-max-queue");
const modAntiSpam = byId<HTMLInputElement>("mod-anti-spam");
const modBlocklist = byId<HTMLTextAreaElement>("mod-blocklist");
const ttsEnabled = byId<HTMLInputElement>("tts-enabled");
const ttsPreset = byId<HTMLSelectElement>("tts-preset");
const ttsTestButton = byId<HTMLButtonElement>("test-tts");
const ttsTestResult = byId<HTMLParagraphElement>("tts-test-result");
const voiceEnabled = byId<HTMLInputElement>("voice-enabled");
const voiceListenAction = byId<HTMLInputElement>("voice-listen-action");
const voiceClipAction = byId<HTMLInputElement>("voice-clip-action");
const voiceTimeoutTwitch = byId<HTMLInputElement>("voice-timeout-twitch");
const voiceTimeoutYoutube = byId<HTMLInputElement>("voice-timeout-youtube");
const voiceTimeoutKick = byId<HTMLInputElement>("voice-timeout-kick");
const voiceTimeoutSeconds = byId<HTMLInputElement>("voice-timeout-seconds");
const voiceSceneAction = byId<HTMLInputElement>("voice-scene-action");
const voiceSourceAction = byId<HTMLInputElement>("voice-source-action");
const voiceReplayAction = byId<HTMLInputElement>("voice-replay-action");
const voiceScenes = byId<HTMLTextAreaElement>("voice-scenes");
const voiceSources = byId<HTMLTextAreaElement>("voice-sources");
const alertsEnabled = byId<HTMLInputElement>("alerts-enabled");
const alertsFollows = byId<HTMLInputElement>("alerts-follows");
const alertsMinBits = byId<HTMLInputElement>("alerts-min-bits");
const testAlertButton = byId<HTMLButtonElement>("test-alert");
const alertTestResult = byId<HTMLParagraphElement>("alert-test-result");
const searchEnabled = byId<HTMLInputElement>("search-enabled");
const searchCooldown = byId<HTMLInputElement>("search-cooldown");
const searchKeyStatus = byId<HTMLParagraphElement>("search-key-status");
const memoryEnabled = byId<HTMLInputElement>("memory-enabled");
const memoryNotes = byId<HTMLInputElement>("memory-notes");
const spontaneousEnabled = byId<HTMLInputElement>("spontaneous-enabled");
const spontaneousInterval = byId<HTMLInputElement>("spontaneous-interval");
const obsEnabled = byId<HTMLInputElement>("obs-enabled");
const obsHost = byId<HTMLInputElement>("obs-host");
const obsPort = byId<HTMLInputElement>("obs-port");
const obsPassword = byId<HTMLInputElement>("obs-password");
const obsClearPassword = byId<HTMLInputElement>("obs-clear-password");
const viewersRefreshButton = byId<HTMLButtonElement>("viewers-refresh");
const viewersClearButton = byId<HTMLButtonElement>("viewers-clear");
const viewersStatus = byId<HTMLParagraphElement>("viewers-status");
const viewersBody = byId<HTMLTableSectionElement>("viewers-body");
const voiceListenButton = byId<HTMLButtonElement>("voice-listen");
const voiceStatus = byId<HTMLParagraphElement>("voice-status");
const voiceTranscript = byId<HTMLSpanElement>("voice-transcript");
const voiceOutcome = byId<HTMLSpanElement>("voice-outcome");
const serverPort = byId<HTMLInputElement>("server-port");
const appBubbleStyle = byId<HTMLSelectElement>("app-bubble-style");
const appBubbleSide = byId<HTMLSelectElement>("app-bubble-side");
const appFont = byId<HTMLSelectElement>("app-font");
const appFontSize = byId<HTMLInputElement>("app-font-size");
const appTextColor = byId<HTMLInputElement>("app-text-color");
const appBubbleColor = byId<HTMLInputElement>("app-bubble-color");
const appBorderColor = byId<HTMLInputElement>("app-border-color");
const appTypingSpeed = byId<HTMLInputElement>("app-typing-speed");
const appTypingSpeedRange = byId<HTMLInputElement>("app-typing-speed-range");
const appHoldSeconds = byId<HTMLInputElement>("app-hold-seconds");
const appMascotScale = byId<HTMLInputElement>("app-mascot-scale");
const previewStage = byId<HTMLDivElement>("app-preview");
const previewBalloon = byId<HTMLDivElement>("app-preview-balloon");
const testLlmButton = byId<HTMLButtonElement>("test-llm");
const saveButton = byId<HTMLButtonElement>("save-config");
const llmTestResult = byId<HTMLParagraphElement>("llm-test-result");
const configStatus = byId<HTMLParagraphElement>("config-status");

const themeToggle = byId<HTMLButtonElement>("theme-toggle");
const painelMascotImg = byId<HTMLImageElement>("mascot-img");
const assistantNameEl = byId<HTMLParagraphElement>("assistant-name");
const mascotMoodEl = byId<HTMLParagraphElement>("mascot-mood");
const showWelcomeButton = byId<HTMLButtonElement>("show-welcome");
const painelNavLinks = Array.from(document.querySelectorAll<HTMLAnchorElement>("#panel-nav a"));
const painelChips = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-log-filter]"));

const PAINEL_SECOES: PainelSecaoId[] = ["ao-vivo", "personalidade", "memoria", "configuracoes", "ajuda"];
const PAINEL_TEMA_KEY = "painel-tema";
const PAINEL_NOME_PADRAO = "Seu assistente";
const PAINEL_MS_RECENTE = 20000;
const PAINEL_MOODS: Record<PainelMascoteExpr, string> = {
  neutro: "primeiro uso · configure o assistente",
  feliz: "feliz · pronto para a live",
  pensando: "pensando · respondendo…",
  bravo: "com problema · confira o registro",
};

let lastLogKey = "";
let modelName = "";
let configuredFlag = true;
let painelTema: "dark" | "light" = "dark";
let painelNome = PAINEL_NOME_PADRAO;
let painelMascote: PainelMascoteExpr = "neutro";
let painelLogFiltro: PainelLogFiltro = "all";
let painelBoasVindasFixas = false;

function setStatus(el: HTMLElement, text: string, kind: "ok" | "error" | "" = ""): void {
  el.textContent = text;
  el.classList.remove("ok", "error");
  if (kind) el.classList.add(kind);
}

function renderMute(muted: boolean): void {
  muteInput.checked = muted;
  muteStatus.textContent = muted ? "Estado: silenciado" : "Estado: ativo";
}

function renderAfk(afk: boolean): void {
  afkInput.checked = afk;
  afkStatus.textContent = afk ? "Estado AFK: ligado" : "Estado AFK: desligado";
}

function formatTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleTimeString("pt-BR");
}

function renderLog(entries: LogEntry[]): void {
  const visiveis = painelLogFiltro === "all" ? entries : entries.filter((entry) => entry.kind === painelLogFiltro);
  const key = JSON.stringify([painelLogFiltro, visiveis]);
  if (key === lastLogKey) return;
  lastLogKey = key;

  logList.textContent = "";
  if (visiveis.length === 0) {
    const empty = document.createElement("li");
    empty.className = "empty";
    empty.textContent =
      entries.length === 0 ? "Nenhuma mensagem ainda." : "Nada por aqui com este filtro.";
    logList.appendChild(empty);
    return;
  }

  for (const entry of visiveis) {
    const item = document.createElement("li");
    item.className = `kind-${entry.kind}`;

    const meta = document.createElement("span");
    meta.className = "meta";
    meta.textContent = formatTime(entry.time);

    const who = document.createElement("span");
    who.className = "log-who";
    who.textContent = `${entry.platform} · ${entry.user}:`;

    const text = document.createElement("span");
    text.className = "log-text";
    text.textContent = entry.text;

    const tag = document.createElement("span");
    tag.className = "tag";
    tag.textContent = KIND_LABELS[entry.kind] ?? entry.kind;

    item.appendChild(meta);
    item.appendChild(who);
    item.appendChild(text);
    item.appendChild(tag);
    logList.appendChild(item);
  }
  logList.scrollTop = logList.scrollHeight;
}

function renderSbStatus(status: SbStatus): void {
  sbStatusText.textContent = SB_LABELS[status] ?? `Streamer.bot: ${status}`;
  sbDot.className = `dot ${SB_DOT_CLASS[status] ?? "dot-off"}`;
}

function renderObsStatus(status: ObsStatus): void {
  obsStatusText.textContent = OBS_LABELS[status] ?? `OBS: ${status}`;
  obsDot.className = `dot ${OBS_DOT_CLASS[status] ?? "dot-off"}`;
}

function renderAiStatus(): void {
  if (modelName === "") {
    aiStatusText.textContent = "IA: …";
    return;
  }
  aiStatusText.textContent = configuredFlag ? `IA: ${modelName}` : `IA: não configurada (padrão: ${modelName})`;
}

function normalizeUrl(url: string): string {
  return url.trim().replace(/\/+$/, "").toLowerCase();
}

function fillForm(data: ConfigResponse): void {
  const c = data.config;
  sbEnabled.checked = c.streamerbot.enabled;
  sbHost.value = c.streamerbot.host;
  sbPort.value = String(c.streamerbot.port);
  sbEndpoint.value = c.streamerbot.endpoint;
  actionTwitch.value = c.streamerbot.replyActions.twitch;
  actionYoutube.value = c.streamerbot.replyActions.youtube;
  actionKick.value = c.streamerbot.replyActions.kick;

  const url = normalizeUrl(c.llm.baseUrl);
  const presetKey = Object.keys(PRESETS).find((key) => normalizeUrl(PRESETS[key].baseUrl) === url) ?? "custom";
  presetSelect.value = presetKey;
  llmBaseUrl.value = c.llm.baseUrl;
  llmModel.value = c.llm.model;
  apiKeyInput.value = "";
  clearKeyInput.checked = false;
  if (data.apiKeyFromEnv) {
    keyNote.textContent = "A variável de ambiente LLM_API_KEY está definida e tem prioridade sobre a chave do arquivo.";
    keyNote.hidden = false;
  } else if (data.hasApiKey) {
    keyNote.textContent = "Há uma chave salva no arquivo; deixe o campo em branco para mantê-la.";
    keyNote.hidden = false;
  } else {
    keyNote.textContent = "";
    keyNote.hidden = true;
  }
  llmTimeout.value = String(c.llm.timeoutMs);
  llmMaxTokens.value = String(c.llm.maxTokens);
  llmTemperature.value = String(c.llm.temperature);

  botName.value = c.bot.name;
  painelDefinirNome(c.bot.name);
  botTriggers.value = c.bot.triggers.join(", ");
  botIgnore.value = c.bot.ignoreUsers.join(", ");

  modMaxChars.value = String(c.moderation.maxInputChars);
  modUserCooldown.value = String(c.moderation.userCooldownSec);
  modGlobalCooldown.value = String(c.moderation.globalCooldownSec);
  modMaxQueue.value = String(c.moderation.maxQueue);
  modAntiSpam.checked = c.moderation.antiSpam;
  modBlocklist.value = c.moderation.blocklist.join("\n");

  ttsEnabled.checked = c.tts.enabled;
  ttsPreset.value = c.tts.preset;

  voiceEnabled.checked = c.voice.enabled;
  voiceListenAction.value = c.voice.listenAction;
  voiceClipAction.value = c.voice.clipAction;
  voiceTimeoutTwitch.value = c.voice.timeoutActions.twitch;
  voiceTimeoutYoutube.value = c.voice.timeoutActions.youtube;
  voiceTimeoutKick.value = c.voice.timeoutActions.kick;
  voiceTimeoutSeconds.value = String(c.voice.timeoutSeconds);
  voiceSceneAction.value = c.voice.sceneAction;
  voiceSourceAction.value = c.voice.sourceAction;
  voiceReplayAction.value = c.voice.replayAction;
  voiceScenes.value = c.voice.scenes.join("\n");
  voiceSources.value = c.voice.sources.join("\n");

  alertsEnabled.checked = c.alerts.enabled;
  alertsFollows.checked = c.alerts.follows;
  alertsMinBits.value = String(c.alerts.minBits);

  memoryEnabled.checked = c.memory?.enabled !== false;
  memoryNotes.checked = c.memory?.notes !== false;

  spontaneousEnabled.checked = c.spontaneous?.enabled === true;
  spontaneousInterval.value = String(c.spontaneous?.intervalMinutes ?? 5);

  obsEnabled.checked = c.obs?.enabled === true;
  obsHost.value = c.obs?.host ?? "127.0.0.1";
  obsPort.value = String(c.obs?.port ?? 4455);
  obsPassword.value = "";
  obsClearPassword.checked = false;

  searchEnabled.checked = c.search.enabled;
  searchCooldown.value = String(c.search.cooldownSeconds);
  searchKeyStatus.textContent = data.searchKeyFromEnv
    ? "Chave Tavily: detectada"
    : "Chave Tavily não encontrada: defina TAVILY_API_KEY e reinicie";

  serverPort.value = String(c.server.port);

  appBubbleStyle.value = c.appearance.bubbleStyle;
  appBubbleSide.value = c.appearance.bubbleSide === "esquerda" ? "esquerda" : "direita";
  appFont.value = c.appearance.font;
  appFontSize.value = String(c.appearance.fontSize);
  appTextColor.value = c.appearance.textColor;
  appBubbleColor.value = c.appearance.bubbleColor;
  appBorderColor.value = c.appearance.borderColor;
  appTypingSpeed.value = String(c.appearance.typingSpeed);
  appTypingSpeedRange.value = String(c.appearance.typingSpeed);
  appHoldSeconds.value = String(c.appearance.holdSeconds);
  appMascotScale.value = String(c.appearance.mascotScale);
  renderPreview();

  modelName = c.llm.model;
  configuredFlag = data.configured;
  painelAtualizarBoasVindas();
  renderAiStatus();
}

function num(input: HTMLInputElement): number {
  const raw = input.value.trim();
  return raw === "" ? Number.NaN : Number(raw);
}

function csv(input: HTMLInputElement): string[] {
  return input.value
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item !== "");
}

function lines(input: HTMLTextAreaElement): string[] {
  return input.value
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter((item) => item !== "");
}

function buildConfig(): ConfigData {
  return {
    server: { port: num(serverPort) },
    streamerbot: {
      enabled: sbEnabled.checked,
      host: sbHost.value.trim(),
      port: num(sbPort),
      endpoint: sbEndpoint.value.trim(),
      replyActions: {
        twitch: actionTwitch.value.trim(),
        youtube: actionYoutube.value.trim(),
        kick: actionKick.value.trim(),
      },
    },
    llm: {
      baseUrl: llmBaseUrl.value.trim(),
      model: llmModel.value.trim(),
      apiKey: apiKeyInput.value.trim(),
      timeoutMs: num(llmTimeout),
      maxTokens: num(llmMaxTokens),
      temperature: num(llmTemperature),
    },
    bot: {
      name: botName.value.trim(),
      triggers: csv(botTriggers),
      ignoreUsers: csv(botIgnore),
    },
    moderation: {
      maxInputChars: num(modMaxChars),
      userCooldownSec: num(modUserCooldown),
      globalCooldownSec: num(modGlobalCooldown),
      maxQueue: num(modMaxQueue),
      antiSpam: modAntiSpam.checked,
      blocklist: lines(modBlocklist),
    },
    tts: {
      enabled: ttsEnabled.checked,
      preset: ttsPreset.value,
    },
    voice: {
      enabled: voiceEnabled.checked,
      listenAction: voiceListenAction.value.trim(),
      clipAction: voiceClipAction.value.trim(),
      timeoutActions: {
        twitch: voiceTimeoutTwitch.value.trim(),
        youtube: voiceTimeoutYoutube.value.trim(),
        kick: voiceTimeoutKick.value.trim(),
      },
      timeoutSeconds: num(voiceTimeoutSeconds),
      sceneAction: voiceSceneAction.value.trim(),
      scenes: lines(voiceScenes),
      sourceAction: voiceSourceAction.value.trim(),
      sources: lines(voiceSources),
      replayAction: voiceReplayAction.value.trim(),
    },
    search: {
      enabled: searchEnabled.checked,
      cooldownSeconds: num(searchCooldown),
    },
    alerts: {
      enabled: alertsEnabled.checked,
      follows: alertsFollows.checked,
      minBits: num(alertsMinBits),
    },
    memory: {
      enabled: memoryEnabled.checked,
      notes: memoryNotes.checked,
    },
    spontaneous: {
      enabled: spontaneousEnabled.checked,
      intervalMinutes: num(spontaneousInterval),
    },
    obs: {
      enabled: obsEnabled.checked,
      host: obsHost.value.trim(),
      port: num(obsPort),
      password: obsPassword.value,
    },
    appearance: {
      bubbleStyle: appBubbleStyle.value,
      bubbleSide: appBubbleSide.value,
      font: appFont.value,
      fontSize: num(appFontSize),
      textColor: appTextColor.value,
      bubbleColor: appBubbleColor.value,
      borderColor: appBorderColor.value,
      typingSpeed: num(appTypingSpeed),
      holdSeconds: num(appHoldSeconds),
      mascotScale: num(appMascotScale),
    },
  };
}

const PREVIEW_STYLES = ["pixel", "nuvem", "quadrinho", "minimalista"];
const PREVIEW_FONTS: Record<string, string> = {
  pixelify: '"Pixelify Sans", "Segoe UI", system-ui, sans-serif',
  "press-start": '"Press Start 2P", monospace',
  vt323: '"VT323", monospace',
  nunito: '"Nunito", "Segoe UI", system-ui, sans-serif',
};
const PREVIEW_DEFAULTS = {
  fontSize: 20,
  typingSpeed: 30,
  mascotScale: 3,
};
let previewTimer: ReturnType<typeof setTimeout> | null = null;

function previewNumber(value: string, min: number, max: number, fallback: number): number {
  const parsed = Number(value.trim());
  if (value.trim() === "" || !Number.isFinite(parsed) || parsed < min || parsed > max) return fallback;
  return parsed;
}

function restartPreviewTyping(speed: number): void {
  if (previewTimer !== null) {
    clearTimeout(previewTimer);
    previewTimer = null;
  }
  const chars = Array.from(`Oi! Eu sou ${painelNome} 🌱`);
  let index = 0;
  previewBalloon.textContent = "";
  previewBalloon.classList.remove("hidden");
  const interval = 1000 / speed;
  const typeNext = (): void => {
    index++;
    previewBalloon.textContent = chars.slice(0, index).join("");
    if (index < chars.length) previewTimer = setTimeout(typeNext, interval);
  };
  previewTimer = setTimeout(typeNext, interval);
}

function renderPreview(): void {
  const bubbleStyle = PREVIEW_STYLES.includes(appBubbleStyle.value) ? appBubbleStyle.value : "pixel";
  const fontFamily = PREVIEW_FONTS[appFont.value] ?? PREVIEW_FONTS.pixelify;
  const fontSize = previewNumber(appFontSize.value, 12, 48, PREVIEW_DEFAULTS.fontSize);
  const typingSpeed = previewNumber(appTypingSpeed.value, 5, 120, PREVIEW_DEFAULTS.typingSpeed);
  const mascotScale = previewNumber(appMascotScale.value, 1, 6, PREVIEW_DEFAULTS.mascotScale);

  previewStage.style.setProperty("--bubble-bg", appBubbleColor.value || "#fffdf5");
  previewStage.style.setProperty("--bubble-fg", appTextColor.value || "#1b1f2a");
  previewStage.style.setProperty("--bubble-border", appBorderColor.value || "#2b3a2e");
  previewStage.style.setProperty("--bubble-font-size", `${fontSize}px`);
  previewStage.style.setProperty("--bubble-font", fontFamily);
  previewStage.style.setProperty("--mascot-w", `${101 * mascotScale}px`);
  previewStage.style.setProperty("--mascot-h", `${170 * mascotScale}px`);
  for (const name of PREVIEW_STYLES) {
    previewBalloon.classList.toggle(`balloon--${name}`, name === bubbleStyle);
  }
  previewStage.classList.toggle("stage--esquerda", appBubbleSide.value === "esquerda");
  restartPreviewTyping(typingSpeed);
}

appTypingSpeedRange.addEventListener("input", () => {
  appTypingSpeed.value = appTypingSpeedRange.value;
  renderPreview();
});
appTypingSpeed.addEventListener("input", () => {
  if (appTypingSpeed.value.trim() !== "") appTypingSpeedRange.value = appTypingSpeed.value;
  renderPreview();
});
for (const input of [
  appBubbleStyle,
  appBubbleSide,
  appFont,
  appFontSize,
  appTextColor,
  appBubbleColor,
  appBorderColor,
  appHoldSeconds,
  appMascotScale,
]) {
  input.addEventListener("input", renderPreview);
  input.addEventListener("change", renderPreview);
}

async function waitForServer(panelUrl: string): Promise<void> {
  const stateUrl = new URL("/api/state", panelUrl).toString();
  for (let attempt = 0; attempt < RESTART_POLL_ATTEMPTS; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, RESTART_POLL_MS));
    try {
      // no-cors works across ports without CORS headers; resolving means the new server answered.
      await fetch(stateUrl, { mode: "no-cors", cache: "no-store" });
      return;
    } catch {
      // still restarting
    }
  }
}

async function refresh(): Promise<void> {
  try {
    const response = await fetch("/api/state");
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const state = (await response.json()) as StateResponse;
    renderMute(Boolean(state.muted));
    renderAfk(Boolean(state.afk));
    const entries = state.log ?? [];
    renderLog(entries);
    const lastVoice = [...entries].reverse().find((entry) => entry.kind === "voice");
    if (lastVoice) {
      const sep = lastVoice.text.indexOf(" => ");
      voiceTranscript.textContent = sep >= 0 ? lastVoice.text.slice(0, sep) : lastVoice.text;
      voiceOutcome.textContent = sep >= 0 ? lastVoice.text.slice(sep + 4) : "—";
    }
    if (state.streamerbot) renderSbStatus(state.streamerbot);
    if (state.obs) renderObsStatus(state.obs);
    if (typeof state.configured === "boolean") {
      configuredFlag = state.configured;
      painelAtualizarBoasVindas();
      renderAiStatus();
    }
    painelAtualizarMascote(entries, state);
  } catch {
    // server offline or restarting; next tick tries again
  }
}

function showConfigError(message: string): void {
  setStatus(configStatus, message, "error");
}

async function loadConfig(): Promise<void> {
  try {
    const response = await fetch("/api/config");
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = (await response.json()) as ConfigResponse;
    fillForm(data);
  } catch {
    showConfigError("Não foi possível carregar a configuração.");
  }
}

overlayUrlEl.textContent = `${location.origin}/overlay`;

copyButton.addEventListener("click", async () => {
  const url = `${location.origin}/overlay`;
  try {
    await navigator.clipboard.writeText(url);
    copyStatus.textContent = "Copiado!";
  } catch {
    copyStatus.textContent = "Não foi possível copiar; selecione a URL manualmente.";
  }
});

presetSelect.addEventListener("change", () => {
  const preset = PRESETS[presetSelect.value];
  if (!preset) return;
  llmBaseUrl.value = preset.baseUrl;
  if (preset.model) llmModel.value = preset.model;
});

muteInput.addEventListener("change", async () => {
  const muted = muteInput.checked;
  try {
    const response = await fetch("/api/mute", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ muted }),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = (await response.json()) as { muted: boolean };
    renderMute(data.muted);
  } catch {
    setStatus(muteStatus, "Não foi possível alterar o mudo.", "error");
    void refresh();
  }
});

afkInput.addEventListener("change", async () => {
  const afk = afkInput.checked;
  try {
    const response = await fetch("/api/afk", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ afk }),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = (await response.json()) as { afk: boolean };
    renderAfk(data.afk);
  } catch {
    setStatus(afkStatus, "Não foi possível alterar o modo AFK.", "error");
    void refresh();
  }
});

testForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const user = userInput.value;
  const text = textInput.value;
  try {
    const response = await fetch("/api/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ user, text }),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    setStatus(testStatus, "Teste enviado.", "ok");
    textInput.value = "";
    void refresh();
  } catch {
    setStatus(testStatus, "Não foi possível enviar o teste.", "error");
  }
});

testLlmButton.addEventListener("click", async () => {
  setStatus(llmTestResult, "Testando…");
  testLlmButton.disabled = true;
  try {
    const response = await fetch("/api/llm-test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    if (response.status === 409) {
      setStatus(llmTestResult, "Teste em andamento; aguarde.", "error");
      return;
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = (await response.json()) as { ok: boolean; text?: string; error?: string };
    if (data.ok) setStatus(llmTestResult, `Resposta: ${data.text ?? ""}`, "ok");
    else setStatus(llmTestResult, `Erro: ${data.error ?? "desconhecido"}`, "error");
  } catch {
    setStatus(llmTestResult, "Não foi possível testar a IA.", "error");
  } finally {
    testLlmButton.disabled = false;
  }
});

ttsTestButton.addEventListener("click", async () => {
  setStatus(ttsTestResult, "Gerando amostra…");
  ttsTestButton.disabled = true;
  try {
    const response = await fetch("/api/tts-test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ preset: ttsPreset.value }),
    });
    if (response.status === 409) {
      setStatus(ttsTestResult, "Teste em andamento; aguarde.", "error");
      return;
    }
    if (response.status === 400) {
      const data = (await response.json()) as { error?: string };
      setStatus(ttsTestResult, data.error ?? "Preset de voz inválido.", "error");
      return;
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = (await response.json()) as { ok: boolean; audio?: string; error?: string };
    if (!data.ok) {
      setStatus(ttsTestResult, `Erro: ${data.error ?? "desconhecido"}`, "error");
      return;
    }
    if (typeof data.audio !== "string" || !TTS_AUDIO_PATH.test(data.audio)) {
      setStatus(ttsTestResult, "Erro: áudio da amostra inválido.", "error");
      return;
    }
    try {
      await new Audio(data.audio).play();
      setStatus(ttsTestResult, "Tocando amostra.", "ok");
    } catch {
      setStatus(ttsTestResult, "Não foi possível tocar o áudio; clique na página e tente de novo.", "error");
    }
  } catch {
    setStatus(ttsTestResult, "Não foi possível gerar a amostra.", "error");
  } finally {
    ttsTestButton.disabled = false;
  }
});

testAlertButton.addEventListener("click", async () => {
  setStatus(alertTestResult, "Enviando…");
  testAlertButton.disabled = true;
  try {
    const response = await fetch("/api/alert-test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    if (response.status === 404) {
      setStatus(alertTestResult, "Teste de alerta indisponível.", "error");
      return;
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    setStatus(alertTestResult, "Alerta de teste enviado.", "ok");
    void refresh();
  } catch {
    setStatus(alertTestResult, "Não foi possível enviar o alerta de teste.", "error");
  } finally {
    testAlertButton.disabled = false;
  }
});

configForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  setStatus(configStatus, "Salvando…");
  saveButton.disabled = true;
  let panelUrl: string;
  try {
    const response = await fetch("/api/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        config: buildConfig(),
        clearApiKey: clearKeyInput.checked,
        clearObsPassword: obsClearPassword.checked,
      }),
    });
    if (response.status === 400) {
      const data = (await response.json()) as { error?: string };
      showConfigError(data.error ?? "Configuração inválida.");
      saveButton.disabled = false;
      return;
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = (await response.json()) as { restarting: boolean; panelUrl: string };
    panelUrl = data.panelUrl;
    setStatus(configStatus, "Reiniciando…", "ok");
  } catch {
    showConfigError("Não foi possível salvar a configuração.");
    saveButton.disabled = false;
    return;
  }
  await waitForServer(panelUrl);
  location.href = panelUrl;
});

function formatDay(epochMs: number): string {
  const date = new Date(epochMs);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleDateString("pt-BR");
}

function renderViewers(viewers: ViewerEntry[]): void {
  viewersBody.textContent = "";
  if (viewers.length === 0) {
    const row = document.createElement("tr");
    const cell = document.createElement("td");
    cell.colSpan = 7;
    cell.textContent = "Nenhum viewer lembrado ainda.";
    row.appendChild(cell);
    viewersBody.appendChild(row);
    return;
  }
  for (const entry of viewers) {
    const row = document.createElement("tr");
    const cells = [
      entry.user,
      entry.platform,
      String(entry.lives),
      String(entry.messages),
      entry.notes.join("; "),
      formatDay(entry.lastSeen),
    ];
    for (const text of cells) {
      const cell = document.createElement("td");
      cell.textContent = text;
      row.appendChild(cell);
    }
    const actionCell = document.createElement("td");
    const forgetButton = document.createElement("button");
    forgetButton.type = "button";
    forgetButton.className = "secondary";
    forgetButton.textContent = "Esquecer";
    forgetButton.addEventListener("click", () => void forgetViewer(entry.key));
    actionCell.appendChild(forgetButton);
    row.appendChild(actionCell);
    viewersBody.appendChild(row);
  }
}

async function loadViewers(): Promise<void> {
  try {
    const response = await fetch("/api/viewers");
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = (await response.json()) as { viewers?: unknown };
    if (!Array.isArray(data.viewers)) throw new Error("resposta inválida");
    const viewers = data.viewers as ViewerEntry[];
    renderViewers(viewers);
    setStatus(viewersStatus, `${viewers.length} viewer(s) lembrado(s).`, "ok");
  } catch {
    setStatus(viewersStatus, "Não foi possível carregar a lista de viewers.", "error");
  }
}

async function forgetViewer(key: string): Promise<void> {
  try {
    const response = await fetch("/api/viewers/forget", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key }),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    await loadViewers();
  } catch {
    setStatus(viewersStatus, "Não foi possível esquecer esse viewer.", "error");
  }
}

viewersRefreshButton.addEventListener("click", () => void loadViewers());

viewersClearButton.addEventListener("click", () => {
  if (!confirm("Apagar tudo sobre todos os viewers lembrados?")) return;
  void (async () => {
    try {
      const response = await fetch("/api/viewers/clear", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      await loadViewers();
    } catch {
      setStatus(viewersStatus, "Não foi possível apagar a memória dos viewers.", "error");
    }
  })();
});

function renderPersonaCount(): void {
  personaCount.textContent = `${personaText.value.length} / ${MAX_PERSONA_CHARS}`;
}

async function loadPersona(): Promise<void> {
  try {
    const response = await fetch("/api/persona");
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = (await response.json()) as { text?: unknown };
    if (typeof data.text !== "string") throw new Error("resposta inválida");
    personaText.value = data.text;
    renderPersonaCount();
  } catch {
    setStatus(personaStatus, "Não foi possível carregar a personalidade.", "error");
  }
}

personaText.addEventListener("input", renderPersonaCount);

personaForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  setStatus(personaStatus, "Salvando…");
  savePersonaButton.disabled = true;
  try {
    const response = await fetch("/api/persona", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: personaText.value }),
    });
    if (response.status === 400) {
      const data = (await response.json()) as { error?: string };
      setStatus(personaStatus, data.error ?? "Personalidade inválida.", "error");
      return;
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    setStatus(personaStatus, "Personalidade salva; vale na próxima mensagem.", "ok");
  } catch {
    setStatus(personaStatus, "Não foi possível salvar a personalidade.", "error");
  } finally {
    savePersonaButton.disabled = false;
  }
});

interface VoiceRecognitionResultLike {
  results: ArrayLike<ArrayLike<{ transcript: string }>>;
}

interface VoiceRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: VoiceRecognitionResultLike) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  abort(): void;
}

type VoiceRecognitionCtor = new () => VoiceRecognitionLike;

const PANEL_RECONNECT_MS = 2000;
const speechWindow = window as unknown as {
  SpeechRecognition?: VoiceRecognitionCtor;
  webkitSpeechRecognition?: VoiceRecognitionCtor;
};
const VoiceRecognitionClass = speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition;

let voiceRecognition: VoiceRecognitionLike | null = null;
let voiceListening = false;

function reportListening(on: boolean): void {
  void fetch("/api/voice/listening", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ on }),
  }).catch(() => {});
}

function describeSpeechError(code: string | undefined): string {
  if (code === "not-allowed" || code === "service-not-allowed") {
    return "Permissão de microfone negada. Libere o microfone para este site no Chrome e tente de novo.";
  }
  if (code === "no-speech") return "Não ouvi nada. Tente falar de novo.";
  if (code === "audio-capture") return "Microfone não encontrado.";
  if (code === "network") return "Falha de rede no reconhecimento de voz.";
  if (code === "aborted") return "Escuta cancelada.";
  return `Não consegui ouvir${code ? ` (${code})` : ""}.`;
}

async function sendVoiceCommand(transcript: string): Promise<void> {
  voiceTranscript.textContent = transcript;
  voiceOutcome.textContent = "…";
  try {
    const response = await fetch("/api/voice", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: transcript }),
    });
    if (response.status === 409) {
      setStatus(voiceStatus, "Já existe um comando de voz em andamento; aguarde.", "error");
      return;
    }
    if (response.status === 404) {
      setStatus(voiceStatus, "Comandos de voz desabilitados na configuração.", "error");
      return;
    }
    if (response.status === 400) {
      const data = (await response.json()) as { error?: string };
      setStatus(voiceStatus, data.error ?? "Comando de voz inválido.", "error");
      return;
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    setStatus(voiceStatus, "Comando enviado; o mascote responde em instantes.", "ok");
  } catch {
    setStatus(voiceStatus, "Não foi possível enviar o comando de voz.", "error");
  }
}

function stopListeningState(recognition: VoiceRecognitionLike): void {
  if (voiceRecognition !== recognition) return;
  voiceRecognition = null;
  voiceListening = false;
  voiceListenButton.disabled = false;
  reportListening(false);
}

function startListening(): void {
  if (voiceListening) {
    setStatus(voiceStatus, "Já estou ouvindo…");
    return;
  }
  if (!VoiceRecognitionClass) {
    setStatus(voiceStatus, "Reconhecimento de voz não suportado neste navegador; use o Chrome.", "error");
    return;
  }
  const recognition = new VoiceRecognitionClass();
  recognition.lang = "pt-BR";
  recognition.interimResults = false;
  recognition.continuous = false;
  let gotResult = false;
  let errorMessage = "";

  recognition.onresult = (event) => {
    const transcript = (event.results?.[0]?.[0]?.transcript ?? "").trim();
    if (transcript === "") return;
    gotResult = true;
    setStatus(voiceStatus, `Ouvido: “${transcript}”`);
    void sendVoiceCommand(transcript);
  };
  recognition.onerror = (event) => {
    errorMessage = describeSpeechError(event.error);
    setStatus(voiceStatus, errorMessage, "error");
    stopListeningState(recognition);
  };
  recognition.onend = () => {
    stopListeningState(recognition);
    if (!gotResult && errorMessage === "") {
      setStatus(voiceStatus, "Não ouvi nada. Tente falar de novo.", "error");
    }
  };

  try {
    recognition.start();
  } catch {
    stopListeningState(recognition);
    setStatus(voiceStatus, "Não foi possível iniciar o microfone.", "error");
    return;
  }
  voiceRecognition = recognition;
  voiceListening = true;
  voiceListenButton.disabled = true;
  setStatus(voiceStatus, "Ouvindo…");
  reportListening(true);
}

function connectPanelSocket(): void {
  const ws = new WebSocket(`ws://${location.host}/ws?client=panel`);
  ws.addEventListener("message", (event) => {
    try {
      const msg = JSON.parse(String(event.data)) as { type?: unknown };
      if (msg.type === "listen") startListening();
    } catch {
      // ignore malformed frames
    }
  });
  ws.addEventListener("close", () => {
    setTimeout(connectPanelSocket, PANEL_RECONNECT_MS);
  });
  ws.addEventListener("error", () => {
    ws.close();
  });
}

function painelEhSecao(valor: string): valor is PainelSecaoId {
  return (PAINEL_SECOES as string[]).includes(valor);
}

function painelAplicarTema(tema: "dark" | "light", salvar: boolean): void {
  painelTema = tema;
  document.documentElement.dataset.theme = tema;
  if (salvar) {
    try {
      localStorage.setItem(PAINEL_TEMA_KEY, tema === "light" ? "claro" : "escuro");
    } catch {
      // armazenamento indisponível; o tema vale só nesta aba
    }
  }
  const rotulo = tema === "light" ? "Mudar para tema escuro" : "Mudar para tema claro";
  themeToggle.setAttribute("aria-label", rotulo);
  themeToggle.setAttribute("title", rotulo);
}

function painelInicializarTema(): void {
  const query = new URLSearchParams(location.search).get("tema");
  let salvo: string | null = null;
  try {
    salvo = localStorage.getItem(PAINEL_TEMA_KEY);
  } catch {
    salvo = null;
  }
  const escolha = query === "claro" || query === "escuro" ? query : salvo;
  const prefereClaro = typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: light)").matches;
  painelAplicarTema(escolha === "claro" || (escolha === null && prefereClaro) ? "light" : "dark", false);
}

themeToggle.addEventListener("click", () => {
  painelAplicarTema(painelTema === "light" ? "dark" : "light", true);
});

function painelMostrarSecao(id: PainelSecaoId, moverFoco: boolean): void {
  for (const secao of PAINEL_SECOES) {
    const el = document.getElementById(secao);
    if (el) el.hidden = secao !== id;
  }
  for (const link of painelNavLinks) {
    if (link.getAttribute("href") === `#${id}`) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  if (moverFoco) {
    const titulo = document.getElementById(`titulo-${id}`);
    if (titulo) titulo.focus();
  }
}

function painelRotaDoHash(): PainelSecaoId {
  const bruto = location.hash.replace(/^#/, "");
  return painelEhSecao(bruto) ? bruto : "ao-vivo";
}

function painelInicializarRotas(): void {
  const aplicar = (moverFoco: boolean): void => {
    const id = painelRotaDoHash();
    if (location.hash !== "" && location.hash !== `#${id}`) history.replaceState(null, "", `#${id}`);
    painelMostrarSecao(id, moverFoco);
  };
  aplicar(false);
  // Link direto com #secao: o foco vai para o título depois que o navegador trata o fragmento.
  if (location.hash !== "") {
    window.addEventListener("load", () => painelMostrarSecao(painelRotaDoHash(), true), { once: true });
  }
  window.addEventListener("hashchange", () => aplicar(true));
}

function painelDefinirNome(nome: string): void {
  const limpo = nome.trim();
  painelNome = limpo === "" ? PAINEL_NOME_PADRAO : limpo;
  assistantNameEl.textContent = painelNome;
}

function painelAtualizarBoasVindas(): void {
  welcomeCard.hidden = configuredFlag && !painelBoasVindasFixas;
}

function painelDefinirMascote(expr: PainelMascoteExpr): void {
  painelMascote = expr;
  const src = `/sprites/${expr}-0.png`;
  if (painelMascotImg.getAttribute("src") !== src) painelMascotImg.setAttribute("src", src);
  if (mascotMoodEl.textContent !== PAINEL_MOODS[expr]) mascotMoodEl.textContent = PAINEL_MOODS[expr];
}

function painelAtualizarMascote(entries: LogEntry[], state: StateResponse): void {
  const agora = Date.now();
  const recente = (iso: string): boolean => {
    const t = new Date(iso).getTime();
    return !Number.isNaN(t) && agora - t >= 0 && agora - t < PAINEL_MS_RECENTE;
  };
  const erroRecente = entries.some((entry) => entry.kind === "error" && recente(entry.time));
  const sbCaiu = sbEnabled.checked && state.streamerbot === "disconnected";
  if (erroRecente || sbCaiu) {
    painelDefinirMascote("bravo");
    return;
  }
  const ultima = entries[entries.length - 1];
  if (ultima && ultima.kind === "in" && recente(ultima.time)) {
    painelDefinirMascote("pensando");
    return;
  }
  painelDefinirMascote(configuredFlag ? "feliz" : "neutro");
}

function painelAtualizarChips(): void {
  for (const chip of painelChips) {
    const filtro = chip.dataset.logFilter ?? "all";
    chip.setAttribute("aria-pressed", filtro === painelLogFiltro ? "true" : "false");
  }
}

for (const chip of painelChips) {
  chip.addEventListener("click", () => {
    const filtro = chip.dataset.logFilter;
    if (filtro !== "all" && filtro !== "in" && filtro !== "out" && filtro !== "drop" && filtro !== "error") return;
    painelLogFiltro = filtro;
    painelAtualizarChips();
    lastLogKey = "";
    void refresh();
  });
}

showWelcomeButton.addEventListener("click", () => {
  painelBoasVindasFixas = true;
  painelAtualizarBoasVindas();
  history.replaceState(null, "", "#ao-vivo");
  painelMostrarSecao("ao-vivo", false);
  welcomeCard.scrollIntoView({ block: "start" });
  const titulo = document.getElementById("welcome-title");
  if (titulo) titulo.focus();
});

voiceListenButton.addEventListener("click", () => startListening());
connectPanelSocket();

painelInicializarTema();
painelInicializarRotas();
painelAtualizarChips();
painelDefinirMascote("neutro");

void refresh();
void loadConfig();
void loadPersona();
setInterval(() => void refresh(), REFRESH_MS);

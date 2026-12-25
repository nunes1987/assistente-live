interface LogEntry {
  time: string;
  kind: "in" | "out" | "drop" | "error" | "voice";
  platform: string;
  user: string;
  text: string;
  hint?: string;
}

type SbStatus = "disabled" | "connecting" | "connected" | "disconnected";
type ObsStatus = "disabled" | "connecting" | "ok" | "auth_failed" | "offline";
type PainelSecaoId = "ao-vivo" | "personalidade" | "memoria" | "configuracoes" | "ajuda";
type PainelLogFiltro = "all" | "in" | "out" | "drop" | "error";
type PainelMascoteExpr = "neutro" | "feliz" | "bravo" | "pensando";

interface StreamerbotInfo {
  status: SbStatus;
  host: string;
  port: number;
  name?: string;
  version?: string;
  lastError?: string;
}

interface StateResponse {
  muted: boolean;
  afk?: boolean;
  log: LogEntry[];
  configured?: boolean;
  streamerbot?: SbStatus;
  streamerbotInfo?: StreamerbotInfo;
  overlayClients?: number;
  obs?: ObsStatus;
  live?: LiveSettings;
  revision?: string;
  activeProfile?: string;
}

interface LiveSettings {
  behavior: "normal" | "acido" | "carinhoso";
  replyInChat: boolean;
  callByName: boolean;
  topic: string;
  game: string;
}

interface CheckActionsResponse {
  connected: boolean;
  expected: Array<{ platform: "twitch" | "youtube" | "kick"; name: string }>;
  missing: string[];
  found: string[];
  message: string;
  similar: Array<{ expected: string; found: string }>;
}

interface LlmTestResponse {
  ok: boolean;
  text?: string;
  error?: string;
  friendly?: string;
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
    baseUrl?: string;
    model?: string;
    apiKey?: string;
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
    scenes: string[];
    sources: string[];
  };
  search: {
    enabled: boolean;
    cooldownSeconds: number;
    apiKey: string;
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
  hasObsPassword?: boolean;
  searchKeyFromEnv: boolean;
  searchKeyStored?: boolean;
  configured: boolean;
  revision?: string;
}

interface PerfilIa {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
  hasKey: boolean;
  keyFromEnv: boolean;
}

interface PerfisIa {
  active: string;
  profiles: PerfilIa[];
}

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
const liveCard = byId<HTMLElement>("live-card");
const liveAiBox = byId<HTMLDivElement>("live-ai");
const liveAiSelect = byId<HTMLSelectElement>("live-ai-select");
const liveAiStatus = byId<HTMLParagraphElement>("live-ai-status");
const liveBehavior = byId<HTMLSelectElement>("live-behavior");
const liveReplyChat = byId<HTMLInputElement>("live-reply-chat");
const liveCallByName = byId<HTMLInputElement>("live-call-by-name");
const liveTopic = byId<HTMLInputElement>("live-topic");
const liveTopicSave = byId<HTMLButtonElement>("live-topic-save");
const liveTopicClear = byId<HTMLButtonElement>("live-topic-clear");
const liveGame = byId<HTMLParagraphElement>("live-game");
const liveStatus = byId<HTMLParagraphElement>("live-state");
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
const llmProfilesBox = byId<HTMLDivElement>("llm-profiles");
const llmProfileList = byId<HTMLUListElement>("llm-profile-list");
const llmProfileNew = byId<HTMLButtonElement>("llm-profile-new");
const llmProfileStatus = byId<HTMLParagraphElement>("llm-profile-status");
const llmProfileForm = byId<HTMLFormElement>("llm-profile-form");
const llmProfileEditor = byId<HTMLDivElement>("llm-profile-editor");
const llmProfileTitle = byId<HTMLHeadingElement>("llm-profile-title");
const llmProfileName = byId<HTMLInputElement>("llm-profile-name");
const llmModelList = byId<HTMLDataListElement>("llm-model-list");
const llmProfileModels = byId<HTMLButtonElement>("llm-profile-models");
const llmProfileTest = byId<HTMLButtonElement>("llm-profile-test");
const llmProfileSave = byId<HTMLButtonElement>("llm-profile-save");
const llmProfileCancel = byId<HTMLButtonElement>("llm-profile-cancel");
const llmProfileResult = byId<HTMLParagraphElement>("llm-profile-result");
const onbLlmModels = byId<HTMLButtonElement>("onb-llm-models");
const onbLlmModelList = byId<HTMLDataListElement>("onb-llm-model-list");
const onbLlmModelsResult = byId<HTMLParagraphElement>("onb-llm-models-result");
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
const voiceScenes = byId<HTMLTextAreaElement>("voice-scenes");
const voiceSources = byId<HTMLTextAreaElement>("voice-sources");
const obsFetchResources = byId<HTMLButtonElement>("obs-fetch-resources");
const obsFetchStatus = byId<HTMLParagraphElement>("obs-fetch-status");
const obsPicker = byId<HTMLDivElement>("obs-picker");
const alertsEnabled = byId<HTMLInputElement>("alerts-enabled");
const alertsFollows = byId<HTMLInputElement>("alerts-follows");
const alertsMinBits = byId<HTMLInputElement>("alerts-min-bits");
const testAlertButton = byId<HTMLButtonElement>("test-alert");
const alertTestResult = byId<HTMLParagraphElement>("alert-test-result");
const searchEnabled = byId<HTMLInputElement>("search-enabled");
const searchCooldown = byId<HTMLInputElement>("search-cooldown");
const searchKeyStatus = byId<HTMLParagraphElement>("search-key-status");
const searchKeyInput = byId<HTMLInputElement>("search-api-key");
const searchKeyClear = byId<HTMLInputElement>("search-clear-key");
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
const sbInfoEl = byId<HTMLParagraphElement>("sb-info");
const testWarningEl = byId<HTMLParagraphElement>("test-warning");
const unsavedBar = byId<HTMLDivElement>("unsaved-bar");
const unsavedMessage = byId<HTMLParagraphElement>("unsaved-message");
const unsavedSaveButton = byId<HTMLButtonElement>("unsaved-save");
const unsavedDiscardButton = byId<HTMLButtonElement>("unsaved-discard");

const onboardingMascot = byId<HTMLImageElement>("onboarding-mascot");
const onboardingSub = byId<HTMLParagraphElement>("onboarding-sub");
const onboardingProgress = byId<HTMLDivElement>("onboarding-progress");
const onboardingStatus = byId<HTMLParagraphElement>("onboarding-status");
const onboardingBack = byId<HTMLButtonElement>("onboarding-back");
const onboardingNext = byId<HTMLButtonElement>("onboarding-next");
const onboardingFinish = byId<HTMLButtonElement>("onboarding-finish");
const onboardingSkip = byId<HTMLButtonElement>("onboarding-skip");
const onboardingSaveStatus = byId<HTMLParagraphElement>("onboarding-save-status");
const onbSteps = Array.from(document.querySelectorAll<HTMLElement>("[data-onb-step]"));
const onbSegs = Array.from(document.querySelectorAll<HTMLElement>("[data-onb-seg]"));
const onbStep1Result = byId<HTMLParagraphElement>("onb-step-1-result");
const onbBotName = byId<HTMLInputElement>("onb-bot-name");
const onbBotTriggers = byId<HTMLInputElement>("onb-bot-triggers");
const onbCheck1 = byId<HTMLButtonElement>("onb-check-1");
const onbLlmPreset = byId<HTMLSelectElement>("onb-llm-preset");
const onbLlmBaseUrl = byId<HTMLInputElement>("onb-llm-base-url");
const onbLlmModel = byId<HTMLInputElement>("onb-llm-model");
const onbLlmApiKey = byId<HTMLInputElement>("onb-llm-api-key");
const onbLlmKeyNote = byId<HTMLParagraphElement>("onb-llm-key-note");
const onbLlmTestar = byId<HTMLButtonElement>("onb-llm-test");
const onbLlmResult = byId<HTMLParagraphElement>("onb-llm-result");
const onbCheckSb = byId<HTMLButtonElement>("onb-check-sb");
const onbSbResult = byId<HTMLParagraphElement>("onb-sb-result");
const onbActionTwitch = byId<HTMLElement>("onb-action-twitch");
const onbActionYoutube = byId<HTMLElement>("onb-action-youtube");
const onbActionKick = byId<HTMLElement>("onb-action-kick");
const onbCopyTwitch = byId<HTMLButtonElement>("onb-copy-twitch");
const onbCopyYoutube = byId<HTMLButtonElement>("onb-copy-youtube");
const onbCopyKick = byId<HTMLButtonElement>("onb-copy-kick");
const onbJeitoRapido = byId<HTMLDivElement>("onb-jeito-rapido");
const onbCopyPack = byId<HTMLButtonElement>("onb-copy-pack");
const onbPackIndisponivel = byId<HTMLParagraphElement>("onb-pack-indisponivel");
const onbCheckActions = byId<HTMLButtonElement>("onb-check-actions");
const onbActionsResult = byId<HTMLParagraphElement>("onb-actions-result");
const onbActionsSimilar = byId<HTMLUListElement>("onb-actions-similar");
const onbConfirmReply = byId<HTMLInputElement>("onb-confirm-reply");
const onbReplyTwitch = byId<HTMLButtonElement>("onb-reply-twitch");
const onbReplyYoutube = byId<HTMLButtonElement>("onb-reply-youtube");
const onbReplyKick = byId<HTMLButtonElement>("onb-reply-kick");
const onbReplyResult = byId<HTMLParagraphElement>("onb-reply-result");
const onbCheck4 = byId<HTMLButtonElement>("onb-check-4");
const onbTestOverlay = byId<HTMLButtonElement>("onb-test-overlay");
const onbObsResult = byId<HTMLParagraphElement>("onb-obs-result");
const onbOverlayTestResult = byId<HTMLParagraphElement>("onb-overlay-test-result");
const onbTtsEnabled = byId<HTMLInputElement>("onb-tts-enabled");
const onbTestTts = byId<HTMLButtonElement>("onb-test-tts");
const onbTtsResult = byId<HTMLParagraphElement>("onb-tts-result");
const onbSearchEnabled = byId<HTMLInputElement>("onb-search-enabled");
const onbSearchKeyBox = byId<HTMLDivElement>("onb-search-key-box");
const onbSearchKeyStatus = byId<HTMLParagraphElement>("onb-search-key-status");
const onbSearchApiKey = byId<HTMLInputElement>("onb-search-api-key");
const onbMemoryEnabled = byId<HTMLInputElement>("onb-memory-enabled");
const onbAlertsEnabled = byId<HTMLInputElement>("onb-alerts-enabled");
const onbSpontaneousEnabled = byId<HTMLInputElement>("onb-spontaneous-enabled");
const onbObsEnabled = byId<HTMLInputElement>("onb-obs-enabled");
const onbVoiceEnabled = byId<HTMLInputElement>("onb-voice-enabled");
const onbTestText = byId<HTMLTextAreaElement>("onb-test-text");
const onbTestWarning = byId<HTMLParagraphElement>("onb-test-warning");
const onbAddTrigger = byId<HTMLButtonElement>("onb-add-trigger");
const onbTestSend = byId<HTMLButtonElement>("onb-test-send");
const onbTestResult = byId<HTMLParagraphElement>("onb-test-result");
const onbSummary = byId<HTMLUListElement>("onb-summary");
const aoVivoSecao = byId<HTMLElement>("ao-vivo");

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

let lastLogKey = "";
let modelName = "";
let configuredFlag = true;
let painelTema: "dark" | "light" = "dark";
let painelNome = PAINEL_NOME_PADRAO;
let painelMascote: PainelMascoteExpr = "neutro";
let painelLogFiltro: PainelLogFiltro = "all";
const PAINEL_ONBOARDING_KEY = "painel-onboarding";
let onbProgresso: OnbProgresso = onbProgressoVazio();
let onbPasso = 1;
let onbAberto = false;
let onbAutoDecidido = false;
let onbConfigSalva: ConfigData | null = null;
let onbLlmResultado: { ok: boolean; at: number } | null = null;
let onbAcoesResultado: { connected: boolean; missing: string[] } | null = null;
let onbFinalOk = false;
let onbUltimoEstado: StateResponse | null = null;
let onbReplyEmCurso = false;
let searchKeyFromEnv = false;
let searchKeyStored = false;
let assinaturaCarregada: string | null = null;
// Revisão da configuração que está no formulário, e a última já avisada na barra.
let revisaoCarregada: string | undefined;
let revisaoAvisada: string | undefined;
let painelSecaoAtual: PainelSecaoId = "ao-vivo";
let viewersCarregados = false;
let liveAtual: LiveSettings | undefined;
let nomeDosGatilhos = "";
// Campos da IA do guia no último teste.
let onbLlmTestado = "";
// Endereço e modelo do perfil ativo, como os campos do guia foram carregados.
let llmCarregado = { baseUrl: "", model: "" };
let perfisIa: PerfisIa | null = null;
let editorPerfil: PerfilIa | undefined;
const editorGeracao = onbGeracao();
const editorModelosGeracao = onbGeracao();
const editorTesteGeracao = onbGeracao();
const guiaModelosGeracao = onbGeracao();
const guiaTesteGeracao = onbGeracao();
const SECOES_COM_CONFIG: PainelSecaoId[] = ["ao-vivo", "personalidade", "memoria", "configuracoes"];

function setStatus(el: HTMLElement, text: string, kind: "ok" | "error" | "" = ""): void {
  el.textContent = text;
  el.classList.remove("ok", "error");
  if (kind) el.classList.add(kind);
}

function renderSearchKeyStatus(): void {
  const detectada = searchKeyFromEnv || searchKeyStored;
  const texto = searchKeyFromEnv
    ? "Chave detectada (configurada no sistema)"
    : searchKeyStored
      ? "Chave detectada (salva neste computador)"
      : "Chave não configurada";
  for (const el of [searchKeyStatus, onbSearchKeyStatus]) {
    el.textContent = texto;
    el.className = detectada ? "status ok" : "status warn";
  }
}

function assinaturaFormulario(): string {
  return onbAssinaturaConfig(buildConfig(), {
    clearObsPassword: obsClearPassword.checked,
    clearSearchKey: searchKeyClear.checked,
  });
}

function formularioSujo(): boolean {
  return onbFormularioAlterado(assinaturaCarregada, assinaturaFormulario());
}

function atualizarBarraSalvar(): void {
  const visivel = !onbAberto && SECOES_COM_CONFIG.includes(painelSecaoAtual) && formularioSujo();
  unsavedBar.hidden = !visivel;
  document.body.classList.toggle("com-barra-salvar", visivel);
  if (!visivel) return;
  const focado = document.activeElement;
  if (!(focado instanceof HTMLElement) || unsavedBar.contains(focado)) return;
  if (!focado.matches("input, select, textarea, button, summary, a, [tabindex]")) return;
  if (focado.getBoundingClientRect().bottom > unsavedBar.getBoundingClientRect().top - 8) {
    focado.scrollIntoView({ block: "nearest" });
  }
}

function renderMute(muted: boolean): void {
  muteInput.checked = muted;
  muteStatus.textContent = muted ? "Estado: silenciado" : "Estado: ativo";
}

function renderAfk(afk: boolean): void {
  afkInput.checked = afk;
  afkStatus.textContent = afk ? "Estado AFK: ligado" : "Estado AFK: desligado";
}

function renderLive(live: LiveSettings | undefined): void {
  liveCard.hidden = !live;
  if (!live) return;
  // Não apaga o que está sendo digitado e ainda não foi salvo.
  if (document.activeElement !== liveTopic && liveTopic.value === (liveAtual?.topic ?? "")) {
    liveTopic.value = live.topic;
  }
  liveAtual = live;
  liveBehavior.value = live.behavior;
  liveReplyChat.checked = live.replyInChat;
  liveCallByName.checked = live.callByName;
  liveGame.hidden = Boolean(live.topic) || !live.game;
  liveGame.textContent = liveGame.hidden ? "" : `Jogo detectado na Twitch: ${live.game}`;
}

async function salvarLive(change: Partial<Omit<LiveSettings, "game">>): Promise<void> {
  try {
    const response = await fetch("/api/live-settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(change),
    });
    if (!response.ok) throw new Error((await response.text()) || `HTTP ${response.status}`);
    const live = (await response.json()) as LiveSettings;
    renderLive(live);
    // O servidor limpa o texto; mostra o que ficou valendo.
    if (change.topic !== undefined) liveTopic.value = live.topic;
    const jeito = liveBehavior.selectedOptions[0]?.textContent ?? live.behavior;
    const ligado = (on: boolean): string => (on ? "ligado" : "desligado");
    setStatus(
      liveStatus,
      `Jeito: ${jeito} · chat: ${ligado(live.replyInChat)} · nome: ${ligado(live.callByName)} · assunto: ${live.topic || "nenhum"}`,
      "ok",
    );
  } catch (error) {
    renderLive(liveAtual);
    setStatus(liveStatus, `Não foi possível alterar: ${error instanceof Error ? error.message : String(error)}`, "error");
  }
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
    text.textContent = entry.kind === "drop" ? onbRotuloDescarte(entry.text) : entry.text;

    const tag = document.createElement("span");
    tag.className = "tag";
    tag.textContent = KIND_LABELS[entry.kind] ?? entry.kind;

    item.appendChild(meta);
    item.appendChild(who);
    item.appendChild(text);
    item.appendChild(tag);
    if (entry.kind === "error" && entry.hint) {
      const hintEl = document.createElement("span");
      hintEl.className = "log-hint";
      hintEl.textContent = entry.hint;
      item.appendChild(hintEl);
    }
    logList.appendChild(item);
  }
  logList.scrollTop = logList.scrollHeight;
}

function renderSbStatus(status: SbStatus, info?: StreamerbotInfo | null): void {
  if (info) {
    const chip = onbChipSb(info);
    sbStatusText.textContent = chip.texto;
    sbStatusText.title = chip.titulo;
    sbInfoEl.textContent = onbInfoSb(info);
  } else {
    sbStatusText.textContent = SB_LABELS[status] ?? `Streamer.bot: ${status}`;
    sbStatusText.title = "";
    sbInfoEl.textContent = "";
  }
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

function fillForm(data: ConfigResponse): void {
  const c = data.config;
  sbEnabled.checked = c.streamerbot.enabled;
  sbHost.value = c.streamerbot.host;
  sbPort.value = String(c.streamerbot.port);
  sbEndpoint.value = c.streamerbot.endpoint;
  actionTwitch.value = c.streamerbot.replyActions.twitch;
  actionYoutube.value = c.streamerbot.replyActions.youtube;
  actionKick.value = c.streamerbot.replyActions.kick;

  preencherIaDoGuia(c.llm.baseUrl ?? "", c.llm.model ?? "");
  llmTimeout.value = String(c.llm.timeoutMs);
  llmMaxTokens.value = String(c.llm.maxTokens);
  llmTemperature.value = String(c.llm.temperature);

  botName.value = c.bot.name;
  nomeDosGatilhos = c.bot.name;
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
  voiceScenes.value = c.voice.scenes.join("\n");
  voiceSources.value = c.voice.sources.join("\n");
  limparObsPicker();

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
  searchKeyInput.value = "";
  searchKeyClear.checked = false;
  searchKeyFromEnv = data.searchKeyFromEnv === true;
  searchKeyStored = data.searchKeyStored === true;
  renderSearchKeyStatus();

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

  configuredFlag = data.configured;
  onbConfigSalva = c;
  onbSincronizarCampos();
  painelAtualizarBoasVindas();
  renderAiStatus();
  onbAtualizarDinamicos();
  assinaturaCarregada = assinaturaFormulario();
  revisaoCarregada = data.revision;
  revisaoAvisada = undefined;
  unsavedMessage.textContent = "Você tem alterações não salvas";
  atualizarBarraSalvar();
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
      ...onbLlmParaSalvar(llmCarregado, {
        baseUrl: onbLlmBaseUrl.value,
        model: onbLlmModel.value,
        apiKey: onbLlmApiKey.value,
      }),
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
      scenes: lines(voiceScenes),
      sources: lines(voiceSources),
    },
    search: {
      enabled: searchEnabled.checked,
      cooldownSeconds: num(searchCooldown),
      apiKey: searchKeyInput.value.trim(),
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
    renderLive(state.live);
    const entries = state.log ?? [];
    renderLog(entries);
    const lastVoice = [...entries].reverse().find((entry) => entry.kind === "voice");
    if (lastVoice) {
      const sep = lastVoice.text.indexOf(" => ");
      voiceTranscript.textContent = sep >= 0 ? lastVoice.text.slice(0, sep) : lastVoice.text;
      voiceOutcome.textContent = sep >= 0 ? lastVoice.text.slice(sep + 4) : "—";
    }
    onbUltimoEstado = state;
    if (state.streamerbot) renderSbStatus(state.streamerbot, state.streamerbotInfo);
    if (state.obs) renderObsStatus(state.obs);
    if (typeof state.configured === "boolean") {
      configuredFlag = state.configured;
      painelAtualizarBoasVindas();
      renderAiStatus();
      mostrarIaAtiva();
    }
    if (!onbAutoDecidido) {
      onbAutoDecidido = true;
      onbCarregarLocal();
      const querOnboarding = new URLSearchParams(location.search).get("onboarding") === "1";
      if (querOnboarding || !configuredFlag || !onbProgresso.done) onbAbrir(1, false);
      else painelAtualizarBoasVindas();
    }
    onbAtualizarDinamicos();
    painelAtualizarMascote(entries, state);
    if (state.activeProfile && perfisIa && state.activeProfile !== perfisIa.active) void carregarPerfis(true);
    const acao = onbAoMudarRevisao(revisaoCarregada, state.revision, onbAberto, formularioSujo());
    if (acao === "recarregar") void loadConfig(true);
    else if (acao === "avisar" && state.revision !== revisaoAvisada) {
      revisaoAvisada = state.revision;
      unsavedMessage.textContent = "As configurações mudaram em outra aba. Recarregue a página.";
    }
  } catch {
    // server offline or restarting; next tick tries again
  }
}

function showConfigError(message: string): void {
  setStatus(configStatus, message, "error");
}

async function loadConfig(soSeLimpo = false): Promise<boolean> {
  try {
    const response = await fetch("/api/config");
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = (await response.json()) as ConfigResponse;
    // A pessoa pode ter começado a editar enquanto a recarga automática vinha.
    if (soSeLimpo && (onbAberto || formularioSujo())) return false;
    fillForm(data);
    void carregarPerfis();
    return true;
  } catch {
    if (!soSeLimpo) showConfigError("Não foi possível carregar a configuração.");
    return false;
  }
}

overlayUrlEl.textContent = `${location.origin}/overlay`;

interface PainelCaixaCopia {
  rotulo: HTMLParagraphElement;
  caixa: HTMLTextAreaElement;
}

const painelCaixasCopia = new Map<HTMLButtonElement, PainelCaixaCopia>();

function painelCaixaCopia(button: HTMLButtonElement): PainelCaixaCopia {
  const existente = painelCaixasCopia.get(button);
  if (existente) return existente;
  const rotulo = document.createElement("p");
  rotulo.className = "hint copy-fallback-label";
  rotulo.textContent = "Copie com Ctrl+C";
  rotulo.hidden = true;
  const caixa = document.createElement("textarea");
  caixa.className = "copy-fallback-text";
  caixa.readOnly = true;
  caixa.rows = 4;
  caixa.setAttribute("aria-label", "Copie com Ctrl+C");
  caixa.hidden = true;
  const alvo = button.closest(".actions, .onb-url-row") ?? button;
  alvo.insertAdjacentElement("afterend", rotulo);
  rotulo.insertAdjacentElement("afterend", caixa);
  const par = { rotulo, caixa };
  painelCaixasCopia.set(button, par);
  return par;
}

async function onbCopiarTexto(texto: string, button: HTMLButtonElement, feedback?: HTMLElement): Promise<boolean> {
  const par = painelCaixaCopia(button);
  const escrever = (t: string): Promise<void> => {
    if (!navigator.clipboard) return Promise.reject(new Error("clipboard indisponível"));
    return navigator.clipboard.writeText(t);
  };
  const ok = await onbTentarCopiar(texto, escrever, par.caixa);
  par.rotulo.hidden = ok;
  if (feedback) {
    feedback.textContent = ok ? "Copiado!" : "Não foi possível copiar; use o texto abaixo (Ctrl+C).";
  }
  return ok;
}

copyButton.addEventListener("click", async () => {
  const url = `${location.origin}/overlay`;
  await onbCopiarTexto(url, copyButton, copyStatus);
});

function renderAvisosChaveDoGuia(): void {
  const ativo = perfisIa?.profiles.find((perfil) => perfil.id === perfisIa?.active);
  onbLlmKeyNote.textContent = onbAvisosChave(ativo, onbLlmBaseUrl.value).join(" ");
  onbLlmKeyNote.hidden = onbLlmKeyNote.textContent === "";
}

function preencherIaDoGuia(baseUrl: string, model: string): void {
  llmCarregado = { baseUrl, model };
  onbLlmPreset.value = onbProvedorDoEndereco(baseUrl);
  onbLlmBaseUrl.value = baseUrl;
  onbLlmModel.value = model;
  onbLlmApiKey.value = "";
  esquecerModelosDoGuia();
  guiaTesteGeracao.avancar();
  onbLlmTestar.disabled = false;
  renderAvisosChaveDoGuia();
  modelName = model;
  renderAiStatus();
}

function aplicarProvedor(valor: string, endereco: HTMLInputElement, modelo: HTMLInputElement): void {
  const campos = onbCamposDoProvedor(valor, endereco.value);
  endereco.value = campos.baseUrl;
  modelo.value = campos.model;
}

function iaDoGuia(): { baseUrl: string; model: string; apiKey: string } {
  return { baseUrl: onbLlmBaseUrl.value.trim(), model: onbLlmModel.value.trim(), apiKey: onbLlmApiKey.value.trim() };
}

function assinaturaIa(): string {
  return JSON.stringify(iaDoGuia());
}

// Campo mudado pela pessoa: o teste anterior (ou a caminho) não vale mais.
function esquecerTesteDoGuia(): void {
  guiaTesteGeracao.avancar();
  onbLlmResultado = null;
  setStatus(onbLlmResult, "");
  onbLlmTestar.disabled = false;
}

async function pedirPerfis<T>(rota: string, corpo?: unknown): Promise<T> {
  const response = await fetch(
    `/api/llm-profiles${rota}`,
    corpo === undefined
      ? undefined
      : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(corpo) },
  );
  const data = (await response.json().catch(() => ({}))) as { error?: string };
  if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`);
  return data as T;
}

function motivo(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function carregarPerfis(manterEdicoes = false): Promise<void> {
  try {
    aplicarPerfis(await pedirPerfis<PerfisIa>(""), manterEdicoes);
  } catch {
    // servidor antigo (404) ou fora do ar: o bloco de perfis continua como está
  }
}

// Só os campos da IA são recarregados: o resto do formulário, salvo ou não, fica como está.
function aplicarPerfis(estado: PerfisIa, manterEdicoes = false): void {
  const trocou = perfisIa !== null && perfisIa.active !== estado.active;
  perfisIa = estado;
  llmProfilesBox.hidden = false;
  const ativo = estado.profiles.find((perfil) => perfil.id === estado.active);
  // Recarga pedida pela consulta periódica: o que foi digitado no guia e não foi salvo fica.
  const editandoIa = manterEdicoes && Object.keys(onbLlmParaSalvar(llmCarregado, iaDoGuia())).length > 0;
  if (editandoIa && ativo) {
    modelName = ativo.model;
    renderAiStatus();
  }
  if (ativo && !editandoIa && (trocou || ativo.baseUrl !== llmCarregado.baseUrl || ativo.model !== llmCarregado.model)) {
    preencherIaDoGuia(ativo.baseUrl, ativo.model);
    onbLlmResultado = null;
    onbAtualizarDinamicos();
    atualizarBarraSalvar();
  }
  renderAvisosChaveDoGuia();
  renderPerfis();
  renderIaAtiva();
}

// Escondida antes da primeira configuração, com servidor sem perfis ou com menos de 2 perfis.
function mostrarIaAtiva(): void {
  liveAiBox.hidden = !perfisIa || !configuredFlag || perfisIa.profiles.length < 2;
}

function renderIaAtiva(): void {
  if (!perfisIa) return;
  liveAiSelect.textContent = "";
  for (const perfil of perfisIa.profiles) {
    const option = document.createElement("option");
    option.value = perfil.id;
    option.textContent = perfil.name;
    liveAiSelect.appendChild(option);
  }
  liveAiSelect.value = perfisIa.active;
  mostrarIaAtiva();
}

function botaoDoPerfil(perfil: PerfilIa, acao: string, rotulo: string, aoClicar: () => void): HTMLButtonElement {
  const botao = document.createElement("button");
  botao.type = "button";
  botao.className = "secondary";
  botao.textContent = rotulo;
  botao.setAttribute("aria-label", `${rotulo} ${perfil.name}`);
  botao.dataset.perfil = perfil.id;
  botao.dataset.acao = acao;
  botao.addEventListener("click", aoClicar);
  return botao;
}

function renderPerfis(): void {
  if (!perfisIa) return;
  const focado = document.activeElement;
  const foco = focado instanceof HTMLElement && llmProfileList.contains(focado) ? { ...focado.dataset } : null;
  llmProfileList.textContent = "";
  for (const perfil of perfisIa.profiles) {
    const ativo = perfil.id === perfisIa.active;
    const item = document.createElement("li");
    item.className = "perfil";

    const info = document.createElement("div");
    info.className = "perfil-info";
    const nome = document.createElement("strong");
    const semChave = !perfil.hasKey && !perfil.keyFromEnv && !onbEnderecoLocal(perfil.baseUrl);
    nome.textContent = `${perfil.name}${ativo ? " · em uso" : ""}${semChave ? " · sem chave" : ""}`;
    const detalhe = document.createElement("span");
    detalhe.className = "hint";
    detalhe.textContent = `${perfil.model} · ${onbRotuloProvedor(perfil.baseUrl)}`;
    info.append(nome, detalhe);

    const acoes = document.createElement("div");
    acoes.className = "actions";
    const usar = botaoDoPerfil(perfil, "usar", "Usar", () => void usarPerfil(perfil.id));
    const apagar = botaoDoPerfil(perfil, "apagar", "Apagar", () => void apagarPerfil(perfil));
    usar.disabled = ativo;
    apagar.disabled = ativo;
    acoes.append(usar, botaoDoPerfil(perfil, "editar", "Editar", () => abrirEditorPerfil(perfil)), apagar);

    item.append(info, acoes);
    llmProfileList.appendChild(item);
  }
  if (!foco) return;
  Array.from(llmProfileList.querySelectorAll("button"))
    .find((botao) => botao.dataset.perfil === foco.perfil && botao.dataset.acao === foco.acao)
    ?.focus();
}

// A lista é redesenhada: o foco volta pelo id do perfil, não pelo elemento antigo.
function focarPerfil(id: string | undefined): void {
  const botao = Array.from(llmProfileList.querySelectorAll("button")).find(
    (b) => b.dataset.perfil === id && b.dataset.acao === "editar",
  );
  (botao ?? llmProfileNew).focus();
}

async function ativarPerfil(id: string, statusEl: HTMLElement): Promise<void> {
  try {
    aplicarPerfis(await pedirPerfis<PerfisIa>("/activate", { id }));
    const nome = perfisIa?.profiles.find((perfil) => perfil.id === id)?.name ?? id;
    setStatus(statusEl, `Agora usando ${nome}.`, "ok");
  } catch (error) {
    setStatus(statusEl, `Não foi possível trocar de IA: ${motivo(error)}`, "error");
  }
}

async function usarPerfil(id: string): Promise<void> {
  await ativarPerfil(id, llmProfileStatus);
  focarPerfil(id);
}

async function apagarPerfil(perfil: PerfilIa): Promise<void> {
  if (!confirm(`Apagar o perfil "${perfil.name}"?`)) return;
  try {
    const estado = await pedirPerfis<PerfisIa>("/delete", { id: perfil.id });
    if (editorPerfil?.id === perfil.id) fecharEditorPerfil();
    aplicarPerfis(estado);
    setStatus(llmProfileStatus, "Perfil apagado.", "ok");
    llmProfileNew.focus();
  } catch (error) {
    setStatus(llmProfileStatus, `Não foi possível apagar: ${motivo(error)}`, "error");
  }
}

// Endereço novo ou outro perfil: o que ainda está a caminho não vale mais.
function descartarPedidosDoEditor(): void {
  editorGeracao.avancar();
  esquecerModelosDoEditor();
  esquecerTesteDoEditor();
  setStatus(llmProfileResult, "");
}

// A mesma linha mostra a busca de modelos e o teste: cada um só apaga o que é seu.
function esquecerModelosDoEditor(): void {
  editorModelosGeracao.avancar();
  llmModelList.textContent = "";
  if (llmProfileResult.dataset.origem === "modelos") setStatus(llmProfileResult, "");
  llmProfileModels.disabled = false;
}

function esquecerTesteDoEditor(): void {
  editorTesteGeracao.avancar();
  if (llmProfileResult.dataset.origem === "teste") setStatus(llmProfileResult, "");
  llmProfileTest.disabled = false;
}

function renderAvisosChave(): void {
  keyNote.textContent = onbAvisosChave(editorPerfil, llmBaseUrl.value).join(" ");
  keyNote.hidden = keyNote.textContent === "";
}

function abrirEditorPerfil(perfil: PerfilIa | undefined): void {
  editorPerfil = perfil;
  llmProfileTitle.textContent = perfil ? `Editar ${perfil.name}` : "Novo perfil";
  llmProfileName.value = perfil?.name ?? "";
  llmBaseUrl.value = perfil?.baseUrl ?? ONB_PRESETS.ollama.baseUrl;
  llmModel.value = perfil?.model ?? ONB_PRESETS.ollama.model ?? "";
  presetSelect.value = onbProvedorDoEndereco(llmBaseUrl.value);
  apiKeyInput.value = "";
  clearKeyInput.checked = false;
  clearKeyInput.closest("label")!.hidden = !perfil?.hasKey;
  descartarPedidosDoEditor();
  renderAvisosChave();
  llmProfileSave.disabled = false;
  llmProfileEditor.hidden = false;
  llmProfileName.focus();
}

function fecharEditorPerfil(): void {
  editorPerfil = undefined;
  apiKeyInput.value = "";
  descartarPedidosDoEditor();
  llmProfileEditor.hidden = true;
}

// Para buscar e testar. "Remover chave salva" marcado: sem id, o servidor não usa a chave guardada.
function formularioDoPerfil(): { id?: string; baseUrl: string; model: string; apiKey: string } {
  const semChaveSalva = clearKeyInput.checked && !editorPerfil?.keyFromEnv;
  return {
    id: semChaveSalva ? undefined : editorPerfil?.id,
    baseUrl: llmBaseUrl.value.trim(),
    model: llmModel.value.trim(),
    apiKey: apiKeyInput.value.trim(),
  };
}

async function buscarModelos(
  corpo: { id?: string; baseUrl: string; apiKey: string },
  lista: HTMLElement,
  statusEl: HTMLElement,
  button: HTMLButtonElement,
  atual: () => boolean,
): Promise<void> {
  setStatus(statusEl, "Buscando modelos…");
  const tinhaFoco = document.activeElement === button;
  button.disabled = true;
  try {
    const data = await pedirPerfis<{ ok: boolean; models?: string[]; error?: string; friendly?: string }>("/models", corpo);
    if (!atual()) return;
    if (!data.ok) {
      setStatus(statusEl, `Erro: ${data.friendly ?? data.error ?? "desconhecido"}`, "error");
      return;
    }
    lista.textContent = "";
    for (const modelo of data.models ?? []) {
      const option = document.createElement("option");
      option.value = modelo;
      lista.appendChild(option);
    }
    setStatus(statusEl, `${data.models?.length ?? 0} modelo(s) encontrado(s). Escolha no campo Modelo ou digite o nome.`, "ok");
  } catch (error) {
    if (atual()) setStatus(statusEl, `Não foi possível buscar os modelos: ${motivo(error)}`, "error");
  } finally {
    if (atual()) {
      button.disabled = false;
      if (tinhaFoco && document.activeElement === document.body) button.focus();
    }
  }
}

function esquecerModelosDoGuia(): void {
  guiaModelosGeracao.avancar();
  onbLlmModelList.textContent = "";
  setStatus(onbLlmModelsResult, "");
  onbLlmModels.disabled = false;
}

liveAiSelect.addEventListener("change", async () => {
  const tinhaFoco = document.activeElement === liveAiSelect;
  liveAiSelect.disabled = true;
  await ativarPerfil(liveAiSelect.value, liveAiStatus);
  renderIaAtiva();
  liveAiSelect.disabled = false;
  if (tinhaFoco && document.activeElement === document.body) liveAiSelect.focus();
});

llmProfileNew.addEventListener("click", () => abrirEditorPerfil(undefined));

llmProfileCancel.addEventListener("click", () => {
  const id = editorPerfil?.id;
  fecharEditorPerfil();
  focarPerfil(id);
});

presetSelect.addEventListener("change", () => {
  aplicarProvedor(presetSelect.value, llmBaseUrl, llmModel);
  descartarPedidosDoEditor();
  renderAvisosChave();
});

llmBaseUrl.addEventListener("input", () => {
  presetSelect.value = onbProvedorDoEndereco(llmBaseUrl.value);
  descartarPedidosDoEditor();
  renderAvisosChave();
});

llmModel.addEventListener("input", esquecerTesteDoEditor);
// "change" cobre a caixa marcada sem digitação.
for (const campo of [apiKeyInput, clearKeyInput]) {
  campo.addEventListener(campo === clearKeyInput ? "change" : "input", () => {
    esquecerTesteDoEditor();
    esquecerModelosDoEditor();
  });
}

llmProfileModels.addEventListener("click", () => {
  const { id, baseUrl, apiKey } = formularioDoPerfil();
  llmProfileResult.dataset.origem = "modelos";
  void buscarModelos({ id, baseUrl, apiKey }, llmModelList, llmProfileResult, llmProfileModels, editorModelosGeracao.marcar());
});

llmProfileTest.addEventListener("click", async () => {
  const falta = onbFaltaNaIa(llmBaseUrl.value, llmModel.value);
  if (falta !== "") {
    setStatus(llmProfileResult, falta, "error");
    return;
  }
  const atual = editorTesteGeracao.marcar();
  llmProfileResult.dataset.origem = "teste";
  setStatus(llmProfileResult, "Testando…");
  const tinhaFoco = document.activeElement === llmProfileTest;
  llmProfileTest.disabled = true;
  try {
    const data = await pedirPerfis<LlmTestResponse>("/test", formularioDoPerfil());
    if (!atual()) return;
    if (data.ok) setStatus(llmProfileResult, `Resposta: ${data.text ?? ""}`, "ok");
    else setStatus(llmProfileResult, `Erro: ${data.friendly ?? data.error ?? "desconhecido"}`, "error");
  } catch (error) {
    if (atual()) setStatus(llmProfileResult, `Não foi possível testar: ${motivo(error)}`, "error");
  } finally {
    if (atual()) {
      llmProfileTest.disabled = false;
      if (tinhaFoco && document.activeElement === document.body) llmProfileTest.focus();
    }
  }
});

llmProfileForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (llmProfileEditor.hidden) return;
  const falta = onbFaltaNaIa(llmBaseUrl.value, llmModel.value);
  if (falta !== "") {
    setStatus(llmProfileResult, falta, "error");
    return;
  }
  const atual = editorGeracao.marcar();
  const id = editorPerfil?.id;
  llmProfileSave.disabled = true;
  try {
    const estado = await pedirPerfis<PerfisIa & { id: string }>("/save", {
      id,
      name: llmProfileName.value.trim(),
      baseUrl: llmBaseUrl.value.trim(),
      model: llmModel.value.trim(),
      apiKey: apiKeyInput.value.trim(),
      clearKey: clearKeyInput.checked,
    });
    const aberto = atual();
    if (aberto) fecharEditorPerfil();
    // O teste da IA feito antes não vale para o perfil que mudou.
    if (estado.id === estado.active) onbLlmResultado = null;
    aplicarPerfis(estado);
    setStatus(llmProfileStatus, "Perfil salvo.", "ok");
    if (aberto) focarPerfil(id);
  } catch (error) {
    if (atual()) setStatus(llmProfileResult, `Não foi possível salvar o perfil: ${motivo(error)}`, "error");
  } finally {
    llmProfileSave.disabled = false;
  }
});

function escolherProvedorDoGuia(): void {
  aplicarProvedor(onbLlmPreset.value, onbLlmBaseUrl, onbLlmModel);
  esquecerModelosDoGuia();
  esquecerTesteDoGuia();
  renderAvisosChaveDoGuia();
}

onbLlmPreset.addEventListener("change", escolherProvedorDoGuia);

for (const botao of Array.from(document.querySelectorAll<HTMLButtonElement>("[data-onb-usar]"))) {
  botao.addEventListener("click", () => {
    onbLlmPreset.value = botao.dataset.onbUsar ?? "";
    escolherProvedorDoGuia();
    atualizarBarraSalvar();
    onbLlmModel.focus();
  });
}

for (const campo of [onbLlmBaseUrl, onbLlmModel, onbLlmApiKey]) {
  campo.addEventListener("input", esquecerTesteDoGuia);
}

onbLlmBaseUrl.addEventListener("input", () => {
  onbLlmPreset.value = onbProvedorDoEndereco(onbLlmBaseUrl.value);
  esquecerModelosDoGuia();
  renderAvisosChaveDoGuia();
});

onbLlmApiKey.addEventListener("input", esquecerModelosDoGuia);

onbLlmModels.addEventListener("click", () => {
  void buscarModelos(
    { id: perfisIa?.active, baseUrl: onbLlmBaseUrl.value.trim(), apiKey: onbLlmApiKey.value.trim() },
    onbLlmModelList,
    onbLlmModelsResult,
    onbLlmModels,
    guiaModelosGeracao.marcar(),
  );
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

liveBehavior.addEventListener("change", () => {
  void salvarLive({ behavior: liveBehavior.value as LiveSettings["behavior"] });
});
liveReplyChat.addEventListener("change", () => void salvarLive({ replyInChat: liveReplyChat.checked }));
liveCallByName.addEventListener("change", () => void salvarLive({ callByName: liveCallByName.checked }));
liveTopicSave.addEventListener("click", () => void salvarLive({ topic: liveTopic.value }));
liveTopicClear.addEventListener("click", () => void salvarLive({ topic: "" }));

function onbGatilhosAtuais(): string[] {
  return csv(botTriggers);
}

function onbNotaCooldown(): string {
  const global = num(modGlobalCooldown);
  const usuario = num(modUserCooldown);
  const g = Number.isFinite(global) ? global : 5;
  const u = Number.isFinite(usuario) ? usuario : 30;
  return `Dica: depois de um teste no painel, o chat pode aguardar ${g} s (no chat inteiro) e ${u} s por pessoa antes de responder de novo.`;
}

async function painelEnviarTeste(user: string, text: string): Promise<boolean> {
  const response = await fetch("/api/test", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ user, text }),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return true;
}

testForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const user = userInput.value;
  const text = textInput.value;
  if (!onbTemGatilho(text, onbGatilhosAtuais())) {
    setStatus(testStatus, "A mensagem precisa começar com um gatilho; sem gatilho o assistente não responde.", "error");
    return;
  }
  try {
    await painelEnviarTeste(user, text);
    setStatus(testStatus, `Teste enviado. ${onbNotaCooldown()}`, "ok");
    textInput.value = "";
    void refresh();
  } catch {
    setStatus(testStatus, "Não foi possível enviar o teste.", "error");
  }
});

textInput.addEventListener("input", () => {
  const texto = textInput.value;
  const semGatilho = texto.trim() !== "" && !onbTemGatilho(texto, onbGatilhosAtuais());
  testWarningEl.hidden = !semGatilho;
  testWarningEl.textContent = semGatilho
    ? "A mensagem não começa com um gatilho; sem gatilho o assistente não responde."
    : "";
});

async function painelTestarLlm(resultEl: HTMLElement, button: HTMLButtonElement): Promise<LlmTestResponse | null> {
  setStatus(resultEl, "Testando…");
  const tinhaFoco = document.activeElement === button;
  button.disabled = true;
  try {
    const response = await fetch("/api/llm-test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    if (response.status === 409) {
      setStatus(resultEl, "Teste em andamento; aguarde.", "error");
      return null;
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = (await response.json()) as LlmTestResponse;
    if (data.ok) setStatus(resultEl, `Resposta: ${data.text ?? ""}`, "ok");
    else setStatus(resultEl, `Erro: ${data.friendly ?? data.error ?? "desconhecido"}`, "error");
    return data;
  } catch {
    setStatus(resultEl, "Não foi possível testar a IA.", "error");
    return null;
  } finally {
    button.disabled = false;
    if (tinhaFoco && document.activeElement === document.body) button.focus();
  }
}

testLlmButton.addEventListener("click", () => void painelTestarLlm(llmTestResult, testLlmButton));

async function painelTestarTts(resultEl: HTMLElement, button: HTMLButtonElement): Promise<void> {
  setStatus(resultEl, "Gerando amostra…");
  button.disabled = true;
  try {
    const response = await fetch("/api/tts-test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ preset: ttsPreset.value }),
    });
    if (response.status === 409) {
      setStatus(resultEl, "Teste em andamento; aguarde.", "error");
      return;
    }
    if (response.status === 400) {
      const data = (await response.json()) as { error?: string };
      setStatus(resultEl, data.error ?? "Voz escolhida não foi encontrada.", "error");
      return;
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = (await response.json()) as { ok: boolean; audio?: string; error?: string };
    if (!data.ok) {
      setStatus(resultEl, `Erro: ${data.error ?? "desconhecido"}`, "error");
      return;
    }
    if (typeof data.audio !== "string" || !TTS_AUDIO_PATH.test(data.audio)) {
      setStatus(resultEl, "Erro: áudio da amostra inválido.", "error");
      return;
    }
    try {
      await new Audio(data.audio).play();
      setStatus(resultEl, "Tocando amostra.", "ok");
    } catch {
      setStatus(resultEl, "Não foi possível tocar o áudio; clique na página e tente de novo.", "error");
    }
  } catch {
    setStatus(resultEl, "Não foi possível gerar a amostra.", "error");
  } finally {
    button.disabled = false;
  }
}

ttsTestButton.addEventListener("click", () => void painelTestarTts(ttsTestResult, ttsTestButton));
onbTestTts.addEventListener("click", () => void painelTestarTts(onbTtsResult, onbTestTts));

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
    const data = (await response.json()) as { ok?: boolean; message?: string };
    if (data.ok === false) {
      setStatus(alertTestResult, data.message ?? "Não foi possível enviar o alerta de teste.", "error");
      return;
    }
    setStatus(alertTestResult, "Alerta de teste enviado.", "ok");
    void refresh();
  } catch {
    setStatus(alertTestResult, "Não foi possível enviar o alerta de teste.", "error");
  } finally {
    testAlertButton.disabled = false;
  }
});

async function painelSalvarConfig(statusEl: HTMLElement, button: HTMLButtonElement): Promise<boolean> {
  const ia = iaDoGuia();
  const faltaNaIa =
    Object.keys(onbLlmParaSalvar(llmCarregado, ia)).length > 0 ? onbFaltaNaIa(ia.baseUrl, ia.model) : "";
  if (faltaNaIa !== "") {
    setStatus(statusEl, faltaNaIa, "error");
    return false;
  }
  setStatus(statusEl, "Salvando…");
  button.disabled = true;
  // Só perdem a validade os testes do que este salvar muda.
  const iaMudou =
    Object.keys(onbLlmParaSalvar(llmCarregado, iaDoGuia())).length > 0 && onbLlmTestado !== assinaturaIa();
  const sbMudou =
    onbAssinaturaConfig(buildConfig().streamerbot) !== onbAssinaturaConfig(onbConfigSalva?.streamerbot);
  let panelUrl: string;
  try {
    const response = await fetch("/api/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        revision: revisaoCarregada,
        config: buildConfig(),
        clearObsPassword: obsClearPassword.checked,
        clearSearchKey: searchKeyClear.checked,
      }),
    });
    if (!response.ok) {
      const data = (await response.json().catch(() => ({}))) as { error?: string };
      setStatus(statusEl, data.error ?? "Não foi possível salvar a configuração. Tente novamente.", "error");
      button.disabled = false;
      atualizarBarraSalvar();
      return false;
    }
    const data = (await response.json()) as { restarting: boolean; panelUrl: string; revision?: string };
    revisaoCarregada = data.revision;
    if (!data.restarting) {
      // Nada secreto fica no DOM; o formulário volta a ser o que foi gravado.
      onbLlmApiKey.value = "";
      obsPassword.value = "";
      obsClearPassword.checked = false;
      searchKeyInput.value = "";
      onbSearchApiKey.value = "";
      searchKeyClear.checked = false;
      assinaturaCarregada = assinaturaFormulario();
      // Testes feitos com a configuração anterior não valem mais.
      if (iaMudou) onbLlmResultado = null;
      if (sbMudou) onbAcoesResultado = null;
      onbFinalOk = false;
      const recarregou = await loadConfig();
      setStatus(
        statusEl,
        recarregou
          ? "Configuração salva; já está valendo."
          : "Configuração salva; já está valendo. Recarregue a página para ver os valores.",
        "ok",
      );
      button.disabled = false;
      atualizarBarraSalvar();
      return true;
    }
    panelUrl = data.panelUrl;
    // A chave da Tavily não fica no DOM depois de um salvamento bem-sucedido.
    searchKeyInput.value = "";
    onbSearchApiKey.value = "";
    searchKeyClear.checked = false;
    assinaturaCarregada = assinaturaFormulario();
    atualizarBarraSalvar();
    setStatus(statusEl, "Reiniciando…", "ok");
  } catch {
    setStatus(statusEl, "Não foi possível salvar a configuração.", "error");
    button.disabled = false;
    atualizarBarraSalvar();
    return false;
  }
  await waitForServer(panelUrl);
  location.href = panelUrl;
  return false;
}

configForm.addEventListener("submit", (event) => {
  event.preventDefault();
  void painelSalvarConfig(configStatus, saveButton).then((ok) => {
    unsavedMessage.textContent = ok ? "Você tem alterações não salvas" : configStatus.textContent;
  });
});

unsavedSaveButton.addEventListener("click", () => {
  if (saveButton.disabled) return;
  configForm.requestSubmit(saveButton);
});

unsavedDiscardButton.addEventListener("click", () => {
  void (async () => {
    unsavedDiscardButton.disabled = true;
    try {
      if (await loadConfig()) setStatus(configStatus, "Alterações descartadas.", "ok");
    } finally {
      unsavedDiscardButton.disabled = false;
      atualizarBarraSalvar();
    }
  })();
});

window.addEventListener("beforeunload", (event) => {
  if (!formularioSujo()) return;
  event.preventDefault();
});

document.addEventListener("input", atualizarBarraSalvar);
document.addEventListener("change", atualizarBarraSalvar);

const MAX_OBS_PICKER_ITEMS = 30;
const OBS_PICKER_MAX_NAME_CHARS = 100;
let obsPickerFetched: { scenes: string[]; sources: string[] } | null = null;
let obsFetchGeneration = 0;

function limparObsPicker(): void {
  obsFetchGeneration++;
  obsFetchResources.disabled = false;
  obsFetchResources.textContent = "Buscar cenas e fontes do OBS";
  obsPickerFetched = null;
  obsPicker.hidden = true;
  obsPicker.textContent = "";
  obsFetchStatus.textContent = "";
}

function syncObsPickerCheckboxes(): void {
  if (!obsPickerFetched) return;
  const sets = {
    scenes: new Set(lines(voiceScenes)),
    sources: new Set(lines(voiceSources)),
  };
  const boxes = obsPicker.querySelectorAll<HTMLInputElement>("input[type='checkbox'][data-obs-kind]");
  for (const box of boxes) {
    const kind = box.dataset.obsKind;
    const name = box.dataset.obsName ?? "";
    if (kind === "scenes" || kind === "sources") {
      box.checked = sets[kind].has(name);
    }
  }
}

function aplicarListaObs(textarea: HTMLTextAreaElement, items: string[]): void {
  textarea.value = items.join("\n");
  syncObsPickerCheckboxes();
  atualizarBarraSalvar();
}

function montarGrupoObsPicker(
  titulo: string,
  kind: "scenes" | "sources",
  items: string[],
  textarea: HTMLTextAreaElement,
): HTMLElement {
  const group = document.createElement("div");
  group.className = "obs-picker-group";

  const header = document.createElement("div");
  header.className = "obs-picker-header";
  const heading = document.createElement("strong");
  heading.textContent = titulo;
  header.appendChild(heading);

  const actions = document.createElement("div");
  actions.className = "obs-picker-actions";
  const selectAll = document.createElement("button");
  selectAll.type = "button";
  selectAll.className = "secondary";
  selectAll.textContent = "Marcar todas";
  selectAll.addEventListener("click", () => {
    const current = lines(textarea);
    const seen = new Set(current);
    let skipped = 0;
    for (const item of items) {
      if (seen.has(item)) continue;
      if (current.length >= MAX_OBS_PICKER_ITEMS) {
        skipped++;
        continue;
      }
      current.push(item);
      seen.add(item);
    }
    aplicarListaObs(textarea, current);
    if (skipped > 0) {
      obsFetchStatus.textContent = `O limite é de ${MAX_OBS_PICKER_ITEMS} itens por lista; ${skipped} ficaram de fora.`;
    }
  });
  const clearAll = document.createElement("button");
  clearAll.type = "button";
  clearAll.className = "secondary";
  clearAll.textContent = "Desmarcar todas";
  clearAll.addEventListener("click", () => {
    const fetched = new Set(items);
    aplicarListaObs(
      textarea,
      lines(textarea).filter((item) => !fetched.has(item)),
    );
  });
  actions.append(selectAll, clearAll);
  header.appendChild(actions);
  group.appendChild(header);

  const list = document.createElement("div");
  list.className = "obs-picker-list";
  for (const name of items) {
    const label = document.createElement("label");
    label.className = "toggle obs-picker-item";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.dataset.obsKind = kind;
    checkbox.dataset.obsName = name;
    checkbox.addEventListener("change", () => {
      const current = lines(textarea);
      if (checkbox.checked) {
        if (current.includes(name)) return;
        if (current.length >= MAX_OBS_PICKER_ITEMS) {
          checkbox.checked = false;
          obsFetchStatus.textContent = `O limite é de ${MAX_OBS_PICKER_ITEMS} itens por lista; desmarque um antes de adicionar outro.`;
          return;
        }
        current.push(name);
        aplicarListaObs(textarea, current);
      } else {
        aplicarListaObs(
          textarea,
          current.filter((item) => item !== name),
        );
      }
    });
    const text = document.createElement("span");
    text.textContent = name;
    label.append(checkbox, text);
    list.appendChild(label);
  }
  group.appendChild(list);
  return group;
}

obsFetchResources.addEventListener("click", () => {
  void (async () => {
    const gen = ++obsFetchGeneration;
    obsFetchResources.disabled = true;
    obsFetchStatus.textContent = "Buscando cenas e fontes do OBS…";
    try {
      const response = await fetch("/api/obs/resources");
      if (gen !== obsFetchGeneration) return;
      if (!response.ok) {
        limparObsPicker();
        obsFetchStatus.textContent = "Não consegui buscar cenas e fontes do OBS agora. Tente de novo.";
        return;
      }
      const data = (await response.json()) as {
        connected: boolean;
        status: string;
        scenes: string[];
        sources: string[];
        message: string;
      };
      if (gen !== obsFetchGeneration) return;
      if (!data.connected) {
        obsPickerFetched = null;
        obsPicker.hidden = true;
        obsPicker.textContent = "";
        obsFetchStatus.textContent = data.message || "OBS não está conectado.";
        return;
      }
      const rawScenes = Array.isArray(data.scenes) ? data.scenes : [];
      const rawSources = Array.isArray(data.sources) ? data.sources : [];
      const scenes = rawScenes.filter((name) => name.length <= OBS_PICKER_MAX_NAME_CHARS);
      const sources = rawSources.filter((name) => name.length <= OBS_PICKER_MAX_NAME_CHARS);
      const ignoredLong = rawScenes.length - scenes.length + (rawSources.length - sources.length);
      obsPickerFetched = { scenes, sources };

      let dirty = false;
      if (lines(voiceScenes).length === 0 && scenes.length > 0) {
        voiceScenes.value = scenes.slice(0, MAX_OBS_PICKER_ITEMS).join("\n");
        dirty = true;
      }
      if (lines(voiceSources).length === 0 && sources.length > 0) {
        voiceSources.value = sources.slice(0, MAX_OBS_PICKER_ITEMS).join("\n");
        dirty = true;
      }

      obsPicker.textContent = "";
      if (scenes.length > 0) {
        obsPicker.appendChild(montarGrupoObsPicker("Cenas do OBS", "scenes", scenes, voiceScenes));
      }
      if (sources.length > 0) {
        obsPicker.appendChild(montarGrupoObsPicker("Fontes do OBS", "sources", sources, voiceSources));
      }
      obsPicker.hidden = scenes.length === 0 && sources.length === 0;
      syncObsPickerCheckboxes();

      const parts = [data.message];
      if (ignoredLong > 0) {
        parts.push(`${ignoredLong} nome(s) com mais de ${OBS_PICKER_MAX_NAME_CHARS} caracteres foram ignorados.`);
      }
      if (scenes.length > MAX_OBS_PICKER_ITEMS || sources.length > MAX_OBS_PICKER_ITEMS) {
        parts.push(`Cada lista aceita até ${MAX_OBS_PICKER_ITEMS} itens.`);
      }
      if (dirty) parts.push("Lista preenchida — clique em Salvar para confirmar.");
      obsFetchStatus.textContent = parts.join(" ");
      if (dirty) atualizarBarraSalvar();
    } catch {
      if (gen !== obsFetchGeneration) return;
      obsPickerFetched = null;
      obsPicker.hidden = true;
      obsPicker.textContent = "";
      obsFetchStatus.textContent = "Não consegui buscar cenas e fontes do OBS agora. Confira se o assistente está aberto.";
    } finally {
      if (gen === obsFetchGeneration) obsFetchResources.disabled = false;
    }
  })();
});

voiceScenes.addEventListener("input", syncObsPickerCheckboxes);
voiceSources.addEventListener("input", syncObsPickerCheckboxes);
for (const field of [obsEnabled, obsHost, obsPort, obsPassword, obsClearPassword]) {
  field.addEventListener("input", limparObsPicker);
  field.addEventListener("change", limparObsPicker);
}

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
  const anterior = painelSecaoAtual;
  painelSecaoAtual = id;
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
  if (id === "memoria" && (anterior !== "memoria" || !viewersCarregados)) {
    viewersCarregados = true;
    void loadViewers();
  }
  atualizarBarraSalvar();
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

function painelNomeComNumeros(el: HTMLElement, texto: string): void {
  el.textContent = "";
  for (const parte of texto.split(/(\d+)/)) {
    if (parte === "") continue;
    if (/^\d+$/.test(parte)) {
      const num = document.createElement("span");
      num.className = "num";
      num.textContent = parte;
      el.appendChild(num);
    } else {
      el.appendChild(document.createTextNode(parte));
    }
  }
}

function painelDefinirNome(nome: string): void {
  const limpo = nome.trim();
  painelNome = limpo === "" ? PAINEL_NOME_PADRAO : limpo;
  painelNomeComNumeros(assistantNameEl, painelNome);
}

function painelAtualizarBoasVindas(): void {
  welcomeCard.hidden = !onbAberto;
}

function onbCarregarLocal(): void {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(PAINEL_ONBOARDING_KEY);
  } catch {
    raw = null;
  }
  onbProgresso = onbLerProgresso(raw);
}

function onbSalvarLocal(): void {
  try {
    localStorage.setItem(PAINEL_ONBOARDING_KEY, JSON.stringify(onbProgresso));
  } catch {
    // armazenamento indisponível; o progresso vale só nesta aba
  }
}

function onbContexto(): OnbContexto {
  return {
    configured: configuredFlag,
    config: onbConfigSalva,
    llmTest: onbLlmResultado,
    checkActions: onbAcoesResultado,
    overlayClients: onbUltimoEstado?.overlayClients ?? 0,
    streamerbotInfo: onbUltimoEstado?.streamerbotInfo ?? null,
    finalTestOk: onbFinalOk,
    localProgress: onbProgresso,
    log: onbUltimoEstado?.log ?? [],
    now: Date.now(),
  };
}

function onbSincronizarCampos(): void {
  onbBotName.value = botName.value;
  onbBotTriggers.value = botTriggers.value;
  onbSearchApiKey.value = searchKeyInput.value;
  onbTtsEnabled.checked = ttsEnabled.checked;
  onbVoiceEnabled.checked = voiceEnabled.checked;
  onbSearchEnabled.checked = searchEnabled.checked;
  onbAlertsEnabled.checked = alertsEnabled.checked;
  onbMemoryEnabled.checked = memoryEnabled.checked;
  onbSpontaneousEnabled.checked = spontaneousEnabled.checked;
  onbObsEnabled.checked = obsEnabled.checked;
  onbActionTwitch.textContent = actionTwitch.value.trim();
  onbActionYoutube.textContent = actionYoutube.value.trim();
  onbActionKick.textContent = actionKick.value.trim();
  if (onbConfigSalva) {
    const padrao = onbUsaAcoesPadrao(onbConfigSalva);
    onbJeitoRapido.hidden = !padrao;
    onbPackIndisponivel.hidden = padrao;
  }
}

function onbLigarTexto(canonico: HTMLInputElement, espelho: HTMLInputElement): void {
  canonico.addEventListener("input", () => {
    espelho.value = canonico.value;
  });
  espelho.addEventListener("input", () => {
    canonico.value = espelho.value;
  });
}

function onbLigarCaixa(canonico: HTMLInputElement, espelho: HTMLInputElement): void {
  canonico.addEventListener("change", () => {
    espelho.checked = canonico.checked;
  });
  espelho.addEventListener("change", () => {
    canonico.checked = espelho.checked;
    onbAtualizarDinamicos();
  });
}

onbLigarTexto(botName, onbBotName);
onbLigarTexto(botTriggers, onbBotTriggers);
onbBotName.addEventListener("input", () => {
  const antes = csv(onbBotTriggers);
  const { nome, gatilhos } = onbSeguirNome(nomeDosGatilhos, onbBotName.value, antes);
  nomeDosGatilhos = nome;
  if (gatilhos !== antes) botTriggers.value = onbBotTriggers.value = gatilhos.join(", ");
});
onbLigarTexto(searchKeyInput, onbSearchApiKey);
onbLigarCaixa(ttsEnabled, onbTtsEnabled);
onbLigarCaixa(voiceEnabled, onbVoiceEnabled);
onbLigarCaixa(searchEnabled, onbSearchEnabled);
onbLigarCaixa(alertsEnabled, onbAlertsEnabled);
onbLigarCaixa(memoryEnabled, onbMemoryEnabled);
onbMemoryEnabled.addEventListener("change", () => {
  if (onbMemoryEnabled.checked) {
    memoryNotes.checked = true;
    atualizarBarraSalvar();
  }
});
onbLigarCaixa(spontaneousEnabled, onbSpontaneousEnabled);
onbLigarCaixa(obsEnabled, onbObsEnabled);
for (const [canonico, espelho] of [
  [actionTwitch, onbActionTwitch],
  [actionYoutube, onbActionYoutube],
  [actionKick, onbActionKick],
] as Array<[HTMLInputElement, HTMLElement]>) {
  canonico.addEventListener("input", () => {
    espelho.textContent = canonico.value.trim();
  });
}
onbBotTriggers.addEventListener("input", () => {
  if (onbAberto && onbPasso === 6) {
    onbAtualizarAvisoTeste();
  }
});

function onbAtualizarAvisoTeste(): void {
  const texto = onbTestText.value;
  const triggers = onbGatilhosAtuais();
  const semGatilho = texto.trim() !== "" && !onbTemGatilho(texto, triggers);
  onbTestWarning.hidden = !semGatilho;
  onbTestWarning.textContent = semGatilho
    ? "A mensagem não começa com um gatilho; sem gatilho o assistente não responde."
    : "";
  onbAddTrigger.hidden = !semGatilho;
}

function onbAtualizarObs(forcar: boolean): void {
  if (!forcar && !(onbAberto && onbPasso === 4)) return;
  const clientes = onbUltimoEstado?.overlayClients ?? 0;
  if (clientes >= 1) setStatus(onbObsResult, "Overlay conectado ao OBS", "ok");
  else setStatus(onbObsResult, "Ainda não vi o overlay. Salve a fonte no OBS e deixe a cena visível", "");
}

function onbAtualizarResumo(): void {
  onbSummary.textContent = "";
  for (const item of onbResumoFinal(onbContexto())) {
    const li = document.createElement("li");
    li.className = `onb-item onb-item-${item.estado}`;
    li.textContent = `${item.rotulo}: ${onbTextoStatus(item.estado)}`;
    onbSummary.appendChild(li);
  }
}

function onbAtualizarProgresso(): void {
  let feitos = 0;
  for (const seg of onbSegs) {
    const n = Number(seg.dataset.onbSeg ?? "0");
    const estado = onbStatusPasso(n, onbContexto());
    if (estado !== "pendente") feitos++;
    seg.classList.toggle("done", estado === "ok" || estado === "pulado");
    seg.classList.toggle("atual", n === onbPasso);
    seg.dataset.status = estado;
    seg.title = `Passo ${n}: ${onbTextoStatus(estado)}`;
  }
  onboardingProgress.setAttribute("aria-valuenow", String(feitos));
  onboardingProgress.setAttribute("aria-valuetext", `Passo ${onbPasso} de 6, ${feitos} concluídos`);
}

function onbAtualizarCabecalho(): void {
  const ctx = onbContexto();
  const todosProntos = ONB_PASSOS.every((passo) => onbStatusPasso(passo, ctx) !== "pendente");
  const src = `/sprites/${todosProntos ? "feliz" : "pensando"}-0.png`;
  if (onboardingMascot.getAttribute("src") !== src) onboardingMascot.setAttribute("src", src);
  const nomeSalvo = configuredFlag && onbConfigSalva ? onbConfigSalva.bot.name.trim() : "";
  onboardingSub.textContent =
    nomeSalvo !== ""
      ? `Em 6 passos, ${nomeSalvo} fica pronto para a sua live.`
      : "Em 6 passos, seu assistente fica pronto para a sua live.";
}

function onbAtualizarDinamicos(): void {
  onbAtualizarCabecalho();
  onbSearchKeyBox.hidden = !onbSearchEnabled.checked;
  if (!onbAberto) return;
  onbAtualizarProgresso();
  if (onbPasso === 3 && onbStatusPasso(3, onbContexto()) === "pendente") {
    const info = onbUltimoEstado?.streamerbotInfo ?? null;
    if (info?.status !== "connected") setStatus(onbSbResult, onbInfoSb(info), "error");
  }
  if (onbPasso === 2) {
    const aviso = onbAvisoLlm(onbContexto());
    if (aviso !== "") setStatus(onbLlmResult, aviso);
  }
  if (onbPasso === 4) onbAtualizarObs(false);
  if (onbPasso === 6) onbAtualizarResumo();
  const estado = onbStatusPasso(onbPasso, onbContexto());
  setStatus(onboardingStatus, `Passo ${onbPasso} de 6: ${onbTextoStatus(estado)}`, estado === "ok" ? "ok" : "");
}

function onbIrPara(passo: number, focar: boolean): void {
  onbPasso = Math.min(6, Math.max(1, passo));
  for (const step of onbSteps) {
    step.hidden = Number(step.dataset.onbStep ?? "0") !== onbPasso;
  }
  onboardingBack.disabled = onbPasso === 1;
  onboardingNext.hidden = onbPasso === 6;
  onboardingFinish.hidden = onbPasso !== 6;
  if (onbPasso === 6 && onbTestText.value.trim() === "") {
    onbTestText.value = onbSugestaoTeste(onbGatilhosAtuais());
    onbAtualizarAvisoTeste();
  }
  onbAtualizarDinamicos();
  if (focar) {
    const titulo = document.getElementById(`onb-step-${onbPasso}-title`);
    if (titulo) titulo.focus();
  }
}

function onbAbrir(passo: number, focar: boolean): void {
  onbAberto = true;
  welcomeCard.hidden = false;
  aoVivoSecao.classList.add("onboarding-ativo");
  if (painelRotaDoHash() !== "ao-vivo" || location.hash !== "#ao-vivo") {
    history.replaceState(null, "", "#ao-vivo");
    painelMostrarSecao("ao-vivo", false);
  }
  atualizarBarraSalvar();
  onbIrPara(passo, focar);
  if (focar) welcomeCard.scrollIntoView({ block: "start" });
}

function onbFechar(): void {
  onbAberto = false;
  welcomeCard.hidden = true;
  aoVivoSecao.classList.remove("onboarding-ativo");
  atualizarBarraSalvar();
}

function onbMarcar(passo: number, estado: "ok" | "skipped"): void {
  onbProgresso = onbSalvarProgresso(onbProgresso, passo, estado);
  onbSalvarLocal();
  onbAtualizarDinamicos();
}

function onbConcluir(): void {
  onbProgresso = { done: true, steps: { ...onbProgresso.steps } };
  onbSalvarLocal();
  onbFechar();
  history.replaceState(null, "", "#ao-vivo");
  painelMostrarSecao("ao-vivo", false);
  const titulo = document.getElementById("titulo-ao-vivo");
  if (titulo) titulo.focus();
}

function onbCopiarComBotao(button: HTMLButtonElement, texto: string): void {
  const original = button.textContent ?? "Copiar";
  void onbCopiarTexto(texto, button).then((ok) => {
    button.textContent = ok ? "Copiado!" : "Selecione e copie";
    setTimeout(() => {
      button.textContent = original;
    }, 1600);
  });
}

for (const botao of Array.from(document.querySelectorAll<HTMLButtonElement>(".onb-copy[data-copy]"))) {
  botao.addEventListener("click", () => onbCopiarComBotao(botao, botao.dataset.copy ?? ""));
}
onbCopyTwitch.addEventListener("click", () => onbCopiarComBotao(onbCopyTwitch, onbActionTwitch.textContent ?? ""));
onbCopyYoutube.addEventListener("click", () => onbCopiarComBotao(onbCopyYoutube, onbActionYoutube.textContent ?? ""));
onbCopyKick.addEventListener("click", () => onbCopiarComBotao(onbCopyKick, onbActionKick.textContent ?? ""));
onbCopyPack.addEventListener("click", () => onbCopiarComBotao(onbCopyPack, ONB_ACOES_PRONTAS));

function onbMostrarSimilares(similares: Array<{ expected: string; found: string }>): void {
  onbActionsSimilar.textContent = "";
  onbActionsSimilar.hidden = similares.length === 0;
  for (const item of similares) {
    const li = document.createElement("li");
    li.textContent = `Encontrei '${item.found}': renomeie para exatamente '${item.expected}'`;
    onbActionsSimilar.appendChild(li);
  }
}

onbCheck1.addEventListener("click", () => {
  const nome = onbBotName.value.trim();
  const triggers = csv(onbBotTriggers);
  if (nome !== "" && triggers.length > 0) {
    onbMarcar(1, "ok");
    setStatus(onbStep1Result, "ok — nome e chamada preenchidos. Avançar salva.", "ok");
  } else {
    setStatus(onbStep1Result, "pendente — preencha o nome e pelo menos uma palavra que chama o assistente.", "error");
  }
});

onbLlmTestar.addEventListener("click", async () => {
  const falta = onbFaltaNaIa(onbLlmBaseUrl.value, onbLlmModel.value);
  if (falta !== "") {
    setStatus(onbLlmResult, falta, "error");
    return;
  }
  const atual = guiaTesteGeracao.marcar();
  const testado = assinaturaIa();
  setStatus(onbLlmResult, "Testando…");
  const tinhaFoco = document.activeElement === onbLlmTestar;
  onbLlmTestar.disabled = true;
  try {
    const data = await pedirPerfis<LlmTestResponse>("/test", { id: perfisIa?.active, ...iaDoGuia() });
    if (!atual()) return;
    onbLlmTestado = testado;
    onbLlmResultado = { ok: data.ok, at: Date.now() };
    if (data.ok) setStatus(onbLlmResult, `Resposta: ${data.text ?? ""}`, "ok");
    else setStatus(onbLlmResult, `Erro: ${data.friendly ?? data.error ?? "desconhecido"}`, "error");
    onbAtualizarDinamicos();
  } catch (error) {
    if (atual()) setStatus(onbLlmResult, `Não foi possível testar: ${motivo(error)}`, "error");
  } finally {
    if (atual()) {
      onbLlmTestar.disabled = false;
      if (tinhaFoco && document.activeElement === document.body) onbLlmTestar.focus();
    }
  }
});

onbCheckSb.addEventListener("click", async () => {
  setStatus(onbSbResult, "Conferindo…");
  try {
    const response = await fetch("/api/state");
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const state = (await response.json()) as StateResponse;
    onbUltimoEstado = state;
    if (state.streamerbot) renderSbStatus(state.streamerbot, state.streamerbotInfo);
    const info = state.streamerbotInfo ?? null;
    const conectado = info?.status === "connected";
    setStatus(onbSbResult, onbInfoSb(info), conectado ? "ok" : "error");
  } catch {
    setStatus(onbSbResult, "Não foi possível consultar o Streamer.bot agora. Tente de novo.", "error");
  }
});

onbCheckActions.addEventListener("click", async () => {
  setStatus(onbActionsResult, "Conferindo…");
  const tinhaFoco = document.activeElement === onbCheckActions;
  onbCheckActions.disabled = true;
  try {
    const response = await fetch("/api/streamerbot/check-actions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = (await response.json()) as CheckActionsResponse;
    onbAcoesResultado = { connected: data.connected, missing: data.missing };
    onbMostrarSimilares(data.similar ?? []);
    const completo = data.connected && data.missing.length === 0;
    let texto = data.message;
    if (data.connected && data.missing.length > 0) {
      texto += ` (encontradas: ${data.found.join(", ") || "nenhuma"}; faltando: ${data.missing.join(", ")})`;
    }
    setStatus(onbActionsResult, `${completo ? "ok" : "pendente"} — ${texto}`, completo ? "ok" : "error");
    onbAtualizarDinamicos();
  } catch {
    onbMostrarSimilares([]);
    setStatus(onbActionsResult, "Não foi possível conferir as ações agora. Tente de novo.", "error");
  } finally {
    onbCheckActions.disabled = false;
    if (tinhaFoco && document.activeElement === document.body) onbCheckActions.focus();
  }
});

const onbReplyButtons = [onbReplyTwitch, onbReplyYoutube, onbReplyKick];

function onbAtualizarBotoesReply(): void {
  const habilitado = onbPodeTestarReply(onbConfirmReply.checked) && !onbReplyEmCurso;
  for (const botao of onbReplyButtons) botao.disabled = !habilitado;
}

onbConfirmReply.addEventListener("change", () => onbAtualizarBotoesReply());

for (const botao of onbReplyButtons) {
  botao.addEventListener("click", async () => {
    if (!onbPodeTestarReply(onbConfirmReply.checked) || onbReplyEmCurso) return;
    const platform = botao.dataset.onbReply;
    if (platform !== "twitch" && platform !== "youtube" && platform !== "kick") return;
    onbReplyEmCurso = true;
    onbAtualizarBotoesReply();
    setStatus(onbReplyResult, "Enviando mensagem de teste ao chat…");
    try {
      const response = await fetch("/api/streamerbot/test-reply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ platform, confirm: true }),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = (await response.json()) as { ok: boolean; action?: string; error?: string; friendly?: string };
      if (data.ok) setStatus(onbReplyResult, `ok — mensagem enviada ao chat (ação ${data.action ?? ""}).`, "ok");
      else setStatus(onbReplyResult, `erro — ${data.friendly ?? data.error ?? "desconhecido"}`, "error");
    } catch {
      setStatus(onbReplyResult, "Não foi possível enviar a mensagem de teste ao chat.", "error");
    } finally {
      onbReplyEmCurso = false;
      onbAtualizarBotoesReply();
    }
  });
}

onbCheck4.addEventListener("click", () => onbAtualizarObs(true));

onbTestOverlay.addEventListener("click", async () => {
  setStatus(onbOverlayTestResult, "Enviando teste para o overlay…");
  const tinhaFoco = document.activeElement === onbTestOverlay;
  onbTestOverlay.disabled = true;
  try {
    const response = await fetch("/api/overlay-test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = (await response.json()) as { overlayClients: number };
    if (onbUltimoEstado) onbUltimoEstado = { ...onbUltimoEstado, overlayClients: data.overlayClients };
    const extra = data.overlayClients > 0 ? ` (${data.overlayClients} overlay conectado)` : " (nenhum overlay conectado ainda)";
    setStatus(onbOverlayTestResult, `Olhe o OBS: o balão deve aparecer${extra}.`, data.overlayClients > 0 ? "ok" : "");
    onbAtualizarObs(true);
  } catch {
    setStatus(onbOverlayTestResult, "Não foi possível enviar o teste para o overlay.", "error");
  } finally {
    onbTestOverlay.disabled = false;
    if (tinhaFoco && document.activeElement === document.body) onbTestOverlay.focus();
  }
});

onbTestText.addEventListener("input", () => onbAtualizarAvisoTeste());
onbAddTrigger.addEventListener("click", () => {
  onbTestText.value = onbTextoComGatilho(onbTestText.value, onbGatilhosAtuais());
  onbAtualizarAvisoTeste();
  onbTestText.focus();
});

async function onbAguardarRespostaTeste(desde: string): Promise<void> {
  for (let tentativa = 0; tentativa < 16; tentativa++) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    try {
      const response = await fetch("/api/state");
      if (!response.ok) continue;
      const state = (await response.json()) as StateResponse;
      const resposta = onbRespostaNova(state.log ?? [], desde);
      if (resposta) {
        onbFinalOk = true;
        onbMarcar(6, "ok");
        setStatus(onbTestResult, `ok — resposta apareceu no registro: ${resposta.text}`, "ok");
        void refresh();
        return;
      }
    } catch {
      // servidor ocupado; tenta de novo
    }
  }
  setStatus(onbTestResult, "Enviado, mas ainda não vi a resposta no registro. Confira o Registro em Ao vivo.", "error");
}

onbTestSend.addEventListener("click", async () => {
  const texto = onbTestText.value;
  if (!onbTemGatilho(texto, onbGatilhosAtuais())) {
    onbAtualizarAvisoTeste();
    setStatus(onbTestResult, "A mensagem precisa começar com um gatilho; sem gatilho o assistente não responde.", "error");
    return;
  }
  const tinhaFoco = document.activeElement === onbTestSend;
  onbTestSend.disabled = true;
  setStatus(onbTestResult, "Enviando…");
  try {
    const antes = await fetch("/api/state");
    if (!antes.ok) throw new Error(`HTTP ${antes.status}`);
    const desde = ((await antes.json()) as StateResponse).log?.at(-1)?.time ?? "";
    await painelEnviarTeste("Painel", texto);
    setStatus(onbTestResult, "Enviado; esperando a resposta aparecer no registro…");
    await onbAguardarRespostaTeste(desde);
  } catch {
    setStatus(onbTestResult, "Não foi possível enviar o teste.", "error");
  } finally {
    onbTestSend.disabled = false;
    if (tinhaFoco && document.activeElement === document.body) onbTestSend.focus();
  }
});

const guiaPortao = onbPortao();
const onboardingBotoes = [onboardingBack, onboardingNext, onboardingFinish, onboardingSkip];

// Salva o que mudou antes de sair do passo; enquanto salva, a navegação fica parada.
async function onbSalvarPasso(botao: HTMLButtonElement): Promise<boolean> {
  const antes = onboardingBotoes.map((b) => b.disabled);
  for (const b of onboardingBotoes) b.disabled = true;
  let ok = false;
  try {
    ok = await painelSalvarConfig(onboardingSaveStatus, botao);
  } finally {
    onboardingBotoes.forEach((b, i) => (b.disabled = antes[i]));
    if (!ok && document.activeElement === document.body) botao.focus();
  }
  return ok;
}

onboardingBack.addEventListener("click", () => {
  setStatus(onboardingSaveStatus, "");
  if (onbPasso > 1) onbIrPara(onbPasso - 1, true);
});
onboardingNext.addEventListener("click", (event) => {
  setStatus(onboardingSaveStatus, "");
  void guiaPortao(event.detail, formularioSujo(), () => onbSalvarPasso(onboardingNext), () => {
    if (onbPasso < 6) onbIrPara(onbPasso + 1, true);
  });
});
onboardingSkip.addEventListener("click", () => {
  setStatus(onboardingSaveStatus, "");
  onbMarcar(onbPasso, "skipped");
  if (onbPasso < 6) onbIrPara(onbPasso + 1, true);
});
onboardingFinish.addEventListener("click", (event) => {
  setStatus(onboardingSaveStatus, "");
  void guiaPortao(event.detail, formularioSujo(), () => onbSalvarPasso(onboardingFinish), onbConcluir);
});

function painelDefinirMascote({ expr, texto }: { expr: PainelMascoteExpr; texto: string }): void {
  painelMascote = expr;
  const src = `/sprites/${expr}-0.png`;
  if (painelMascotImg.getAttribute("src") !== src) painelMascotImg.setAttribute("src", src);
  if (mascotMoodEl.textContent !== texto) mascotMoodEl.textContent = texto;
}

function painelAtualizarMascote(entries: LogEntry[], state: StateResponse): void {
  const agora = Date.now();
  const recente = (iso: string): boolean => {
    const t = new Date(iso).getTime();
    return !Number.isNaN(t) && agora - t >= 0 && agora - t < PAINEL_MS_RECENTE;
  };
  const ultima = entries[entries.length - 1];
  painelDefinirMascote(
    onbHumor({
      guiaAberto: onbAberto,
      erroRecente: entries.some((entry) => entry.kind === "error" && recente(entry.time)),
      sbCaiu: sbEnabled.checked && state.streamerbot === "disconnected",
      pensando: ultima !== undefined && ultima.kind === "in" && recente(ultima.time),
      configurado: configuredFlag,
    }),
  );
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
  onbAbrir(1, false);
  welcomeCard.scrollIntoView({ block: "start" });
  const titulo = document.getElementById("welcome-title");
  if (titulo) titulo.focus();
});

voiceListenButton.addEventListener("click", () => startListening());
connectPanelSocket();

painelInicializarTema();
painelInicializarRotas();
painelAtualizarChips();
painelDefinirMascote(onbHumor({ guiaAberto: false, erroRecente: false, sbCaiu: false, pensando: false, configurado: false }));
onbAtualizarBotoesReply();
onbAtualizarCabecalho();

void refresh();
void loadConfig();
void loadPersona();
setInterval(() => void refresh(), REFRESH_MS);

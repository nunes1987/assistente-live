type Expression = "neutro" | "feliz" | "bravo" | "pensando";

type BubbleStyle = "pixel" | "nuvem" | "quadrinho" | "minimalista";
type BubbleSide = "direita" | "esquerda";
type AppearanceFont = "pixelify" | "press-start" | "vt323" | "nunito";

interface Appearance {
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

type ServerMessage =
  | { type: "thinking" }
  | { type: "say"; text: string; expression: Expression; audio?: string }
  | { type: "idle" }
  | { type: "listening"; on: boolean }
  | { type: "appearance"; appearance: unknown };

interface SayMessage {
  text: string;
  expression: Expression;
  audio?: string;
}

const EXPRESSIONS: Expression[] = ["neutro", "feliz", "bravo", "pensando"];
const FRAME_COUNT = 3;
const MOUTH_INTERVAL_MS = 100;
const MOUTH_CYCLE = [0, 1, 2, 1];
const MAX_SAY_QUEUE = 5;
const AUDIO_MS_PER_CHAR = 120;
const AUDIO_SAFETY_EXTRA_MS = 5000;
const RECONNECT_MS = 2000;
const AUDIO_PATH = /^\/audio\/[0-9a-f-]{36}\.mp3$/;
const SPRITE_W = 101;
const SPRITE_H = 170;

const BUBBLE_STYLES: BubbleStyle[] = ["pixel", "nuvem", "quadrinho", "minimalista"];
const BUBBLE_SIDES: BubbleSide[] = ["direita", "esquerda"];
const FONT_FAMILIES: Record<AppearanceFont, string> = {
  pixelify: '"Pixelify Sans", "Segoe UI", system-ui, sans-serif',
  "press-start": '"Press Start 2P", monospace',
  vt323: '"VT323", monospace',
  nunito: '"Nunito", "Segoe UI", system-ui, sans-serif',
};
const DEFAULT_APPEARANCE: Appearance = {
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
};
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

const IDLE_FRAMES = ["idle-0", "idle-1", "idle-0", "idle-2"];
const IDLE_FRAME_MS = 500;
const BLINK_FRAMES: Array<[string, number]> = [
  ["blink-1", 70],
  ["blink-2", 100],
  ["blink-3", 70],
];
const IDLE_SPRITES = ["idle-0", "idle-1", "idle-2", "blink-1", "blink-2", "blink-3"];

const mascot = document.getElementById("mascot") as HTMLImageElement | null;
const balloon = document.getElementById("balloon") as HTMLDivElement | null;
const stage = document.getElementById("stage") as HTMLDivElement | null;
const micBadge = document.getElementById("mic-badge") as HTMLDivElement | null;

if (!mascot || !balloon || !stage) {
  throw new Error("Elementos do overlay não encontrados");
}

const mascotEl: HTMLImageElement = mascot;
const balloonEl: HTMLDivElement = balloon;
const stageEl: HTMLDivElement = stage;

let expression: Expression = "neutro";
let mouthFrame = 0;
let mouthTimer: ReturnType<typeof setTimeout> | null = null;
let mouthIndex = 0;
const timers = new Set<ReturnType<typeof setTimeout>>();
let speaking = false;
const sayQueue: SayMessage[] = [];
let currentAudio: HTMLAudioElement | null = null;
let autoplayHintLogged = false;
let typeIntervalMs = 1000 / DEFAULT_APPEARANCE.typingSpeed;
let holdMs = DEFAULT_APPEARANCE.holdSeconds * 1000;

const idleTimers = new Set<ReturnType<typeof setTimeout>>();
let idleActive = false;
let idleFrameIndex = 0;
let blinking = false;

function later(fn: () => void, ms: number): ReturnType<typeof setTimeout> {
  const id = setTimeout(() => {
    timers.delete(id);
    fn();
  }, ms);
  timers.add(id);
  return id;
}

function cancelTimers(): void {
  for (const id of timers) clearTimeout(id);
  timers.clear();
  mouthTimer = null;
}

function spritePath(expr: Expression, frame: number): string {
  return `/sprites/${expr}-${frame}.png`;
}

function idleSpritePath(name: string): string {
  return `/sprites/${name}.png`;
}

function preloadSprites(): void {
  for (const expr of EXPRESSIONS) {
    for (let frame = 0; frame < FRAME_COUNT; frame++) {
      const img = new Image();
      img.src = spritePath(expr, frame);
    }
  }
  for (const name of IDLE_SPRITES) {
    const img = new Image();
    img.src = idleSpritePath(name);
  }
}

function sanitizeAppearance(raw: unknown): Appearance | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  const d = DEFAULT_APPEARANCE;
  const bubbleStyle = BUBBLE_STYLES.includes(value.bubbleStyle as BubbleStyle)
    ? (value.bubbleStyle as BubbleStyle)
    : d.bubbleStyle;
  const bubbleSide = BUBBLE_SIDES.includes(value.bubbleSide as BubbleSide)
    ? (value.bubbleSide as BubbleSide)
    : d.bubbleSide;
  const font =
    typeof value.font === "string" && Object.hasOwn(FONT_FAMILIES, value.font)
      ? (value.font as AppearanceFont)
      : d.font;
  const intIn = (candidate: unknown, min: number, max: number, fallback: number): number =>
    typeof candidate === "number" && Number.isInteger(candidate) && candidate >= min && candidate <= max
      ? candidate
      : fallback;
  const colorIn = (candidate: unknown, fallback: string): string =>
    typeof candidate === "string" && HEX_COLOR.test(candidate) ? candidate : fallback;
  const holdSeconds =
    typeof value.holdSeconds === "number" &&
    Number.isFinite(value.holdSeconds) &&
    value.holdSeconds >= 1 &&
    value.holdSeconds <= 30
      ? value.holdSeconds
      : d.holdSeconds;
  return {
    bubbleStyle,
    bubbleSide,
    font,
    fontSize: intIn(value.fontSize, 12, 48, d.fontSize),
    textColor: colorIn(value.textColor, d.textColor),
    bubbleColor: colorIn(value.bubbleColor, d.bubbleColor),
    borderColor: colorIn(value.borderColor, d.borderColor),
    typingSpeed: intIn(value.typingSpeed, 5, 120, d.typingSpeed),
    holdSeconds,
    mascotScale: intIn(value.mascotScale, 1, 6, d.mascotScale),
  };
}

function applyAppearance(raw: unknown): void {
  const a = sanitizeAppearance(raw);
  if (!a) return;
  const style = document.documentElement.style;
  style.setProperty("--bubble-bg", a.bubbleColor);
  style.setProperty("--bubble-fg", a.textColor);
  style.setProperty("--bubble-border", a.borderColor);
  style.setProperty("--bubble-font-size", `${a.fontSize}px`);
  style.setProperty("--bubble-font", FONT_FAMILIES[a.font]);
  style.setProperty("--mascot-w", `${SPRITE_W * a.mascotScale}px`);
  style.setProperty("--mascot-h", `${SPRITE_H * a.mascotScale}px`);
  for (const name of BUBBLE_STYLES) {
    balloonEl.classList.toggle(`balloon--${name}`, name === a.bubbleStyle);
  }
  stageEl.classList.toggle("stage--esquerda", a.bubbleSide === "esquerda");
  typeIntervalMs = 1000 / a.typingSpeed;
  holdMs = a.holdSeconds * 1000;
}

function idleLater(fn: () => void, ms: number): ReturnType<typeof setTimeout> {
  const id = setTimeout(() => {
    idleTimers.delete(id);
    fn();
  }, ms);
  idleTimers.add(id);
  return id;
}

function clearIdleTimers(): void {
  for (const id of idleTimers) clearTimeout(id);
  idleTimers.clear();
}

function scheduleIdleFrame(): void {
  idleLater(() => {
    if (!idleActive) return;
    idleFrameIndex = (idleFrameIndex + 1) % IDLE_FRAMES.length;
    if (!blinking) mascotEl.src = idleSpritePath(IDLE_FRAMES[idleFrameIndex]);
    scheduleIdleFrame();
  }, IDLE_FRAME_MS);
}

function scheduleBlink(): void {
  idleLater(() => {
    if (!idleActive) return;
    playBlink(0);
  }, 3000 + Math.random() * 3000);
}

function playBlink(step: number): void {
  if (!idleActive) return;
  if (step >= BLINK_FRAMES.length) {
    blinking = false;
    mascotEl.src = idleSpritePath(IDLE_FRAMES[idleFrameIndex]);
    scheduleBlink();
    return;
  }
  blinking = true;
  const [frame, ms] = BLINK_FRAMES[step];
  mascotEl.src = idleSpritePath(frame);
  idleLater(() => playBlink(step + 1), ms);
}

function startIdle(): void {
  if (idleActive) return;
  idleActive = true;
  idleFrameIndex = 0;
  blinking = false;
  mascotEl.src = idleSpritePath(IDLE_FRAMES[0]);
  scheduleIdleFrame();
  scheduleBlink();
}

function stopIdle(): void {
  idleActive = false;
  blinking = false;
  clearIdleTimers();
}

function setMouth(frame: number): void {
  mouthFrame = frame;
  mascotEl.src = spritePath(expression, mouthFrame);
}

function setExpression(expr: Expression): void {
  expression = expr;
  setMouth(0);
}

function scheduleMouthTick(): void {
  mouthTimer = later(() => {
    mouthTimer = null;
    mouthIndex = (mouthIndex + 1) % MOUTH_CYCLE.length;
    setMouth(MOUTH_CYCLE[mouthIndex]);
    scheduleMouthTick();
  }, MOUTH_INTERVAL_MS);
}

// Mouth flapping is volume-agnostic by design (pixel art, no lipsync): the cycle just runs while talking.
function startTalking(): void {
  stopTalking();
  mouthIndex = 0;
  setMouth(MOUTH_CYCLE[mouthIndex]);
  scheduleMouthTick();
}

function stopTalking(): void {
  if (mouthTimer !== null) {
    clearTimeout(mouthTimer);
    timers.delete(mouthTimer);
    mouthTimer = null;
  }
  setMouth(0);
}

function showBalloon(text: string): void {
  balloonEl.textContent = text;
  balloonEl.classList.remove("hidden");
}

function hideBalloon(): void {
  balloonEl.textContent = "";
  balloonEl.classList.add("hidden");
}

function bounce(): void {
  mascotEl.classList.remove("bounce");
  void mascotEl.offsetWidth;
  mascotEl.classList.add("bounce");
  later(() => mascotEl.classList.remove("bounce"), 400);
}

function stopCurrentAudio(): void {
  const audio = currentAudio;
  currentAudio = null;
  if (!audio) return;
  audio.onplaying = null;
  audio.onended = null;
  audio.onerror = null;
  audio.onpause = null;
  audio.pause();
}

function startTypewriter(text: string, onDone: () => void): void {
  const chars = Array.from(text);
  let index = 0;

  const typeNext = (): void => {
    index++;
    balloonEl.textContent = chars.slice(0, index).join("");
    if (index < chars.length) {
      later(typeNext, typeIntervalMs);
    } else {
      onDone();
    }
  };

  if (chars.length === 0) {
    onDone();
    return;
  }
  later(typeNext, typeIntervalMs);
}

function handleThinking(): void {
  if (speaking || sayQueue.length > 0) return;
  stopIdle();
  cancelTimers();
  stopTalking();
  setExpression("pensando");
  showBalloon("…");
}

function handleIdle(): void {
  if (speaking || sayQueue.length > 0) return;
  cancelTimers();
  stopTalking();
  setExpression("neutro");
  hideBalloon();
  startIdle();
}

function finishSay(): void {
  const next = sayQueue.shift();
  if (next) {
    playSay(next);
    return;
  }
  speaking = false;
  cancelTimers();
  stopTalking();
  hideBalloon();
  setExpression("neutro");
  startIdle();
}

function playTypewriterSay(msg: SayMessage): void {
  startTalking();
  startTypewriter(msg.text, () => {
    stopTalking();
    later(() => finishSay(), holdMs);
  });
}

function playAudioSay(msg: SayMessage): void {
  const audio = new Audio(msg.audio);
  currentAudio = audio;
  let started = false;
  let done = false;
  let mode: "audio" | "fallback" = "audio";
  let typingDone = false;

  const detach = (): void => {
    audio.onplaying = null;
    audio.onended = null;
    audio.onerror = null;
    audio.onpause = null;
  };

  const finishWithHold = (holdMs: number): void => {
    if (done) return;
    done = true;
    detach();
    audio.pause();
    if (currentAudio === audio) currentAudio = null;
    cancelTimers();
    stopTalking();
    balloonEl.textContent = msg.text;
    later(() => finishSay(), holdMs);
  };

  const fallbackToTypewriter = (): void => {
    if (done || started || mode === "fallback") return;
    done = true;
    mode = "fallback";
    detach();
    if (currentAudio === audio) currentAudio = null;
    if (!autoplayHintLogged) {
      autoplayHintLogged = true;
      console.warn("Clique na página para liberar o áudio");
    }
    startTalking();
    if (typingDone) {
      stopTalking();
      later(() => finishSay(), holdMs);
    }
  };

  audio.onplaying = () => {
    if (done || mode !== "audio") return;
    started = true;
    startTalking();
  };
  audio.onpause = () => {
    if (done || mode !== "audio") return;
    stopTalking();
  };
  audio.onended = () => {
    if (done || mode !== "audio") return;
    finishWithHold(holdMs);
  };
  audio.onerror = () => {
    if (done || mode !== "audio") return;
    if (started) finishWithHold(holdMs);
    else fallbackToTypewriter();
  };

  startTypewriter(msg.text, () => {
    typingDone = true;
    if (mode === "fallback") {
      stopTalking();
      later(() => finishSay(), holdMs);
    }
  });

  // A stuck Audio that never fires ended would block the queue; cap it by text length.
  later(
    () => finishWithHold(0),
    Array.from(msg.text).length * AUDIO_MS_PER_CHAR + AUDIO_SAFETY_EXTRA_MS,
  );

  audio.play().catch(() => fallbackToTypewriter());
}

function playSay(msg: SayMessage): void {
  stopIdle();
  cancelTimers();
  hideBalloon();
  stopTalking();
  stopCurrentAudio();
  setExpression(msg.expression);
  bounce();
  showBalloon("");
  if (msg.audio) {
    playAudioSay(msg);
  } else {
    playTypewriterSay(msg);
  }
}

function handleSay(msg: SayMessage): void {
  if (!speaking) {
    speaking = true;
    playSay(msg);
    return;
  }
  if (sayQueue.length >= MAX_SAY_QUEUE) return;
  sayQueue.push(msg);
}

function handleMessage(raw: unknown): void {
  if (typeof raw !== "object" || raw === null) return;
  const msg = raw as Partial<ServerMessage> & { expression?: unknown; appearance?: unknown };
  if (msg.type === "thinking") {
    handleThinking();
  } else if (msg.type === "say") {
    if (typeof msg.text !== "string") return;
    const expr = EXPRESSIONS.includes(msg.expression as Expression) ? (msg.expression as Expression) : "neutro";
    const audio = typeof msg.audio === "string" && AUDIO_PATH.test(msg.audio) ? msg.audio : undefined;
    handleSay({ text: msg.text, expression: expr, audio });
  } else if (msg.type === "idle") {
    handleIdle();
  } else if (msg.type === "listening") {
    micBadge?.classList.toggle("hidden", (msg as { on?: unknown }).on !== true);
  } else if (msg.type === "appearance") {
    applyAppearance(msg.appearance);
  }
}

function connect(): void {
  const ws = new WebSocket(`ws://${location.host}/ws`);
  ws.addEventListener("message", (event) => {
    try {
      handleMessage(JSON.parse(String(event.data)));
    } catch {
      // ignore malformed frames
    }
  });
  ws.addEventListener("close", () => {
    setTimeout(connect, RECONNECT_MS);
  });
  ws.addEventListener("error", () => {
    ws.close();
  });
}

preloadSprites();
setExpression("neutro");
startIdle();
connect();

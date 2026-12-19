type Expression = "neutro" | "feliz" | "bravo" | "pensando";

type ServerMessage =
  | { type: "thinking" }
  | { type: "say"; text: string; expression: Expression; audio?: string }
  | { type: "idle" };

interface SayMessage {
  text: string;
  expression: Expression;
  audio?: string;
}

const EXPRESSIONS: Expression[] = ["neutro", "feliz", "bravo", "pensando"];
const FRAME_COUNT = 3;
const TYPE_INTERVAL_MS = 1000 / 30;
const MOUTH_INTERVAL_MS = 100;
const MOUTH_CYCLE = [0, 1, 2, 1];
const HOLD_AFTER_SAY_MS = 4000;
const BALLOON_HOLD_AFTER_AUDIO_MS = 2000;
const MAX_SAY_QUEUE = 5;
const AUDIO_MS_PER_CHAR = 120;
const AUDIO_SAFETY_EXTRA_MS = 5000;
const RECONNECT_MS = 2000;
const AUDIO_PATH = /^\/audio\/[0-9a-f-]{36}\.mp3$/;

const mascot = document.getElementById("mascot") as HTMLImageElement | null;
const balloon = document.getElementById("balloon") as HTMLDivElement | null;

if (!mascot || !balloon) {
  throw new Error("Elementos do overlay não encontrados");
}

const mascotEl: HTMLImageElement = mascot;
const balloonEl: HTMLDivElement = balloon;

let expression: Expression = "neutro";
let mouthFrame = 0;
let mouthTimer: ReturnType<typeof setTimeout> | null = null;
let mouthIndex = 0;
const timers = new Set<ReturnType<typeof setTimeout>>();
let speaking = false;
const sayQueue: SayMessage[] = [];
let currentAudio: HTMLAudioElement | null = null;
let autoplayHintLogged = false;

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
  return `/sprites/${expr}-${frame}.svg`;
}

function preloadSprites(): void {
  for (const expr of EXPRESSIONS) {
    for (let frame = 0; frame < FRAME_COUNT; frame++) {
      const img = new Image();
      img.src = spritePath(expr, frame);
    }
  }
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
      later(typeNext, TYPE_INTERVAL_MS);
    } else {
      onDone();
    }
  };

  if (chars.length === 0) {
    onDone();
    return;
  }
  later(typeNext, TYPE_INTERVAL_MS);
}

function handleThinking(): void {
  if (speaking || sayQueue.length > 0) return;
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
}

function playTypewriterSay(msg: SayMessage): void {
  startTalking();
  startTypewriter(msg.text, () => {
    stopTalking();
    later(() => finishSay(), HOLD_AFTER_SAY_MS);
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
      later(() => finishSay(), HOLD_AFTER_SAY_MS);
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
    finishWithHold(BALLOON_HOLD_AFTER_AUDIO_MS);
  };
  audio.onerror = () => {
    if (done || mode !== "audio") return;
    if (started) finishWithHold(BALLOON_HOLD_AFTER_AUDIO_MS);
    else fallbackToTypewriter();
  };

  startTypewriter(msg.text, () => {
    typingDone = true;
    if (mode === "fallback") {
      stopTalking();
      later(() => finishSay(), HOLD_AFTER_SAY_MS);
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
  const msg = raw as Partial<ServerMessage> & { expression?: unknown };
  if (msg.type === "thinking") {
    handleThinking();
  } else if (msg.type === "say") {
    if (typeof msg.text !== "string") return;
    const expr = EXPRESSIONS.includes(msg.expression as Expression) ? (msg.expression as Expression) : "neutro";
    const audio = typeof msg.audio === "string" && AUDIO_PATH.test(msg.audio) ? msg.audio : undefined;
    handleSay({ text: msg.text, expression: expr, audio });
  } else if (msg.type === "idle") {
    handleIdle();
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
connect();

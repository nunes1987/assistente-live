type Expression = "neutro" | "feliz" | "bravo" | "pensando";

type ServerMessage =
  | { type: "thinking" }
  | { type: "say"; text: string; expression: Expression }
  | { type: "idle" };

const EXPRESSIONS: Expression[] = ["neutro", "feliz", "bravo", "pensando"];
const FRAME_COUNT = 3;
const TYPE_INTERVAL_MS = 1000 / 30;
const MOUTH_INTERVAL_MS = 100;
const MOUTH_CYCLE = [0, 1, 2, 1];
const HOLD_AFTER_SAY_MS = 4000;
const RECONNECT_MS = 2000;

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

// Later, voice (TTS amplitude) will drive setMouth; for now the mouth cycles while talking.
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

function handleThinking(): void {
  cancelTimers();
  stopTalking();
  setExpression("pensando");
  showBalloon("…");
}

function handleIdle(): void {
  cancelTimers();
  stopTalking();
  setExpression("neutro");
  hideBalloon();
}

function handleSay(text: string, expr: Expression): void {
  cancelTimers();
  hideBalloon();
  stopTalking();
  setExpression(expr);
  bounce();
  showBalloon("");
  startTalking();

  const chars = Array.from(text);
  let index = 0;

  const finish = (): void => {
    stopTalking();
    later(() => {
      hideBalloon();
      setExpression("neutro");
    }, HOLD_AFTER_SAY_MS);
  };

  const typeNext = (): void => {
    index++;
    balloonEl.textContent = chars.slice(0, index).join("");
    if (index < chars.length) {
      later(typeNext, TYPE_INTERVAL_MS);
    } else {
      finish();
    }
  };

  if (chars.length === 0) {
    finish();
    return;
  }
  later(typeNext, TYPE_INTERVAL_MS);
}

function handleMessage(raw: unknown): void {
  if (typeof raw !== "object" || raw === null) return;
  const msg = raw as Partial<ServerMessage> & { expression?: unknown };
  if (msg.type === "thinking") {
    handleThinking();
  } else if (msg.type === "say") {
    if (typeof msg.text !== "string") return;
    const expr = EXPRESSIONS.includes(msg.expression as Expression) ? (msg.expression as Expression) : "neutro";
    handleSay(msg.text, expr);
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

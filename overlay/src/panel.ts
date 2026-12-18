interface LogEntry {
  time: string;
  kind: "in" | "out" | "drop" | "error";
  platform: string;
  user: string;
  text: string;
}

interface StateResponse {
  muted: boolean;
  log: LogEntry[];
}

const KIND_LABELS: Record<LogEntry["kind"], string> = {
  in: "recebido",
  out: "resposta",
  drop: "descartado",
  error: "erro",
};

const REFRESH_MS = 2000;

const muteEl = document.getElementById("mute") as HTMLInputElement | null;
const muteStateEl = document.getElementById("mute-state") as HTMLParagraphElement | null;
const testFormEl = document.getElementById("test-form") as HTMLFormElement | null;
const userEl = document.getElementById("test-user") as HTMLInputElement | null;
const textEl = document.getElementById("test-text") as HTMLTextAreaElement | null;
const testStatusEl = document.getElementById("test-status") as HTMLParagraphElement | null;
const logEl = document.getElementById("log") as HTMLUListElement | null;

if (!muteEl || !muteStateEl || !testFormEl || !userEl || !textEl || !testStatusEl || !logEl) {
  throw new Error("Elementos do painel não encontrados");
}

const muteInput: HTMLInputElement = muteEl;
const muteStatus: HTMLParagraphElement = muteStateEl;
const testForm: HTMLFormElement = testFormEl;
const userInput: HTMLInputElement = userEl;
const textInput: HTMLTextAreaElement = textEl;
const testStatus: HTMLParagraphElement = testStatusEl;
const logList: HTMLUListElement = logEl;

let lastLogKey = "";

function setStatus(el: HTMLParagraphElement, text: string, kind: "ok" | "error" | "" = ""): void {
  el.textContent = text;
  el.classList.remove("ok", "error");
  if (kind) el.classList.add(kind);
}

function renderMute(muted: boolean): void {
  muteInput.checked = muted;
  muteStatus.textContent = muted ? "Estado: silenciado" : "Estado: ativo";
}

function formatTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleTimeString("pt-BR");
}

function renderLog(entries: LogEntry[]): void {
  const key = JSON.stringify(entries);
  if (key === lastLogKey) return;
  lastLogKey = key;

  logList.textContent = "";
  if (entries.length === 0) {
    const empty = document.createElement("li");
    empty.className = "empty";
    empty.textContent = "Nenhuma mensagem ainda.";
    logList.appendChild(empty);
    return;
  }

  for (const entry of entries) {
    const item = document.createElement("li");
    item.className = `kind-${entry.kind}`;

    const meta = document.createElement("span");
    meta.className = "meta";
    meta.textContent = `${formatTime(entry.time)} · ${KIND_LABELS[entry.kind] ?? entry.kind} · ${entry.platform} · ${entry.user}:`;

    const text = document.createElement("span");
    text.textContent = entry.text;

    item.appendChild(meta);
    item.appendChild(text);
    logList.appendChild(item);
  }
  logList.scrollTop = logList.scrollHeight;
}

async function refresh(): Promise<void> {
  try {
    const response = await fetch("/api/state");
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const state = (await response.json()) as StateResponse;
    renderMute(Boolean(state.muted));
    renderLog(state.log ?? []);
  } catch {
    // server offline or restarting; next tick tries again
  }
}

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

void refresh();
setInterval(() => void refresh(), REFRESH_MS);

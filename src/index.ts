import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export function shouldRestart(code: number | null, stopping = false): boolean {
  return !stopping && code === 75;
}

function openBrowser(url: string): void {
  let command: string;
  let args: string[];
  if (process.platform === "win32") {
    command = "cmd";
    // cmd /c start treats the first quoted argument as a window title.
    args = ["/c", "start", "", url];
  } else if (process.platform === "darwin") {
    command = "open";
    args = [url];
  } else {
    command = "xdg-open";
    args = [url];
  }
  try {
    const opener = spawn(command, args, { stdio: "ignore", detached: true });
    opener.on("error", () => {});
    opener.unref();
  } catch {
    // failing to open the browser must not stop the mascot
  }
}

function run(): void {
  const appPath = join(dirname(fileURLToPath(import.meta.url)), "app.ts");
  const wantOpen = process.argv.includes("--open");
  let firstSpawn = true;
  let opened = false;
  let stopping = false;
  let current: ChildProcess | null = null;

  process.on("SIGINT", () => {});

  function stop(): void {
    if (stopping) return;
    stopping = true;
    setTimeout(() => process.exit(1), 5000).unref();
    current?.kill();
  }
  process.on("SIGTERM", stop);
  process.on("SIGHUP", stop);

  function spawnApp(): void {
    const shouldOpen = wantOpen && firstSpawn;
    firstSpawn = false;
    const child = spawn(process.execPath, [appPath], { stdio: ["inherit", "pipe", "inherit"] });
    current = child;
    let buffered = "";

    child.stdout.on("data", (chunk: Buffer) => {
      process.stdout.write(chunk);
      if (!shouldOpen || opened) return;
      buffered += chunk.toString("utf8");
      const lines = buffered.split(/\r?\n/);
      buffered = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.includes("Painel:")) continue;
        const match = line.match(/Painel:\s+(\S+)/);
        if (match) {
          opened = true;
          buffered = "";
          openBrowser(match[1]);
          return;
        }
      }
    });

    child.on("exit", (code) => {
      if (child === current) current = null;
      if (shouldRestart(code, stopping)) {
        spawnApp();
        return;
      }
      process.exit(code ?? 1);
    });
  }

  spawnApp();
}

const entry = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : "";
if (entry !== "" && import.meta.url === entry) {
  run();
}

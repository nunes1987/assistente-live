import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createObsHealth } from "./obs.ts";
import type { HealthKind, ObsHealth, SocketLike } from "./obs.ts";

interface FakeTimer {
  id: number;
  fn: () => void;
  ms: number;
  cleared: boolean;
}

function createTimers() {
  const all: FakeTimer[] = [];
  let nextId = 1;
  const timers = {
    all,
    setTimer(fn: () => void, ms: number): unknown {
      const timer: FakeTimer = { id: nextId++, fn, ms, cleared: false };
      all.push(timer);
      return timer;
    },
    clearTimer(handle: unknown): void {
      (handle as FakeTimer).cleared = true;
    },
    active(): FakeTimer[] {
      return all.filter((timer) => !timer.cleared);
    },
    fire(timer: FakeTimer): void {
      assert.equal(timer.cleared, false, "timer já disparado");
      timer.cleared = true;
      timer.fn();
    },
  };
  return timers;
}

interface FakeSocket extends SocketLike {
  url: string;
  protocol: string;
  sent: Array<Record<string, any>>;
  closed: boolean;
  open(): void;
  message(frame: unknown): void;
  rawMessage(data: unknown): void;
  closeFromServer(code: number): void;
  error(): void;
}

function makeFakeSocket(url: string, protocol: string): FakeSocket {
  const socket: FakeSocket = {
    url,
    protocol,
    sent: [],
    closed: false,
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
    send(data: string) {
      socket.sent.push(JSON.parse(data) as Record<string, any>);
    },
    close() {
      socket.closed = true;
    },
    open() {
      socket.onopen?.({});
    },
    message(frame: unknown) {
      socket.onmessage?.({ data: JSON.stringify(frame) });
    },
    rawMessage(data: unknown) {
      socket.onmessage?.({ data });
    },
    closeFromServer(code: number) {
      socket.onclose?.({ code });
    },
    error() {
      socket.onerror?.({});
    },
  };
  return socket;
}

const HELLO_AUTH = {
  op: 0,
  d: { rpcVersion: 1, authentication: { challenge: "Y2hhbGxlbmdl", salt: "c2FsdA==" } },
};
const HELLO_PLAIN = { op: 0, d: { rpcVersion: 1 } };
const IDENTIFIED = { op: 2, d: { negotiatedRpcVersion: 1 } };

interface Sample {
  outputActive?: boolean;
  outputReconnecting?: boolean;
  outputSkippedFrames?: number;
  outputTotalFrames?: number;
}

function streamStatus(overrides: Sample = {}) {
  return {
    op: 7,
    d: {
      requestType: "GetStreamStatus",
      requestId: "1",
      requestStatus: { result: true, code: 100 },
      responseData: {
        outputActive: true,
        outputReconnecting: false,
        outputSkippedFrames: 0,
        outputTotalFrames: 0,
        ...overrides,
      },
    },
  };
}

interface HarnessOptions {
  enabled?: boolean;
  host?: string;
  port?: number;
  password?: string;
}

function makeHarness(options: HarnessOptions = {}) {
  const timers = createTimers();
  const sockets: FakeSocket[] = [];
  const connections: Array<{ url: string; protocol: string }> = [];
  const warnings: HealthKind[] = [];
  const logs: string[] = [];
  let current = 1_000_000;
  const health: ObsHealth = createObsHealth({
    config: {
      enabled: options.enabled ?? true,
      host: options.host ?? "127.0.0.1",
      port: options.port ?? 4455,
      password: options.password ?? "",
    },
    onWarning: (kind) => warnings.push(kind),
    onLog: (text) => logs.push(text),
    now: () => current,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    createSocket: (url, protocol) => {
      connections.push({ url, protocol });
      const socket = makeFakeSocket(url, protocol);
      sockets.push(socket);
      return socket;
    },
  });
  return {
    health,
    timers,
    sockets,
    connections,
    warnings,
    logs,
    advance(ms: number) {
      current += ms;
    },
  };
}

function startIdentified(h: ReturnType<typeof makeHarness>): FakeSocket {
  h.health.start();
  const socket = h.sockets[h.sockets.length - 1];
  socket.open();
  socket.message(HELLO_PLAIN);
  socket.message(IDENTIFIED);
  return socket;
}

test("Hello without authentication sends Identify without auth block", () => {
  const h = makeHarness({ host: "192.168.0.10", port: 4460 });
  assert.equal(h.health.status(), "disabled");
  h.health.start();
  assert.equal(h.health.status(), "connecting");
  assert.deepEqual(h.connections, [{ url: "ws://192.168.0.10:4460", protocol: "obswebsocket.json" }]);
  const socket = h.sockets[0];
  socket.open();
  assert.equal(socket.sent.length, 0);
  socket.message(HELLO_PLAIN);
  assert.deepEqual(socket.sent, [{ op: 1, d: { rpcVersion: 1, eventSubscriptions: 0 } }]);
  socket.message(IDENTIFIED);
  assert.equal(h.health.status(), "ok");
  h.health.stop();
});

test("Identify authenticates with base64(sha256(secret + challenge))", () => {
  const password = "senha-super-secreta";
  const h = makeHarness({ password });
  h.health.start();
  const socket = h.sockets[0];
  socket.open();
  socket.message(HELLO_AUTH);
  const salt = "c2FsdA==";
  const challenge = "Y2hhbGxlbmdl";
  const secret = createHash("sha256").update(password + salt).digest("base64");
  const expected = createHash("sha256").update(secret + challenge).digest("base64");
  assert.deepEqual(socket.sent, [
    { op: 1, d: { rpcVersion: 1, eventSubscriptions: 0, authentication: expected } },
  ]);
  assert.equal(JSON.stringify(socket.sent).includes(password), false);
  h.health.stop();
});

test("auth requested with empty password sends Identify without authentication", () => {
  const h = makeHarness({ password: "" });
  h.health.start();
  const socket = h.sockets[0];
  socket.message(HELLO_AUTH);
  assert.deepEqual(socket.sent, [{ op: 1, d: { rpcVersion: 1, eventSubscriptions: 0 } }]);
  socket.closeFromServer(4009);
  assert.equal(h.health.status(), "auth_failed");
  h.health.stop();
});

test("polling sends GetStreamStatus every 10 s only after Identified and stops on stop()", () => {
  const h = makeHarness();
  h.health.start();
  const socket = h.sockets[0];
  socket.open();
  socket.message(HELLO_AUTH);
  assert.equal(h.timers.active().length, 0);
  socket.message(IDENTIFIED);
  const firstPoll = h.timers.active();
  assert.equal(firstPoll.length, 1);
  assert.equal(firstPoll[0].ms, 10000);

  h.timers.fire(firstPoll[0]);
  assert.equal(socket.sent.length, 2);
  assert.deepEqual(socket.sent[1], { op: 6, d: { requestType: "GetStreamStatus", requestId: "1" } });

  const secondPoll = h.timers.active();
  assert.equal(secondPoll.length, 1);
  assert.equal(secondPoll[0].ms, 10000);
  h.timers.fire(secondPoll[0]);
  assert.deepEqual(socket.sent[2], { op: 6, d: { requestType: "GetStreamStatus", requestId: "2" } });

  h.health.stop();
  assert.equal(socket.closed, true);
  assert.equal(h.health.status(), "disabled");
  assert.equal(h.timers.active().length, 0);
});

test("reconnecting edge warns once; a repeat inside 2 min only goes to onLog", () => {
  const h = makeHarness();
  const socket = startIdentified(h);
  socket.message(streamStatus({ outputActive: true, outputReconnecting: false }));
  socket.message(streamStatus({ outputActive: true, outputReconnecting: true }));
  assert.deepEqual(h.warnings, ["reconectando"]);
  assert.deepEqual(h.logs, []);
  socket.message(streamStatus({ outputActive: true, outputReconnecting: true }));
  assert.equal(h.warnings.length, 1);
  assert.deepEqual(h.logs, []);

  h.advance(30000);
  socket.message(streamStatus({ outputActive: true, outputReconnecting: false }));
  socket.message(streamStatus({ outputActive: true, outputReconnecting: true }));
  assert.equal(h.warnings.length, 1);
  assert.deepEqual(h.logs, ["Live reconectando"]);

  h.advance(120000);
  socket.message(streamStatus({ outputActive: true, outputReconnecting: false }));
  socket.message(streamStatus({ outputActive: true, outputReconnecting: true }));
  assert.deepEqual(h.warnings, ["reconectando", "reconectando"]);
  h.health.stop();
});

test("frame drop 10/200 warns quadros; 4/200 and 10/50 warn nothing", () => {
  const drop = makeHarness();
  const dropSocket = startIdentified(drop);
  dropSocket.message(streamStatus({ outputTotalFrames: 1000, outputSkippedFrames: 0 }));
  dropSocket.message(streamStatus({ outputTotalFrames: 1200, outputSkippedFrames: 10 }));
  assert.deepEqual(drop.warnings, ["quadros"]);
  drop.health.stop();

  const small = makeHarness();
  const smallSocket = startIdentified(small);
  smallSocket.message(streamStatus({ outputTotalFrames: 1000, outputSkippedFrames: 0 }));
  smallSocket.message(streamStatus({ outputTotalFrames: 1200, outputSkippedFrames: 4 }));
  assert.deepEqual(small.warnings, []);
  small.health.stop();

  const fewFrames = makeHarness();
  const fewSocket = startIdentified(fewFrames);
  fewSocket.message(streamStatus({ outputTotalFrames: 1000, outputSkippedFrames: 0 }));
  fewSocket.message(streamStatus({ outputTotalFrames: 1050, outputSkippedFrames: 10 }));
  assert.deepEqual(fewFrames.warnings, []);
  fewFrames.health.stop();
});

test("negative deltas reset the frame baseline without warning", () => {
  const h = makeHarness();
  const socket = startIdentified(h);
  socket.message(streamStatus({ outputTotalFrames: 1000, outputSkippedFrames: 100 }));
  socket.message(streamStatus({ outputTotalFrames: 100, outputSkippedFrames: 5 }));
  assert.deepEqual(h.warnings, []);
  socket.message(streamStatus({ outputTotalFrames: 300, outputSkippedFrames: 15 }));
  assert.deepEqual(h.warnings, ["quadros"]);
  h.health.stop();
});

test("no frame warning while inactive", () => {
  const h = makeHarness();
  const socket = startIdentified(h);
  socket.message(streamStatus({ outputActive: false, outputTotalFrames: 0, outputSkippedFrames: 0 }));
  socket.message(streamStatus({ outputActive: false, outputTotalFrames: 200, outputSkippedFrames: 50 }));
  assert.deepEqual(h.warnings, []);
  h.health.stop();
});

test("normal stream stop warns nothing; closing while active warns obs_caiu", () => {
  const stopped = makeHarness();
  const stoppedSocket = startIdentified(stopped);
  stoppedSocket.message(streamStatus({ outputActive: true }));
  stoppedSocket.message(streamStatus({ outputActive: false }));
  assert.deepEqual(stopped.warnings, []);
  stoppedSocket.closeFromServer(1006);
  assert.deepEqual(stopped.warnings, []);
  assert.equal(stopped.health.status(), "offline");
  stopped.health.stop();

  const dropped = makeHarness();
  const droppedSocket = startIdentified(dropped);
  droppedSocket.message(streamStatus({ outputActive: true }));
  droppedSocket.closeFromServer(1006);
  assert.deepEqual(dropped.warnings, ["obs_caiu"]);
  assert.equal(dropped.health.status(), "offline");
  dropped.health.stop();
});

test("cooldown is global across warning kinds", () => {
  const h = makeHarness();
  const socket = startIdentified(h);
  socket.message(streamStatus({ outputActive: true, outputReconnecting: true }));
  socket.message(streamStatus({ outputActive: true, outputReconnecting: false, outputTotalFrames: 1000, outputSkippedFrames: 0 }));
  socket.message(streamStatus({ outputActive: true, outputReconnecting: false, outputTotalFrames: 1200, outputSkippedFrames: 10 }));
  assert.deepEqual(h.warnings, ["reconectando"]);
  assert.deepEqual(h.logs, ["Perdendo quadros (rede)"]);
  h.health.stop();
});

test("close code 4009 reports auth_failed and does not reconnect until stop/start", () => {
  const h = makeHarness();
  h.health.start();
  const socket = h.sockets[0];
  socket.message(HELLO_AUTH);
  socket.closeFromServer(4009);
  assert.equal(h.health.status(), "auth_failed");
  assert.deepEqual(h.logs, ["OBS: senha recusada"]);
  assert.equal(h.timers.active().length, 0);
  assert.equal(h.sockets.length, 1);
  assert.deepEqual(h.warnings, []);
  h.health.stop();
  assert.equal(h.health.status(), "disabled");
  h.health.start();
  assert.equal(h.sockets.length, 2);
  assert.equal(h.health.status(), "connecting");
  h.health.stop();
});

test("unexpected close reconnects with 5 s then 10 s backoff and resets after Identified", () => {
  const h = makeHarness();
  h.health.start();
  h.sockets[0].closeFromServer(1006);
  assert.equal(h.health.status(), "offline");
  let pending = h.timers.active();
  assert.equal(pending.length, 1);
  assert.equal(pending[0].ms, 5000);

  h.timers.fire(pending[0]);
  assert.equal(h.sockets.length, 2);
  assert.equal(h.health.status(), "connecting");
  h.sockets[1].closeFromServer(1006);
  pending = h.timers.active();
  assert.equal(pending.length, 1);
  assert.equal(pending[0].ms, 10000);

  h.timers.fire(pending[0]);
  const third = h.sockets[2];
  third.message(HELLO_PLAIN);
  third.message(IDENTIFIED);
  third.closeFromServer(1006);
  pending = h.timers.active();
  assert.equal(pending.length, 1);
  assert.equal(pending[0].ms, 5000);
  h.health.stop();
  assert.equal(h.timers.active().length, 0);
});

test("malformed frames are ignored and socket errors go offline with reconnect", () => {
  const h = makeHarness();
  h.health.start();
  const socket = h.sockets[0];
  socket.rawMessage("não é json");
  socket.rawMessage(
    JSON.stringify({
      op: 7,
      d: {
        requestStatus: { result: true },
        responseData: { outputActive: "sim", outputReconnecting: false, outputSkippedFrames: 0, outputTotalFrames: 0 },
      },
    }),
  );
  socket.message({ op: 99, d: {} });
  assert.deepEqual(h.warnings, []);
  assert.deepEqual(h.logs, []);
  assert.equal(h.health.status(), "connecting");

  socket.error();
  assert.equal(h.health.status(), "offline");
  assert.equal(h.timers.active()[0].ms, 5000);
  socket.closeFromServer(1006);
  assert.equal(h.timers.active().length, 1);
  h.health.stop();
  assert.equal(h.timers.active().length, 0);
});

test("disabled config stays disabled and opens no socket", () => {
  const h = makeHarness({ enabled: false });
  h.health.start();
  assert.equal(h.health.status(), "disabled");
  assert.equal(h.sockets.length, 0);
  assert.equal(h.timers.active().length, 0);
  h.health.stop();
  assert.equal(h.health.status(), "disabled");
});

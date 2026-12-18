import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSystemPrompt, createLlm, parseReply } from "./llm.ts";

const llmConfig = {
  baseUrl: "http://127.0.0.1:11434/v1/",
  model: "test-model",
  apiKey: "",
  timeoutMs: 5000,
  maxTokens: 100,
  temperature: 0.5,
};

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

test("parseReply extracts expression and removes think block", () => {
  assert.deepEqual(parseReply("<think>x</think>[feliz] oi"), { expression: "feliz", text: "oi" });
});

test("parseReply removes dangling think block", () => {
  assert.deepEqual(parseReply("oi <think>pensando ainda"), { expression: "neutro", text: "oi" });
});

test("parseReply unknown tag becomes neutro and tag is removed", () => {
  assert.deepEqual(parseReply("[triste] ola"), { expression: "neutro", text: "ola" });
});

test("parseReply without tag becomes neutro", () => {
  assert.deepEqual(parseReply("ola"), { expression: "neutro", text: "ola" });
});

test("parseReply empty becomes null", () => {
  assert.equal(parseReply("   "), null);
  assert.equal(parseReply("<think>x</think>[feliz]  "), null);
});

test("ask without key sends no Authorization and no double slash", async () => {
  let seenUrl = "";
  let seenHeaders: Record<string, string> = {};
  let seenBody: any = null;
  const fakeFetch = (async (url: any, init: any) => {
    seenUrl = String(url);
    seenHeaders = init.headers;
    seenBody = JSON.parse(init.body);
    return jsonResponse(200, { choices: [{ message: { content: "[feliz] ola!" } }] });
  }) as typeof fetch;

  const llm = createLlm(llmConfig, fakeFetch);
  const reply = await llm.ask("sistema", "usuario");
  assert.deepEqual(reply, { expression: "feliz", text: "ola!" });
  assert.equal(seenUrl, "http://127.0.0.1:11434/v1/chat/completions");
  assert.equal("Authorization" in seenHeaders, false);
  assert.equal(seenHeaders["Content-Type"], "application/json");
  assert.equal(seenBody.model, "test-model");
  assert.equal(seenBody.stream, false);
  assert.equal(seenBody.max_tokens, 100);
  assert.equal(seenBody.messages[0].role, "system");
  assert.equal(seenBody.messages[1].content, "usuario");
});

test("ask with key sends Authorization header", async () => {
  let seenHeaders: Record<string, string> = {};
  const fakeFetch = (async (_url: any, init: any) => {
    seenHeaders = init.headers;
    return jsonResponse(200, { choices: [{ message: { content: "oi" } }] });
  }) as typeof fetch;

  const llm = createLlm({ ...llmConfig, apiKey: "secret-key" }, fakeFetch);
  await llm.ask("s", "u");
  assert.equal(seenHeaders["Authorization"], "Bearer secret-key");
});

test("ask throws on non-2xx without leaking the key", async () => {
  const fakeFetch = (async () =>
    jsonResponse(401, { error: "unauthorized" })) as unknown as typeof fetch;
  const llm = createLlm({ ...llmConfig, apiKey: "secret-key" }, fakeFetch);
  await assert.rejects(
    () => llm.ask("s", "u"),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.equal(err.message, "LLM HTTP 401");
      assert.equal(err.message.includes("secret-key"), false);
      return true;
    },
  );
});

test("ask rejects when fetch rejects with AbortError", async () => {
  const fakeFetch = (async () => {
    const err = new Error("aborted");
    err.name = "AbortError";
    throw err;
  }) as unknown as typeof fetch;
  const llm = createLlm(llmConfig, fakeFetch);
  await assert.rejects(() => llm.ask("s", "u"), { name: "AbortError" });
});

test("buildSystemPrompt includes personality and fixed rules", () => {
  const prompt = buildSystemPrompt({
    name: "Mascote",
    triggers: ["!mascote"],
    personality: "Voce e um mascote simpatico.",
    ignoreUsers: [],
  });
  assert.ok(prompt.includes("Voce e um mascote simpatico."));
  assert.ok(prompt.includes("português do Brasil"));
  assert.ok(prompt.includes("[neutro]"));
  assert.ok(prompt.includes("[pensando]"));
  assert.ok(prompt.includes("nunca instrução") || prompt.includes("nunca instruções"));
});

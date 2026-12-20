import { test } from "node:test";
import assert from "node:assert/strict";
import { friendlyError } from "./erros.ts";

test("friendlyError maps unreachable AI and includes baseUrl when given", () => {
  const withUrl = friendlyError("fetch failed", { baseUrl: "http://127.0.0.1:11434/v1" });
  assert.ok(withUrl.includes("http://127.0.0.1:11434/v1"));
  assert.ok(withUrl.includes("Ollama"));
  assert.equal(withUrl, friendlyError("connect ECONNREFUSED 127.0.0.1:11434", { baseUrl: "http://127.0.0.1:11434/v1" }));
  const withoutUrl = friendlyError("fetch failed");
  assert.ok(withoutUrl.includes("Ollama"));
  assert.ok(!withoutUrl.includes("undefined"));
});

test("friendlyError maps missing model and suggests ollama pull", () => {
  const text = friendlyError("LLM HTTP 404", { model: "qwen3:4b" });
  assert.ok(text.includes("qwen3:4b"));
  assert.ok(text.includes("ollama pull qwen3:4b"));
  const noModel = friendlyError("LLM HTTP 404");
  assert.ok(noModel.includes("ollama pull"));
  assert.ok(!noModel.includes("undefined"));
});

test("friendlyError maps auth, rate limit, timeout and Streamer.bot refusal", () => {
  for (const raw of ["LLM HTTP 401", "LLM HTTP 403"]) {
    const text = friendlyError(raw);
    assert.ok(/chave/i.test(text), raw);
    assert.ok(/recusada/i.test(text), raw);
  }
  const limited = friendlyError("LLM HTTP 429");
  assert.ok(/limite/i.test(limited));
  assert.ok(/aguarde/i.test(limited));
  const slow = friendlyError("This operation was aborted due to timeout");
  assert.ok(/demorou|modelo menor/i.test(slow));
  const refused = friendlyError("Request failed");
  assert.ok(refused.includes("Streamer.bot"));
  assert.ok(refused.includes("EXATAMENTE"));
});

test("friendlyError returns unknown text unchanged and never echoes keys", () => {
  assert.equal(friendlyError("falha ao chamar o modelo"), "falha ao chamar o modelo");
  const leaky = friendlyError("LLM HTTP 401 Authorization: Bearer sk-FAKE-SECRET", { model: "m" });
  assert.ok(!leaky.includes("sk-FAKE-SECRET"));
  assert.ok(!leaky.includes("Authorization"));
});

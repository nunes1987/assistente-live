import { test } from "node:test";
import assert from "node:assert/strict";
import { extractPrompt } from "./trigger.ts";

const triggers = ["!mascote", "@mascote"];

test("trigger at start returns the rest as prompt", () => {
  assert.equal(extractPrompt("!mascote oi", triggers), "oi");
});

test("trigger is case-insensitive and followed by punctuation", () => {
  assert.equal(extractPrompt("!MASCOTE, oi", triggers), "oi");
});

test("trigger only matches at the start as a whole word", () => {
  assert.equal(extractPrompt("!mascoteiro oi", triggers), null);
});

test("@ trigger matches anywhere as a whole token and is removed", () => {
  assert.equal(extractPrompt("oi @mascote tudo bem", triggers), "oi tudo bem");
});

test("empty prompt returns null", () => {
  assert.equal(extractPrompt("!mascote   ", triggers), null);
});

test("text without trigger returns null", () => {
  assert.equal(extractPrompt("bom dia pessoal", triggers), null);
});

test("@ trigger does not match inside a word", () => {
  assert.equal(extractPrompt("email@mascote.com", triggers), null);
  assert.equal(extractPrompt("@mascoteiro oi", triggers), null);
});

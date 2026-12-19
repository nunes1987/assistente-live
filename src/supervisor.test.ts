import { test } from "node:test";
import assert from "node:assert/strict";
import { shouldRestart } from "./index.ts";

test("shouldRestart is true only for exit code 75", () => {
  assert.equal(shouldRestart(75), true);
  for (const code of [0, 1, 2, 74, 76, null] as const) {
    assert.equal(shouldRestart(code), false, `code ${code}`);
  }
});

test("shouldRestart never restarts while stopping, even with code 75", () => {
  for (const code of [0, 1, 75, null] as const) {
    assert.equal(shouldRestart(code, true), false, `code ${code}`);
  }
});

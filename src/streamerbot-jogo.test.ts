import { test } from "node:test";
import assert from "node:assert/strict";
import { extractGame } from "./streamerbot.ts";

test("extractGame lê data.game.name aparado", () => {
  assert.equal(extractGame({ data: { game: { id: "1", name: "  Celeste  " } } }), "Celeste");
});

test("extractGame ignora payload hostil e corta nome gigante em 100", () => {
  for (const payload of [null, "x", {}, { data: null }, { data: { game: null } }, { data: { game: {} } }]) {
    assert.equal(extractGame(payload), null);
  }
  assert.equal(extractGame({ data: { game: { name: 42 } } }), null);
  assert.equal(extractGame({ data: { game: { name: "   " } } }), null);
  assert.equal(extractGame({ data: { game: { name: "a".repeat(100000) } } }), "a".repeat(100));
});

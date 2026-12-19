import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_PERSONA_CHARS, loadPersona, savePersona, validatePersona } from "./persona.ts";

function withTempDir(fn: (dir: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), "assistente-live-persona-"));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("loadPersona copies the template when the user file is missing", () => {
  withTempDir((dir) => {
    const userPath = join(dir, "personalidade.md");
    const templatePath = join(dir, "personalidade.exemplo.md");
    const template = "<!-- comentário -->\n# Bolinha\n\nOi, tripulação!\n";
    writeFileSync(templatePath, template, "utf8");
    const warnings: string[] = [];
    const persona = loadPersona(userPath, templatePath, "Mascote", (msg) => warnings.push(msg));
    assert.equal(persona, template);
    assert.equal(readFileSync(userPath, "utf8"), template);
    assert.deepEqual(warnings, []);
  });
});

test("loadPersona reads the existing user file instead of the template", () => {
  withTempDir((dir) => {
    const userPath = join(dir, "personalidade.md");
    const templatePath = join(dir, "personalidade.exemplo.md");
    writeFileSync(templatePath, "template", "utf8");
    writeFileSync(userPath, "minha persona", "utf8");
    assert.equal(loadPersona(userPath, templatePath, "Mascote", () => {}), "minha persona");
    assert.equal(readFileSync(userPath, "utf8"), "minha persona");
  });
});

test("loadPersona falls back naming the bot and warns once when neither file can be read", () => {
  withTempDir((dir) => {
    const userPath = join(dir, "personalidade.md");
    const templatePath = join(dir, "personalidade.exemplo.md");
    const warnings: string[] = [];
    const persona = loadPersona(userPath, templatePath, "Bolinha", (msg) => warnings.push(msg));
    assert.equal(persona, "Você é o Bolinha, o assistente simpático e brincalhão da live.");
    assert.equal(warnings.length, 1);
    assert.equal(existsSync(userPath), false);
  });
});

test("loadPersona normalizes CRLF and trims nothing from the user text", () => {
  withTempDir((dir) => {
    const userPath = join(dir, "personalidade.md");
    writeFileSync(userPath, "linha 1\r\nlinha 2\r\n", "utf8");
    const persona = loadPersona(userPath, join(dir, "nao-existe.md"), "Mascote", () => {});
    assert.equal(persona, "linha 1\nlinha 2\n");
  });
});

test("loadPersona truncates an over-limit file to 8000 chars and warns once", () => {
  withTempDir((dir) => {
    const userPath = join(dir, "personalidade.md");
    writeFileSync(userPath, "x".repeat(MAX_PERSONA_CHARS + 1), "utf8");
    const warnings: string[] = [];
    const persona = loadPersona(userPath, join(dir, "nao-existe.md"), "Mascote", (msg) => warnings.push(msg));
    assert.equal(persona, "x".repeat(MAX_PERSONA_CHARS));
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /8000/);
  });
});

test("loadPersona keeps exactly 8000 chars intact with no warning", () => {
  withTempDir((dir) => {
    const userPath = join(dir, "personalidade.md");
    const text = "x".repeat(MAX_PERSONA_CHARS);
    writeFileSync(userPath, text, "utf8");
    const warnings: string[] = [];
    const persona = loadPersona(userPath, join(dir, "nao-existe.md"), "Mascote", (msg) => warnings.push(msg));
    assert.equal(persona, text);
    assert.deepEqual(warnings, []);
  });
});

test("validatePersona accepts 8000 chars and rejects 8001", () => {
  assert.equal(validatePersona("x".repeat(MAX_PERSONA_CHARS)), "x".repeat(8000));
  assert.throws(
    () => validatePersona("x".repeat(MAX_PERSONA_CHARS + 1)),
    (err: unknown) => err instanceof Error && err.message.includes("8000") && /inválid/i.test(err.message),
  );
});

test("validatePersona counts after CRLF normalization", () => {
  const text = "a\r\n".repeat(4000);
  assert.equal(text.length, 12000);
  assert.equal(validatePersona(text).length, 8000);
});

test("validatePersona rejects empty, whitespace-only and non-string", () => {
  for (const bad of ["", "   ", "\n\t\n", 5, null, undefined, {}, []]) {
    assert.throws(
      () => validatePersona(bad),
      (err: unknown) => err instanceof Error && err.message !== "",
      JSON.stringify(bad),
    );
  }
});

test("savePersona writes LF UTF-8 atomically, leaves no tmp, and round-trips", () => {
  withTempDir((dir) => {
    const path = join(dir, "personalidade.md");
    const saved = savePersona(path, "Olá\r\nmundo 🌱\r\n");
    assert.equal(saved, "Olá\nmundo 🌱\n");
    const bytes = readFileSync(path);
    assert.notEqual(bytes[0], 0xef, "arquivo não deve começar com BOM");
    assert.equal(bytes.toString("utf8"), "Olá\nmundo 🌱\n");
    assert.equal(existsSync(path + ".tmp"), false);
    assert.equal(loadPersona(path, join(dir, "nao-existe.md"), "Mascote", () => {}), "Olá\nmundo 🌱\n");
    savePersona(path, "segunda versão");
    assert.equal(readFileSync(path, "utf8"), "segunda versão");
    assert.equal(existsSync(path + ".tmp"), false);
  });
});

test("savePersona rejects invalid text leaving the existing file byte-equal", () => {
  withTempDir((dir) => {
    const path = join(dir, "personalidade.md");
    const original = "persona original";
    writeFileSync(path, original, "utf8");
    assert.throws(() => savePersona(path, "   "));
    assert.throws(() => savePersona(path, "x".repeat(MAX_PERSONA_CHARS + 1)));
    assert.throws(() => savePersona(path, 5));
    assert.equal(readFileSync(path, "utf8"), original);
    assert.equal(existsSync(path + ".tmp"), false);
  });
});

test("savePersona removes the tmp file and rethrows when rename fails", () => {
  withTempDir((dir) => {
    const path = join(dir, "personalidade.md");
    mkdirSync(path);
    assert.throws(() => savePersona(path, "persona nova"));
    assert.equal(existsSync(path + ".tmp"), false);
    assert.equal(existsSync(path), true);
    assert.equal(statSync(path).isDirectory(), true);
  });
});

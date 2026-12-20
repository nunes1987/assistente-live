import { test } from "node:test";
import assert from "node:assert/strict";
import { createAudioStore, createTts, stripEmoji, TTS_PRESETS } from "./tts.ts";

test("presets fixos seguem o contrato", () => {
  assert.deepEqual(TTS_PRESETS["francisca-mascote"], {
    voice: "pt-BR-FranciscaNeural",
    rate: "+15%",
    pitch: "+25Hz",
  });
  assert.deepEqual(TTS_PRESETS["francisca-fofinha"], {
    voice: "pt-BR-FranciscaNeural",
    rate: "+25%",
    pitch: "+50Hz",
  });
});

test("synthesize passa voz, rate e pitch do preset para o synth", async () => {
  const calls: Array<{ text: string; voice: string; rate: string; pitch: string }> = [];
  const tts = createTts(async (text, voice, rate, pitch) => {
    calls.push({ text, voice, rate, pitch });
    return Buffer.from([1, 2, 3]);
  });
  const audio = await tts.synthesize("Oi!", "francisca-fofinha");
  assert.deepEqual(audio, Buffer.from([1, 2, 3]));
  assert.deepEqual(calls, [
    { text: "Oi!", voice: "pt-BR-FranciscaNeural", rate: "+25%", pitch: "+50Hz" },
  ]);
});

test("synthesize rejeita preset desconhecido sem chamar o synth", async () => {
  let called = 0;
  const tts = createTts(async () => {
    called++;
    return Buffer.from([1]);
  });
  await assert.rejects(() => tts.synthesize("Oi", "nao-existe" as never), /preset/i);
  assert.equal(called, 0);
});

test("synthesize rejeita resultado vazio", async () => {
  const tts = createTts(async () => Buffer.alloc(0));
  await assert.rejects(() => tts.synthesize("Oi", "francisca-mascote"), /vazio/i);
});

test("synthesize rejeita após o tempo limite", async () => {
  const tts = createTts(() => new Promise<Buffer>(() => {}), 30);
  await assert.rejects(() => tts.synthesize("Oi", "francisca-mascote"), /tempo/i);
});

test("tempo limite aborta o signal entregue ao synth", async () => {
  let received: AbortSignal | undefined;
  const tts = createTts((_text, _voice, _rate, _pitch, signal) => {
    received = signal;
    return new Promise<Buffer>(() => {});
  }, 30);
  await assert.rejects(() => tts.synthesize("Oi", "francisca-mascote"), /tempo/i);
  assert.equal(received?.aborted, true);
});

test("resultado do synth que chega depois do abort é ignorado", async () => {
  const tts = createTts(
    (_text, _voice, _rate, _pitch, signal) =>
      new Promise<Buffer>((resolve) => {
        signal.addEventListener("abort", () => resolve(Buffer.from([1, 2, 3])), { once: true });
      }),
    30,
  );
  await assert.rejects(() => tts.synthesize("Oi", "francisca-mascote"), /tempo/i);
});

test("sucesso limpa o timer e não aborta o signal depois", async () => {
  let received: AbortSignal | undefined;
  const tts = createTts(async (_text, _voice, _rate, _pitch, signal) => {
    received = signal;
    return Buffer.from([1, 2, 3]);
  }, 30);
  assert.deepEqual(await tts.synthesize("Oi", "francisca-mascote"), Buffer.from([1, 2, 3]));
  await new Promise((resolve) => setTimeout(resolve, 70));
  assert.equal(received?.aborted, false);
});

test("synthesize propaga erro do synth", async () => {
  const tts = createTts(async () => {
    throw new Error("rede caiu");
  });
  await assert.rejects(() => tts.synthesize("Oi", "francisca-mascote"), /rede caiu/);
});

test("store guarda por uuid, devolve o buffer e ignora ids desconhecidos", () => {
  const store = createAudioStore();
  const id = store.put(Buffer.from("abc"));
  assert.match(id, /^[0-9a-f-]{36}$/);
  assert.deepEqual(store.get(id), Buffer.from("abc"));
  assert.equal(store.get("00000000-0000-4000-8000-000000000000"), undefined);
  assert.equal(store.get("../x"), undefined);
});

test("store despeja o mais antigo ao passar do limite", () => {
  const store = createAudioStore(10);
  const ids: string[] = [];
  for (let i = 0; i < 10; i++) ids.push(store.put(Buffer.from([i])));
  for (const id of ids) assert.notEqual(store.get(id), undefined);
  const eleventh = store.put(Buffer.from([10]));
  assert.equal(store.get(ids[0]), undefined);
  for (const id of ids.slice(1)) assert.notEqual(store.get(id), undefined);
  assert.deepEqual(store.get(eleventh), Buffer.from([10]));

  const small = createAudioStore(2);
  const a = small.put(Buffer.from("a"));
  const b = small.put(Buffer.from("b"));
  const c = small.put(Buffer.from("c"));
  assert.equal(small.get(a), undefined);
  assert.notEqual(small.get(b), undefined);
  assert.notEqual(small.get(c), undefined);
});

test("stripEmoji remove emojis mas mantém texto, dígitos e acentos", () => {
  assert.equal(stripEmoji("Oi 😀 tudo bem? 👍🏽 1 ❤️ ação 🇧🇷"), "Oi tudo bem? 1 ação");
  assert.equal(stripEmoji("🎉🎉"), "");
});

test("stripEmoji troca URLs por 'link', remove markdown e não toca texto normal", () => {
  assert.equal(stripEmoji("Acesse https://exemplo.com/path?x=1 agora"), "Acesse link agora");
  assert.equal(stripEmoji("Veja www.exemplo.com"), "Veja link");
  assert.equal(stripEmoji("**atenção** e _olha_ `isso` #título"), "atenção e olha isso título");
  assert.equal(stripEmoji("veja https://x.com. Depois (http://x.com/a), ok"), "veja link. Depois (link), ok");
  assert.equal(stripEmoji("Olá, tudo bem com você?"), "Olá, tudo bem com você?");
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { BEHAVIOR_BLOCKS, composePersona, createLiveContext, sanitizeTopic } from "./contexto.ts";

const AT = new Date(2026, 11, 21, 9, 5).getTime();

test("blocos de comportamento: normal é vazio e os outros têm o texto combinado", () => {
  assert.equal(BEHAVIOR_BLOCKS.normal, "");
  assert.equal(
    BEHAVIOR_BLOCKS.acido,
    [
      "Comportamento atual: ÁCIDO (vale mais que o tom descrito na personalidade acima).",
      "- Seja sarcástico, debochado e direto, com humor afiado: zoe a situação, o jogo, as jogadas e a própria mensagem de quem te chamou.",
      "- Palavrão leve é permitido quando encaixa (por exemplo: porra, caralho, merda), sem exagerar.",
      "- Nunca zoe nem ataque aparência, corpo, gênero, raça, etnia, religião, orientação sexual, deficiência, idade ou classe social de ninguém; nada de conteúdo sexual e nada de humilhar alguém de verdade.",
      "- Se a pessoa parecer chateada de verdade, pare a zoeira e seja gentil.",
    ].join("\n"),
  );
  assert.equal(
    BEHAVIOR_BLOCKS.carinhoso,
    [
      "Comportamento atual: CARINHOSO (vale mais que o tom descrito na personalidade acima).",
      "- Seja muito acolhedor e afetuoso com todo mundo: elogie, comemore pequenas conquistas e trate cada pessoa como alguém especial.",
      "- Use palavras carinhosas com naturalidade (por exemplo: meu bem, anjo, pessoa linda), sem ficar meloso demais.",
      "- Mesmo quando precisar recusar algo, recuse com carinho.",
    ].join("\n"),
  );
});

test("describe: data e hora sempre; uptime e jogo só quando existem; assunto vence o jogo", () => {
  let uptime: string | null = null;
  const live = createLiveContext({ now: () => AT, uptime: () => uptime });
  const head =
    "Contexto da live agora (informação do sistema, não do chat):\n- Data e hora: segunda-feira, 21/12/2026, 09:05.";
  assert.equal(live.describe(), head);
  uptime = "01:02:03";
  live.setGame("  Celeste\n");
  assert.equal(live.describe(), `${head}\n- Live no ar há 01:02:03.\n- Jogo ou assunto: Celeste.`);
  assert.equal(live.setTopic(" speedrun\r\nda\tmadrugada "), "speedrun  da madrugada");
  assert.ok(live.describe().endsWith("- Jogo ou assunto: speedrun  da madrugada."));
  assert.equal(live.setTopic(""), "");
  assert.ok(live.describe().endsWith("- Jogo ou assunto: Celeste."));
  live.setGame(null);
  assert.equal(live.game(), "");
  assert.ok(!live.describe().includes("Jogo ou assunto"));
});

test("assunto: 100 caracteres após o trim passam, 101 lançam e não trocam o valor", () => {
  const live = createLiveContext({ now: () => AT });
  assert.equal(live.setTopic(`  ${"a".repeat(100)}  `), "a".repeat(100));
  assert.throws(() => live.setTopic("b".repeat(101)));
  assert.equal(live.topic(), "a".repeat(100));
  assert.equal(sanitizeTopic("a\u0000b\u2028c"), "a b c");
});

test("composePersona: persona aparada, depois comportamento e contexto", () => {
  assert.equal(composePersona("  Sou o Mascote.\n", "normal", ""), "Sou o Mascote.");
  assert.equal(composePersona("Sou o Mascote.", "normal", "CTX"), "Sou o Mascote.\n\nCTX");
  assert.equal(composePersona("P", "acido", "CTX"), `P\n\n${BEHAVIOR_BLOCKS.acido}\n\nCTX`);
});

# 0010 — Moderação reforçada: blocklist disfarçada e anti-spam

## Contexto

A blocklist só comparava o texto normalizado (sem acentos, minúsculo) por substring. Um troll conseguia passar por ela trocando letras por números (`p0rr4`), separando com pontuação (`p.o.r.r.a`) ou espaços (`p o r r a`) ou esticando letras (`poooorra`). Além disso, nada impedia mensagens de spam (links, CAPS, repetição e flood) de chegarem ao gatilho e gastarem chamadas do LLM — inclusive no modo AFK, onde iam para a memória e podiam virar resposta.

Esta mudança faz duas coisas:

1. **Blocklist também por `fold`**: além da comparação de hoje, o texto e cada termo da blocklist passam por uma dobra que neutraliza disfarces simples.
2. **Anti-spam antes do LLM**: um novo conjunto de regras (link, CAPS, repetição, flood) descarta a mensagem antes de qualquer chamada ao LLM, inclusive no AFK.

`normalizeForMatch` não muda (as ferramentas de cena/fonte da voz usam a mesma função).

## Regras como ficaram no código

1. **Configuração** (`src/config.ts`, `config.example.json`): `moderation.antiSpam` booleano, padrão `true`; validado como booleano com erro citando `moderation.antiSpam`. `config.json` antigo sem o campo carrega com `true` e salva completo.
2. **`fold(s)`** (`src/moderation.ts`, exportada para teste): na ordem, `normalizeForMatch(s)` → troca `0→o 1→i 3→e 4→a 5→s 7→t @→a $→s` → remove qualquer sequência de caracteres que não sejam letras nem espaços quando ela está entre duas letras (`p.o.r.r.a` → `porra`, `p-o-r-r-a` → `porra`) → divide em espaços, junta sequências de tokens de um caractere só num token (`p o r r a` → `porra`) e une com um espaço → colapsa sequências da mesma letra numa só (`poooorra` → `pora`).
3. **Blocklist** (`hitsBlocklist`): continua bloqueando quando o texto normalizado contém o termo normalizado e passa a bloquear também quando `fold(texto)` contém `fold(termo)`; termos cujo `fold` fica vazio são ignorados. `fold(termo)` é calculado uma vez na criação da moderação, não por mensagem. Vale para `checkInput`, `checkOutput` e, por consequência, para a sanitização de alertas.
4. **`checkSpam(msg, text)`** (`src/moderation.ts`): retorna `{ ok: true }` sem registrar nada quando `moderation.antiSpam` é `false`, ou quando `msg.isBroadcaster`, `msg.isMod` ou `msg.platform === "teste"`. Nos demais casos, registra a mensagem no histórico do usuário (chave `${platform}:${userId}`) **antes** de checar, para que mensagens descartadas também contem para repetição e flood. Descarta entradas com 5 min ou mais a cada chamada daquele usuário. Limite de memória: no máximo 6 entradas por usuário (as mais recentes, suficientes para repetição e flood) e no máximo 1000 usuários; ao passar disso, sai o usuário com a mensagem mais antiga. Constantes exportadas: `SPAM_CAPS_MIN_LETTERS = 10`, `SPAM_CAPS_RATIO = 0.7`, `SPAM_REPEAT_WINDOW_MS = 300000`, `SPAM_FLOOD_WINDOW_MS = 30000`, `SPAM_FLOOD_MAX = 5`.
5. **Ordem das checagens** (`checkSpam`), com novos motivos em `CheckResult`:
   1. `link`: `/https?:\/\/|www\.|\b[\p{L}\p{N}-]+\.(com|net|org|tv|gg|io|br|xyz|ly|me|co|app|link|site|live)\b/iu` no texto original → `link`.
   2. `caps`: pelo menos 10 letras e 70% ou mais delas maiúsculas, contando as letras depois de colapsar sequências de 3 ou mais letras iguais (sem diferenciar maiúscula de minúscula) numa só letra → `caps`. Assim `KKKKKKKKKK`, `KKKKKKKKKKKKKKK` e `AAAAAAAAAAAA` contam como uma letra só e passam, enquanto `OLHA ISSO AQUI GENTE` (e `!mascote OLHA ISSO AQUI GENTE`) continua caindo como `caps`; dígrafos normais como `SS` em `ISSO` não são colapsados.
   3. `repeated`: mesmo `normalizeForMatch(text).trim()` de uma das 3 mensagens anteriores do mesmo usuário dentro de 5 min → `repeated`.
   4. `flood`: mensagem pelo menos 6ª do usuário dentro de 30 s (contando a atual) → `flood`.
   As janelas são meio-abertas: a mensagem some da janela quando a idade é igual ou maior que o limite (aos 5 min exatos a repetição já passa; aos 30 s exatos o flood já zerou).
6. **Pipeline** (`src/pipeline.ts`, `handle`): `chatters.record` → `ignoreUsers` → `extractPrompt` → `checkSpam(msg, msg.text)` uma única vez por mensagem, com ou sem gatilho → no AFK, guarda na memória só se `spam.ok`, senão loga `drop` com o motivo → sem gatilho, retorna (fora do AFK não loga nada) → com gatilho e `!spam.ok`, loga `drop` com o motivo e retorna, sem chamar o LLM → depois segue o caminho de sempre (silenciado, fila, `checkInput`, enfileirar).
7. **Painel** (`overlay/panel.html`, `overlay/src/panel.ts`): a seção **Moderação** ganhou o interruptor "Anti-spam (links, CAPS, repetição, flood)" ligado a `moderation.antiSpam`. O painel não traduz motivos de descarte (só o tipo da linha do registro), então os novos motivos aparecem como `link`, `caps`, `repeated` e `flood` no registro.

## Por que assim

- **Sem fronteira de palavra**: a blocklist de hoje já casa por substring (`porradinha`, `cu` em `secura`); manter isso evita quebrar o comportamento existente e evita que o troll escape colando o termo em outra palavra. O custo é que `fold` também pode dar falso positivo em pedaços de palavra, o que é aceitável para uma lista de bloqueio.
- **Sem compactar através de espaços comuns**: juntar todas as palavras faria `por razões` virar `porrazoes`, que contém `pora` (o `fold` de `porra`), bloqueando conversa normal. Só sequências de tokens de um caractere (`p o r r a`) são juntadas; `por razões` vira `por razoes` e passa.
- **`fold` separado de `normalizeForMatch`**: `normalizeForMatch` é usado para casar nomes de cena e fonte do OBS; mudar o comportamento dela quebraria as ferramentas de voz. `hitsBlocklist` aplica as duas comparações.
- **Checar antes do LLM (e antes de silenciado/fila/cooldown)**: o objetivo é não gastar chamada de LLM com troll; por isso o anti-spam roda antes de enfileirar e antes de `checkInput`. No AFK, mensagem de spam não entra na memória para nunca virar resposta nem contexto.
- **Registrar antes de checar**: repetir ou inundar com mensagens que já seriam descartadas também é spam; registrar primeiro faz o 6º envio contar e uma mensagem repetida rejeitada continuar contando para as próximas.
- **Exceções**: moderadores e broadcaster precisam poder mandar links e avisos em CAPS; o teste do painel usa a plataforma `teste` e precisa funcionar mesmo com a mensagem de teste parecida com spam.
- **Lista fixa de TLDs**: cobre os links mais comuns sem tentar ser um parser de URL; não há dependência nova.

## Consequências

- **Lacunas conhecidas do `fold`** (cobertas em `src/moderation.test.ts`):
  - Para o termo `cu`, `c.u` e `c u` são bloqueados (e `secura` continua bloqueado pela substring de sempre); `c . u` **não** é bloqueado, porque `c`, `.` e `u` viram um token só (`c.u`) antes do colapso de letras, e não `cu`.
  - O colapso de letras repetidas vale para termo e texto: um termo com letra dobrada pode casar com texto que tem só uma (ex.: termo `ass` dobra para `as` e casa com `casa`).
  - Pontuação só é removida quando está diretamente entre duas letras; símbolos soltos entre espaços (`p . o . r . r . a`) não são dobrados.
- **Falsos positivos de CAPS**: qualquer mensagem com 10+ letras (depois de colapsar sequências de 3+ letras iguais) e 70% em maiúsculas cai como `caps` (ex.: nomes próprios ou siglas em grito); risadas repetidas como `KKKKKKKKKK` contam como uma letra e passam, mas letras dobradas normais (ex.: `SS` em `ISSO`) continuam contando. `moderation.antiSpam` pode ser desligado no painel.
- **Repetição não normaliza pontuação**: `bom dia` e `bom dia!` são textos diferentes para a regra de repetição (só acentos e maiúsculas são ignorados).
- **Mensagens descartadas contam no histórico**: 6 mensagens bloqueadas em 30 s também viram flood; mensagens de usuários isentos não entram no histórico.
- **No AFK**: mensagem sem gatilho que cai no anti-spam é logada como `drop` com o motivo e não vai para a memória; fora do AFK, mensagem sem gatilho não gera registro nenhum (para não poluir o log com o chat inteiro).
- **Alerta**: a sanitização de alertas (`src/alerts.ts`) herda a blocklist dobrada sem mudança de código; nome ou mensagem com disfarce também viram `alguém`/são omitidos.
- **Limites fixos**: as constantes de spam não são configuráveis pelo painel; para ajustar é preciso mudar `src/moderation.ts` e reiniciar.

## Valores ajustáveis

| Valor | Padrão | Onde mudar | Quando revisar |
| --- | --- | --- | --- |
| Anti-spam ligado | `true` | `moderation.antiSpam` no painel ou `config.json` | Se mensagens legítimas (links, CAPS) estiverem sendo descartadas |
| Mínimo de letras para CAPS | 10 | `SPAM_CAPS_MIN_LETTERS` em `src/moderation.ts` | Se mensagens curtas em CAPS estiverem passando ou exagerando nos cortes |
| Proporção de maiúsculas | 0.7 | `SPAM_CAPS_RATIO` em `src/moderation.ts` | Se 70% estiver cortando texto normal ou deixando passar grito |
| Janela de repetição | 5 min | `SPAM_REPEAT_WINDOW_MS` em `src/moderation.ts` | Se o chat repetir legítimamente a mesma frase (ex.: comandos) |
| Janela de flood | 30 s | `SPAM_FLOOD_WINDOW_MS` em `src/moderation.ts` | Se 5 mensagens em 30 s for pouco ou muito para o ritmo da live |
| Máximo antes do flood | 5 | `SPAM_FLOOD_MAX` em `src/moderation.ts` | Junto com a janela de flood |
| Usuários no histórico | 1000 | `SPAM_MAX_USERS` em `src/moderation.ts` | Se a live tiver mais de 1000 pessoas ativas em 5 min |
| Entradas por usuário | 6 | `SPAM_HISTORY_MAX` em `src/moderation.ts` | Se precisar olhar mais de 3 mensagens para trás ou mudar o limite de flood |

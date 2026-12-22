# 0014 — Conversa e comportamento: histórico curto, contexto da live, três comportamentos, chamada pelo nome e chat opcional

## Contexto

Cada resposta nascia do zero: o mascote não lembrava o que o chat tinha acabado de dizer, não sabia a hora nem o que estava sendo jogado, só tinha um tom, só atendia com `!mascote`/`@mascote` e postava toda resposta no chat.

## Regras como ficaram no código

1. **Configuração** (`src/config.ts`): `bot.behavior` (`"normal"` | `"acido"` | `"carinhoso"`, padrão `"normal"`), `bot.replyInChat` (padrão `true`) e `bot.callByName` (padrão `true`). O formulário do painel não envia esses campos; `saveConfig` mantém o que já estava no arquivo.
2. **Comportamento e contexto** (`src/contexto.ts`): o texto que vai ao LLM é a personalidade, depois o bloco do comportamento (nada no `normal`), depois o contexto da live (data e hora locais, tempo de live quando conhecido, assunto digitado no painel ou, sem ele, o jogo do `Twitch.StreamUpdate`). As regras fixas continuam depois de tudo isso. Vale para chat, voz, alertas, AFK, conversa espontânea e teste do painel.
3. **Quem troca o comportamento:** só o streamer, pelo painel (`POST /api/live-settings`) ou por voz (`mudar_comportamento`). O chat nunca troca.
4. **Histórico** (`src/historico.ts`, só em memória): mensagens do chat que passam por usuários ignorados, filtro de eco, anti-spam e lista de bloqueio; o que o streamer falou por voz; e as falas do mascote. Entra no começo da mensagem enviada ao LLM nas respostas do chat, na conversa espontânea e na voz, sem repetir a mensagem respondida. O modo AFK mantém a memória própria.
5. **Chamada pelo nome:** sem gatilho, a mensagem que tem `bot.name` como palavra inteira (sem diferenciar acentos e maiúsculas) é tratada como chamada, com o texto inteiro. Não vale para mensagens do broadcaster.
6. **Chat opcional:** com `replyInChat: false` a resposta vai só para o overlay e a voz. O link do clipe criado por voz continua indo para o chat.
7. **Eco:** mensagem que contém uma resposta enviada ao chat nos últimos 60 s (textos de 8 caracteres ou mais) é descartada com o motivo `eco`.
8. **Sem reiniciar:** `POST /api/live-settings` grava `behavior`, `replyInChat` e `callByName` no `config.json` e aplica na hora; se a gravação falhar, nada muda. Antes de salvar a primeira configuração, a mudança vale só em memória e o `config.json` não é criado. O assunto fica só em memória. `GET /api/state` devolve o mesmo objeto em `live`.

## Consequências

- O histórico (nomes e mensagens recentes do chat) é enviado ao LLM configurado.
- Com a chamada pelo nome, o mascote responde mais vezes; cooldowns e fila continuam valendo. Menções ao nome deixam de ser candidatas da conversa espontânea e do AFK, porque já são respondidas na hora.
- Um gatilho sozinho (`!mascote` sem mais nada) também conta como chamada pelo nome.
- O filtro de eco também descarta um viewer que cita, em até 60 s, uma resposta recente de 8 caracteres ou mais.
- O que for trocado antes de salvar a primeira configuração se perde no reinício; em troca, o passo a passo de primeira execução continua aparecendo.

## Por quê

Um só lugar monta persona, comportamento e contexto, então nenhum construtor de prompt precisou mudar. Gravar a partir da cópia sem chaves evita escrever no arquivo uma chave que veio de variável de ambiente.

## Valores ajustáveis

| Valor | Padrão | Onde |
| --- | --- | --- |
| Entradas no histórico | 12 | `src/historico.ts` |
| Idade máxima no histórico | 10 min | `src/historico.ts` |
| Caracteres por entrada | 300 | `src/historico.ts` |
| Janela do filtro de eco | 60 s | `src/pipeline.ts` |
| Tamanho do assunto | 100 caracteres | `src/contexto.ts` |

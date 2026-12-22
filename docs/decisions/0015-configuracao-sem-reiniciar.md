# 0015 — Salvar a configuração vale na hora, sem reiniciar

## Contexto

Todo salvamento no painel encerrava o processo com o código 75 para o supervisor subir outro. No meio de uma live o overlay sumia e se perdiam histórico, fila, modo AFK, mudo, cooldowns, histórico de spam, quem estava no chat e o que o mascote já tinha ouvido.

## Regras como ficaram no código

1. **Um só objeto `config`** (`src/app.ts`). Salvar grava o `config.json` primeiro e só depois muda o objeto, seção por seção, no mesmo lugar (`src/aplicar-config.ts`). Se a configuração for inválida ou a gravação falhar, nada muda na memória.
2. **Cada parte lê na hora do uso** (LLM, moderação, chatters, pipeline, ferramentas, pesquisa, Streamer.bot). Nada é recriado, então o estado da live continua.
3. **LLM:** endereço, cabeçalhos e corpo são lidos antes da espera da resposta; um pedido em andamento termina com o provedor antigo.
4. **Reconexão:** o Streamer.bot só reconecta quando muda `enabled`, `host`, `port` ou `endpoint`; o OBS, quando muda `enabled`, `host`, `port` ou `password`. A conexão antiga é encerrada antes, e eventos atrasados dela são descartados. Uma conexão que não abre não faz o salvamento falhar: continua tentando como antes.
5. **Pesquisa:** há um só controle de intervalo no processo. Desligada com perguntas na espera, elas são respondidas sem pesquisa.
6. **Conversa espontânea:** ligada pelo painel, só fala depois de um intervalo inteiro; há no máximo um relógio.
7. **Personalidade:** `personalidade.md` é lido de novo a cada salvamento.
8. **Overlay:** quando a aparência muda, os overlays conectados recebem a mensagem `appearance`.
9. **Chaves de ambiente** (`LLM_API_KEY`, `TAVILY_API_KEY`) continuam valendo em memória e nunca são gravadas.
10. **Resposta:** `POST /api/config` devolve `{ restarting: false, panelUrl }`; o painel limpa os campos de chave e senha e recarrega o formulário.
11. **Aba antiga não sobrescreve.** `GET /api/config`, `GET /api/state` e a resposta do salvamento trazem `revision`, um hash curto da configuração em memória sem chaves, senhas, os campos da IA e dos perfis e os três campos trocados ao vivo (para que trocar de IA ou de jeito, até por voz, não bloqueie o próximo salvamento). `POST /api/config` com uma `revision` diferente da atual responde 409 e não muda nada; sem `revision`, vale como antes.
12. **Painel.** Na mesma consulta de estado: revisão nova recarrega o formulário se não houver edição pendente e o guia estiver fechado, ou só avisa na barra se houver; outra IA ativa (`activeProfile`) recarrega a lista de perfis e a "IA ativa" sem descartar edições nem fechar o editor.

## O que ainda reinicia

- Mudar a porta do painel (`server.port`): o arquivo é gravado e o processo sai com o código 75, sem aplicar nada em memória.
- Editar o `config.json` à mão ou mudar uma variável de ambiente continua exigindo reiniciar (ou, para o arquivo, salvar pelo painel).

## Consequências

- Uma mudança nova na configuração precisa ser lida na hora do uso; guardar o valor na criação faz o salvamento não valer.
- O OBS que recusou a senha só tenta de novo quando um dos dados de conexão do OBS muda, ao salvar a configuração (ver [0016](0016-perfis-de-ia.md)) ou num reinício.

# 0016 — Vários perfis de IA, com troca ao vivo

## Contexto

Havia uma só IA configurada, e trocar (local ↔ nuvem, ou entre provedores) era digitar de novo endereço, modelo e chave.

## Regras como ficaram no código

1. **Formato.** `llm.profiles` (1 a 20 perfis `{ id, name, baseUrl, model, apiKey, reasoningEffort? }`) e `llm.activeProfile`. Nome de 1 a 40 caracteres, sem repetir (ignora maiúsculas). `timeoutMs`, `maxTokens` e `temperature` são comuns.
2. **Campos efetivos.** Em memória, `llm` também tem `baseUrl`, `model`, `apiKey` e `reasoningEffort` do perfil ativo, preenchidos num só lugar (`src/config.ts`); o arquivo não os grava. Um `activeProfile` que não existe cai no primeiro perfil.
3. **Arquivo antigo** vira o perfil `padrao` ("Minha IA") ao carregar e é regravado no próximo salvamento.
4. **`LLM_API_KEY`** vale só para o perfil `padrao`, mesmo que outro esteja ativo, e nunca é gravada nem devolvida.
5. **Regra da chave.** Uma chave salva só é enviada ao endereço em que foi salva ("mesmo endereço" = igual depois de tirar espaços e barras finais). Mudar o endereço sem digitar chave nova apaga a chave e o `reasoningEffort` do perfil (mudar só o modelo mantém os dois). Uma chave digitada é aparada; só espaços conta como não digitada. `models` e `test` usam a chave digitada ou, só no mesmo endereço, a do perfil. **Motivo:** sem isso, quem alcança o painel (ou um engano ao editar) mandaria a chave de um provedor para outro servidor sem nunca vê-la.
6. **Rotas** `GET /api/llm-profiles` e `POST /api/llm-profiles/{save,activate,delete,models,test}`, com a mesma guarda de Host/Origin e o limite de 16 KB. Antes da primeira configuração, salvar, ativar e apagar respondem 409, para não criar o `config.json` e pular o guia.
7. **Ordem:** grava o arquivo e depois muda a memória (decisão 0015). Um pedido em andamento termina com o provedor antigo.
8. **`POST /api/config`** ignora `llm.profiles` e `llm.activeProfile` recebidos; `baseUrl`, `model`, `apiKey` e `clearApiKey` valem para o perfil ativo.
9. **Lista de modelos:** `GET {baseUrl}/models`, 10 s, sem seguir redirecionamento, até 5 MB e 1000 nomes. A lista não é filtrada: pode trazer modelos que não conversam.
10. **Resposta que não é JSON** (status 200) vira o erro fixo "Resposta inválida do provedor": a mensagem do parser citaria o corpo, que pode repetir a chave.
11. **Falha ao gravar** responde 500 sem o caminho local. **OBS com senha recusada** tenta de novo a cada salvamento pelo painel (atualiza a consequência registrada na decisão 0015).

## Consequências

- A chave de `LLM_API_KEY` acompanha o perfil `padrao` mesmo se o endereço dele mudar: a variável não tem endereço próprio. Nos testes do formulário, ela só vai para o endereço salvo do perfil.
- Apagado o perfil `padrao`, a `LLM_API_KEY` deixa de ser usada.

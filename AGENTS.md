# AGENTS.md — Regras do Assistente Live

Guia permanente para agentes e contribuidores neste repositório.

## Contexto rápido e verificação

- Runtime: Node.js `>= 22.18` (backend TypeScript direto em `src/`; overlay compilado de `overlay/src/` para `overlay/dist/`, que é ignorado no Git).
- Antes de encerrar qualquer entrega, rode os três comandos abaixo e confirme saída 0:
  - `npm run build:overlay`
  - `npm run typecheck`
  - `npm test`

## Regra permanente: revisão do onboarding em mudanças estruturais

Em toda mudança estrutural — novo recurso ou remoção de recurso, mudança de integração (OBS, Streamer.bot, IA ou voz), fluxo de configuração, perfis, permissões, pacote de ações prontas ou UX/linguagem do painel — **é obrigatório conferir a aderência do onboarding antes de encerrar a entrega**.

Checklist obrigatório:

- **Guia e avisos**: revisar passos, rótulos, dicas, avisos de segurança (ex.: chave de acesso por endereço) e toggles opcionais em `overlay/panel.html`, `overlay/src/panel.ts` e `overlay/src/onboarding-logic.ts`.
- **Pacote de ações prontas**: manter `docs/streamerbot/acoes-streamerbot.txt` e `ONB_ACOES_PRONTAS` em `overlay/src/onboarding-logic.ts` idênticos em base64, com `meta.description` fiel às ações do pacote e `meta.author === ""`.
- **Testes**: atualizar e rodar `src/onboarding*.test.ts`, `src/painel-*.test.ts` e `src/acoes-prontas.test.ts` cobrindo qualquer mudança ou regra nova.
- **Documentação**: alinhar `docs/painel.md`, `docs/configurando.md`, `README.md` e os ADRs em `docs/decisions/`.

Se a mudança estrutural não exigir ajuste no onboarding, registre explicitamente no relatório ou decisão que a checagem foi feita e o motivo de nada ter mudado.

## Invariantes do projeto

- **Linguagem simples na UI (ADR 0017)**: texto visível do painel em português direto, sem jargão técnico nem nomes de arquivos internos; nomes exatos de menus externos (OBS/Streamer.bot) apenas quando necessários para a pessoa achar o botão.
- **Segurança local e segredos (ADR 0016)**: nunca expor `apiKey`, `obs.password` ou `search.apiKey` em logs, erros, respostas HTTP ou DOM; chave salva só vale para o endereço em que foi salva; zero `innerHTML` com dados externos; servidor apenas em `127.0.0.1`, sem CORS.
- **OBS direto (ADR 0018)**: controle de cenas, fontes e replay fala direto com o OBS, sem fallback para o Streamer.bot e com listas fechadas para comandos de voz (`voice.scenes`, `voice.sources`).
- **Configuração sem reiniciar (ADR 0015)**: salvar configuração já aplica as mudanças no processo ativo, exceto troca de porta do painel.
- **Revisão independente**: **não** é dispensada neste projeto; toda entrega passa por revisão independente antes da integração.

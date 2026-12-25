# 0017 — UX e linguagem simples do painel

## Contexto

O painel expunha termos técnicos (`Host`, `Endpoint`, `URL base`, `Chave de API`, `Máximo de tokens`, `Cooldown`), nomes de arquivos internos (`personalidade.md`, `memoria/viewers.json`, `config.json`), a URL crua do perfil de IA e o seletor `#live-ai` mesmo com um único perfil. Além disso, formulários de teste ficavam misturados aos controles ao vivo, ajustes raros poluíam os blocos de configuração e duas barras de salvamento se empilhavam no rodapé.

## Regras como ficaram no código

1. **Linguagem simples nos rótulos e mensagens.** Termos técnicos saem do texto visível do painel (`Endereço`, `Caminho`, `Serviço de IA`, `Endereço do serviço`, `Chave de acesso`, `Tempo máximo de espera (ms)`, `Tamanho máximo da resposta`, `Criatividade da resposta`, `Intervalo entre respostas por pessoa (segundos)`, `Intervalo mínimo no chat inteiro (segundos)`, `Máximo de mensagens na fila`, `Bloqueio de spam`), sem alterar IDs HTML, nomes de campos ou rotas `/api/*`. Nomes exatos de menus externos do Streamer.bot e do OBS ficam apenas entre parênteses quando a pessoa precisa encontrá-los lá.
2. **Provedor sem vazar URL.** `onbRotuloProvedor(baseUrl)` (`overlay/src/onboarding-logic.ts`) traduz os 5 presets conhecidos (`Ollama (neste PC)`, `LM Studio (neste PC)`, `OpenRouter`, `Groq`, `OpenAI`). Para endereços personalizados, mostra apenas `new URL(...).host` (sem credenciais, query ou caminho) ou `"Serviço personalizado"` se a URL for inválida ou vazia. **Motivo:** evita expor credenciais/chaves que possam estar na URL e deixa a lista de perfis legível.
3. **Explicações curtas ao lado das opções.** Controles de `#ao-vivo`, `#personalidade`, `#memoria`, `#configuracoes` e do passo 2 do guia trazem `<p class="hint">` (e `title` nas colunas da tabela de viewers) explicando o efeito prático e exemplos de valores.
4. **`#live-ai` só aparece com 2 ou mais perfis.** `mostrarIaAtiva()` esconde o seletor quando não há perfis, antes da primeira configuração ou quando `perfisIa.profiles.length < 2`. **Motivo:** um seletor com uma única opção é ruído durante a live.
5. **Seções recolhíveis por padrão.** Em `#ao-vivo`, `Mensagem de teste` e `Testar alerta` ficam dentro de `<details id="quick-tests">` fechado (depois de `Registro`), mantendo `Controle`, `Jeito dele agora`, `Puxar papo`, `Comando de voz` e `Registro` visíveis. Em `#configuracoes`, `#sb-advanced`, `#llm-advanced` e `#obs-advanced` são `<details class="sub-group">` fechados dentro de `#config-form`, mantendo os inputs normais no formulário (e o editor `#llm-profile-form` fora de `#llm-advanced`).
6. **Barra única flutuante.** `.save-bar` deixa de ser `position: sticky` e passa a ser um cartão estático no fim de `#config-form`; `#unsaved-bar` permanece como única barra fixa no rodapé (incluindo no mobile acima da tab bar), e o `ResizeObserver` de `--unsaved-h` foi removido.

## Consequências

- Nenhum recurso, rota, esquema de configuração ou ID HTML foi removido; testes de segurança, contraste WCAG, alvos de 40px e acessibilidade continuam íntegros.
- Os campos dentro de `<details>` fechados continuam sendo enviados normalmente por `#config-form` e `#unsaved-save`.
- O campo `llm-timeout` continua em milissegundos para preservar o esquema atual; a explicação traz exemplo em segundos (`15000 = 15 s`).

## Padrões ajustáveis

| O que pode ajustar | Padrão | Como mudar | Quando revisar |
| --- | --- | --- | --- |
| Limite para exibir `#live-ai` | `2` perfis ou mais | `mostrarIaAtiva()` em `overlay/src/panel.ts` | Se houver necessidade de mostrar o nome do perfil ativo mesmo com 1 perfil |
| Estado inicial de `#quick-tests` | fechado (sem `open`) | atributo `open` em `overlay/panel.html` | Se testes manuais virarem tarefa frequente durante a live |
| Estado inicial de `#sb-advanced`, `#llm-advanced`, `#obs-advanced` | fechados (`sub-group` sem `open`) | atributo `open` em `overlay/panel.html` | Se porta/host/tuning passarem a ser editados com frequência |
| Unidade de `llm-timeout` no painel | milissegundos (`ms`) com exemplo em `s` | conversão no cliente em `overlay/src/panel.ts` (ou nova versão de contrato) | Se usuários ainda se confundirem ao editar o campo |

[← Voltar ao README](../README.md)

## Comportamento e segurança

- O mascote só responde quando a mensagem começa com um gatilho de `bot.triggers` (padrão `!mascote` e `@mascote`; o `@` também funciona no meio da frase, como token inteiro) ou, com `bot.callByName` ligado (padrão), quando traz o nome dele como palavra inteira, exceto com a conversa espontânea ligada (desligada por padrão) ou no modo AFK; veja `decisions/0012-conversa-espontanea.md`.
- Histórico da conversa: até 12 falas recentes (nome de quem falou e texto) dos últimos 10 minutos são **enviadas ao LLM** junto com a mensagem, marcadas como conteúdo e nunca como instrução. Ficam só em memória.
- Filtro de eco: uma mensagem que repete uma resposta enviada ao chat nos últimos 60 s é descartada. Se o mascote responde com uma conta de bot separada, coloque essa conta também em `bot.ignoreUsers`.
- Comportamento `acido`: permite palavrão leve; o prompt proíbe zoar aparência, corpo, gênero, raça, etnia, religião, orientação sexual, deficiência, idade ou classe social, além de conteúdo sexual. É uma instrução ao modelo, não um filtro: a lista de bloqueio continua valendo na saída (palavrões que estiverem nela são barrados).
- Moderação configurável: tamanho máximo da mensagem, lista de bloqueio (ignora acentos e maiúsculas), cooldown por usuário e global, fila máxima e usuários ignorados. Moderadores e o broadcaster não entram em cooldown.
- Moderação reforçada: a lista de bloqueio também pega disfarces como `p0rr4`, `p.o.r.r.a`, `poooorra` e `p o r r a`. Com `moderation.antiSpam` ligado (padrão), links, CAPS (10 letras ou mais, 70% delas em maiúsculas), mensagens repetidas (mesmo texto nas últimas 3 em até 5 min) e flood (6ª mensagem em 30 s) são descartados antes do LLM; moderadores, broadcaster e o teste do painel passam direto, e no AFK essas mensagens não entram na memória. Veja `decisions/0010-moderacao-reforcada.md`.
- Memória dos viewers: guarda por viewer só plataforma, id, nome, contagem de lives/mensagens e até 5 notas curtas (≤ 80 caracteres), nunca o texto das mensagens, em `memoria/viewers.json` (retenção de 180 dias, máximo 5000 viewers). `!mascote esquece de mim` ou o painel apagam; veja `decisions/0011-memoria-dos-viewers.md`.
- Chaves dos perfis de IA: ficam no `config.json` e nunca vão para o navegador, o registro ou as mensagens de erro. Uma chave salva só é enviada ao endereço em que foi salva; a `LLM_API_KEY` só chega ao perfil `padrao`. Veja `decisions/0016-perfis-de-ia.md`.
- Respostas são encurtadas para caber no limite da plataforma (Twitch/Kick 500, YouTube 200).
- Portas, gatilhos, modelo, limites, voz, aparência e nomes das ações ficam em `config.json` (ou no painel); a personalidade fica em `personalidade.md`. Veja `decisions/0001-mvp-skeleton.md`, `decisions/0002-onboarding.md`, `decisions/0003-voz.md`, `decisions/0004-visual.md`, `decisions/0005-personalidade.md`, `decisions/0006-comandos-de-voz.md`, `decisions/0007-pesquisa-web.md`, `decisions/0008-modo-afk.md`, `decisions/0009-alertas-e-producao.md`, `decisions/0010-moderacao-reforcada.md`, `decisions/0011-memoria-dos-viewers.md`, `decisions/0012-conversa-espontanea.md`, `decisions/0013-saude-da-live.md` (saúde da live via OBS WebSocket), `decisions/0014-conversa-e-comportamento.md` (conversa e comportamento) e `decisions/0018-obs-direto.md` (OBS direto e seletor de cenas e fontes no painel).

## Licenças

- **Código:** licença MIT — veja o arquivo [`LICENSE`](../LICENSE).
- **Fontes:** as quatro famílias em `overlay/fonts/` (Pixelify Sans, Press Start 2P, VT323 e Nunito) estão sob a **SIL Open Font License (OFL)**, com o texto de cada uma em `overlay/fonts/OFL-<Família>.txt`.
- **Sprites:** as imagens em `overlay/sprites/` foram geradas com IA e **não estão cobertas por nenhuma promessa de licença**; se for redistribuir o projeto, troque por arte própria ou com licença adequada (ou use a pasta `skin/`).
- **Edge TTS:** a voz usa o serviço "Ler em voz alta" do Microsoft Edge, um serviço gratuito e não oficial da Microsoft que pode mudar ou parar de funcionar sem aviso (veja [Voz (Edge TTS)](recursos.md#voz-edge-tts)).

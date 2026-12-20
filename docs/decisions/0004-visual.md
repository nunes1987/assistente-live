# 0004 — Visual: sprites do mascote, idle e aparência do balão

## Contexto

O mascote usava 12 sprites SVG placeholder e o balão tinha um estilo fixo no CSS. O objetivo desta rodada é trocar os sprites pelos PNGs do mascote (pixel art), adicionar uma animação de idle (broto balançando + piscada aleatória), empacotar as fontes localmente e deixar o streamer ajustar estilo do balão, fonte, cores, tamanho, velocidade de digitação, tempo do balão e escala do mascote pelo painel, com prévia ao vivo — sem editar código.

## Regras como ficaram no código

1. **Sprites** (`overlay/sprites/`): 18 PNGs transparentes de 101 × 170 px — `neutro`, `feliz`, `bravo` e `pensando` com quadros `0`, `1` e `2` (boca fechada, meio aberta, aberta); `idle-0`, `idle-1` (broto para um lado), `idle-2` (broto para o outro); `blink-1` (meio), `blink-2` (fechado), `blink-3` (meio). Os 12 SVGs antigos foram removidos. O mascote é exibido com `image-rendering: pixelated` e tamanho `101 × mascotScale` por `170 × mascotScale` px, via variáveis CSS `--mascot-w` / `--mascot-h` (padrão escala 3). As imagens não são editadas pelo app.
2. **Fontes** (`overlay/fonts/`): Pixelify Sans, Press Start 2P, VT323 e Nunito, em TTF, baixadas do repositório oficial `google/fonts` (`ofl/<família>/`), cada uma com sua licença OFL em `OFL-<Família>.txt`. Declaradas com `@font-face` em `overlay/style.css`, servidas localmente; nenhum CDN. O servidor ganhou os tipos `.ttf` (`font/ttf`), `.woff2` (`font/woff2`) e `.txt` (`text/plain; charset=utf-8`).
3. **Idle** (`overlay/src/overlay.ts`):
   - Ativo só quando nada está falando nem na fila e a expressão não é `pensando`.
   - Loop `idle-0, idle-1, idle-0, idle-2` a cada 500 ms.
   - Piscada a cada 3000 + `Math.random() * 3000` ms: `blink-1` (70 ms), `blink-2` (100 ms), `blink-3` (70 ms), depois volta ao loop.
   - Entra em idle ao iniciar, após mensagens `idle` e quando uma fala termina com a fila vazia. Sai em `thinking` e em `say` (a piscada em andamento é cancelada e o sprite da expressão assume na hora).
   - Timers do idle ficam num conjunto separado dos timers da fala, então `cancelTimers()` da fala não deixa o idle pela metade; `startIdle()` é idempotente (não cria dois loops em reconexões ou `idle` repetidos).
   - `pensando` mostra `pensando-0` parado. A animação CSS `breathe` continua.
4. **Configuração** (`src/config.ts`): nova seção `appearance`, validada com mensagens em português citando `appearance.<campo>`:

   | Campo | Tipo / faixa | Padrão |
   | --- | --- | --- |
   | `bubbleStyle` | `pixel`, `nuvem`, `quadrinho`, `minimalista` | `pixel` |
   | `bubbleSide` | `direita`, `esquerda` (lado do balão em relação ao mascote) | `direita` |
   | `font` | `pixelify`, `press-start`, `vt323`, `nunito` | `pixelify` |
   | `fontSize` | inteiro 12–48 | `20` |
   | `textColor` | `#rrggbb` (hex de 6 dígitos, maiúsculas ou minúsculas) | `#1b1f2a` |
   | `bubbleColor` | `#rrggbb` | `#fffdf5` |
   | `borderColor` | `#rrggbb` | `#2b3a2e` |
   | `typingSpeed` | inteiro 5–120 (caracteres/s) | `30` |
   | `holdSeconds` | número 1–30 | `4` |
   | `mascotScale` | inteiro 1–6 | `3` |

   `config.example.json` e o painel incluem a seção; `GET/POST /api/config` carregam `appearance` como as outras seções.
5. **Servidor** (`src/server.ts`): `startServer` aceita a opção `appearance?: () => Appearance`; quando presente, envia `{ "type": "appearance", "appearance": ... }` como primeira mensagem de cada nova conexão WebSocket. Sem a opção, nada é enviado (testes antigos não mudam). `src/app.ts` passa `() => config.appearance`.
6. **Overlay** (`overlay/src/overlay.ts`, `overlay/style.css`, `overlay/index.html`):
   - A mensagem `appearance` valida os campos no cliente (tipos e faixas; cada campo inválido cai no padrão; payload que não é objeto é ignorado) e aplica variáveis CSS em `document.documentElement`: `--bubble-bg`, `--bubble-fg`, `--bubble-border`, `--bubble-font-size`, `--bubble-font`, `--mascot-w`, `--mascot-h`.
   - Classe `balloon--<estilo>` no balão (as outras são removidas). Estilos: `pixel` (borda grossa, cantos retos, seta em degraus), `nuvem` (cantos bem arredondados, seta suave), `quadrinho` (contorno grosso e seta pontuda em triângulo), `minimalista` (caixa arredondada translúcida sem seta; usa a `bubbleColor` com 85% de opacidade e ignora a borda).
   - Velocidade de digitação vira intervalo `1000 / typingSpeed` ms; `holdSeconds * 1000` é usado tanto para o tempo do balão só-texto quanto para o pós-áudio.
   - `spritePath()` passou a apontar para `.png`; todos os 18 sprites são pré-carregados. Texto do balão continua via `textContent` e `aria-live="polite"`.
7. **Painel** (`overlay/panel.html`, `overlay/src/panel.ts`): fieldset **Aparência** com selects de estilo e fonte, número de tamanho, três `<input type="color">`, número + range sincronizados para a velocidade, número para o tempo do balão e número para a escala, todos com rótulos ligados aos campos. Abaixo, a prévia ao vivo (`.preview-stage`, fundo xadrez escuro) com o PNG `idle-0` na escala escolhida e um balão digitando `Oi! Eu sou <nome> 🌱` (o nome vem de `bot.name`) com os valores atuais (ainda não salvos), usando as mesmas classes e variáveis CSS do overlay com escopo no contêiner. Qualquer mudança reinicia a digitação da prévia. Os valores vão junto com o restante da configuração em **Salvar e reiniciar** (números como números).

## Por que assim

- **Variáveis CSS + uma classe por estilo**: o overlay e a prévia do painel compartilham o mesmo CSS sem duplicar regras; trocar um valor é só mudar a variável.
- **Idle em timers separados**: a fala cancela e recria seus próprios timers o tempo todo; manter o idle fora disso evita loops duplicados e piscadas presas.
- **Fontes locais**: o OBS não depende de rede nem de CDN, e a licença OFL acompanha os arquivos.
- **Validação no cliente também**: um payload antigo ou malformado nunca deixa o overlay sem sprite ou sem balão; cada campo inválido usa o padrão.
- **Minimalista com `bubbleColor` translúcida**: mantém o texto legível com as cores padrão e ainda deixa o streamer controlar o tom; a borda não é usada nesse estilo.

## Consequências

- `appearance` só chega ao overlay ao conectar (ou após reiniciar); mudanças no painel valem após **Salvar e reiniciar**.
- Trocar de estilo para `minimalista` muda o peso visual do balão (sem borda/seta e com transparência), então o contraste depende da combinação de `textColor` e `bubbleColor` escolhida.
- A prévia no painel usa o mesmo PNG `idle-0` estático (sem a animação de idle) para não gastar CPU à toa.
- Os PNGs são ampliados por nearest-neighbour; escalas altas (5–6) deixam os pixels bem grandes, o que é intencional no estilo pixel art.

## Valores ajustáveis

| Valor | Padrão | Onde mudar | Quando revisar |
| --- | --- | --- | --- |
| Quadro do idle | 500 ms | `IDLE_FRAME_MS` em `overlay/src/overlay.ts` | Se o balanço do broto parecer rápido ou lento demais |
| Intervalo entre piscadas | 3–6 s | `scheduleBlink()` em `overlay/src/overlay.ts` | Se o mascote piscar demais ou de menos |
| Duração da piscada | 70 / 100 / 70 ms | `BLINK_FRAMES` em `overlay/src/overlay.ts` | Se a piscada sumir rápido demais |
| Tamanho do sprite | 101 × 170 px | `SPRITE_W` / `SPRITE_H` em `overlay/src/overlay.ts` e `overlay/style.css` | Só se os sprites forem refeitos em outro tamanho |
| Escala padrão do mascote | 3 | `DEFAULT_CONFIG.appearance.mascotScale` (`src/config.ts`) e `:root` em `overlay/style.css` | Se o mascote padrão ficar grande ou pequeno na cena |
| Valores padrão de aparência | ver tabela da seção 4 | `DEFAULT_CONFIG.appearance` (`src/config.ts`), `DEFAULT_APPEARANCE` (`overlay/src/overlay.ts`), `:root` e `.preview-stage` (`overlay/style.css`) | Ao mudar o visual padrão (manter os três em sincronia) |
| Largura máxima do balão | 360 px | `.balloon` em `overlay/style.css` | Se respostas longas ocuparem espaço demais na cena |
| Texto da prévia | `Oi! Eu sou <nome> 🌱` (nome de `bot.name`) | `restartPreviewTyping` em `overlay/src/panel.ts` | Se quiser outro texto de amostra |
| Arquivos de fonte e licenças | TTF + `OFL-<Família>.txt` | `overlay/fonts/` e `@font-face` em `overlay/style.css` | Ao adicionar ou trocar uma família |

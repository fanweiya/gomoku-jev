<h1 align="center">Gomoku × Jev AI</h1>

<p align="center">
  <strong>English</strong> · <a href="README.zh-CN.md" lang="zh-CN">简体中文</a>
</p>

<p align="center">
  Play five in a row on a 3D board. Start without an API key or let Jev choose White’s moves.
</p>

<p align="center">
  <a href="https://github.com/fanweiya/gomoku-jev/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/fanweiya/gomoku-jev?logo=github&amp;label=release&amp;color=20776B"></a>
  <a href="https://github.com/fanweiya/gomoku-jev/actions/workflows/ci.yml"><img alt="CI on main" src="https://github.com/fanweiya/gomoku-jev/actions/workflows/ci.yml/badge.svg?branch=main"></a>
  <a href="https://github.com/fanweiya/gomoku-jev/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/fanweiya/gomoku-jev?style=flat&amp;logo=github&amp;color=AB6900"></a>
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/github/license/fanweiya/gomoku-jev?color=6353AE"></a>
  <br>
  <a href="tsconfig.json"><img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&amp;logoColor=white"></a>
  <a href="src/entities/BoardView.ts"><img alt="Three.js" src="https://img.shields.io/badge/Three.js-25292E?logo=threedotjs&amp;logoColor=white"></a>
  <a href="vite.config.ts"><img alt="Vite" src="https://img.shields.io/badge/Vite-6353AE?logo=vite&amp;logoColor=white"></a>
  <a href="functions/api/jev.ts"><img alt="Cloudflare Pages" src="https://img.shields.io/badge/Cloudflare_Pages-BF5100?logo=cloudflarepages&amp;logoColor=white"></a>
</p>

<p align="center">
  <strong><a href="https://gomoku-jev.pages.dev/">Play online</a></strong> ·
  <a href="#how-to-play">Controls</a> ·
  <a href="#run-locally">Run locally</a> ·
  <a href="#how-white-chooses-a-move">How the AI plays</a>
</p>

<p align="center">
  <a href="https://gomoku-jev.pages.dev/"><img width="30%" alt="Play on a 15 × 15 board with two wooden bowls" src="docs/screenshots/overview.png"></a>
  <img width="30%" alt="Black and White in play" src="docs/screenshots/gameplay.png">
  <img width="30%" alt="Highlighted winning stones" src="docs/screenshots/win-effects.png">
</p>

## How to play

You play **Black** and go first. Click or tap an empty intersection. White replies automatically. Connect five or more stones horizontally, vertically or diagonally to win. A full board with no winner is a draw.

The game interface is in Simplified Chinese. Use the toolbar above the board to manage a game.

| Action | Control |
| --- | --- |
| Change the view | Drag to rotate. Use the scroll wheel or pinch to zoom. |
| Take back a turn | On your turn, use the undo button to take back your last move and White’s reply. |
| Start over | Use the restart button and confirm. After a game, you can start another round directly from the results screen. |
| Review a game | Expand the move list on the results screen. The browser also keeps the results of your last 30 games. |
| Change the theme or music | Use the moon icon to switch between light and dark themes. The music note toggles the soundtrack. |

<details>
  <summary>See the rotated board and mobile layout</summary>
  <p align="center">
    <img height="360" alt="An angled view of the board" src="docs/screenshots/orbit-view.png">
    <img height="360" alt="Portrait layout on mobile" src="docs/screenshots/mobile.png">
  </p>
</details>

## How White chooses a move

If Black has four stones in a row with one end blocked, White must cover the other end unless it can win immediately. The game handles urgent moves like these locally, even with a model connected.

1. [GomokuCore](src/game/GomokuCore.ts) scores empty intersections within two spaces of existing stones. It labels threats and ranks up to eight moves by default, with a maximum of ten.
2. [Game](src/game/Game.ts) plays decisive moves immediately. For other turns, [JevClient](src/game/JevClient.ts) can send the board, recent moves and ranked options to a model through `/api/jev`.
3. The model chooses from the list. If it takes longer than eight seconds, fails or returns an invalid choice, White plays the top local move. The default setup also uses local play when you leave the key blank.

## Connect a model

Open settings with the gear icon. Choose a provider from the first menu, check the model name and enter your API key. Test the connection before saving your settings.

| [Provider presets](src/game/AiConfig.ts) | Default model |
| --- | --- |
| [TypeSafe Jev](https://console.typesafe.ai) · default | `jev-preview` |
| [SubQ](https://subq.ai) | `subq-snap-1.2` |
| [Codiv OpenJev](https://codiv.ai) | `openjev-latest` |
| [Cloudflare Workers AI Clef](https://dash.cloudflare.com) | `clef-flash` |
| [MeraGPT](https://meragpt.com) | `meragpt-latest` |
| [Nace AI](https://console.nace.ai) | `nace-latest` |

**Custom endpoints** must use HTTPS and a host on the [proxy allowlist](functions/api/upstream-allowlist.ts). Supply a compatible model name and key.

**Key handling** — The browser saves your settings and key in `localStorage`. For model requests and connection tests, it sends the key to the app’s proxy, which forwards it to the selected provider. Use a deployment you trust.

## Run locally

Use Node.js 24 and npm to match [CI](.github/workflows/ci.yml).

```bash
git clone https://github.com/fanweiya/gomoku-jev.git
cd gomoku-jev
npm ci
npm run dev
```

Open [127.0.0.1:5188](http://127.0.0.1:5188/). The [Vite development server](vite.config.ts) includes the model proxy.

## Test and build

```bash
npm run test:unit
npx playwright install chromium webkit
npm test
npm run build
```

`npm test` runs Vitest and Playwright. The build runs the TypeScript check and writes the production site to `dist/`. CI publishes it as the `gomoku-dist` artifact.

## Deploy to Cloudflare Pages

Run these commands from the project root with Wrangler authenticated. Replace `your-project-name` with your Pages project name.

```bash
npm run build
npx wrangler pages deploy dist --project-name your-project-name
```

The [Pages Function](functions/api/jev.ts) serves `/api/jev`. To supply a server key for Clef, set `CF_CLEF_API_KEY` as a Pages secret or in the ignored `.env.local` for local development. Keep the Clef account and model URL identical in [the preset](src/game/AiConfig.ts) and [`SERVER_KEY_ENDPOINTS`](functions/api/upstream-allowlist.ts). The proxy uses this secret only for that exact URL when the client supplies no key.

## License

[MIT](LICENSE) © 2026 fanweiya

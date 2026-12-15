<h1 align="center">Gomoku × Jev AI</h1>

<p align="center">
  <a href="README.md" lang="en">English</a> · <strong>简体中文</strong>
</p>

<p align="center">
  在 3D 棋盘上对弈五子棋。无需密钥即可开局，也可以接入 Jev，让模型执白应战。
</p>

<p align="center">
  <a href="https://github.com/fanweiya/gomoku-jev/releases/latest"><img alt="最新版本" src="https://img.shields.io/github/v/release/fanweiya/gomoku-jev?logo=github&amp;label=release&amp;color=20776B"></a>
  <a href="https://github.com/fanweiya/gomoku-jev/actions/workflows/ci.yml"><img alt="主分支 CI" src="https://github.com/fanweiya/gomoku-jev/actions/workflows/ci.yml/badge.svg?branch=main"></a>
  <a href="https://github.com/fanweiya/gomoku-jev/stargazers"><img alt="GitHub 星标数" src="https://img.shields.io/github/stars/fanweiya/gomoku-jev?style=flat&amp;logo=github&amp;color=AB6900"></a>
  <a href="LICENSE"><img alt="许可证" src="https://img.shields.io/github/license/fanweiya/gomoku-jev?color=6353AE"></a>
  <br>
  <a href="tsconfig.json"><img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&amp;logoColor=white"></a>
  <a href="src/entities/BoardView.ts"><img alt="Three.js" src="https://img.shields.io/badge/Three.js-25292E?logo=threedotjs&amp;logoColor=white"></a>
  <a href="vite.config.ts"><img alt="Vite" src="https://img.shields.io/badge/Vite-6353AE?logo=vite&amp;logoColor=white"></a>
  <a href="functions/api/jev.ts"><img alt="Cloudflare Pages" src="https://img.shields.io/badge/Cloudflare_Pages-BF5100?logo=cloudflarepages&amp;logoColor=white"></a>
</p>

<p align="center">
  <strong><a href="https://gomoku-jev.pages.dev/">在线对弈</a></strong> ·
  <a href="#对弈指南">对弈指南</a> ·
  <a href="#本地运行">本地运行</a> ·
  <a href="#白棋如何选点">白棋如何选点</a>
</p>

<p align="center">
  <a href="https://gomoku-jev.pages.dev/"><img width="30%" alt="在 15 × 15 的棋盘上开始对弈" src="docs/screenshots/overview.png"></a>
  <img width="30%" alt="黑白双方对弈" src="docs/screenshots/gameplay.png">
  <img width="30%" alt="获胜棋子高亮" src="docs/screenshots/win-effects.png">
</p>

## 对弈指南

你执**黑棋**先行。点击空白交叉点放置棋子，白棋会自动应手。横向、纵向或斜向率先连成五子或更多即可获胜。棋盘填满仍未分出胜负则为和棋。

| 操作 | 方法 |
| --- | --- |
| 调整视角 | 拖动旋转棋盘，使用滚轮或双指缩放。 |
| 悔棋 | 轮到你时，选择**悔棋**，撤销你和白棋最近各一步。 |
| 重新开局 | 对局中选择**重新开始**，再选择**确认重开**。终局后可直接选择**再来一局**。 |
| 复盘 | 在结算面板展开**本局棋谱**查看走棋顺序。浏览器还会保存最近 30 局的胜负记录。 |
| 画面与音乐 | 选择**主题**切换明暗模式，选择**高山流水**开关背景音乐。 |

<details>
  <summary>查看旋转视角和手机竖屏界面</summary>
  <p align="center">
    <img height="360" alt="斜视棋盘" src="docs/screenshots/orbit-view.png">
    <img height="360" alt="手机竖屏界面" src="docs/screenshots/mobile.png">
  </p>
</details>

## 白棋如何选点

假设黑棋已经连成四子，一端被堵，另一端空着。只要白棋这一步不能直接获胜，就必须封住那个空位。即使接入了模型，这类紧急局面也由本地算法直接处理。

1. [GomokuCore](src/game/GomokuCore.ts) 给已有棋子周围两格内的空位打分，标注进攻和防守意图。默认选出最多 8 个候选点，上限为 10 个。
2. [Game](src/game/Game.ts) 遇到关键攻防时直接下子。其他回合可由 [JevClient](src/game/JevClient.ts) 通过 `/api/jev` 将盘面、最近几步棋和候选列表发送给模型。
3. 模型从候选列表中选择一步。超过 8 秒未响应、请求失败或返回了列表之外的位置时，白棋会采用本地评分最高的选点。默认配置下，留空密钥即可使用本地算法对弈。

## 接入模型

打开**设置**，选择**服务通道**，核对模型名称并填写 API 密钥。选择**测试连接**，确认服务可用后选择**保存配置**。

| [预设通道](src/game/AiConfig.ts) | 默认模型 |
| --- | --- |
| [TypeSafe Jev](https://console.typesafe.ai)（默认） | `jev-preview` |
| [SubQ](https://subq.ai) | `subq-snap-1.2` |
| [Codiv OpenJev](https://codiv.ai) | `openjev-latest` |
| [Cloudflare Workers AI Clef](https://dash.cloudflare.com) | `clef-flash` |
| [MeraGPT](https://meragpt.com) | `meragpt-latest` |
| [Nace AI](https://console.nace.ai) | `nace-latest` |

**自定义通道**需要填写兼容的模型名称和密钥。接口须使用 HTTPS，且主机名须在[代理允许列表](functions/api/upstream-allowlist.ts)内。

**密钥如何使用**　浏览器将配置和密钥保存在 `localStorage` 中。请求模型或测试连接时，浏览器会将密钥发送给游戏的代理服务，再由代理转发给选定的服务商。请仅在你信任的站点填写密钥。

## 本地运行

使用与 [CI](.github/workflows/ci.yml) 一致的 Node.js 24 和 npm。

```bash
git clone https://github.com/fanweiya/gomoku-jev.git
cd gomoku-jev
npm ci
npm run dev
```

打开 [127.0.0.1:5188](http://127.0.0.1:5188/) 即可对弈。[Vite 开发服务器](vite.config.ts) 已包含模型代理。

## 测试与构建

```bash
npm run test:unit
npx playwright install chromium webkit
npm test
npm run build
```

`npm test` 会依次运行 Vitest 单元测试和 Playwright 浏览器测试。构建命令会执行 TypeScript 类型检查，并将生产文件写入 `dist/`。CI 会将构建产物保存为 `gomoku-dist`。

## 部署到 Cloudflare Pages

登录 Wrangler 后，在项目根目录执行以下命令。将 `your-project-name` 替换为自己的 Pages 项目名称。

```bash
npm run build
npx wrangler pages deploy dist --project-name your-project-name
```

[Pages Function](functions/api/jev.ts) 处理 `/api/jev` 请求。若要为 Clef 配置服务端密钥，可在 Pages 中添加名为 `CF_CLEF_API_KEY` 的 Secret。本地开发可写入 Git 已忽略的 `.env.local`。请确保[通道预设](src/game/AiConfig.ts)与 [`SERVER_KEY_ENDPOINTS`](functions/api/upstream-allowlist.ts) 中的 Clef 账号和完整模型地址一致。仅当客户端没有提供密钥且请求地址完全匹配时，代理才会使用这份密钥。

## 许可证

[MIT](LICENSE) © 2026 fanweiya

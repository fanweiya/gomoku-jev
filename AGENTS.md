# AGENTS.md — gomoku-jev 决策原则

本文件是本仓的取舍总纲。细节正主：玩法、通道与部署在 README.md，
规则实现在 src/game/GomokuCore.ts。与细节文档冲突时以细节文档为准并回来改这里；
原则之间冲突时按编号小的优先。

## 原则（带优先级）

1. **密钥不出浏览器**：玩家填写的配置与密钥只存浏览器本地存储。服务端唯一例外是环境变量 CF_CLEF_API_KEY，且代理只许把它发往 SERVER_KEY_ENDPOINTS 列出的完整 Clef endpoint，不转发到其他上游。
2. **代理只转发白名单**：/api/jev 只转发到预设通道上游地址白名单内的 HTTPS 地址，带来源校验、请求体上限与按 IP 速率限制；authorization 等敏感头不可覆盖。自定义通道也过同一道代理。
3. **对局不断**：未填密钥、请求超时（8 秒）或网络故障时，自动采纳本地启发式首选落子。模型是增强，不是依赖。
4. **启发式定候选、模型做选择**：本地算法按战术量级打分生成 ≤10 个带标注候选（连五、堵活四、造活三等），模型只在候选内选点并返回置信度，不让模型自由落子。
5. **规则层零依赖**：GomokuCore.ts 是纯规则（胜负判定、坐标编解码、候选生成），不依赖渲染与网络，单独可测。
6. **修 bug 带回归测试**：修复提交带对应测试（45c542f 给 #417 补回归测试即此例），BGM、代理安全、降级路径都有专门用例。
7. **TypeScript strict**：tsconfig 开 strict，构建先 tsc 再 vite build，类型不过不打包。

## 构建与验证

- 本地开发：`bun install` → `bun run dev`（http://127.0.0.1:5188）。
- 单元测试：`bun run test:unit`（vitest，覆盖 GomokuCore 规则、JevClient 降级、代理安全、BGM）。
- 全量测试：`npm test` 串联单元测试与 Playwright（tests/visual.spec.ts 等）；只验视觉用 `npm run verify:visual`。
- 构建：`npm run build`（tsc + vite build）；部署到 Cloudflare Pages 用 Windows 下 deploy.ps1，或手动 `npx wrangler pages deploy dist --project-name gomoku-jev`。
- CI（.github/workflows/ci.yml）跑 npm test 与 npm run build 并上传 dist 产物；本地提交前至少跑 test:unit。

## 成功标准（基线/护栏，待实测补数）

- 护栏：15×15 标准规则，连五获胜、满盘和棋；候选点 ≤10 个；模型请求超时 8 秒自动降级。
- 待测：AI 应手对启发式基线的胜率、平均响应时间，尚无统计口径，调通道与参数目前凭手感。

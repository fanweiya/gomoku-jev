// Cloudflare Pages Function 的最小类型声明：本仓未装
// @cloudflare/workers-types，只声明 functions/ 实际用到的
// context.request 与 context.env，让 tsc 能覆盖 functions/。
// 若日后引入 workers-types，删掉本文件改用官方类型。
type PagesFunction<Env = unknown> = (context: {
  request: Request;
  env: Env;
}) => Response | Promise<Response>;

# RunningHub Nano Banana 3（NB3）与局部合成接口实测记录 · 2026-12-18

> **实测结论**：RunningHub 国际区官方标准接口已正式上线 **Nano Banana 3（`nano banana 3/image edit/stable-token`）**，真实端点为 **`POST https://www.runninghub.ai/openapi/v2/google/nano-banana-3/edit`**（按 Token 计费，官方页参考单次约 `$0.034`）。它**原生支持黑白硬蒙版 `maskUrl`**（白=允许修改，黑=保持原图，与 `imageUrls[0]` 同尺寸对齐）、**最多 14 张参考图**、**`resolution: 1K/2K/4K/8K`**、**`thinkingLevel: minimal/medium/high`**、**`background: auto/transparent/opaque`**、**`systemPrompt`**，且同一端点原生涵盖抠图、3–6 层对齐图层拆分与密集深度/法线感知。

## 1. 关键坑位实证（预研收获）
1. **国际区（USD）与国内区（CNY）域名隔离**：本机 `.env` 与 `~/.gemini/config/runninghub.json` 账号均为 USD 国际区凭据，向 `https://www.runninghub.cn/openapi/v2/media/upload/binary` 上传会返回 `HTTP 200 {"code":1,"msg":"API Key不存在"}`，改发 **`https://www.runninghub.ai/openapi/v2/media/upload/binary`** 立即返回 `code: 0` 与香港 CDN `download_url`。已在调用桥实现 `.ai` 优先且遇到 `code=1/412` 自动切换 `.cn` 兜底。
2. **命名前缀差异**：NB3 并非旧规则 `rhart-image-n-nb3/*`，而是独立 Google 命名空间 **`/openapi/v2/google/nano-banana-3/edit`**（配套还有 `text-to-image`、`upscale`、`SVG Layering`）。
3. **参数大小写差异**：NB3 的 `resolution` 枚举为**大写** `1K / 2K / 4K / 8K`（不同于旧 `rhart-image-n-*` 的小写 `1k / 2k / 4k`），`maskUrl` 直接接受**黑白 PNG**（不同于 GPT Image 2.6 的透明 Alpha 蒙版）。

## 2. 已接入实机调用桥的官方模型清单

| 模型 | 端点（`/openapi/v2/...`） | 上限 | 原生蒙版与高阶能力 |
|---|---|---|---|
| **Nano Banana 3（默认）** | `google/nano-banana-3/edit` | 14 图（15MB/张） | 原生黑白 `maskUrl`、`thinkingLevel`（minimal/medium/high）、`background`（含透明）、`systemPrompt`、1K–8K |
| Nano Banana Pro | `rhart-image-n-pro-official/edit` | 10 图 | 视觉引导 |
| Nano Banana 2.1 官方 | `rhart-image-n-nb21-official/image-to-image` | 14 图 | 视觉引导 + `thinkingLevel` |
| GPT Image 2.6 · Sunburst | `rhart-image-g-2.6-official-token/sunburst/edit` | 16 图 | 原生 Alpha `maskUrl` + `markupUrl` |

## 3. 错误码与安全护栏映射
- **共享并发限流**：`415 / 421 / 1003 / 1011 / 429` → 指数退避重试（`2 / 4 / 8 / 16s`），串行队列严格遵循 `concurrency=1`。
- **内容安全拒审（0 扣费逃生）**：官方文档与实测确认 `status: "FAILED"` + `errorCode: "1501"`（`"Content verification failed"`）或 `1505` → 映射为 `safety_rejected`（`billable: false`），前端直接弹出 Cosplay 局部去上下文裁片重试逃生卡。

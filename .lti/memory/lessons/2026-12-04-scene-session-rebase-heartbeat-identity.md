---
slug: scene-session-rebase-heartbeat-identity
status: observed
scope: 3D 场景编辑器：SceneSession 状态同步、SSE 心跳与实时 GI 时域历史保稳
createdAt: 2026-12-04T10:10:42.725Z
source: 40c1cba5-f6e9-4f19-a76b-e34b92b975b3
---
后端 SSE 心跳每 15 秒触发一次 realtime.go drain，creativecanvas/events.go 每次 ReadAfter 都会推送 invalidate。若 SceneSession.rebase() 在同版本且内容未变时替换 base.scene 引用，或 set() 在待发队列未变（next.queue === prev.queue）时重跑 project()，或 AgentActivity 在 jobs/recent 未变时发布新数组，都会触发 Viewport 误判为场景编辑，每 15 秒清空 GI 时域历史造成静止画面周期性闪动重降噪。同版本 sameValue 一致时必须保留 base.scene 引用，next.queue/base.scene/base.title 未变时复用 prev.view，并在全字段未变时跳过 store.setState。

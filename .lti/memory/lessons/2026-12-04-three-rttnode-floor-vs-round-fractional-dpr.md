---
slug: three-rttnode-floor-vs-round-fractional-dpr
status: validated
scope: 3D 场景编辑器：实时 GI 低分辨率 RTTNode 与 SSR / TemporalReproject / RecurrentDenoise 对齐
createdAt: 2026-12-04T10:10:42.429Z
source: 40c1cba5-f6e9-4f19-a76b-e34b92b975b3
validatedIn: 07a9c070-88bd-4c74-a13b-23a4e9ac27fa
evidence: Q2 独立复验：probeLight 改用 Math.round 对齐 RTT（createRoundedRTT）并在 1.25x/1.5x
  分数 DPR 单测与真机 Metal 验收中确认与 specInput 零 1px 错位。
---
Three r186 RTTNode.updateBefore 在 autoResize=true 时按 Math.floor(size * resolutionScale) 计算尺寸，而 SSRTraceNode / TemporalReprojectNode / RecurrentDenoiseNode 按 Math.max(1, Math.round(scale * size)) 计算。在 1.25x / 1.5x 等分数 DPR 下（例如 837px @ 1.5x -> 物理 1255px -> floor 836 vs round 837）会产生 1px 网格错位，导致颜色与深度/速度错像素配对并在线性读取 raw 时污染 1e4 miss sentinel。凡是与降噪器同网格的 RTTNode，须以显式宽高关闭 autoResize（如 realtimeGI.ts 的 createRoundedSpecInput），在 setSize/updateBefore 中统一用 Math.max(1, Math.round(scale * size))。

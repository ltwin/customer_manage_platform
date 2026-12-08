---
slug: ssr-trace-16-tex-cap-and-raw-cover-rnoise
status: validated
scope: 3D 场景编辑器：实时 GI 反射追踪（SSRTraceNode）与天光反射合流（Q2–Q6 参考）
createdAt: 2026-12-04T10:10:42.578Z
source: 40c1cba5-f6e9-4f19-a76b-e34b92b975b3
validatedIn: 07a9c070-88bd-4c74-a13b-23a4e9ac27fa
evidence: Q2 独立复验：将粗糙反射探针回退置于降噪前 mergeReflectWithEnv（12/16 纹理）而非
  SSRTraceNode.js（0 行改动，含更新后 hit.ts 完整编译严格 16/16），既保持 0 编织纹降噪又满足 Metal 纹理上限。
---
fragment_SSRNode.SSR 已顶满 Metal 单阶段 16/16 纹理上限（剩余 0 槽位），后续 Q2–Q6 严禁再往 SSRTraceNode.js 增加纹理输入。此外，若在 composite 中用单帧未降噪 1-SPP 二值 cover = reflect.a < 1000 注入 envSpec * ao，会在阴影半遮挡光泽/金属面放大 Three RNoise.js 的三通道斜晶格编织纹，同时因 miss 像素 rgb=0 触发 TemporalReprojectNode 扣减帧计数与 RecurrentDenoiseNode 邻域零权重双重叠加。正确做法是在降噪前用独立 1x CSS HalfFloatType specInput RTT（仅 3 张纹理）将未命中像素合入 envSpec * ao 并保留 r.a = 1e4，再统一送入时域+空域降噪。

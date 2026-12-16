---
slug: tsl-lazy-tovar-hoisted-into-branch
status: observed
scope: 3D 场景编辑器：TSL 跨 If/Loop 分支复用的共享中间表达式（trace/hit.ts 等）
createdAt: 2026-12-08T07:20:12.338Z
source: 07a9c070-88bd-4c74-a13b-23a4e9ac27fa
---
TSL 惰性表达式会在首次被读取的词法作用域处才生成 WGSL 赋值。若在分支外定义的表达式（如 trace/hit.ts surfaceHit 的 lifted）缺少 .toVar()，且首次使用落在 directAt 的 if (total > 0) 内，TSL 会把赋值延迟生成进该 if 分支里；所有背光面（total === 0）后续读取的都是未初始化 vec3(0) 或上一跳残留值。凡跨分支或循环共享的 TSL 表达式必须在定义处立刻 .toVar()/.toConst()，并用 WGSL 单测锁死位置（见 creative-scene-probes.test.ts lifted 回归守卫）。

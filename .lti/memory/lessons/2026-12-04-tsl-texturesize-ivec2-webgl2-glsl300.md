---
slug: tsl-texturesize-ivec2-webgl2-glsl300
status: validated
scope: 3D 场景编辑器：在 TSL 节点中使用 textureSize / tex.size() 并兼容 WebGL2
createdAt: 2026-12-04T10:10:42.278Z
source: 40c1cba5-f6e9-4f19-a76b-e34b92b975b3
validatedIn: 07a9c070-88bd-4c74-a13b-23a4e9ac27fa
evidence: Q2 独立复验：mergeReflectWithEnv 与 probeLight 全部按各自
  ivec2(tex.size()).toConst() 映射坐标，通过 GLSL ES 3.00 编译守卫与强制 WebGL2 视口/导出真机回归（0
  错误）。
---
Three r186 TSL 的 TextureSizeNode 逻辑类型为 uvec2，但 WebGL2 GLSL ES 3.00 的 textureSize() 返回 ivec2。若直接对 textureSize(...) 或 tex.size() 调 .toConst()，WebGPU WGSL 正常但 WebGL2 会生成非法的 uvec2 = textureSize(...) 导致着色器编译失败。写法上须先强转 ivec2(tex.size()).toConst() 再做像素坐标计算与 clamp，并在单测中同时编译默认 WGSL 与 forceWebGL: true。

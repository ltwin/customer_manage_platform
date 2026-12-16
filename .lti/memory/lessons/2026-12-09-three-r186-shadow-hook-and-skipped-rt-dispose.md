---
slug: three-r186-shadow-hook-and-skipped-rt-dispose
status: observed
scope: frontend/src/creative-scene/render
createdAt: 2026-12-09T10:40:45.864Z
source: 6c7e026d-167b-4eda-8ad9-b4c6f55ce158
---
Three r186 WebGPU 中扩展光照与后处理节点时有两处隐蔽坑：(1) AnalyticLightNode.setupShadow 在调用 builder.context.getShadow(lightNode, builder) 之前，已将 colorNode.mul(shadowNode) 包装为 VarIntent 压入 builder.stack.nodes；若自定义 getShadow 绕过 shadowNode 却不从 builder.stack.nodes 移除未使用的 lightNode.shadowColorNode，LightsNode.analyze 仍会为不透明材质注册多余的 ShadowNode.updateBefore 与阴影深度图渲染。需在自定义上下文仅对替换了阴影的槽位 splice 该栈项，同时避免污染玻璃/半透明与超预算灯。(2) 后处理节点（如 SSSNode）若因条件短路整图跳过 updateBefore，其内部 RenderTarget 从未 GPU 初始化，但下游合成 pass 已上传其 1x1 占位 Texture；仅靠 RenderTarget.dispose() 不会释放该纹理，导致多图连续导出每次泄漏 +1 Texture。必须在管线 dispose 中显式调用 getTextureNode()?.value?.dispose?.()。

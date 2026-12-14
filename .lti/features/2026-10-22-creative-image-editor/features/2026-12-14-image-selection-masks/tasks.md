# I2 实施清单

## 1. 圈出和修正局部范围

- [ ] 1.1 在 `creative-image-selection.test.ts` 先写固定像素参照，再实现 `state/selection.ts` 的三态、全选、反选、矩形、椭圆、自由套索和布尔运算。跨块、负坐标、孔洞和空结果逐点通过。
- [ ] 1.2 以小图整幅参照和 8192² 最坏输入验证羽化、轮廓与异步取消。接入 `workers/protocol.ts`、`pool.ts`、`tileWorker.ts` 和 `SelectionOverlay.tsx`，记录低档内存及延迟，确认动画不重扫整图。
- [ ] 1.3 先测修饰键时序、焦点和撤销顺序。在 `ImageEditor.tsx`、`state/keymap.ts`、`SelectionOptions.tsx`、`image.css` 接通工具轨、顶部选项、蚂蚁线和裁切坐标变化。用 `creative-image.e2e.mjs` 验证 A1–A2 及三档布局，不产生文档写入。

## 2. 从选区生成可恢复的蒙版

- [ ] 2.1 在 `selection_test.go` 与 `creative_image_docs_test.go` 先覆盖非法字段、清单归属、锁、旧客户端及冲突。在 `model.go`、`ops.go`、`type.go`、`exports.go` 和 `creative_documents.go` 实现模型、分面命令、版本保护和指纹。验证旧数据指纹稳定、黑白底跨版本必须成对恢复、非零原点裁切同批写两面及撤销都不会重复检查同一单元。
- [ ] 2.2 更新 `api/openapi.yaml` 和 `api.ts`，执行 `make generate` 并核对 Go、TS 生成物。以 `make generate-check` 和真实 HTTP 成功、409、426 路径检查能力协商。
- [ ] 2.3 先用同哈希不同格式与中断恢复样例验证，再把 `localPixels.ts`、`pixelDraft.ts`、`importTiles.ts` 和 Worker 压缩接成单通道链路。验证默认块省略、旧草稿可读、缺块补传及 I1 导入无回退。
- [ ] 2.4 在 `apply.ts`、`undo.ts` 和 `session.ts` 完成检查依赖、属性补丁、单面更新、原子撤销和冲突副本。双标签测试不同面保存、同面冲突、远端移动以及 OPFS 重启。
- [ ] 2.5 以默认黑白、浓度 0、极限羽化、透传组和负偏移为参照，在 `compositor.ts`、`composite.wgsl`、`coverage.wgsl` 接入蒙版合成、缓存失效和命中。验证预览与导出跨块无缝。
- [ ] 2.6 在 `LayerDock.tsx` 与编辑器接入创建、目标高亮、启停、参数、移除和几何联动。真实浏览器回放选区建蒙版、自由变换、两种裁切、撤销与重开，通过 A3。

## 3. 剪贴与锁定

- [ ] 3.1 先测半透明基底、隐藏层、组边界、多层剪贴及双标签并发变更基底，接入合成、拾取与过时判断。通过图层坞和 `NewLayerDialog.tsx` 两条路径创建剪贴，验证重排、复制、合并、移除及撤销不会生成非法层级。
- [ ] 3.2 接通四锁交互和 `state/fill.ts` 目标检查，用逐像素样例与真实命令验证透明 RGB、半透明 alpha、像素锁下独立蒙版和锁冲突，通过 A4。

## 4. 对目标面填色并交付

- [ ] 4.1 在 `creative-image-fill.test.ts` 先覆盖选区与透明度权重、跨块连通、容差、取消及无变化，再接入 `FillOptions.tsx`、`fill.ts`、Worker 和 `fill.wgsl`。验证图像与蒙版填充、油漆桶及参数化图层首次固定和撤销。
- [ ] 4.2 在 `GradientEditor.tsx` 及填色管线完成颜色和透明度色标、两种渐变、反向与确定性抖动。验证预览、取消、单步提交、重开和重复无损导出，通过 A5。
- [ ] 4.3 用本机隔离存储、PG17、真实浏览器和冻结 60MP/67MP 夹具串行验证 A6–A7。记录帧延迟、高清收敛、保存、设备恢复、低档资源、三档布局、I1 点选和裁切回归。列明 PS 对照与人工体验待验项。

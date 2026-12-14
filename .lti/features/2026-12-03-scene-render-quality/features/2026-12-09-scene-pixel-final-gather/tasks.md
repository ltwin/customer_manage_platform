# Q5 逐像素漫反射 Final Gather

## 1. 固定对照与采样

- [ ] 1.1 在 `frontend/scripts/creative-scene.e2e.mjs` 复用 Q4 夹具，分离追踪就绪、出图和首图计时。保存固定机位、曝光、抖动、几何档位与有效帧数。验证 35,000 ms 边界通过、35,001 ms 失败且保留原始结果。
- [ ] 1.2 在 `creative-scene-final-gather.test.ts` 先写半球采样、独立槽位、低于几何面计零及 3×3 核权重测试，再实现 `render/traced/sampling.ts` 和 `render/traced/finalGather.ts` 的数值原语。单位长度、积分、边界和深度衰减满足 AC-Q5-1。

## 2. 一阶追踪与辐照度

- [ ] 2.1 以 `creative-scene-trace.test.ts` 覆盖真天空、有限距离、单面背面、双面、裁切和仅接收板，扩展 `render/trace/hit.ts` 的 `gatherOne` 和释放接口。二跳固定 `V = nGeom`，保留原探针及反射语义。
- [ ] 2.2 在 `render/traced/finalGather.ts` 实现采集与逐帧引导双边滤波。覆盖天空、越界、法线和深度断层、极端亮度及释放。节点依赖和采样只读当帧数据，数值与节点测试通过。
- [ ] 2.3 扩展 `creative-scene-gi.test.ts` 并接入 `render/realtimeGI.ts`。同一滤波结果供 `seen` 与最终合成，FG 生效时跳过屏幕探针和 SSGI，关闭后完整恢复。透明与透射区域保持原覆盖语义。

## 3. 渲染编排与故障恢复

- [ ] 3.1 先在 `creative-scene-builds.test.ts` 覆盖冷体积替换、曝光变化及多图切换，再接入 `render/sceneRenderer.ts`、`render/engines.ts`。核对管线缓存键、同步样本索引、精确冻结、`worldNs = 22` 与 64/16 有效样本。
- [ ] 3.2 在 `render/gpu.ts` 和 `render/trace/base.ts` 区分采集、滤波、阴影及共享缓冲失败。覆盖缓存命中、延迟校验与混合报文。仅单项失败时底座继续可用。
- [ ] 3.3 对 `render/sceneRenderer.ts` 与 `host/render.ts` 增加整图重试测试并实现故障锁存。单域和同时双域至多两代，跨代新故障至多三代。重复报错、取消、设备丢失、显式预算和截止时间均不返回半成品。
- [ ] 3.4 在 `state/sceneStore.ts`、`SceneEditor.tsx`、`panels/RenderPanel.tsx` 接通单域与双域提示。覆盖正常光照出图清除提示、白模和线稿保留提示及无底层错误泄露。

## 4. 真机验证与交付

- [ ] 4.1 串行运行 `SCENE_E2E_Q5_ORDER` 与 Q4 顺序回归。确认每帧只执行一次、材质与合成不超 16 纹理、采集不超 11 纹理和 6 个存储缓冲、滤波不超 3 纹理，切换环境及连续三轮出图无泄漏。
- [ ] 4.2 运行 `SCENE_E2E_Q5_QUALITY`。以 16 跳固定参考和关闭采集负控，逐项复核 AC-Q5-3。按同射线、曝光和抖动比较逐帧与累积后滤波，保留 16/64 帧误差、接触区、薄墙、镜面和透明细边对照。
- [ ] 4.3 运行 `SCENE_E2E_Q5_COMPAT`。平坦区 64/16 帧噪点分别不超过 5%/8%，重复出图逐像素一致。复核透明背景、WebGL2、真实单域与双域故障、保留可用追踪能力及提示。
- [ ] 4.4 运行 `SCENE_E2E_Q5_PERF`。对照 Q4 与 Q5，断言暖视口 p50 ≤ 25 ms、2K 参考 ≤ 12 s、1K 暖回看 ≤ 3 s 和无降级压力出图 ≤ 35 s。记录 p95、每通道面数及 CPU/GPU 分项，超标保留失败证据。
- [ ] 4.5 汇总原始指标、2K 并排图与下游重绘对照材料，提交 owner 目视验收。按影响面完成前端检查并记录未验证项。合并门禁留到主检出实际合回时执行。

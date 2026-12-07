# Tasks

## 1. 探针底层数值契约、重定位与双面着色

- [ ] 1.1 新建 `frontend/src/creative-scene/render/probes/encoding.ts` 并更新 `frontend/src/creative-scene/render/probes/cascade.ts`：导出共享常数 `PROBE_MAX_DISTANCE_FACTOR = 1.5 * Math.sqrt(3)`、JS/TSL 同源的编码/解码纯函数（`linear`、RTXGI `γ/2`+平方、跨探针 `avg^γ`，含 `0 → 0` 防 NaN 守卫）与归一化深度矩/安全 Chebyshev；在 `frontend/scripts/creative-scene-probes.test.ts` 补齐 FP32 算法层、真实 binary16 舍入往返层、零向量退化与 5 组 `coverage` 光照边界算例单测且全部通过。
- [ ] 1.2 改造 `frontend/src/creative-scene/render/trace/hit.ts`、`frontend/src/creative-scene/render/probes/lookup.ts` 与 `frontend/src/creative-scene/render/probes/kernels.ts`：`surfaceHit`/`Bounce` 透出朝向射线的 `nGeom`，`hit.ts:bounce` 拆分 `DoubleSide` 背面正常着色（`front = 1`，保留 `t = -dist`）与 `FrontSide` 背面；升级 `probeIrradiance(v, at, geomNormal, queryDir, toward)` 及其每 builder `setLayout` 并同步更新全部 6 处现有调用点（`kernels.ts:112`、`realtimeGI.ts:560`、`hit.ts:598-599`、`checks.ts:687,723`），保持严格能量守恒 `(pre, coverage)` 与零向量守卫；`updateKernel`/`rescaleKernel`/`storeTile` 保持 FP32 历史线性并统一图集编码，先以对向半球背面占比预判 `enclosed` 再写归一化深度矩（非封闭薄片不缩距 `0.2×`），落实 64 射线启发式障碍约束重定位、统一缩放防扭向、移动即清旧历史年龄与第 8 帧新位采样后再判关；在 `creative-scene-probes.test.ts` 补齐重定位与双面单测且 `tsc -b` 与探针单测通过。

## 2. 屏幕几何面法线、粗糙反射守恒回退与静态纹理守卫

- [ ] 2.1 更新 `frontend/src/creative-scene/render/giSplit.ts`：在不新增 MRT 的前提下，将材质真实间接高光响应相对默认 `DFGLUT` 的标量缩放（纳入 `ior`、`specularIntensity`、`sheenEnergyComp` 与材质 `matSpecAO`，未拆分玻璃/透明与 `specular_intensity = 0` 材质为 `0`）写入闲置通道 `giEnvSpec.a`；在 `frontend/scripts/creative-scene-gi.test.ts` 补充通道写入与零高光/玻璃清零单测且通过。
- [ ] 2.2 更新 `frontend/src/creative-scene/render/realtimeGI.ts`（严格 0 改动 `render/nodes/SSRTraceNode.js`）：预通道拆为两套模块级静态 MRT（`world !== null` 增 `UnsignedByteType` `normalFlat` `geomNormal`，`world === null`/WebGL2 零新增附件）；`probeLight` 改用 `Math.round` 对齐的 RTT 并传入 `nGeom`；`mergeReflectWithEnv` 将 `DFGLUT` 提至 `If(needGlossy)` 前无条件求值 `.toConst()`、按各纹理自身 `ivec2(tex.size()).toConst()` 映射并对 `envSpec.a > 0 && !hit && roughness >= retraceMaxDefault (0.5)` 接入守恒探针光泽回退（复用 `probes.probe.rgb / π`，乘 `envSpec.a * screenAO`）；修正导出 `retraceBelow.final = 1.01`。
- [ ] 2.3 在 `frontend/scripts/creative-scene-gi.test.ts` 补齐双静态 MRT、`probeLight`/`specInput` 分数 DPR（`1.25×`/`1.5×`）尺寸对齐、`mergeReflectWithEnv`（含分支外 `DFGLUT`）WGSL/GLSL 编译，以及含修改后 `hit.ts` 的完整 `SSRTraceNode`（`≤ 16/16`）、`probeLight`（`≤ 6/16`）、`mergeReflectWithEnv`（`≤ 12/16`）纹理计数守卫，并运行 `make check-frontend` 全绿。

## 3. 固定参考收敛、GPU 数值校验与单变量对照定档

- [ ] 3.1 扩展 `frontend/src/creative-scene/render/trace/checks.ts`、`frontend/src/creative-scene/render/gpu.ts` 与 `frontend/scripts/creative-scene.e2e.mjs`：`probeCheck` 支持 `terminal: 'probes' | 'zero'` 与多跳深度参数、对齐 ORM `s.ao` 续跳口径、输出暗室绝对亮度与彩色反弹 RGB 偏差（保留 S2 3 跳读数）；新增真实 GPU FP16 常量光场/八面体边界/`rescale` 往返/单距方差校验、单变量实验受控钩子，以及四类几何重定位与均匀白高光守恒验证入口。
- [ ] 3.2 在本机 Metal GPU 串行完成 `bounces = 6` vs `12`（同种子）尾差收敛核验锁定固定参考，并跑通真实 GPU FP16 数值往返校验（AC-Q2-1），记录结果至 `discovery/research/q2-experiments.md`。
- [ ] 3.3 按设计 §6 顺序（Step 0 基线 → Step 1 `nGeom` → Step 2 深度矩 → Step 3 重定位+双面 → Step 4 编码[含线性 `γ=1`] → Step 5 背面保底 → Step 6 偏移 → Step 7 小权重地板 → Step 8 编码×背面交互 + 未参与调参验证视角）串行执行单变量对照实验，在 `discovery/research/q2-experiments.md` 汇总暗侧漏光、合法亮侧、RGB 偏差与 2× 帧时数据。
- [ ] 3.4 按三项同时达标门控（暗侧止漏改善 + 合法亮侧/RGB 保真 + Metal 2× 帧时不退化）锁定最终生产静态常量并清理 `probes/encoding.ts`、`probes/lookup.ts`、`gpu.ts` 中的废弃实验死分支，归档 `discovery/research/q2-baseline.md`；在无 AO 达标基础上补跑 Step 9 运动视口短半径 AO 关/开独立对照供 owner 拍板。

## 4. 四类几何、粗糙反射守恒与全设备回归验收

- [ ] 4.1 串行执行四类几何重定位与双面合法着色 GPU 实测（AC-Q2-3）：2 cm 薄墙（墙内脱困 vs 室内留原侧）、零厚 `FrontSide` 隔断、零厚 `DoubleSide` 亮色/自发光薄片、闭合实体盒（`FrontSide`/`DoubleSide`）及窄廊夹角，校验第 8 帧前后与几何编辑重开后的 `offset`/`on` 及两侧辐照度。
- [ ] 4.2 串行执行粗糙反射守恒与去蓝实测（AC-Q2-4）：均匀白环境材质对照（默认介电、`specular_intensity = 0`、非默认 `ior`、金属及独立 ORM/屏幕 AO）、封闭室内粗糙面去蓝、`0.3–0.8` 粗糙度渐变带、窗外光滑镜面、播放切换、玻璃与透明背景及 `SCENE_E2E_PROBE_MIRROR`（含命中来源分解），并复测三项存量草稿 issue（`scene-probe-thin-wall-bias`、`scene-probe-mirror-grazing-dots`、`scene-gi-box-room-mirror`）附实证至 `discovery/research/q2-experiments.md`。
- [ ] 4.3 完成全设备回归与技术门禁（AC-Q2-6）：Metal 2× 全屏粗糙 miss / 冷编译 / 运动帧时 P95、强制 WebGL2、奇数尺寸 `1.25×`/`1.5×` DPR、`AC-S2-1` 转视角、`AC-S2-3` 编辑收敛、隐藏标签页双次导出逐像素一致，以及工作树内 `make check-frontend` 全绿；整理并排截图与验证报告呈报 owner 验收并转 `/lti-verify`。

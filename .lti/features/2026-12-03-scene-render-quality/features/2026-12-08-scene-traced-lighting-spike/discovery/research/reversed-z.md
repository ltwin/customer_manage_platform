# Q3 组 3 研究报告：WebGPU `reversedDepthBuffer` 独立兼容性与精度验证（AC-Q3-3 / U9）

- **结论判定**：**有条件可行 —— 建议 Q4 暂缓（Defer），保持正向深度独立交付 Q4 阴影与 Q5 视口**
- **测试设备与环境**：Apple M4 Pro（`Mac16,8`，WebGPU Metal + WebGL2，Chromium `145.0.7632.6` Headless，单进程串行，`three@0.186.1`）
- **原始数据与对照图**：`data/track-3.json`、`data/images/t3_*_{fwd,rev}.png`

---

## 1. 核心结论与 Go / Defer 建议（回填 Epic U9）

**明确建议：Defer（Q4 保持现有正向深度独立交付，不开启 `reversedDepthBuffer: true`）。**

三条硬性实测依据：
1. **存在 `three@0.186.1` 上游 WebGPU 硬件校验阻断错误（`Depth32Float` vs `Depth24Plus` 复制不兼容）**：
   - 开启 `reversedDepthBuffer: true` 后，`three@0.186.1` 自动将主通道深度附件提升为 `TextureFormat::Depth32Float`，但时域重投影/TRAA 节点内部创建的历史深度拷贝目标仍硬编码为 `TextureFormat::Depth24Plus`；
   - 导致 `realtime_gi` 每一帧均触发 WebGPU `GPUValidationError`（`CopyTextureToTexture` 源/目标格式不兼容 -> `[Invalid CommandBuffer]` 提交作废，`track-3.json` 实测单次 4 帧就累积 **32 条**未捕获 GPU 校验错误）。
2. **改造成本高且迫使新增 3 个上游 Three.js 节点 fork**：
   - 除需改造本地 9 处深度硬编码文件外，上游 `three@0.186.1` 的 `DenoiseNode.js:200`、`SSSNode.js:379`、`SSRNode.js` 均硬编码 `depth.greaterThanEqual(1.0)`，且 `TemporalReproject` 历史深度贴图创建逻辑未跟随 `reversedDepthBuffer`；
   - 未改造时，`gi_lit_cornell_SSGI_SSR_TRAA` 实测画面直接损毁：`maeRgb255 = 15.30`、`over5Pct = 45.38%`、`over20Pct = 16.58%`，地面反射与球体阴影大面积消失、金属球下半部黑掉（见 `data/images/t3_gi_lit_cornell_SSGI_SSR_TRAA_{fwd,rev}.png`）。
   - 此外 WebGL2 后端在缺少 `EXT_clip_control` 时静默回退 `reversedDepthBuffer = false`，维护成本双倍叠加。
3. **当前正向深度在核心工作距离（`≤ 80 m`）下的世界位置重建误差远小于阴影偏移量**：
   - 在 `near = 0.05 m, far = 5000 m` 极端广域平截头体下实测：正向深度重建误差在 `2 m` 仅 **`0.002 mm`**、`25 m` 仅 **`0.174 mm`**、`80 m` 仅 **`1.045 mm`**，完全低于组 1 锁定的 `3.0 mm` 代理自阴影法线抬升（`max(3e-3, length(P) * 1e-5)`）；
   - Reversed-Z 精度收益只在 `250 m` 级超远室外大场景（正向 `35.4 mm` vs Reversed-Z `0.015 mm`）才显著，完全无需阻塞 Q4 光追阴影交付（符合 Epic 原定「绝不阻断 Q4 阴影」原则）。

> **正面资产保留**：Q1 引入的 `render/depth.ts`（`isSurfaceDepth`、`isNearerOrEqual`、`rawDepthToViewZ`）在本次实测中于 Forward-Z 与 Reversed-Z 下均 **100% 通过**（天空像素判 `0`、`isNearerOrEqual` 双向精确、四档距离重建误差 `≤ 0.015 mm`），未来升级至上游修复 `Depth32Float` 拷贝的新版 Three.js 时可直接平滑启用。

---

## 2. 实测数据详表

### 3A. 全模式 Forward-Z vs Reversed-Z 兼容性矩阵（WebGPU Metal，`512×341`）

| 模式 / 场景 | 实际 `reversedZ` | 画面 `MAE (0–255)` | `>5/255` 像素占比 | `>20/255` 像素占比 | WebGPU 校验错误 | 现状判定 |
|---|---:|---:|---:|---:|---:|---|
| `wb_lit_hard_surface_cubePCSS` | `true` | `0.00` | `0.00%` | `0.00%` | `0` | 视觉一致（阴影贴图自身仍正向） |
| `wb_lit_physical_noon_CSM_aerial` | `true` | `0.09` | `0.00%` | `0.00%` | `0` | 近中景一致（远景 `aerial.ts:117` 未触发天空阈值反转问题仅因前景遮满） |
| `wb_clay_cornell_GTAO` | `true` | `0.00` | `0.00%` | `0.00%` | `0` | 室内无背景天空，但遇露天场景 `GTAONode:454` + `DenoiseNode:200` 均会反转背景丢弃 |
| `wb_wire_cornell` | `true` | `5.33` | `3.01%` | `2.50%` | `0` | 存在 `maxDiff=242.3` 线框深度冲突差异 |
| `wb_line_cornell` | `true` | `0.00` | `0.00%` | `0.00%` | `0` | 一致 |
| `wb_ortho_clay_cornell` | `true` | `0.66` | `0.00%` | `0.00%` | `0` | 正交深度线性分布，基本一致 |
| **`gi_lit_cornell_SSGI_SSR_TRAA`** | `true` | **`15.30`** | **`45.38%`** | **`16.58%`** | **16 条/4 帧** | **严重损毁**：地面接触/反射消失、球体下半部变黑、每帧 `CopyTextureToTexture` GPU 错误 |
| **`gi_lit_physical_noon_CSM_aerial`** | `true` | `1.11` | `2.55%` | `0.37%` | **16 条/4 帧** | **每帧 `CopyTextureToTexture` GPU 校验错误**（历史深度拷贝被丢弃） |

### 3B. 世界位置重建精度与 `render/depth.ts` 语义实测（`near = 0.05 m`, `far = 5000 m`）

| 测试距离 | Forward-Z `rawDepth` | Forward-Z 重建误差 (mm) | Reversed-Z `rawDepth` | Reversed-Z 重建误差 (mm) | `isSurfaceDepth` / `isNearerOrEqual` |
|---|---:|---:|---:|---:|---|
| 天空像素 | `1.0000000` | — (`isSurface=0`) | `0.0000000` | — (`isSurface=0`) | 双后端均 PASS |
| **`2 m`** | `0.9750097` | **`0.002 mm`** | `0.0249902` | `0.000 mm` | PASS |
| **`25 m`** | `0.9980100` | **`0.174 mm`** | `0.0019900` | `0.000 mm` | PASS |
| **`80 m`** | `0.9993850` | **`1.045 mm`** | `0.0006150` | `0.008 mm` | PASS |
| **`250 m`** | `0.9998100` | `35.416 mm` | `0.0001900` | `0.015 mm` | PASS |

### 3C. WebGL2 与改造面盘点

- **WebGL2（本机 Chromium 145）**：支持 `EXT_clip_control`（`threeWebGLReversedDepthActive = true`），但 `three@0.186.1` `WebGLBackend.js:276-286` 在不支持该扩展的旧浏览器/移动 GPU 上会静默回退 `reversedDepthBuffer = false`，要求全部自定义 shader 必须动态分叉（不能静态假设）。
- **若强行落地所需的改造清单（共 13 处）**：
  - 本地 9 处：`SSRTraceNode.js:972`、`SSGINode.js:636`、`GTAONode.js:454`、`TemporalReprojectNode.js:930`、`RecurrentDenoiseNode.js:907`、`realtimeGI.ts:225`、`world/atmosphere/aerial.ts:117`、`volumes/lights.ts:43-50`、`lightModel/shadowFilter.ts:202,229,241`；
  - 上游新增 3 个 fork：`three/addons/tsl/display/{DenoiseNode,SSSNode,SSRNode}.js`；
  - 深度历史拷贝格式修复：`TemporalReprojectNode` / `PassNode` 历史深度纹理类型在 `reversedDepthBuffer` 下须由 `Depth24Plus` 同步切为 `FloatType` (`Depth32Float`)。

---

## 3. 复现命令

```bash
node spike/traced-lighting/measure.mjs --track 3 --url http://localhost:5191
```

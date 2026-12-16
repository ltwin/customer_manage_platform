# Design：物理天空曝光测光完善与单帧动态范围控制

> 2026-12-16 修订稿，遵循[3D 引擎全局规范 ADR-009](../../../.codestable/requirements/adrs/009-scene-quality-and-device-capacity.md)。已批准版本与交付记录保留原状。

## 设计上下文与关键决策

需求与验收见 `proposal.md`，数据契约变更见 `contracts.md`，规格增量见 `specs.md`。本设计基于对当前渲染管线（`world/exposure.ts`、`objects/Lighting.tsx`、`render/sceneRenderer.ts`、`backend/internal/creativescene/`）和历史曝光穿刺证据（`.lti/features/2026-10-22-scene-world-environment/features/2026-10-22-scene-physical-sky/discovery/research/exposure.md` 第 3 节）的逐项核对，不复述已有物理大气、预曝光与 AgX 选型背景。

| # | 决定 | 理由 / 备选 |
|---|---|---|
| D1 | 环境测光默认计入场景内可见人工灯在原点水平面的解析照度 $E_{\text{lights}}$，并在摄像机与默认摄像机提供 `exposure_meter_lights: boolean`（缺省 `true`）开关可关闭 | Owner 于 2026-12-04 拍板。`exposure.md` 第 3 节已实测：只测天光时，入夜放一盏 40 cd 台灯会让整幅 52%–91% 过曝；把场景灯光纳入解析入射测光可把曝光拉回 EV 1.2–1.8 正常区间，同时完全不读 GPU、转视角不跳动、导出 100% 确定；保留 `exposure_meter_lights = false` 给需要纯天光/纯星空测光的场景 |
| D2 | 摄像机与默认摄像机在环境测光下新增 `exposure_min_ev100`（−12…15，缺省 −12），先将 $EV_{\text{raw}}$ 与下限取较大者，再叠加夜间压暗 $D$ 与低太阳压暗 $L$ | 对齐 UE5 的 `Min EV100` 钳制思路：原点解析测光在光源远离原点（如远处路灯）或城市夜景中仍可能被黑夜拉得过低；先钳制 $EV_m$ 再做夜间压暗，使下限语义直观（设为 1 时夜间仍保留温和压暗、落在典型城市夜景 EV ≈ 3），且默认值 −12 与现行下限完全一致 |
| D3 | `s_env`（天空 LUT、空气透视与 PMREM 存储缩放）与 `nightLook`（日拍夜冷色调色）继续**只依赖 $E_{\text{sky}}$**，不计入 $E_{\text{lights}}$ | 保证两项关键不变量：① 新增、移动、调节人工灯绝不触发天空视图 LUT 与 PMREM 重算（避免拖动灯光时 200 ms PMREM 重建与材质重编）；② 夜晚打开一盏暖色台灯时，夜空与冷调环境感不会因为台灯亮起而突然跳变回白天色温 |
| D4 | 单帧动态范围控制（`tone_mapping_look` 与 `local_exposure`）归属场景级 `scene.render`，落在属性区「渲染设置」页签的「色彩管理」分组，默认关闭（`none` / `{1, 1}`） | Owner 于 2026-12-04 拍板，对齐 Blender Color Management。全场景统一影调、不膨胀每台摄像机参数；默认关闭保证既有场景零旧图过时、零额外显存和零着色器变化。暂不纳入 HDR 显示输出（D3），上游保持纯物理线性 HDR 便于未来无痛替换显示变换 |
| D5 | 局部曝光（Local Exposure）采用**纯 TSL 片元多级边缘保持滤波**（`1/2 → 1/4 → 1/8` 覆盖率加权对数亮度金字塔 + 边缘保持双边滤波 + 上采样），而非 UE5 的 3D Bilateral Grid Compute Scatter | 遵守 `patterns: 场景着色写法`（默认双后端支持、禁止 WebGL2 compute 写存储纹理），同一份 TSL 在 WebGPU 与 WebGL2 兼容模式输出一致；应用 pass 仅绑 2 张纹理（原图 + `baseLogLuma` RTT），绝不触碰 Metal 16 纹理绑定红线（lesson `webgpu-16-textures-metal-only`）；默认 `{1, 1}` 时直接从 `SceneRenderer` 管线键旁路，零 RTT 分配 |
| D6 | AgX 观感按 Blender / Sobotka 参考拆分生效空间：`low_contrast` 在线性 HDR 空间（AgX 之前）绕中灰 `0.18` 压对比度；`punchy` 在显示编码 sRGB 空间（AgX 之后、RCAS/SMAA 之前）施加 CDL Power + 饱和度；`none` 精确旁路 | `low_contrast` 放在 AgX 之前能真正将约 +4 档的额外高光/暗部动态范围送进 AgX 的 16.5 档窗口（对齐 Blender `config.ocio` `process_space: AgX Log`）；`punchy` 放在 AgX 之后（对齐 Troy Sobotka `AgX Base` CDL `power = 1.35, sat = 1.4`）可在不裁切高光的前提下增强暗部扎实度与色彩层次。由 uniform 驱动（`lit` 路径内切换观感零着色器重编译） |
| D7 | 持久化快照沿用 `scene-transparent-background` 的缺省省略策略（`persistedRender` 与 `persistedCamera` 省略全部取缺省值的新键），全部读取出口补齐返回完整字段 | 未修改新字段的新建或编辑快照不含新键，回滚到旧后端可读；已写入非缺省新字段的修订适用既定前向修复策略。同时在 `view.go` 的 `storedRender.complete()` 与 `cameraComplete()` 中同步覆盖新键，防止快速路径跳过补齐 |
| D8 | 渲染指纹精确限定过时范围：仅当 `pass == "lit"`、物理天空、环境测光、`exposure_meter_lights == true` 且场景含可见人工灯（`intensity > 0`）时，写入 `fingerprintRender.AmbientMetering = "lights-v1"` | 让受夜景灯光爆曝影响的存量 `lit` 导出准确过时一次；非物理天空、无灯场景、手动摄像机以及所有 `clay`/`line` 存量导出哈希逐字节不变。`tone_mapping_look` 与 `local_exposure` 在默认值时同样省略不进指纹 |

**初始参数与待验证假设边界**：局部曝光的边缘保持值域标准差（初始 $\sigma_r = 1.5\text{ EV}$）、金字塔层数（3 级下采样至 `1/8`）及 `low_contrast` / `punchy` 的系数均为基于 Blender/UE5 理论的初始标定值，实施时须在参考场景上双后端实测并交 owner 并排看图确认最终数值（见「未决事项」）。

---

## 领域模型与业务规则

本变更扩展 `data: 摄像机曝光` 并新增 `data: 动态范围与观感`（正式字段表、约束、存储省略与演化规则见 `contracts.md`，此处只列不变量、内部状态映射与校验矩阵）。

### 核心不变量

- **M1 物理光比不变**：不修改太阳、天空、月亮、星空与人工灯的物理单位（lux / cd / cd/m²）和能量比例；手动曝光（ISO/快门/光圈或 `exposure_ev100`）成像与改前完全一致。
- **M2 环境存储与人工灯解耦**：`s_env`（天空视图 LUT、空气透视 froxel、PMREM 的环境相对单位）和 `nightLook` 强度只由天光水平照度 $E_{\text{sky}}$ 决定；只有环境测光总照度 $E_{\text{meter}}$ 在 `exposure_meter_lights = true` 时叠加 $E_{\text{lights}}$。
- **M3 默认零回归**：`exposure_min_ev100 = -12`、`tone_mapping_look = "none"`、`local_exposure = {1, 1}` 时，关闭局部曝光的管线不建额外 RTT、AgX 观感精确零修改；无人工灯或 `exposure_meter_lights = false` 的场景出图与改前逐像素一致。
- **M4 双后端一致、确定性与透明安全**：人工灯解析测光在 CPU 纯函数完成，局部曝光与 AgX 观感全部用纯 TSL 片元 pass，无时域历史、无随机抖动；`transparent_background = true` 下空天空像素（$\alpha = 0$）既不参与局部对数亮度统计，也始终输出精确 $(0, 0, 0, 0)$，对数亮度严格做下界钳制无 `-Inf`/`NaN`。
- **M5 单次原子切换**：编辑器从「环境测光」切到「手动」时，模式字段与换算后的 `exposure_ev100` 或 `iso` / `shutter_s` 在同一次命令里提交，一次 `Cmd+Z` 完整回退。
- **M6 范围隔离**：`tone_mapping_look` 与 `local_exposure` 仅作用于 `lit`（最终渲染视口、`lit` 导出、`render_view` 的 `lit`）；`clay`、`line`、`wireframe`、`preview` 完全忽略。

### 内部类型与存储/读取映射

- **后端 `creativescene/model.go`**：
  - `Render`（内存与全部读取出口，不含 `omitempty`）：新增 `ExposureMinEV100 float64`（缺省 `-12`）、`ExposureMeterLights bool`（缺省 `true`）、`ToneMappingLook string`（缺省 `"none"`）、`LocalExposure LocalExposure`（`{HighlightContrast: 1, ShadowContrast: 1}`）。
  - `Render.UnmarshalJSON` 预填缺省值（`ExposureEV100: 15, ExposureMinEV100: -12, ExposureMeterLights: true, LocalExposure: {1, 1}`）；`completeRenderSettings` 补齐 `ToneMappingLook == "" → "none"`。
  - `persistedRender`（仅在 `encodeScene` 使用）：新增 4 个指针/省略字段，取缺省值时置 `nil` / `""` 省略落库。
  - `Camera`（结构体全指针）：新增 `ExposureMinEV100 *float64`、`ExposureMeterLights *bool`。`completeCamera` 补齐 `-12` 与 `true`；`encodeScene` 通过浅拷贝把取缺省值的这两项置 `nil` 再序列化；`mergeCamera` 保留既有值后覆盖补丁；`cameraComplete` 与 `storedRender.complete` 同步把新键纳入完整判定（有省略键即走补齐分支，确保读出口始终完整）。
  - `RenderResult`（`jobs.go`）：新增可选 `EffectiveEV100 *float64`（`json:"effective_ev100,omitempty"`，校验有限数且在 −25…30，旧渲染端省略时按 `nil` 兼容）；`ShotExposure`（`shot_exposure.go`）新增 `MinEV100 *float64`、`MeterLights *bool`（环境测光时返回）及 `EffectiveEV100 *float64`（任务上报时透传给助手）。
- **后端校验矩阵**（`set_render` / `add_objects` / `update_objects`）：

| 输入情形 | 服务端行为 | 错误码 |
|---|---|---|
| `exposure_min_ev100` 非有限数、超出 `−12…15` 或显式 `null` | 拒绝，场景不变 | 400 `validation_failed` |
| `exposure_meter_lights` 非布尔值或显式 `null` | 拒绝，场景不变 | 400 `validation_failed` |
| `tone_mapping_look` 非 `"none" \| "low_contrast" \| "punchy"` 或显式 `null` | 拒绝，场景不变 | 400 `validation_failed` |
| `local_exposure` 为 `{}`、`null`、非对象，或子字段非有限数/超出 `0…1`/显式 `null` | 拒绝，场景不变 | 400 `validation_failed` |
| `set_render` 仅传 `local_exposure: {highlight_contrast: 0.5}` | 保留原 `shadow_contrast`，更新 `highlight_contrast` 并推进 `render` 单元修订 | 200 |

- **前端 UI 状态（`state/sceneStore.ts`）**：
  - `EditorUI` 新增只读派生状态 `metering: MeteringReadout | null`（`{ skyLux, lightsLux, lowSun }`，非物理天空时为 `null`），由视口在物理天空/灯光变化后更新（按有效值变化防抖，不引起无意义重渲染），供 `RenderPanel` 与 `Properties.CameraExposure` 实时计算等效 EV100 并支持平滑切手动。

---

## 模块职责与协作

| 模块 | 职责与边界 | 关键接口 / 符号 | 状态归属 | 依赖方向 | 代码位置 |
|---|---|---|---|---|---|
| 曝光与人工灯解析测光 | 纯函数：按场景对象树算原点人工灯水平照度 $E_{\text{lights}}$；算入射测光、下限钳制、夜间/低太阳压暗与 `MeteringBreakdown` | `originLightsLux`, `ambientMetering`, `ambientEV100`, `viewerEV100`, `ViewerExposure` | 无状态纯计算 | 仅依赖 `three` 与 `api.ts` 类型 | `frontend/src/creative-scene/world/exposure.ts` |
| 物理光照与帧曝光编排 | `PhysicalLighting` 继续写天光 `lux` / `lowSun`；`frameExposure` 合并 `E_sky` + `E_lights` 与观感参数输出 `Frame` 所需字段 | `PhysicalLighting`, `frameExposure`, `defaultExposure`, `cameraExposure` | `scene.userData.physical`（只存环境派生物） | 消费 `world/exposure.ts` | `frontend/src/creative-scene/objects/Lighting.tsx`, `render/litLook.ts`, `Viewport.tsx`, `host/render.ts`, `host/framing.ts` |
| 单帧动态范围与 AgX 观感 | 纯 TSL 片元节点：局部曝光对数亮度金字塔与边缘保持滤波、AgX 观感前后处理（双后端、透明与 fp16 安全） | `createLocalExposure`, `agxLookPreNode`, `agxLookPostNode`, `ToneMappingLook`, `LocalExposure` | 渲染管线 GPU 派生 RTT（随 `Built.dispose` 释放） | 仅依赖 `three/tsl` 与 `three/webgpu`，不依赖编辑器外壳 | `frontend/src/creative-scene/render/toneControl.ts`（新增）, `render/sceneRenderer.ts` |
| 编辑器曝光与色彩管理 UI | 展示实时等效 EV100 读数、测光下限、计入灯光开关、「色彩管理」分组，以及环境测光切手动原子换算 | `RenderPanel`, `CameraExposure`, `SceneEditor` 新建摄像机与切换回调 | 读 `scene` 与 `ui.metering`，写通过 outbox 命令 | 消费 `world/exposure.ts` 与 `api.ts` | `frontend/src/creative-scene/panels/RenderPanel.tsx`, `panels/Properties.tsx`, `SceneEditor.tsx`, `state/sceneStore.ts` |
| 后端场景模型、指纹与助手 | 新字段编解码/省略落库/校验、精确过时指纹、`render_view` 上报 `effective_ev100` 合并、助手工具说明 | `Render`, `persistedRender`, `Camera`, `Fingerprint`, `RenderExposure`, `scene_tools.go` | PostgreSQL 场景快照主数据 | `creativeagent → creativescene`（不反向） | `backend/internal/creativescene/`, `backend/internal/creativeagent/` |

### 主数据流

```mermaid
flowchart LR
  doc[场景快照<br/>environment + lights + render + camera] --> sky[PhysicalLighting<br/>E_sky, lowSun, s_env]
  doc --> lmeter[world/exposure.originLightsLux<br/>E_lights（原点水平照度）]
  sky -->|E_sky| senv[天空 LUT / PMREM / nightLook]
  sky -->|E_sky, lowSun| meter[ambientMetering<br/>E_meter = E_sky + meterLights?E_lights:0<br/>EV_m = max(EV_raw, minEV100)]
  lmeter -->|E_lights| meter
  meter -->|EV_eff → k| pre[Pre-exposure × k<br/>所有光源、天空、自发光]
  meter -->|EV_eff, EV_m, D| ui[视口面板实时读数 /<br/>render_view 曝光摘要]
  pre --> pipe[Workbench / RealtimeGI 渲染]
  pipe --> nl[nightLookNode（按 E_sky）]
  nl --> le[局部曝光 Local Exposure<br/>仅 highlight/shadow < 1 时编译]
  le --> prelook[AgX Look 前置<br/>low_contrast 线性对数压缩]
  prelook --> agx[RenderOutputNode<br/>AgXToneMapping + sRGB]
  agx --> postlook[AgX Look 后置<br/>punchy CDL + 饱和度]
  postlook --> aa[RCAS / SMAA / Overlay → 输出]
```

---

## 关键机制

### 1. 场景可见人工灯的原点解析测光（`originLightsLux`）

在文档坐标（Y 朝上，与 `PhysicalLighting` 的水平地面法线一致）中，测光点取场景原点 $O = (0, 0, 0)$、受光面法线 $N = (0, 1, 0)$，遍历 `scene.objects` 中所有 `kind === 'light'` 且沿父级链全部 `visible === true` 的物件，用层级世界矩阵求出文档空间位置 $P$、照射方向 $D$（物件局部 `-Z` 经旋转归一化）与缩放：

- **平行光（`directional`）**：物理单位为照度 lux（`intensity`）。若光源来自上半球（$\cos\theta = \max(0, -D \cdot N) > 0$），贡献 $E_i = I \cdot \cos\theta$。
- **点光（`point`）**：物理单位为发光强度 cd（`intensity`）。令 $v = P - O$，$d = \max(\|v\|, 0.25)$（0.25 m 最小距离防灯泡贴原点奇异），$\cos\theta = \max(0, (v / \|v\|) \cdot N)$；若 `distance > 0` 且 $\|v\| \ge \text{distance}$ 贡献为 0，否则按 three.js 距离衰减因子 $f_{\text{dist}} = \text{distance} > 0 ? \text{clamp}(1 - (\|v\|/\text{distance})^4, 0, 1)^2 : 1$，衰减幂取 `decay`（默认 2），贡献：
  $$E_i = \frac{I}{d^{\text{decay}}} \cdot f_{\text{dist}} \cdot \cos\theta$$
- **聚光（`spot`）**：同点光，再乘以光锥夹角余弦 $\cos\alpha = (-v / \|v\|) \cdot D$ 经 `angle` 与 `penumbra` 的平滑衰减（与 three.js `getSpotAttenuation` 同式：`smoothstep(cos(angle), cos(angle * (1 - penumbra)), cosAlpha)`）。
- **面光（`area`）**：物理单位为表面亮度 cd/m²（`intensity`），发光面积 $A = \text{emittingArea}(l, \text{worldAreaScale})$（复用 `state/apply.ts` 现有函数，矩形 $w \cdot h$、椭圆 $\frac{\pi}{4} w \cdot h$），等效法向发光强度 $I_{\text{eq}} = I \cdot A$；面光沿局部 `-Z` 半球发光，乘发射面余弦 $\cos\phi = \max(0, (-v / \|v\|) \cdot D)$ 与受光面余弦 $\cos\theta$ 及距离平方反比（$d = \max(\|v\|, 0.25)$）：
  $$E_i = \frac{I_{\text{eq}} \cdot \cos\phi \cdot \cos\theta}{d^2}$$
- **汇总与不变量**：$E_{\text{lights}} = \sum E_i$。纯 CPU 计算（毫秒的千分之一量级），不计几何遮挡，不读 GPU，与 `exposure.md` 第 3 节穿刺算法一致且扩展覆盖了面光与父级可见性。
- **验证点**：40 cd 台灯在原点正上方 1.5 m 时 $E_{\text{lights}} \approx 17.8\text{ lux}$；正午 104,000 lux 下仅差 0.0002 档，无月夜（0.001 lux）下把测光从 −11 拉到 +2.83（叠加夜间压暗后 EV ≈ +4.47），彻底消除过曝。

### 2. 环境测光公式、下限与实时读数（`ambientMetering`）

扩展 `ViewerExposure`：
```ts
export type ViewerExposure =
  | { mode: 'ambient'; compensation: number; minEV100: number; meterLights: boolean }
  | { mode: 'manual'; ev100: number }

export type MeteringBreakdown = {
  /** 入射总照度 E_meter (lux) */
  meterLux: number
  /** 夹在 -12..20 的原始入射测光值 EV_raw */
  rawEV: number
  /** 应用下限后的有效测光值 EV_m = max(EV_raw, minEV100) */
  meteredEV: number
  /** 夜间/低太阳压暗档数 max(D(EV_m), lowSun) */
  darkening: number
  /** 最终生效等效 EV100 = EV_m + darkening - compensation */
  effectiveEV: number
  /** 是否触发了 minEV100 下限钳制 */
  clampedByMin: boolean
}
```

- **公式**：
  1. `meterLux = skyLux + (meterLights ? lightsLux : 0)`
  2. `rawEV = environmentEV(meterLux)`（夹在 `[-12, 20]`）
  3. `meteredEV = Math.max(rawEV, minEV100)`
  4. `darkening = Math.max(nightDarkening(meteredEV), lowSun)`
  5. `effectiveEV = meteredEV + darkening - compensation`
- **平滑切手动**：
  - 默认摄像机切手动：`onRender({ exposure_mode: 'manual', exposure_ev100: clamp(round100(effectiveEV), -10, 20) }, '默认摄像机改为手动曝光')`（同一次提交，支持一步 `Cmd+Z`）。
  - 场景摄像机切手动：`const { iso, shutter_s } = newCameraExposure(effectiveEV, camera.f_stop)`，提交 `onCamera({ exposure_mode: 'manual', iso, shutter_s }, '「…」改为手动曝光')`；若 `effectiveEV` 超出当前光圈可达范围，`newCameraExposure` 按既有边界快门与边界 ISO 钳制，面板自动基于写入后的 `iso`/`shutter_s`/`f_stop` 显示真实手动 EV100，并提示已达边界。
- **新建摄像机沿用默认摄像机**：`SceneEditor.tsx` 添加摄像机时，默认摄像机为 `ambient` 则同时复制 `exposure_compensation`、`exposure_min_ev100` 与 `exposure_meter_lights`。
- **视口读数同步**：`Viewport.tsx` 在每帧算出 `skyLux` / `lightsLux` / `lowSun` 后，仅当量化变化（对数差 ≥ 0.005 EV 或模式切入/切出物理天空）时写入 `ui.setState({ metering })`，保证 60 fps 拖动时不触发额外 React 树重渲染。

### 3. 局部曝光（Local Exposure）双后端 TSL 算法（`render/toneControl.ts`）

仅在 `look.lit && look.localExposure`（`highlight_contrast < 1 || shadow_contrast < 1`）时加入 `SceneRenderer` 节点图，放在 `nightLookNode` 之后、`renderOutput(..., AgXToneMapping)` 之前：

1. **输入隔离与反预乘**：
   - 将当前 `picture` 通过 `textureOf(picture)` 落为单张全分辨率 `RGBA16F` RTT（与 `safeSharpen` 同一模式），由 `disposables` 统一释放。
   - 对任意像素 $P = (P_{\text{rgb}}, \alpha)$：非透明模式视为 $\alpha = 1$；透明模式先算安全反预乘 $C = \alpha > 10^{-6} ? P_{\text{rgb}} / \alpha : (0,0,0)$。
   - 计算 Rec.709 亮度 $Y = \max(0.2126 C_r + 0.7152 C_g + 0.0722 C_b,\; 2^{-14})$ 与对数亮度 $L = \log_2(Y)$。严格下界 $2^{-14}$ 保证纯黑与透明像素永不产生 $-\infty$ 或 `NaN`。
2. **覆盖率加权对数亮度金字塔与边缘保持双边滤波**（全部为纯 TSL 片元 pass，双后端共用，无分叉内隐式导数采样）：
   - **Pass 1（`1/2` 分辨率提取）**：输出 `RGBA16F`（`r = L · α`, `g = α`, `b = 0`, `a = 1`）。
   - **Pass 2–3（两级下采样至 `1/4`、`1/8`）**：每级做 2×2 覆盖率加权平均（直接叠加 `(L·α, α)`，空天空 `α = 0` 权重为 0，绝不把背景黑拉进物体轮廓）。
   - **Pass 4–5（`1/8` 分辨率可分离 5-tap 边缘保持双边滤波，水平 + 垂直，或 2 步 à-trous 步长 1、2）**：对每个采样点还原 $L_j = s_j.r / \max(s_j.g, 10^{-6})$，权重 $w_j = w_{\text{spatial}}(j) \cdot \exp\big(-(L_j - L_c)^2 / (2\sigma_r^2)\big) \cdot s_j.g$（初始 $\sigma_r = 1.5\text{ EV}$），保证窗框/逆光边缘不产生明显光晕。
   - **Pass 6（全分辨率应用，仅采样 2 张纹理：`picture` 与滤波后 `base` RTT）**：
     - 还原基底对数亮度 $B = \text{base}.r / \max(\text{base}.g, 10^{-6})$（若 $\text{base}.g \le 10^{-6}$ 则令 $B = L$）。
     - 锚定中灰 $L_{\text{mid}} = \log_2(0.18) \approx -2.4739$，$B_{\text{rel}} = B - L_{\text{mid}}$。
     - 平滑过渡对比度系数（避免中灰处斜率折角）：
       $$t = \text{smoothstep}(-0.25,\; 0.25,\; B_{\text{rel}}), \qquad s = \text{mix}(\text{shadow\_contrast},\; \text{highlight\_contrast},\; t)$$
     - 压缩基底、保留细节 $D = L - B$：
       $$\Delta = \text{clamp}\big(B_{\text{rel}} \cdot (s - 1),\; -6.0,\; 6.0\big), \qquad \text{gain} = 2^{\Delta}$$
     - 透明安全写回并守住 fp16 上限：`outRgb = min(P.rgb * gain, vec3(MAX_OUTPUT))`；透明模式下 $\alpha \le 10^{-6}$ 直接输出 `vec4(0)`，否则 `vec4(outRgb, P.a)`。
3. **资源预算与 Metal 16 纹理守卫**：
   - 关闭（`1 / 1`）时：`keyOf(look)` 不含 `+le`，**0 张 RTT、0 字节显存、0 额外渲染 pass**。
   - 开启时：额外 RTT 为 `1/2`、`1/4`、`1/8`（2 张 ping-pong）共约 `(1/4 + 1/16 + 2/64) = 0.34375×` 画面像素面积（`RGBA16F`），8K 方形下约 `184 MiB`（相对基线 7.8–12.5 GiB 占比 < 2.4%）；每个 pass 采样纹理数 ≤ 2，绝不超 Metal 16 纹理上限。

### 4. AgX 观感档位（`agxLookPreNode` & `agxLookPostNode`）

由 3 个轻量 uniform 驱动（`lookPreStrength`、`lookPostStrength`），只在 `!wireframe && lit` 时接入，切换 `none ↔ low_contrast ↔ punchy` **零着色器重编译**：

- **`none`**：`lookPreStrength = 0`、`lookPostStrength = 0`，`mix(raw, graded, 0)` 精确等于原输出，保证与改前逐像素一致。
- **`low_contrast`（AgX 之前，线性 HDR 空间）**：
  - 透明安全反预乘得 $C \ge 0$；对 $C_{\text{safe}} = \max(C, 10^{-6})$ 绕中灰 $0.18$ 执行对数对比度压缩（初始 $\gamma_{\text{pre}} = 0.80$）：
    $$C_{\text{c}} = 0.18 \cdot \left(\frac{C_{\text{safe}}}{0.18}\right)^{0.80}$$
  - 按 Rec.709 亮度 $Y_c$ 做温和饱和度补偿（初始 `sat = 1.08`）：$C' = \max(\text{mix}(\text{vec3}(Y_c), C_c, 1.08), 0)$，按 `lookPreStrength` 混合后乘回 $\alpha$ 并钳到 `MAX_OUTPUT`。
- **`punchy`（AgX + sRGB 编码之后、RCAS/SMAA 之前，显示编码 `[0, 1]` 空间）**：
  - 透明安全反预乘得 $C \in [0, 1]$；施加 Troy Sobotka 经典 AgX Punchy CDL（初始 `power = 1.35`, `sat = 1.4`）：
    $$C_p = \text{pow}(\text{clamp}(C, 0, 1), 1.35), \qquad Y_p = \text{dot}(C_p, (0.2126, 0.7152, 0.0722)), \qquad C' = \text{clamp}(\text{mix}(\text{vec3}(Y_p), C_p, 1.4), 0, 1)$$
  - 按 `lookPostStrength` 混合后乘回 $\alpha$；空天空 $\alpha = 0$ 恒保持 `(0, 0, 0, 0)`。

### 5. 渲染指纹与 `render_view` 曝光回报

- **`backend/internal/creativescene/fingerprint.go`**：
  - 新增常量 `ambientMeteringLightsV1 = "lights-v1"`，结构体 `fingerprintRender` 新增：
    - `AmbientMetering string`（`json:"ambient_metering,omitempty"`）
    - `ToneMappingLook string`（`json:"tone_mapping_look,omitempty"`）
    - `LocalExposure *LocalExposure`（`json:"local_exposure,omitempty"`）
  - 规则：
    - 非 `lit` 或非物理天空：清除摄像机的 `ExposureMinEV100`、`ExposureMeterLights`（连同原有曝光字段）。
    - 物理天空 `lit` 且摄像机为 `manual`：同样清除 `ExposureMinEV100`、`ExposureMeterLights`。
    - 物理天空 `lit` 且摄像机为 `ambient`：若 `*c.ExposureMinEV100 == -12` 置 `nil`（省略）；若 `*c.ExposureMeterLights == true` 置 `nil`（省略）；仅当 `*c.ExposureMeterLights == true && hasVisibleArtificialLight(s)` 时，将 `render.AmbientMetering = ambientMeteringLightsV1`。
    - 所有 `lit`（不限天空类型）：`s.Render.ToneMappingLook != "none"` 时写入 `render.ToneMappingLook`；`!s.Render.LocalExposure.IsDefault()` 时写入 `render.LocalExposure`。
- **`render_view` 曝光回报**：
  - 前端 `host/render.ts` 返回 `RenderOutput` 增加可选 `effectiveEV100?: number`（仅物理天空 `lit` 时有值）；`host/executor.ts` 在完成 `render_view` 任务时附带 `effective_ev100`；服务端 `jobs.go` 校验后透传给 `renderSucceeded` 并合并进 `out["exposure"]`，助手一眼看到当前图实际采用的等效 EV100、下限和计灯开关。

---

## 接口与数据契约

- 契约状态：**扩展**（纯增量可选字段 + 缺省补齐，不破坏既有 API 消费者）。
- 正式定义见本变更 `contracts.md`：
  - `data: MODIFY 摄像机曝光`
  - `data: ADD 动态范围与观感`
- OpenAPI 同步扩展（`api/openapi.yaml` + `make generate`）：
  - `CreativeSceneRender` 新增必返字段：`exposure_min_ev100`、`exposure_meter_lights`、`tone_mapping_look`、`local_exposure`（`{highlight_contrast, shadow_contrast}`）；`CreativeSceneRenderPatch` 对应可选字段（`local_exposure` 为 `CreativeSceneLocalExposurePatch`）。
  - `CreativeSceneCamera` 新增必返字段：`exposure_min_ev100`、`exposure_meter_lights`；`CreativeSceneCameraPatch` 对应可选字段。
  - `CompleteSceneClientJobRequest` 的 `render` 载荷新增可选 `effective_ev100`（number，−25…30）。
- 与活动 Epic `scene-render-quality` 的边界：本变更不修改 `data: 场景文档`、`architecture: 场景模块` 与 `patterns: 场景着色写法`，零契约冲突。

---

## 挂载点

| 位置 | 动作 | 说明 |
|---|---|---|
| `api/openapi.yaml` | 修改 | 扩展 `CreativeSceneRender`/`Patch`、`CreativeSceneCamera`/`Patch` 与 `render` 完成载荷可选 `effective_ev100` |
| `backend/internal/creativescene/model.go` | 修改 | 扩展 `Render`、`persistedRender`、`renderPatch`、`Camera`、`LocalExposure`、`decodeScene`/`encodeScene`、`completeRenderSettings`/`completeCamera`/`mergeCamera`/`cameraComplete` 与校验 |
| `backend/internal/creativescene/ops.go` | 修改 | `set_render` 按键合并新字段（含 `local_exposure` 子字段合并与空对象拦截） |
| `backend/internal/creativescene/view.go` | 修改 | `storedRender.complete()` 与 `completedScene` 同步覆盖新字段缺省补齐 |
| `backend/internal/creativescene/fingerprint.go` | 修改 | `Fingerprint`、`fingerprintRender` 与 `hasVisibleArtificialLight` 精准指纹规则 |
| `backend/internal/creativescene/jobs.go` | 修改 | `RenderResult` 新增可选 `EffectiveEV100` 与范围校验 |
| `backend/internal/creativescene/shot_exposure.go` | 修改 | `ShotExposure` 补充 `MinEV100`、`MeterLights` 与可选 `EffectiveEV100` |
| `backend/internal/creativeagent/scene_tool_schema.go` | 修改 | 更新 `edit_scene` 的 `camera` 与 `set_render` schema 描述 |
| `backend/internal/creativeagent/scene_tools.go` | 修改 | 更新工具系统说明（测光计灯、下限、AgX 观感与局部曝光），`renderSucceeded` 合并 `effective_ev100` |
| `frontend/src/api/schema.d.ts` | 修改 | `make generate` 自动生成 |
| `backend/internal/httpapi/openapi_gen.go` | 修改 | `make generate` 自动生成 |
| `frontend/src/creative-scene/world/exposure.ts` | 修改 | 新增 `originLightsLux`、`ambientMetering`、`MeteringBreakdown`，扩展 `ViewerExposure`、`ambientEV100`、`viewerEV100` |
| `frontend/src/creative-scene/render/toneControl.ts` | 新增 | 局部曝光双后端 TSL 金字塔/边缘保持滤波与 `agxLookPreNode`/`agxLookPostNode` |
| `frontend/src/creative-scene/render/litLook.ts` | 修改 | 扩展 `defaultExposure`、`frameExposure` 返回 `effectiveEV100`、`toneMappingLook` 与 `localExposure` |
| `frontend/src/creative-scene/render/sceneRenderer.ts` | 修改 | `Frame`/`Look`/`keyOf`/`Built` 接入局部曝光与 AgX 观感 uniform，确保关闭零开销与安全释放 |
| `frontend/src/creative-scene/Viewport.tsx` | 修改 | 传入 `originLightsLux` 与新渲染参数，量化更新 `ui.metering` 读数 |
| `frontend/src/creative-scene/host/framing.ts` | 修改 | `cameraFraming` 填充 `ViewerExposure` 的 `minEV100` 与 `meterLights` |
| `frontend/src/creative-scene/host/render.ts` | 修改 | 离屏渲染接入 `originLightsLux`、局部曝光与 AgX 观感，返回 `effectiveEV100` |
| `frontend/src/creative-scene/host/executor.ts` | 修改 | `renderView` 上报可选 `effective_ev100` |
| `frontend/src/creative-scene/state/cameraDefaults.ts` | 修改 | 补齐 `exposure_min_ev100: -12`、`exposure_meter_lights: true` |
| `frontend/src/creative-scene/state/apply.ts` | 修改 | `set_render` 本地乐观应用支持新字段与 `local_exposure` 合并 |
| `frontend/src/creative-scene/state/sceneStore.ts` | 修改 | `EditorUI` 新增轻量派生 `metering` 读数 |
| `frontend/src/creative-scene/panels/RenderPanel.tsx` | 修改 | 展示实时等效 EV100、测光下限、计入灯光开关、平滑切手动，以及新增「色彩管理」分组（AgX 观感自定义下拉 + 局部曝光滑杆） |
| `frontend/src/creative-scene/panels/Properties.tsx` | 修改 | `CameraExposure` 展示实时等效 EV100、测光下限、计入灯光开关与平滑切手动 |
| `frontend/src/creative-scene/SceneEditor.tsx` | 修改 | 新建摄像机沿用 `exposure_min_ev100`/`exposure_meter_lights`；向 `RenderPanel` 与 `Properties` 透传 `metering` 与人工灯照度 |

---

## 验证与交付

### 自动化测试（对照 proposal AC）

1. **后端单测（`make check-go PKG=./internal/creativescene/...` 与 `PKG=./internal/creativeagent/...`）**：
   - 编解码与缺省补齐：旧快照无新键时读出 `exposure_min_ev100 = -12`、`exposure_meter_lights = true`、`tone_mapping_look = "none"`、`local_exposure = {1, 1}`；`encodeScene` 在默认值时省略键、非默认值时落库；`view.go` 快速路径与 `unitView` 一致。
   - 校验边界：非法 `exposure_min_ev100`（−13、16、NaN、`null`）、非法 `exposure_meter_lights`（`"true"`、1、`null`）、非法 `tone_mapping_look`（`"filmic"`、`null`）、非法 `local_exposure`（`{}`、`{highlight_contrast: 1.5}`、`{shadow_contrast: -0.1}`、`null`）全部返回 400 `validation_failed`。
   - 指纹隔离测试（`fingerprint_internal_test.go`）：逐条验证 proposal「渲染指纹、过时提示与助手」4 组场景（旧图零误伤、物理天空环境测光+可见灯过时一次、关 `exposure_meter_lights` 恢复旧指纹、改 `tone_mapping_look`/`local_exposure` 只让 `lit` 过时、`clay`/`line` 与默认摄像机字段不影响指纹）。
   - 助手与契约：`creativeagent` 工具参数校验、`render_view` `exposure` 摘要含 `effective_ev100`；`make generate-check` 零漂移。
2. **前端单测（`frontend/scripts/*.test.ts`）**：
   - `originLightsLux`：覆盖平行光、点光（含 `distance`/`decay` 与 0.25 m 奇异保护）、聚光（锥内/半影/锥外）、面光（矩形/椭圆与世界缩放）以及隐藏父级分组不计入；
   - `ambientMetering`：覆盖正午+台灯差 < 0.001 EV、新月+台灯正常曝光、`meterLights=false` 退回纯天光、`minEV100=1` 钳制与低太阳压暗、平滑切手动换算及极值边界；
   - `apply.ts`：`set_render` 局部合并 `local_exposure` 单字段。
3. **浏览器 GPU 实测与 E2E（本机 WebGPU/Metal + SwiftShader WebGL2）**：
   - **夜景台灯对照**：新月夜 + 40 cd 台灯，验证默认 `exposure_meter_lights = true` 高光裁切 < 5%、关开关回退、正午开/关灯平均差 < 1/255 且不触发 `gpuTestHooks.skyLightAt` 重建；
   - **高光比室内对照**：验证 `none` / `low_contrast` / `punchy` 与 `local_exposure`（`0.5 / 0.5`）的亮暗区统计变化，恢复默认后与改前逐像素相同；
   - **透明背景 + 双后端 + 确定性 + Metal 16 纹理**：开启 `transparent_background = true` + `low_contrast` + 局部曝光，同时挂载体积/辅助对象，在本机 Metal 视口验证无黑屏、无 NaN 白块、空天空精确 `alpha = 0`、WebGPU 与 WebGL2 平均差达标、隐藏标签页连拍两次逐像素相同；
   - **性能与显存**：默认关闭时帧时与纹理数零增长（`__sceneGPU` 核对）；开启局部曝光后记录视口帧时增量与 4K/8K 导出显存，确保平稳释放无泄漏（参见 lesson `three-info-memory-leak-trace`）。 8K 单次分配失败先验证等质调度。分块须保留完整亮度金字塔的滤波邻域、边界与全局测光，按整帧参考对拍。禁止自动关闭局部曝光、缩尺寸或以各块独立测光交付。
4. **Owner 主观观感验收**：
   - 产出正午、新月台灯、城市远灯、高光比室内（`none` / `low_contrast` / `punchy` 与 `local_exposure` 开关对照）样例图，交 owner 并排确认默认参数观感。

### 交付与发布说明

- 前后端同版本上线，不做数据库迁移；未触碰新字段的快照在库内保持向前兼容，已写入非默认新字段的快照适用前向修复策略。
- 实施阶段若新建 Git worktree，遵从项目注意项：先在主工作区经 owner 授权提交规格文档，再创建 worktree。

---

## 未决事项

| # | 问题 / 假设 | 影响的设计或交付 | 解决方式 | 最晚解决时点 |
|---|---|---|---|---|
| U1 | 局部曝光双边滤波的初始参数（$\sigma_r = 1.5\text{ EV}$、3 级下采样至 `1/8`）在高光比窗框与强逆光轮廓处是否完全无可见光晕、提亮幅度是否自然 | `render/toneControl.ts` 局部曝光节点参数 | 在高光比室内与夜景路灯参考场景实测不同 $\sigma_r$（1.0–2.0 EV）与滤波半径，出对照图由 owner 定稿 | 局部曝光实现完成、进入 verify 前 |
| U2 | `low_contrast`（$\gamma = 0.80, \text{sat} = 1.08$）与 `punchy`（$\text{power} = 1.35, \text{sat} = 1.4$）在现有物理天空与室内场景下的观感是否过淡或过艳 | `render/toneControl.ts` AgX 观感常数 | 与 Blender 4+ AgX 预设同场景对照，必要时微调常数并由 owner 确认 | AgX 观感实现完成、进入 verify 前 |

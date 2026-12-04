# Q1 改前实机基线（`scene-gi-sharpness-aa`）

> 采集日期：2026-12-03。对应 Q1 Tasks 1.1 & 1.2（AC-Q1-1）：在改动任何既有前端渲染源码前（`git diff --name-only frontend/src/` 为空），固化 3 个新参考场景（`grounded-objects`、`hard-surface-closeup`、`color-bleed-detail`）与 `gi-regions.json` 测量 ROI，并于本机 Metal GPU 同机位、同曝光、同分辨率采集 6 个参考场景的改前 2× 视口冷/暖运动帧时、2× 视口停稳截图、2K WebGPU `lit` 导出图（实时 GI，另含 `hard-surface-closeup` 与 `area-studio` 的工作台 2K `lit` 导出以供 `cubePCSS` 对照）与 ROI 亮度统计。

## 环境与复现命令

- **设备**：Mac16,8（Apple M4 Pro），macOS（`darwin 26.5`）
- **浏览器**：Chromium `145.0.7632.6`（headless，启动参数 `['--use-angle=metal', '--ignore-gpu-blocklist', '--enable-gpu']`）
- **GPU 渲染器**：`ANGLE (Apple, ANGLE Metal Renderer: Apple M4 Pro, Unspecified Version)`（WebGPU + Metal）
- **视口规格**：`1600 × 1000` CSS 视口，`deviceScaleFactor: 2`（全窗口截图 `3200 × 2000` 物理像素；改前 `realtime_gi` 因 `Viewport.tsx:1609` 硬锁 `pixelRatio: 1`，`<canvas>` 实际绘制缓冲被锁在 `1248 × 644` = 1× CSS，再经浏览器双线性拉伸至 2×）
- **导出规格**：2K `lit` PNG（`2048 × 1365`，各场景固定主摄像机 `shot`）
- **分支与基线提交**：`feature/scene-gi-sharpness-aa` @ `2e7167b3dfa5496aa65555b38ab723340f9545bd`（采集前验证 `git diff --name-only frontend/src/` 为空，零渲染源码改动）
- **基线产物目录**：[`baseline/`](baseline/)（总计 15 MB，含 `gi-baseline.json`、6 张 2× 视口全窗口停稳 PNG、6 张实时 GI 2K `lit` PNG、2 张工作台 2K `lit` PNG）
- **复现命令**：

```sh
# 1. 在 worktree 启动 Vite 开发服务器（隔离主检出）
cd frontend
node scripts/build-scene-sandbox.mjs && ./node_modules/.bin/vite --port 5189 --strictPort

# 2. 采集 6 场景改前基线（冷/暖运动窗口 + 2× 视口停稳截图 + 2K WebGPU lit 导出 + ROI）
SCENE_E2E_ONLY="gi-baseline" \
  SCENE_E2E_GI_BASELINE="../.lti/features/2026-12-03-scene-render-quality/features/2026-12-03-scene-gi-sharpness-aa/discovery/research/baseline" \
  SCENE_E2E_GI_SCENES="grounded-objects,hard-surface-closeup,color-bleed-detail,area-studio,mirror-board,cornell" \
  SCENE_E2E_GI_BACKENDS="webgpu" \
  SCENE_E2E_GI_WORKBENCH_SCENES="hard-surface-closeup,area-studio" \
  CREATIVE_SCENE_URL="http://localhost:5189" \
  node scripts/creative-scene.e2e.mjs

# 3. 校验全部参考场景（含 3 个新场景）可正常打开并绘制白模与最终渲染
SCENE_E2E_ONLY="reference scenes: each opens" \
  CREATIVE_SCENE_URL="http://localhost:5189" \
  node scripts/creative-scene.e2e.mjs
```

## 新增参考场景夹具（Task 1.1）

均存于 `frontend/scripts/fixtures/scene-reference/`，严格遵循场景文档 v1 schema 与 26 字符 `sobj_*` ID 规则、100% 离线内置几何与程序化材质：

1. **`grounded-objects.json`（「落地物件」，16 对象）**：哑光地面与直角墙角，紧贴地面（`y = 0.02`）放置旋转方块、圆柱、球体与四腿架空木桌（桌面放置陶罐与球体），程序化天空光（低角度背墙漫射天光）叠加近场矩形柔光面光源。登记 4 个 ROI：`under_table`、`cylinder_contact`、`sphere_contact`、`wall_corner`。
2. **`hard-surface-closeup.json`（「硬表面近景」，21 对象）**：近景机械硬表面组件，包含 64 段光滑曲面圆筒与 45° 倒角环、倾角掠射加工主机体（约 83.5° 掠射角 + 齐平倒角斜边 + 光滑球顶）、1.6 cm 双面薄板（`thin_double_sided_slab`）、前景接收垫板上的 2.4 cm 小间距悬空遮挡条（`small_gap_bar`）及紧贴接地块、以及约 4.3 m 远距圆柱与挡板（两种接收距离）；由近处矩形面光源、椭圆面光源与球形灯（`radius_m = 0.18`）三类 `cubePCSS` 投射光源共同照明。登记 5 个 ROI：`grazing_stripes`、`drum_grazing`、`small_gap_contact`、`thin_slab_grazing`、`far_receiver`。
3. **`color-bleed-detail.json`（「渗色与细纹理」，41 对象）**：高饱和朱红左墙与钴蓝立柱紧邻哑光白地/白墙/白立方体，中央布置 15° 倾斜高对比 6×6 黑白几何棋盘格、细缝瓷砖（`tile@1`, `tile_size = 0.055`）、高频编织纹理（`fabric@1`, `scale = 0.014`）与 3 根 2.2 cm 细斜向黑杆，右侧布置粗糙度梯度金属（`0.12` / `0.28` / `0.50` + 各向异性拉丝金属板）及双角度镜面（镜中镜二跳反射）。登记 5 个 ROI：`floor_red_bleed`、`white_cube_red_face`、`checkerboard_edges`、`medium_rough_metal`、`mirror_bounce`。
4. **`area-studio` ROI 补录**：在 `gi-regions.json` 增补 `sphere_grazing`、`board_005_contact`、`gloss_board`、`wall_lit`，便于 Q1 任务 3.2 在 `hard-surface-closeup` 与 `area-studio` 同步校准 `cubePCSS`。

## 2× 视口冷/暖运动帧时与停稳截图基线

测法：每个场景在全新 `1600 × 1000, deviceScaleFactor: 2` 上下文切至「最终渲染」，待 `window.__sceneGPU.compiling === 0` 后**立即**执行 1 s 连续双向微幅 orbit（冷启动首次运动窗口，含探针/历史冷启动毛刺），紧接着执行 3 s 连续 orbit（暖态运动窗口）；随后切入场景主摄像机 `shot`（`Digit0`）等待探针与视口收敛停稳后截全窗口 2× PNG（`3200 × 2000`）。

| 场景 | Canvas 物理 / CSS 像素（DPR） | 冷运动 1s `p50 / p95 / mean / max`（帧数） | 暖运动 3s `p50 / p95 / mean / max`（帧数） | 视口 2× `shot` 框亮度 `mean`（`1738×1160`） | 视口 2× 全窗口截图 |
|---|---:|---:|---:|---:|---|
| `grounded-objects` | `1248×644` / `1248×644` (2) | `25.0 / 624.0 / 60.8 / 624.0 ms` (17) | `16.2 / 17.7 / 18.6 / 707.6 ms` (161) | `166.7` | [`grounded-objects-viewport-2x-lit.png`](baseline/grounded-objects-viewport-2x-lit.png) |
| `hard-surface-closeup` | `1248×644` / `1248×644` (2) | `8.4 / 58.8 / 19.9 / 274.4 ms` (51) | `16.7 / 41.7 / 31.7 / 658.2 ms` (95) | `140.0` | [`hard-surface-closeup-viewport-2x-lit.png`](baseline/hard-surface-closeup-viewport-2x-lit.png) |
| `color-bleed-detail` | `1248×644` / `1248×644` (2) | `25.1 / 700.0 / 90.6 / 700.0 ms` (15) | `15.8 / 24.9 / 17.9 / 700.2 ms` (168) | `167.4` | [`color-bleed-detail-viewport-2x-lit.png`](baseline/color-bleed-detail-viewport-2x-lit.png) |
| `area-studio` | `1248×644` / `1248×644` (2) | `8.4 / 41.7 / 14.1 / 300.1 ms` (72) | `15.9 / 25.9 / 25.5 / 691.4 ms` (118) | `116.1` | [`area-studio-viewport-2x-lit.png`](baseline/area-studio-viewport-2x-lit.png) |
| `mirror-board` | `1248×644` / `1248×644` (2) | `8.5 / 300.1 / 47.5 / 633.6 ms` (27) | `8.4 / 17.4 / 14.9 / 642.4 ms` (202) | `139.3` | [`mirror-board-viewport-2x-lit.png`](baseline/mirror-board-viewport-2x-lit.png) |
| `cornell` | `1248×644` / `1248×644` (2) | `8.4 / 49.3 / 25.8 / 633.1 ms` (59) | `8.4 / 17.3 / 13.7 / 683.3 ms` (220) | `179.1` | [`cornell-viewport-2x-lit.png`](baseline/cornell-viewport-2x-lit.png) |

> **关键观察（L1 硬锁证据）**：6 个场景在 `devicePixelRatio = 2` 下 `<canvas>` 物理缓冲均为 `1248 × 644`（与 `clientWidth × clientHeight` 1:1 相同），像素量仅为原生 DPR 缓冲（`2496 × 1288`）的 1/4；且冷启动首秒普遍存在 274–700 ms 的单帧长毛刺（探针/光追首帧就绪）。另注：无头 Chromium 下 rAF 间隔含宿主调度抖动，暖态 `p50`（8.4–16.7 ms）与 `p95`（17.3–41.7 ms）为后续方案 B / 方案 A 对比的核心参考，实测对比须采用同一脚本与同机条件。

## 2K WebGPU `lit` 导出与 ROI 基线

全部导出均为 `2048 × 1365` WebGPU 后端（`0.0%` 高光溢出 `>245`）。详细原始数值见 [`baseline/gi-baseline.json`](baseline/gi-baseline.json)。

| 场景 | 引擎 | 导出耗时 | 整图亮度 `mean` (`R / G / B`) | 关键 ROI 亮度 `mean`（及色偏 `R−B`） | 导出图 |
|---|---|---:|---:|---|---|
| `grounded-objects` | `realtime_gi` | `11.2 s` | `166.8` (`172.2 / 166.2 / 157.0`) | `under_table` 167.8；`cylinder_contact` 150.3；`sphere_contact` 161.2；`wall_corner` 149.8 | [`grounded-objects-shot-webgpu-lit.png`](baseline/grounded-objects-shot-webgpu-lit.png) |
| `hard-surface-closeup` | `realtime_gi` | `11.7 s` | `141.0` (`143.9 / 140.3 / 139.1`) | `grazing_stripes` 100.5；`drum_grazing` 139.6；`small_gap_contact` **72.5**；`thin_slab_grazing` 123.5；`far_receiver` 153.4 | [`hard-surface-closeup-shot-webgpu-lit.png`](baseline/hard-surface-closeup-shot-webgpu-lit.png) |
| `hard-surface-closeup` | `workbench` | `1.3 s` | `119.4` (`122.4 / 118.8 / 117.0`) | `grazing_stripes` 50.0；`drum_grazing` 111.9；`small_gap_contact` **34.3**；`thin_slab_grazing` 66.7；`far_receiver` 139.5 | [`hard-surface-closeup-shot-workbench-webgpu-lit.png`](baseline/hard-surface-closeup-shot-workbench-webgpu-lit.png) |
| `color-bleed-detail` | `realtime_gi` | `10.7 s` | `168.5` (`181.5 / 165.3 / 161.9`) | `floor_red_bleed` 188.8 (`R−B = +34.5`)；`white_cube_red_face` 206.8 (`+16.5`)；`checkerboard_edges` 150.2；`medium_rough_metal` 149.6；`mirror_bounce` 84.0 | [`color-bleed-detail-shot-webgpu-lit.png`](baseline/color-bleed-detail-shot-webgpu-lit.png) |
| `area-studio` | `realtime_gi` | `7.1 s` | `114.7` (`115.4 / 114.7 / 112.8`) | `sphere_grazing` 131.2；`board_005_contact` 179.8；`gloss_board` 170.8；`wall_lit` 172.8 | [`area-studio-shot-webgpu-lit.png`](baseline/area-studio-shot-webgpu-lit.png) |
| `area-studio` | `workbench` | `0.5 s` | `109.5` (`110.0 / 109.5 / 108.0`) | `sphere_grazing` 113.0；`board_005_contact` 168.4；`gloss_board` 164.0；`wall_lit` 165.9 | [`area-studio-shot-workbench-webgpu-lit.png`](baseline/area-studio-shot-workbench-webgpu-lit.png) |
| `mirror-board` | `realtime_gi` | `5.0 s` | `139.4` (`135.2 / 140.1 / 144.1`) | `mirror` 142.5；`ball` 84.1 (`R−B = -10.8`)；`floor_near` 167.2 | [`mirror-board-shot-webgpu-lit.png`](baseline/mirror-board-shot-webgpu-lit.png) |
| `cornell` | `realtime_gi` | `8.2 s` | `182.6` (`193.4 / 181.4 / 162.8`) | `floor_by_red_wall` 218.1 (`+18.8`)；`cube_face_to_red_wall` 169.3 (`+68.3`)；`ball` 158.7 | [`cornell-shot-webgpu-lit.png`](baseline/cornell-shot-webgpu-lit.png) |

## 专项定量指标（`cubePCSS` 斜条纹 / 接触阴影 / 锐度基线）

用于 Q1 任务 3.2（`cubePCSS` 双 ROI 校准）、4.x（真 SSAA + 反射锐度）与 5.x（视口清晰度）改前/改后定量核对（波长 4–30 px 的 2D FFT 带通残差 `bp_std` / `bp_p99` / 峰值中位比 `fft_ratio`，以及一阶梯度与拉普拉斯 RMS `lap_rms`）：

| 图像与 ROI | 亮度 `mean` / `std` | 带通残差 `bp_std` / `bp_p99` | 周期性 FFT 峰噪比 | 梯度 `(|dx|, |dy|)` / `lap_rms` | 改前现象与目标方向 |
|---|---:|---:|---:|---:|---|
| `hard-surface-closeup` (GI 2K) · `drum_grazing` | `139.6` / `36.7` | `5.93` / `26.1` | **`713.9`** | `(0.36, 0.21)` / `2.85` | 倒角环与曲面掠射角存在规律自阴影条纹；修后周期性显著下降 |
| `hard-surface-closeup` (WB 2K) · `drum_grazing` | `111.9` / `59.1` | `11.01` / `47.9` | **`762.1`** | `(0.63, 0.50)` / `3.87` | 工作台同步存在更强条纹（无探针补光掩盖） |
| `hard-surface-closeup` (GI 2K) · `grazing_stripes` | `100.5` / `8.1` | `2.32` / `7.9` | `57.1` | `(0.12, 0.18)` / `2.23` | 83.5° 掠射加工平面条纹基线 |
| `hard-surface-closeup` (WB 2K) · `grazing_stripes` | `49.8` / `20.0` | `5.42` / `20.8` | `90.4` | `(0.46, 0.60)` / `4.06` | 工作台 83.5° 掠射加工平面条纹基线 |
| `hard-surface-closeup` (GI / WB) · `small_gap_contact` | `72.3` / `34.0` | `10.47` / `12.32` | — | `lap_rms` `12.22` / `12.86` | 2.4 cm 悬空遮挡条下实心接触阴影守卫：修后亮度不得明显抬高（防漏影悬浮） |
| `area-studio` (GI / WB) · `sphere_grazing` | `131.3` / `113.1` | `12.66` / `16.67` | `47.6` / `43.8` | `lap_rms` `12.63` / `12.90` | 球体掠射面条纹基线 |
| `color-bleed-detail` (GI 2K) · `checkerboard_edges` | `150.2` / `67.7` | — | — | `(3.02, 3.02)` / `45.68` | 15° 斜向黑白棋盘格边缘锐度基线（改前 64 帧先走 TRAA 双线性涂抹） |
| `color-bleed-detail` (GI 2K) · `medium_rough_metal` | `149.5` / `34.6` | — | — | `(1.48, 1.05)` / `6.84` | 0.12–0.50 中等粗糙度金属反射锐度基线（改前经 `RecurrentDenoiseNode` 强模糊） |
| 视口 2× 中央区（`color-bleed-detail` / `hard-surface-closeup` / `grounded-objects`） | — | — | — | `lap_rms` `15.90` / `15.97` / `15.76` | `pixelRatio: 1` 经 2× CSS 双线性拉伸后的高频衰减基线 |

# 内置姿态库

内置姿态是随版本发布的标准人形动作。资产库的「姿态 → 内置」提供只读浏览，场景编辑器可将它们套用到带标准人形骨骼的角色。契约见 Epic `scene-pose-system` 的「内置姿态库」和「标准人形骨骼」。

| 内容 | 位置 |
|---|---|
| 权威清单 | `backend/internal/creativescene/poses.json` |
| 白模缩略图 | `backend/internal/creativescene/builtin_thumbnails/poses/<id 的 @ 换成 _>.webp` |
| 生成的前端清单 | `frontend/src/creative-scene/builtinPoses.gen.json` |
| 生成的前端缩略图 | `frontend/src/creative-canvas/assets/builtin/poses/` |

## 预演姿态

当前目录有 6 个基础姿态和 55 个 Cosplay 姿态。资产库、场景姿态架、分镜预演和助手读取同一套内置动作，名称、品类、标签和说明都可搜索。原件只读，手动另存的姿态归入「我的」。

Cosplay 示例的骨骼仍以 `poses.json` 为准。[预演参数](../../frontend/src/shootpose/guides.json)按版本 ID 提供示范角度、用光和[配套道具](builtin-models.md#预演道具)。这些示例用[专用发布脚本](../prototypes/creative-workspace/v11/README.md#更新演示资产)生成带道具的缩略图，通用白模脚本会跳过已有示范的姿态。

## 制作和扩充

1. 在 3D 场景中选中内置素体或其他标准人形角色，进入姿态模式摆姿。在姿态架或骨骼姿态面板使用「存为姿态…」保存个人姿态后，可通过卡片详情条或右键菜单的「导出为内置姿态 JSON」生成可直接用于清单的条目。
2. 将导出的条目追加到 `poses.json` 的 `poses` 数组。填写唯一的 `id`（如 `natural_stand@2`）、名称 `label`、品类 `category`、可选搜索标签 `tags` 以及 `source.author`、`source.license` 和可选 `source.note`。品类使用目录中的 `stand`、`sit`、`action`、`hand`、`portrait` 或 `cosplay`。保留动作的 `rig_kind`、`bones` 和可选的 `leg_length_m`。已发布的动作留在原版本，修改动作时追加新版本。
3. 在仓库根目录运行 `make generate`，把 JSON 清单同步到前端供渲染脚本读取。
4. 准备缩略图用的内置素体 GLB。可使用[内置模型转换输出目录](builtin-models.md#素体的生成)，也可使用本地对象存储目录。脚本从指定目录、其 `models/` 子目录或 `scene-models/<sha256>.glb/content` 读取 GLB。运行时需要 Playwright Chromium 和可用的图形后端。

   ```bash
   cd frontend
   node scripts/render-pose-thumbnails.mjs --files /path/to/models --only natural_stand@2
   ```

   省略 `--only` 会重新渲染所有未附预演示范的姿态。可用 `--model body_male@1` 更换素体，默认是 `body_female@1`。脚本启动本地 Vite 和无头 Chromium，使用编辑器的白模渲染器，将 256 × 256 图像以 WebP（质量 0.9）写到后端缩略图目录。
5. 回到仓库根目录运行以下门禁。清单中的每条姿态都应与一张可解码的 256 × 256 WebP 对应。

   ```bash
   make generate && make generate-check
   make test-frontend
   cd backend && go test ./internal/creativescene/
   ```

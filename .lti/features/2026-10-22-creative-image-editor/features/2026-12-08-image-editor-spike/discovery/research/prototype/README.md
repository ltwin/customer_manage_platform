# 重放 I0 测量

在批准基线的仓库根运行以下命令。研究脚本不依赖全局安装的 three。前端依赖由当前 checkout 的 lockfile 锁定；浏览器运行器用 `frontend/node_modules/playwright` 和 `three/build`。Go 测试需要仓库 Go 工具链、Docker 和 PostgreSQL 17 镜像。照片生成器的 Pillow/LCMS/libjpeg 版本见 `fixtures/real-photos.json`。

```sh
set -eu
R=.lti/features/2026-10-22-creative-image-editor/features/2026-12-08-image-editor-spike/discovery/research
C=$(mktemp -d)
make frontend-install
npm install --prefix "$C/deps" --ignore-scripts @jsquash/webp@1.5.0 @jsquash/jpeg@1.6.0 fflate@0.8.4
jq -r '.samples[] | [.name,.download] | @tsv' "$R/fixtures/real-photos.json" |
while read -r name url; do curl -fLsS "$url" -o "$C/$name.jpg"; done
python3 "$R/fixtures/photos.py" "$C" --raw > "$C/photos.json"
cmp "$C/photos.json" "$R/fixtures/real-photos.json"
node "$R/fixtures/generate.mjs" seam-1k
node "$R/ps-reference-kit/generate-inputs.mjs" "$C/inputs" > "$C/inputs.json"
cmp "$C/inputs.json" "$R/ps-reference-kit/inputs.sha256.json"
node "$R/ps-reference-kit/formulas.mjs"
node "$R/ps-reference-kit/diff-rgba.mjs" --self-test
python3 "$R/prototype/go-storage-spike/capacity.py" "$C" > "$C/capacity.json"
cmp "$C/capacity.json" "$R/prototype/go-storage-spike/capacity.json"
python3 "$R/prototype/go-storage-spike/replay.py"
node "$R/prototype/lookup.mjs" "$C/orion-8192x8192.rgba"
node "$R/prototype/run-browser.mjs" frontend "$C" metal "$C/deps/node_modules" > "$C/metal.json"
python3 "$R/prototype/verify-metal.py" "$C/metal.json"
```

最后的 GPU 验证应读到 32 个有输出的用例，所有接缝最大差为零，恢复前后 GPU 结果相同。程序夹具 `seam-1k` 的默认分块序哈希为 `0a7a5b1690b1f113eadfe97aca1440aa49ea78fc1f1be8665ca17bd870bb5879`。照片哈希按行优先。测量时间和进程峰值会随负载变化。峰值查询限于本轮隔离 Chrome 的 renderer 和 GPU 进程；同一进程的 lifetimePeak 可能包含前一个用例。

浏览器运行器在随机 loopback 端口提供归档入口和固定夹具，调用结束后关闭服务。将 `metal` 换成 `swiftshader` 可重放软件适配器。`safari-page` 会在 Safari 普通标签打开本机自测页，结束时页面显示可关闭；`safari` 走已启用 WebDriver 的 Safari。`native-hidden` 使用独立临时 Chrome 配置采集真实标签切换。操作系统支持和实际版本见原始记录。

在 codec 目录参数后增加 `viewport` 运行视口交互（后端选 `metal` 或 `gl`），`export` 运行主编码矩阵，`export-extra` 运行剩余质量档，`export-peak` 运行 104MP 的独立峰值复查。`safari-page ... export` 运行 Safari 照片编码和原生 WebP MIME 探针。`shortcuts` 仅验证 DOM 路由。真人实测直接打开 `browser/shortcuts.html`，保留外部记录页，逐项执行。

真实后端校验的输入为 10240² Orion JPEG，制作与运行方法如下。

```sh
python3 - "$C" <<'PY'
import sys
from pathlib import Path
from PIL import Image
cache=Path(sys.argv[1])
image=Image.frombytes("RGBA",(10240,10240),(cache/"orion-10240x10240.rgba").read_bytes())
image.convert("RGB").save(cache/"verify.jpg",quality=85)
PY
python3 "$R/prototype/go-storage-spike/verify-export.py" "$C/verify.jpg"
```

PhotoCraft 的独立构建、JS 调用与内存记录见 `../photocraft-wasm.md`。图片基准需要约 2 GiB 本地输入缓存，临时 Rust 构建另计。所有研究输出都在本子项，源码目录与生产构建不需要穿刺页。

第 2 轮在同一份照片缓存上运行以下入口。interaction 输出每档缩放、每种调整和每笔确认的原始样本；invalidation 同时要求旧路径的反例成立和修复后的两级读回零差。layer-files 需缓存目录可写，存放四份最终 PNG（约 710 MiB），并调用 Pillow 独立比较。替换旧样本前可选用新的缓存目录。

```sh
node "$R/prototype/run-browser.mjs" frontend "$C" metal "$C/deps/node_modules" invalidation
node "$R/prototype/run-browser.mjs" frontend "$C" metal "$C/deps/node_modules" interaction
node "$R/prototype/run-browser.mjs" frontend "$C" safari-page "$C/deps/node_modules" interaction
node "$R/prototype/run-browser.mjs" frontend "$C" metal "$C/deps/node_modules" layer-files
python3 "$R/prototype/verify-metal.py" "$R/raw/metal-replay-r2.json"
```

验证器的删项与误差负例见 `raw/metal-verifier-controls.txt`。Safari 普通页面结果须检查无 error 且 rows 含两个目标尺寸。

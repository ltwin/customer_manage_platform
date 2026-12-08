# I0 实测结论与 Owner 待决项

冻结基线 `d7914759cea1f1b54a5e499107dfc4d5df745015`，子项 UID `5bb555d6-4c99-4557-a813-a4a007660c70`，绑定父 Epic 设计 v1。批准规格共有 11 项任务。Safari 同版本与物理键盘采集尚有缺口，以下决定均为提交 Owner 的建议。

| 父 Epic 问题 | 可落地的建议 | 实测依据与代价 |
|---|---|---|
| #1 分块、持有与编码 | A2 专表外置不可变清单，默认 512，直通 deflate，脏砖落 OPFS；每版保留像素面与蒙版面 | 20+20 面的根快照约 3.6 KB。独立 PG17 测试恢复了 40,960 个槽位，最后一个文档 purge 后仅释放一次额度。代价是新增每版持有、GC 谓词与去重迁移 |
| #2 着色管线 | 原生 WGSL 作为 2D 首选，单 pass 4 个采样纹理，独立路径守卫 | 27+5 执行矩阵、两种块边长零差。TSL 的八个核心/组用例亦有全像素对照，故保留替代路线 |
| #3 WebGPU 门槛 | 首期编辑要求 WebGPU；WebGL2 预览可行 | 真实 ANGLE/Metal 的 8K 视口可交互，七档 alpha 读回正确。切后台 rAF 停止，恢复后像素仍在。完整 WebGL2 编辑等价需要另行验收 |
| #4 交互和 PS 阈值 | 先以 60–67MP、最多 20 层实测范围定 AC-7，PS 2026 三个哨兵先标定 | M4 Pro 的 GPU、CPU 纹理预算与 rAF 时延分开记录。PS 完整矩阵和 PNG 正负向测试已归档，最终误差容限由真实 PS 输出决定 |
| #5 PhotoCraft | 维持浏览器原生分块内核 | 仅引擎的 WASM gzip 16,891,477 B；同源照片 10/20 层 flatten 为 3.38/6.41 s。读入、笔触及线性内存已有独立 JS 调用实测 |
| #6 导出及 320 MiB | 保留硬上限与作用域校验，提供降分辨率重试 | 高熵 10240² PNG 为 419,539,467 B；部分有损编码也会先耗尽编码器内存。后端上限、超限清理及 JPEG 重试已通过 |
| #8 浏览器快捷键 | 各工具保留可点击入口，先完成两端普通与全屏的物理验证，再冻结替代键 | 29 项 Chrome DOM 路由有回执；Cmd+W/T/N 等系统保留键的页外观察仍需真人。Edge 待测 |

**需补证。** 参考机器安装 Safari 27.2。普通标签已测 Worker、WebGPU、交互和照片导出；计划点名 Safari 26.x 的 limits 仍需同版本设备，或由 Owner 明确是否接受版本替代。第二项是物理键表：在一次性标签中按键，返回外部记录页填入浏览器实际动作并保存 JSON。这里没有依据将自动化的 DOM 回执标作物理按键结果。

**交接材料。** `storage-gc.md`、`webgpu-compositor.md`、`perf-export.md`、`photocraft-wasm.md`、`ps-baseline.md` 与 `shortcuts.md` 对应六组实验。`raw/` 保存测量输出，`fixtures/` 保存来源和可重算哈希，`ps-reference-kit/` 保存参照套件。`prototype/README.md` 为重放入口。`epic-revise-draft/` 中的 design/contracts 保留冻结 v1 作为合并基线，另附 proposal/roadmap 增量。结案并选型后由 Architect 按最新主干逐项合入，办理 epic revise。

## 冻结基线与门禁

在干净的实施提交 `1776101ecb4e609308409434eaf5f2b8a5d20044` 上，backend-check、frontend-check、frontend-test、generate-check 全部退出 0；Go lint 和复杂度均为 0 issues，前端测试 1493/1493 通过。运行前后 `git status --porcelain` 为空。相对批准 SHA 的 backend、frontend、api 和父 Epic 五个根文件均为空差异。父子登记、子设计绑定 v1、in-progress 与首次 apply 的 snapshotRef 均已核验。

**零告警出列条件仍未满足。** 前端 lint 输出 26 条 warning。将冻结批准提交的 frontend 解包到隔离目录，用相同 lockfile 工具链重跑，26 条诊断的路径、行号、规则与正文逐条一致。两次 frontend 树 OID 均为 `937ba259f8531f5a4b443304a3bc9459b86b9245`。本子项要求生产树对冻结基线零差异；需由门禁负责人明确既有告警的验收口径，或由独立修复与重新冻结基线处理。

## 归档重放和对象清单

原始照片与六档目标 RGBA 哈希重算一致；三种程序夹具各重跑两次一致。Go 容量矩阵与归档逐字节相同，独立库再次通过历史/GC 测试。Metal 重放 32 项矩阵、两档接缝与八项双管线对照均通过，OPFS 恢复前后输出一致。

以下逐项列出暂存树 `git ls-tree -r` 的 blob 及内容 SHA-256。摘要文件自身排除，避免自引用。以接力提交为 ref 即可独立复核。

| 相对子目录路径 | Git blob | SHA-256 |
|---|---|---|
| `epic-revise-draft/contracts.md` | `a7c89878056bf2344196ea689a2a21391e6e1dce` | `3a819cbd9c13309b2ef2fd88e631011bdf2f73a69eeb0d5b9e6ee5699d4ba673` |
| `epic-revise-draft/design.md` | `9ee5c98a96764c1bd82e9a2ca561841a083ca7e5` | `137df45a6dd5f9e2f267152d9d8300b2d94a85a0000d14f427bc1aab4effdddd` |
| `epic-revise-draft/proposal.md` | `f0e9a2040d89eb35bee2bdd9e5c2a7f2f65c9c34` | `06799d6146c585709279d0d98c8c60973cc79e88b000371b58ae80df354f53f3` |
| `epic-revise-draft/roadmap.md` | `b3160c72515bd8726d2045483fc3f56395c904a5` | `8a645cc00ceac6bb95b09dfce90452894aefb9fd7298a7f4dfe9522d484497cc` |
| `fixtures/generate.mjs` | `52742b932afea6e931aa449bf85d9f194f912cae` | `65eef39bae377fbc40283aa97419f485212d26027567e7d1115d6093b07811b1` |
| `fixtures/photos.py` | `34ec8151d50f7d3a36d7f3bebeacc5085d993a31` | `52b4bb87221859249887ba2bff60378fe4688ba0e272bf373422712dac6243cf` |
| `fixtures/real-photos.json` | `03825a841bcb5d64cd880cd425ef2ac8af443aac` | `65c97894f46f4d0c66345d85b349898b0fd1d5450f54ecefdc74f43e2a30e3b5` |
| `i0-spike-redteam-review.md` | `b9185675cc5e6719a55770c2a0a0e9a97d3ad6f0` | `937756e2a0c9073b0cdf01c5897f4466b7f5e2a4e9fb2eecb13721b0b4edc446` |
| `perf-export.md` | `67b81b6c3eaa31fa8b8f23cce4aeab5013852fcf` | `c398e9a67f84ebb8357363f8cc61ffb3bf6fad8f85ef82ea1680cd95a824c908` |
| `photocraft-wasm.md` | `fa43a2d9ec1acb7af2be7d2ce14a984863789112` | `e3404b08d56362ff6617aa419254634b3a7af93b4c194a407e4ae4db20d743ef` |
| `prototype/README.md` | `e7788d316465ac97c30e59ffaf48388bf953b177` | `2d54ae16294a8fa8ee7ea24d87945d5e45783a488404e4c0aec74a23d9673cbb` |
| `prototype/browser/bench.js` | `2e6fbee185b8c7178d53403a35bf8c81f551feef` | `d218d61277d316b9999e1ed137cf61c4c4013774ea1d9769b8dc6814619d550c` |
| `prototype/browser/composite.wgsl` | `252b04e398c158bbc49db38ac134a286f8cacae2` | `c346e9bd1d239da2a88456ff84c4083dc8a6c01198c89586061d91ecf5c6d51d` |
| `prototype/browser/export-worker.js` | `c9f93ddda51d20c33756655bda6221806baa471d` | `0cb81ada483135714928c6f0550a19b45fecb75cb56434694546f59f877c82c6` |
| `prototype/browser/exports.js` | `5862bb352c17c0698070070856ca42e788309847` | `2b143fa7e27604d8ddfa994156a4232b59b434e1378255792353c7c47b0fd58e` |
| `prototype/browser/seam.js` | `14ca9f288ffba35dfaf87ce0b0678df84d4b3e9b` | `a4b1cf6d08dfdf9d2ebe921dcdc352d67a2883bb1544f757c92aea462ad28e2a` |
| `prototype/browser/seam.wgsl` | `5d9c391f93ab58aad174e73e9317b1b475fff814` | `457e7cabf0d34cff496fbfdfdb174028a174dcb1bf155e2bea542122f092aacc` |
| `prototype/browser/shortcuts.html` | `38b74362efc456c14258459eef191f62b4215563` | `b2cab5c687143ee18d2b95c3fe374750e66ddde0e2cd45fd23b2ce555cd01913` |
| `prototype/browser/tsl.js` | `37e155a95a1f4717b68918abcb8e73e986ad48e1` | `94df6504895bf9e77a1eac8c8ccd2503cde5bdecaed693cfdfede6dd0a577e9a` |
| `prototype/browser/viewport.js` | `86e3ecd8f4fa28720e2a6e3dc7f72632ab67a96c` | `bd356bee2d699d99d3367dec6fbf66a6d12e224f0faf1b7f6c0a6dff60e06df5` |
| `prototype/browser/webgl.js` | `05d96c3abf93c6ead08b826b5c1b809a271bf4ab` | `994a6d72d4fa8d3ac4d66901e13d3dccf05c3fc4fd417c629461b01afcf1fcf2` |
| `prototype/browser/worker.js` | `3863690a1758422a0246052cd4a6591f24596f6d` | `641499266fb81a199654ac3a11f1da06eb2bded514a1ff831bd576a01b1e7922` |
| `prototype/go-storage-spike/capacity.go` | `0cd6d0325857f7851b102caeaacbcd33a06330cf` | `e6b55906819eeb04e88a89800aaea62d520863c79cbf75d75bc1b0d295c3386b` |
| `prototype/go-storage-spike/capacity.json` | `a38539d74f83012e5b8dc43716f8badb41b4db1a` | `ebe467f759c0f48b8c6729799d045a51d5bb176d25b7afeef43224290ba6a26c` |
| `prototype/go-storage-spike/capacity.py` | `d9f7019c52e0e36d4dcfd76cfbc1521f2f79e22d` | `3738ffc19cd848b8aef3be13e73e79e15214d20b2c14701712d4b23a21e10e59` |
| `prototype/go-storage-spike/export_test.go` | `e4d16d3d973289bc3cac35cd4870e08d535dae1b` | `0ecd6ffc4676e59570877090b58d4d7839b8d5c14cda77bf4e233e9de307ff3d` |
| `prototype/go-storage-spike/manifest_test.go` | `ff51e7f25fc55413580484491dc82f261c385333` | `a13be48bdf9079814ede4debc1a37b1ed36450962902230c46aeba9c4ca47238` |
| `prototype/go-storage-spike/replay.py` | `1ee4f51ad4bc1a92fa61d871d9feacf4205bd3e2` | `f8893af0b66b37989f2d4c00afe2ebc7786d21fedee9344e98ef895754045fd1` |
| `prototype/go-storage-spike/verify-export.py` | `528f52b66b8f971280325389c823d0234f6505f6` | `7ef0906a4373db8290e9e979bb38cc08db18766c3ca8106381c2eadb6923d2c1` |
| `prototype/lookup.mjs` | `394fb8262285717d0bbeb9eb49bd4848dd42a94b` | `29355f79fb587ebf14d561f392a8c22c2a68e3807cfa1fa55a7ae53eb0aa0511` |
| `prototype/run-browser.mjs` | `92cfaf949f86e91fb5f98f3eda1982c001e283b7` | `95db02330f2894df5f12387e717834843db1b14f9a13be95f5441caa39d8e682` |
| `prototype/safari.mjs` | `33ffe2f3d052365c7230608bc68057d9e3e0082c` | `7abeecf2515281717933cec41eef976919a8b9675ec3c479813c93d401c5604c` |
| `prototype/visibility.mjs` | `38ca80f5c61ed0a92804cdf85536ef3d8d37f3ac` | `a3c30c84d533f3f4089b10d4ac56f12fc3fd91b4c462cf3686cbcb0b254c89b8` |
| `ps-baseline.md` | `ef2cf277f37eaf6db2e8e95e23962fa563062623` | `dd4ed635655ede5024519c55afeeda90e306e53b4fefc159b441a091c9e1ba1b` |
| `ps-reference-kit/capture-ps2026.jsx` | `4932dfabab6d19bb3123cdc96f94200300e30d1a` | `c78ef2238a2964de2169c9649ec54f3edc9526394abf1660e2ca38afd74673c2` |
| `ps-reference-kit/cases.json` | `6da943fbd6d0054a697039723b44cf3bfc10c4d3` | `282d7ec6225e75ae639ac5ba564483692e488c34da13dc57612b6c2c70258fdd` |
| `ps-reference-kit/diff-rgba.mjs` | `cbda9eb2c9b46239d021fd406e735915d5ff4c71` | `08d15fe2f9e095f0c30aebc974d23e1e946421f9cc2cbd97d0946ad6c7f07576` |
| `ps-reference-kit/formulas.mjs` | `a7f03c4a190b6acc7b2a71b632aa31e17b45e375` | `77066bba5f29de530be90d292c37d07836eb4a648a0dbfd61ebbf03ea641e905` |
| `ps-reference-kit/generate-inputs.mjs` | `2ea7ad61ae5a624c09507128b8f99dc3e15a3989` | `f37869083135b1c1863799e95f727bf6b7e0ec86d482a53e097504213bc7be69` |
| `ps-reference-kit/inputs.sha256.json` | `f166d4132c54fd40160b722e0a054e623394ea93` | `2686ba7acba93d8e3e08cedf3153c539f185c0c09a4647669d66bd3c5766df40` |
| `ps-reference-kit/png.mjs` | `c34a2266efaecf44cbe9d9a3ba9e9759158da9f1` | `99320a21c1942d04fbdbfcf1ca905ad6a7b757080a6a7b7e607b13888f1a0378` |
| `ps-reference-kit/ps-capture-guide.md` | `c3002fab1baa32670b0daa4d682c9e50713e402c` | `dc6934fc127e1e66fb47999ae6419ca3240b8d47a647a46535b0115230f233f5` |
| `ps-reference-kit/sentinel-cases.json` | `e08aede4b1bdea40dea8de9a798147f2849e1485` | `6a4d9f8bef42c94aeda645f96979393f659d7d4af535f2fffa28b39af4e14141` |
| `raw/chrome-metal.json` | `bd0c119de6f495d1370becc6d5d655402df8ecc4` | `2ea4d758bfd2cdf0c414ec6be2ffbbaf264f7c4374981544e3354395eeb9a418` |
| `raw/export-extra.jsonl` | `c7d1ca6ad872b15c09afa75ed04995a4dae837a7` | `3c9f7cc455fc1a2aa2790ff1b08a58b78a300fb11a5003df2080e6cbc6f37d06` |
| `raw/export-peak.jsonl` | `1cd21c4c3723a2881ad4ea4f86598ff59a0c5bda` | `c4f4cbebd1aa9d2f07881109129aa6111975cc77ae5d19de345179b6c0d6c7c4` |
| `raw/exports.jsonl` | `2616a8bb93ba39868c4cbfd80cfb1351bec45b06` | `29a0a2cde23a61e81c72268a0519815a46b8aca10848c0cd155e9b620f703b71` |
| `raw/hidden-webgl2.json` | `372a3b3086863710546523daeeea30a39bf96942` | `1aa9281ac5aea35f585ead9d083b8b2e183dc11796e73fb28371165cea364d1f` |
| `raw/lookup.jsonl` | `c3b4f32eb44f71a89f5ab5997b948b8ecf217001` | `76bfacf607d7dce1264cd584fb552233b62c10f9e53be4335eceaacd0f842216` |
| `raw/photocraft-60.jsonl` | `80f9738067aa533a0a994bda6cbaf2d282cfe01a` | `d88f33ebf7524e99aeb6318a264d3e854ee809d45359470ffffdf85d9f4b96d3` |
| `raw/photocraft-67.jsonl` | `c19cc7ec1304657a3d9877acdcd63ab2a382bdb7` | `9020ac35b643e13ae541ac77f41e9dcf8a1564075837ac7e2403a4604af055e8` |
| `raw/photocraft-dependencies.txt` | `d6d4994dcc4d63af30b55afcafecc2a08fdd9ccb` | `84260c65906a822056332192feae82498b4c692cab005c4ceb2440fdf40fddc6` |
| `raw/postgres-verifier.log` | `033e5ff808ba9c7c4fca69e3854907a1fa08e731` | `96e8c0fced9536c5a4d4ee49c76e762fe5451139714d1cb730d40f59b8d319fb` |
| `raw/safari-export.json` | `482afd191621a2492fa706061d3165896ba3231b` | `6ec27a0245d728fc9d86d62eae9e9a11aafd2924134b94d3284357546298e756` |
| `raw/safari.json` | `b41d71aa77a6e56b7d1217252b22872d4d162a62` | `2c80bb1025739f39282c2868e4e2c5387592d68ba18c55785b1f344febf6983e` |
| `raw/shortcuts-dom.json` | `c7e8aa0345e832ba5f2370ec3ee0b177d56526ce` | `c61c0aa7237063bca81df0f5a6185d27ece8fed0a3478694983b0055c92f8303` |
| `raw/swiftshader.json` | `c8708b9667a63bdd8443a0ca38067bb96d83824e` | `e68e67ceed1ef85375b20587661d9cbc715eab4a56a30bbc7a01bf7adc4edba6` |
| `raw/viewport-metal.jsonl` | `0fb228a07e71877cc9a65038c751d032f5bd64a4` | `9469ecdb0e01011a2e963cfa6e6b7175852add6be8008c16308a81714da286c2` |
| `raw/viewport-webgl2.jsonl` | `edaf55e05bdc450ed841cbcfb33dea90ca2a2ef0` | `494a155b1372fa5d671e985a47fd975e9af8e2d968fa1f135889c88f3ce7ee68` |
| `shortcuts.md` | `3391a1f03dc8abede5161909d2408c56f99cfb72` | `5190581b54948234a9016eb380a07fbdc1bf0f68aaf41007c5e9187f183f998a` |
| `storage-gc.md` | `95541b05baa547b4f9ebe10379a6a506ca82991f` | `cbadb99ba3025839b1816d535277be57cfbff8e64dc0d65eacaf2e6a7fa84cc2` |
| `webgpu-compositor.md` | `46a18f2e9356baac8337514146252e979f36a545` | `11c6e9d61fd091392805518b95c5d06a37c9d06186df1408d3c127ec14cbbb6d` |

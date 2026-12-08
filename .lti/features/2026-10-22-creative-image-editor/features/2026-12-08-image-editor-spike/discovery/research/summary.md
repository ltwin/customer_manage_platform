# I0 实测结论与 Owner 待决项

冻结基线 `d7914759cea1f1b54a5e499107dfc4d5df745015`，子项 UID `5bb555d6-4c99-4557-a813-a4a007660c70`，绑定父 Epic 设计 v1。批准规格共有 11 项任务。下表列出各项技术建议；本次三项实施验收决定另列于表后。

| 父 Epic 问题 | 可落地的建议 | 实测依据与代价 |
|---|---|---|
| #1 分块、持有与编码 | A2 专表外置不可变清单，默认 512，直通 deflate，脏砖落 OPFS；每版保留像素面与蒙版面 | 20+20 面的根快照约 3.6 KB。独立 PG17 测试恢复了 40,960 个槽位，最后一个文档 purge 后仅释放一次额度。代价是新增每版持有、GC 谓词与去重迁移 |
| #2 着色管线 | 原生 WGSL 作为 2D 首选，单 pass 4 个采样纹理，独立路径守卫 | 27+5 执行矩阵、两种块边长零差。TSL 的八个核心/组用例亦有全像素对照，故保留替代路线 |
| #3 WebGPU 门槛 | 首期编辑要求 WebGPU；WebGL2 预览可行 | 真实 ANGLE/Metal 的 8K 视口可交互，七档 alpha 读回正确。切后台 rAF 停止，恢复后像素仍在。完整 WebGL2 编辑等价需要另行验收 |
| #4 交互和 PS 阈值 | 先以 60–67MP、最多 20 层实测范围定 AC-7，PS 2026 三个哨兵先标定 | M4 Pro 的 GPU、CPU 纹理预算与 rAF 时延分开记录。PS 完整矩阵和 PNG 正负向测试已归档，最终误差容限由真实 PS 输出决定 |
| #5 PhotoCraft | 维持浏览器原生分块内核 | 仅引擎的 WASM gzip 16,891,477 B；同源照片 10/20 层 flatten 为 3.38/6.41 s。读入、笔触及线性内存已有独立 JS 调用实测 |
| #6 导出及 320 MiB | 保留硬上限与作用域校验，提供降分辨率重试 | 高熵 10240² PNG 为 419,539,467 B；部分有损编码也会先耗尽编码器内存。后端上限、超限清理及 JPEG 重试已通过 |
| #8 浏览器快捷键 | 各工具保留可点击入口，采用候选键表，正式功能体验时修正实际冲突 | 29 项 Chrome DOM 路由有回执；Owner 物理抽测正常，具体键位和模式未记录。Edge 待测 |

**实施验收决定。** Owner 在 EURI-5 评论 `01a25473-3933-7167-9639-bab485fc4ad9` 接受 Safari 27.2 的实测结果。Safari 26.x 未测。任务 4.2 按物理抽测通过，29 项 Chrome DOM 回执作为独立的自动化证据；剩余键位在正式功能体验时按反馈处理。任务 5.1 按新增告警为零验收。

**交接材料。** `storage-gc.md`、`webgpu-compositor.md`、`perf-export.md`、`photocraft-wasm.md`、`ps-baseline.md` 与 `shortcuts.md` 对应六组实验。`raw/` 保存测量输出，`fixtures/` 保存来源和可重算哈希，`ps-reference-kit/` 保存参照套件。`prototype/README.md` 为重放入口。`epic-revise-draft/` 中的 design/contracts 保留冻结 v1 作为合并基线，另附 proposal/roadmap 增量。结案并选型后由 Architect 按最新主干逐项合入，办理 epic revise。

## 冻结基线与门禁

在干净的实施提交 `1776101ecb4e609308409434eaf5f2b8a5d20044` 上，backend-check、frontend-check、frontend-test、generate-check 全部退出 0；Go lint 和复杂度均为 0 issues，前端测试 1493/1493 通过。运行前后 `git status --porcelain` 为空。相对批准 SHA 的 backend、frontend、api 和父 Epic 五个根文件均为空差异。父子登记、子设计绑定 v1、in-progress 与首次 apply 的 snapshotRef 均已核验。

**基线告警比对。** 前端 lint 输出 26 条 warning。将冻结批准提交的 frontend 解包到隔离目录，用相同 lockfile 工具链重跑，26 条诊断的路径、行号、规则与正文逐条一致。两次 frontend 树 OID 均为 `937ba259f8531f5a4b443304a3bc9459b86b9245`。本次穿刺新增告警为零，26 条既有告警保留。

## 第 1 轮审查返修

返修起点为 `15c6719d0d4dbf51621cda6b1d975e395607d4c4`，对应 EURI-5 审查评论 `01a2547d-3d77-79f3-a6c9-e6a6ea3d8e6a`。

| 项 | 重放结果 | 原始证据 |
|---|---|---|
| B1 恢复 | 修订 1 与 3 的全部 40,960 个槽位逐行一致。每种单面错根都产生 2,048 条差异，全写成蒙版的变体失败 | `raw/history-restore-r2.txt` |
| B2 失效 | 跨四砖改写底层后，两个预热 mip 仅重画受影响的 1,600 / 400 个像素，柔光与曲线输出与独立全量参考零差。漏失效对照有 400 个错误通道 | `raw/invalidation.jsonl` |
| B3 交互 | Chrome 和 Safari 27.2 实测曲线、色相饱和度、25%–200% 缩放，以及每笔五块的整批确认。建议 AC-7 分开验收 25% 含换砖 p95 ≤ 220 ms、其余三档 ≤ 125 ms、两种调整各 ≥ 50 FPS、整笔回环确认 p95 ≤ 100 ms | `raw/interaction.jsonl`、`raw/interaction-safari.json` |
| B4 PNG | 两份 60MP 和两份 104MP 分层导出均由最终文件独立解码，逐像素 RGBA 零差，透明处隐藏 RGB 保留。两档最终文件损坏均被拒 | `raw/layer-files.txt` |
| B5 重放 | Metal 运行器在退出前校验关键证据。正常报告通过，移除恢复或 TSL 数据、清空接缝、注入误差等九种变体均退出 1 | `raw/metal-replay-r2.json`、`raw/metal-verifier-controls.txt` |

## 归档重放和对象清单

重放命令见 `prototype/README.md`。表中 Git blob 与 SHA-256 覆盖本研究目录，摘要自身除外。

| 相对子目录路径 | Git blob | SHA-256 |
|---|---|---|
| `epic-revise-draft/contracts.md` | `a7c89878056bf2344196ea689a2a21391e6e1dce` | `3a819cbd9c13309b2ef2fd88e631011bdf2f73a69eeb0d5b9e6ee5699d4ba673` |
| `epic-revise-draft/design.md` | `c346ae0d54d50575d085f3eb4908ecda9802d698` | `1862119fda53bd30b96f6ae40ece3a6022a28157f5459ee9f36677416344735c` |
| `epic-revise-draft/proposal.md` | `c007652a88f2dfc61c72601c2e71dabad97e637c` | `8113d1dade651e241a44316587a5f4418324a2df02c715e06b92a6a12011f79e` |
| `epic-revise-draft/roadmap.md` | `e95ae74571176bc3bc2cb60cbdef2c25fbadf21d` | `b19055ecc5bafb3124c36364cd5d795d97f8d5f3914d54295702ea61f5e399fc` |
| `fixtures/generate.mjs` | `52742b932afea6e931aa449bf85d9f194f912cae` | `65eef39bae377fbc40283aa97419f485212d26027567e7d1115d6093b07811b1` |
| `fixtures/photos.py` | `34ec8151d50f7d3a36d7f3bebeacc5085d993a31` | `52b4bb87221859249887ba2bff60378fe4688ba0e272bf373422712dac6243cf` |
| `fixtures/real-photos.json` | `03825a841bcb5d64cd880cd425ef2ac8af443aac` | `65c97894f46f4d0c66345d85b349898b0fd1d5450f54ecefdc74f43e2a30e3b5` |
| `i0-spike-redteam-review.md` | `b9185675cc5e6719a55770c2a0a0e9a97d3ad6f0` | `937756e2a0c9073b0cdf01c5897f4466b7f5e2a4e9fb2eecb13721b0b4edc446` |
| `perf-export.md` | `431bee0192ad0858864aa12241ba53250ef90213` | `c0d4484bbfcb7ad3eb916d45a224d525438b17c7342ada1d126023db45878db4` |
| `photocraft-wasm.md` | `fa43a2d9ec1acb7af2be7d2ce14a984863789112` | `e3404b08d56362ff6617aa419254634b3a7af93b4c194a407e4ae4db20d743ef` |
| `prototype/README.md` | `bf1930d274a19af93a9dccb93f79f0b03a031162` | `ac14e15055fd1e9f7025e88d1476f7494db22b6dd6dea5cad8a664c3c9ae17ae` |
| `prototype/browser/bench.js` | `2e6fbee185b8c7178d53403a35bf8c81f551feef` | `d218d61277d316b9999e1ed137cf61c4c4013774ea1d9769b8dc6814619d550c` |
| `prototype/browser/composite.wgsl` | `252b04e398c158bbc49db38ac134a286f8cacae2` | `c346e9bd1d239da2a88456ff84c4083dc8a6c01198c89586061d91ecf5c6d51d` |
| `prototype/browser/export-worker.js` | `d9653f8d2edfa545bdfea443c6f33b406402f3b6` | `b231b182f9502973ce7f12218b12f0b1e0751619895cb7d4aa41c5def50e5e64` |
| `prototype/browser/exports.js` | `d6600e3790de53ea80e2610db0471bb5807cf2e7` | `86ba9f11e6413403111acc812b57972eae8b4991b9dbc057d22017eb44a4a067` |
| `prototype/browser/seam.js` | `14ca9f288ffba35dfaf87ce0b0678df84d4b3e9b` | `a4b1cf6d08dfdf9d2ebe921dcdc352d67a2883bb1544f757c92aea462ad28e2a` |
| `prototype/browser/seam.wgsl` | `5d9c391f93ab58aad174e73e9317b1b475fff814` | `457e7cabf0d34cff496fbfdfdb174028a174dcb1bf155e2bea542122f092aacc` |
| `prototype/browser/shortcuts.html` | `38b74362efc456c14258459eef191f62b4215563` | `b2cab5c687143ee18d2b95c3fe374750e66ddde0e2cd45fd23b2ce555cd01913` |
| `prototype/browser/tsl.js` | `37e155a95a1f4717b68918abcb8e73e986ad48e1` | `94df6504895bf9e77a1eac8c8ccd2503cde5bdecaed693cfdfede6dd0a577e9a` |
| `prototype/browser/viewport.js` | `8bdf992047efbfedc553eb57f6e3842ae54da293` | `fd96824a47ccfcb697dbb95b73f3112bd2929844129874805eda6168bc09669d` |
| `prototype/browser/webgl.js` | `05d96c3abf93c6ead08b826b5c1b809a271bf4ab` | `994a6d72d4fa8d3ac4d66901e13d3dccf05c3fc4fd417c629461b01afcf1fcf2` |
| `prototype/browser/worker.js` | `3863690a1758422a0246052cd4a6591f24596f6d` | `641499266fb81a199654ac3a11f1da06eb2bded514a1ff831bd576a01b1e7922` |
| `prototype/compare-files.py` | `8a31cfa92287df7afcb15e1a7dbc81bda1b571bc` | `068981981ace101ea0e059bc59bad82f19971091624e2c6184c132d1753f5959` |
| `prototype/go-storage-spike/capacity.go` | `0cd6d0325857f7851b102caeaacbcd33a06330cf` | `e6b55906819eeb04e88a89800aaea62d520863c79cbf75d75bc1b0d295c3386b` |
| `prototype/go-storage-spike/capacity.json` | `a38539d74f83012e5b8dc43716f8badb41b4db1a` | `ebe467f759c0f48b8c6729799d045a51d5bb176d25b7afeef43224290ba6a26c` |
| `prototype/go-storage-spike/capacity.py` | `d9f7019c52e0e36d4dcfd76cfbc1521f2f79e22d` | `3738ffc19cd848b8aef3be13e73e79e15214d20b2c14701712d4b23a21e10e59` |
| `prototype/go-storage-spike/export_test.go` | `e4d16d3d973289bc3cac35cd4870e08d535dae1b` | `0ecd6ffc4676e59570877090b58d4d7839b8d5c14cda77bf4e233e9de307ff3d` |
| `prototype/go-storage-spike/manifest_test.go` | `df6f376af86a15d0f495cd61eaab33d0c112de54` | `5ec0c80b38a60ddadd4c03861f1e17094ef6ad174710f179836191f63e93bcfe` |
| `prototype/go-storage-spike/replay.py` | `1ee4f51ad4bc1a92fa61d871d9feacf4205bd3e2` | `f8893af0b66b37989f2d4c00afe2ebc7786d21fedee9344e98ef895754045fd1` |
| `prototype/go-storage-spike/verify-export.py` | `528f52b66b8f971280325389c823d0234f6505f6` | `7ef0906a4373db8290e9e979bb38cc08db18766c3ca8106381c2eadb6923d2c1` |
| `prototype/lookup.mjs` | `394fb8262285717d0bbeb9eb49bd4848dd42a94b` | `29355f79fb587ebf14d561f392a8c22c2a68e3807cfa1fa55a7ae53eb0aa0511` |
| `prototype/run-browser.mjs` | `3c10b5c39a37f15674d9ab4c5646c1342c6bb776` | `b7a656a1c22efb3b0f5e6d9820fb58dee777065f6bad11ba584eb26ad002a65f` |
| `prototype/safari.mjs` | `33ffe2f3d052365c7230608bc68057d9e3e0082c` | `7abeecf2515281717933cec41eef976919a8b9675ec3c479813c93d401c5604c` |
| `prototype/verify-metal.py` | `41e68faf3679cfe7e9d9984d745e65c935aad4ee` | `1e9524181ce592810903a1e084d7a4a4a85096adf9d45727f78a89fb262956a4` |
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
| `raw/history-restore-r2.txt` | `78a9435e4c2ac2677e083080a32d33b9b7bbfad0` | `ed57fc2ae45f383b7f684f93cbc5cd0c81d2b43f72bd886510ad036b364e187f` |
| `raw/interaction-safari.json` | `b1b33ab8bd4b8398af5897e7e145d777e4e28290` | `9e55f6676c534c7407c258e0287dcd9e4488ce3ef4572f2d1c33c695e793734b` |
| `raw/interaction.jsonl` | `7229ddad42e18c7195a6aefed47c12a92344e4e5` | `e37b5dfb43d61597696655a59fbf6e0248dc01e453ae05bed7d0900f477e227b` |
| `raw/invalidation.jsonl` | `29256cf72d53f40b142448192e3e4fbfb53a3745` | `7ffeef09a719004ce9894d143306004d4938b901e54976f5b6892377778aa870` |
| `raw/layer-files.txt` | `819f1e8b80d5b7c05215312e4601192a47018b38` | `144268593ee611b8d8cf8b8fa63a3e0e2aee502ee9ed9be13fdd9d84b122b310` |
| `raw/lookup.jsonl` | `c3b4f32eb44f71a89f5ab5997b948b8ecf217001` | `76bfacf607d7dce1264cd584fb552233b62c10f9e53be4335eceaacd0f842216` |
| `raw/metal-replay-r2.json` | `0ac44880002063edc575acde747341e4e16b23f3` | `8e48660bbc5f222ecd113ca14d6323118a61b8751e077fe3025d705dbb664c6a` |
| `raw/metal-verifier-controls.txt` | `6fd70533bd406468a0baef60300df8880f42c711` | `3d921af74e6e07de09ff5bdbc61769fa74340f2c5ac9663aab1d57a7c210fa12` |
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
| `shortcuts.md` | `00a30187bdb78bc4be28861982d775584d9c94c8` | `5964537100a9d6c38da03d1d471f5e08e918dfd7595db3072faf26b26d3defa5` |
| `storage-gc.md` | `4812946ee838a453d62fcdc8571b4c20c4723c0b` | `58c1001a98f7c4fa8cd1477a9818d60e298aa6aa5287c189f34c2a49cf329a3a` |
| `webgpu-compositor.md` | `fdac457fff80591fa277d58d9d322c4ac86e5959` | `c461953a2bcc0d5716049222653452b7041c090e3613eb395c2ef89f0273ffeb` |

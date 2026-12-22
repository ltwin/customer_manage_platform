# D1 与图像编辑器 I5 的接入说明

适用于 `codex/cg-composite-m0-0-batch1` 的开发开关。立项基线为 `bcc3591e`。父级 v1 的[两个交付条目](../../../contracts.md)由父级管理。这里记录这次落地的协议值、代码位置与共享条款的合入顺序。尚未改写已交付的全局契约或关闭 I5。

## 试用和退回

1. 在隔离开发库上按项目流程依次应用 `0104_creative_image_selection` 和 `0105_creative_image_materials`，同步更新服务端、媒体处理进程、助手执行进程和前端。先验证本地媒体处理队列可用。旧服务端不能与新写端同时写同一库。
2. 只在参加联调的服务端进程设置 `CREATIVE_IMAGE_MATERIALS=1`，默认关闭。新页面按文档完整读取中的 `image_materials_enabled` 开放操作。已保存目录在关写时仍可查看。旧文档打开或浏览不会新建目录。
3. 打开画布中的分层图像，在右上角点“工程素材”。工程、画布、资产库和设定图四个页签都可以直接用图。点缩略图看大图，点工程项的名称查看来源、修改描述或换图。手修版保留基准，普通换图替换来源。检查新版只读，允许对比、另收、采用或保持。
4. 画面选区和素材勾选可分别从本条消息移除。点“核对上次保存”会重放原键、原时间和原请求。核对入口保存在本次编辑会话中。关闭该会话后先按最新文档和历史核实结果。不会自动换键重发。
5. 退回时关闭开关并刷新，保留能读写扩展的版本。已有目录的工程允许普通绘画、恢复和安全读取。不在带历史的库上执行降级。上线与人工签收单独决定。

## 同一张图的三种用法

| 想做什么 | 怎么用 | 结果 |
|---|---|---|
| 放到画面里 | 拖到画面，在落点调整大小和角度。点“置入”或拖到图层面板则居中。工具栏“置入图片”也能选已有工程图片 | 一次一张。已有画面按 Enter 确认，Esc 取消。未定尺寸的空稿按第一张原图确定画幅。确认后是可以编辑、撤销的独立像素层，不跟随素材换版 |
| 让助手看这张图 | 拖进助手面板、拖到顶栏助手按钮，或点“引用”。宽度不够时自动切到助手。点引用右侧的 × 可单独移除 | 图片先放进草稿，点发送才按普通图片引用处理。需支持识图的模型。没有自动生成、改图、收录或发送 |
| 为以后改稿留图 | 跨来源勾选，点“添加到工程”。也可保留“已选 N 张素材”标记并委托助手收录 | 勾选给助手的是有序素材清单，可独立移除，不默认附上图片。确认收录只写工程目录 |

前两种用法都无需先勾选或收录。设定图按拖出的那一个视角取图。拖放只在当前页面内传递短期标记，原图按固定修订读取。松开在无效位置不会置入或引用。已勾选的批量操作不会随拖动而清空。图像选区仍按 I5 的规则由指令决定用途。

## 合入顺序与共同维护的接口

工作树以 `c13859b0` 上主检出的 I5 开发快照为输入，包含 50 个当时尚未提交的接口、实现与测试文件。主检出没有被改写。合入前先对齐 I5 的正式变更，再在同一基线上合并 D1。只保留一份 `0104`、选区快照、认领处理和消息入口。若迁移号已被占用，先协调未发布的增量编号。重新生成两份 Go 契约及 TS 类型。

下列是 I5 与 D1 共同维护章节的修改依据。合入时由图像编辑器统一组织完整的 `MODIFY`，与父级的两个 `ADD` 一并核对。未获批准前不能以本说明替换已交付契约。

| 对应章节 | 需要保持一致的行为 | 本次实现 |
|---|---|---|
| [通用文档](../../../../../contracts/data.md#通用文档)、[图像文档](../../../../../contracts/data.md#图像文档) | 仍用 `schema_version=1`。分开计算原生载荷与合法定长目录头。图像目录和实际图片分开持有，历史补偿按实际条目求交 | `creativecontent/image_payload.go`、`creativedocument/command.go`、`creativeimagedoc/materials.go`、`material_history.go` |
| [读取文档](../../../../../contracts/api.md#读取文档)、[读取文档旧修订](../../../../../contracts/api.md#读取文档旧修订) | `image_render=composite-v1` 继承 `paint-v1`。完整视图给 `image.composition.materials`，单元视图给 `image_units["cg:materials"]`。从无到有、完整回退或差分不足须全读 | `imageType.View`、`readImageDocument`、`ImageSession.syncFromServerInternal` |
| [提交文档命令](../../../../../contracts/api.md#提交文档命令)、[图像文档命令](../../../../../contracts/api.md#图像文档命令) | 工程素材单独提交。首次显式比较空单元和文档基线。原生图层命令不重写目录。单项失败返回从零开始的 `details.entry_index`，整批错误无序号 | `material_commands.go`、`creative_documents.go`、`CreativeImageMaterialPatch` |
| [图像文档客户端任务](../../../../../contracts/data.md#图像文档客户端任务)、[图像客户端任务](../../../../../contracts/api.md#图像客户端任务) | 两个认领队列在占用租约前判断实际修订的能力。写任务还校验当前头。快照任务只给发送页。客户端命令与草稿保留原读端能力 | `ClaimImageJob`、`ClaimImagePreview`、`page_selection.go`、`host/execute.ts`、`pixelDraft.ts` |
| [图像助手工具](../../../../../contracts/api.md#图像助手工具)、[图像文档分支](../../../../../contracts/api.md#图像文档分支) | 新消息按需获取，旧的持续限改继续生效。目录读取证明不授予图层编辑权。运行清单以 `{kind:"unit",unit:"cg:materials"}` 定位原动作 | `creativeagent/image_context.go`、`image_materials.go`、`creativeimagedoc/agent_material*.go`、`agent_ledger.go`、`run_decisions.go` |
| [导出图像文档](../../../../../contracts/api.md#导出图像文档)、[图像文档模块](../../../../../contracts/architecture.md#图像文档模块) | 目录不参与可见图层指纹。保留预览实际渲染版，真实画面仍未生成预览时保留原待办 | `fingerprint`、`pictureRevision`、`ImageEditor.tsx`、`actions.go` |

## 消息和工具对照

- 进助手正文的图片沿用 `instruction_segments[].type=content_ref` 和原有外发检查。草稿里的 `mref_` 键用于分辨同一图片的多个名称。输入框、拒绝后恢复和排队草稿按引用保存名称，实际指令只发 `content_revision_id`，不发本机键、媒体地址或整张设定卡。消息历史仍由原服务端内容修订解析。`image_context.material_selection` 专供勾选清单。两者不相互转换。

- `CreativeAgentRunPayload.image_context` 仍使用当前画布内的文档、已同步修订、图层和目标面。可独立携带 `selection_bounds` 和原页保留的 `selection_snapshot`。只有外接框时不能代替精确蒙版。旧 `selection_input_id` 继续按原限制校验。
- `materials_version=1` 表示本轮页面支持 D1。目录存在时携带 `materials_revision`。可选 `material_selection` 按位置保存 1–256 项。已有条目提交 `kind=entry`、条目及图片 ID。待加项提交 `kind=candidate`、新条目 UUID、图片 ID、名称、来源和可选描述。不据此默认向模型附图。工具形状由原运行的上下文决定，恢复旧运行不能增加工具范围。
- `get_image_selection` 通过原标签页按需取 R8。缺省 `usage=reference`。查阅不安装写入限制。需要工具选区时显式 `select(shape=shared,input_id=$shared)`。D1 在单次顶层调整上可给 `edit_image_doc` 传 `limit_to_selection=true`。只有明确的持续委托使用 `limited`，重试、后台和换工具均不可扩大。纯目录及纯目录撤回不请求选区。只有目录推进时用 `selection_revision` 找回原页快照，仍用实际任务版暂存和确认。
- `read_image_doc.materials` 空对象列目录，`query` 检索名称与描述。按目录修订和条件续读 `next_cursor`，每页至多 48 条且服从本次字节预算。摘要可能缩短，详情按稳定 ID 取。精确查找时 `entry_id`、`selection_index`、`node_id`、`asset_id` 四选一。选图位置和卡片 `view_index` 从 1 开始。查新版用 `check_source`。卡升版要重新选视角。仅在允许查看时显式 `include_preview`。
- `edit_image_doc.operations` 内只给一项素材操作。已有条目可以和待添加图一起发送，位置由消息顺序确定。只有全部为待添加图时，整批收录才用 `put_image_material` 和 `use_selected=true`。部分选择用 `entries` 和 `selection_index` 或 `candidate_read_id`。候选读取凭据必须来自同一运行、同一读取版本、实际交付的较早步骤。改名不重传版本。移除用 `remove_image_material` 和已读 `entry_id`。单项失败用原请求的零基序号。成功回传实际版本、动作、项数，小批另带条目 ID。
- 有画面和目录的混合运行仍走原运行决定和确认。个人历史使用 `history_source_revision` 和真实修订的 `restore_units`。同条目有未抵消的争用时整步拒绝。读历史不会给已撤权图片补回展示权限。

## 容量与恢复

每个目录最多 256 项，名称去首尾空白后 1–200 字符，描述 0–2000 字符。目录正文编码上限 768 KiB，普通请求仍限 1 MiB。两项上限分别检查，长描述可能先触及字节上限。旧画面仍有原来的两个 512 KiB 校验、512 层和每版 40,960 个槽。每版按实际图片 ID 去重，只有目录变化才新存正文。禁用写入不会删除历史持有。

无目录的普通新稿沿用原生绘画协议。有目录时 OPFS 草稿 v11 保留新读取能力，笔迹日志不逐笔存工程目录。旧草稿按 v1–v10 原有规则重开，未知版本不覆盖。目录命令未作为离线绘画落盘，当前只在文档可同步时保存。旧页面碰到无法解释的扩展返回 `426 image_reader_upgrade`，请先保留本机草稿，换兼容页面继续。

# D1 旧稿与工程素材详细设计

## 继承的设计

继承 cg-composite v1 已绑定章节。采用 [落地方案](../../discovery/research/m0-0-d1.md) 的实施顺序、技术取舍与 [目标契约](../../contracts.md)，对应已确认的三项决定、十项复审和四项收敛。

## 领域模型与业务规则

图像文档拥有可选的目录。不可变目录版本通过一个集合单元与画面一起保存，按条目 UUID 定位，图片用实际修订持有。原始版本、衍生基准和可选来源新版分别保留。只有主动采用才会改变使用位置。无目录、空目录、非空目录与损坏状态分别处理。

## 模块职责与协作

手工和助手都调用图像领域操作。公共文档负责回放、锁、预期版本、提交和历史。图像领域按读端能力解析、校验来源、重建实际引用并记录变更。面板、助手、页面任务及预览共用真实修订。I5 选区位置与精确覆盖沿用主线交接，发送时的素材位置另行冻结。

## 关键机制

首次收录同时比较空单元和文档基线。一次多选只写一版并记录一次动作，失败按原项定位。个人历史和运行补偿按可信原动作逐项校验，保留其他条目与笔迹。旧端按任务实际读取的版本协商。纯目录操作不取蒙版、不驱动画面预览。实际采样的依赖在文档锁内检查，见 [读写反例](../../discovery/research/m0-0-d1.md#真实使用过的输入)。

## 接口与数据契约

扩展父级的图像合成扩展与工程素材、图像合成工程素材命令。沿用图像编辑器 I5 的选区协议和已有文档命令，生成 Go 和 TS 两端类型。新关系按 ADR-008 显式维护。技术验收与实际归档分开。

## 挂载点

| 位置 | 动作 | 说明 |
|---|---|---|
| `api/openapi.yaml`、`backend/internal/platform/httpapi/`、`frontend/src/api/schema.d.ts` | 扩展 | 读端、选区和素材命令、回执 |
| `backend/internal/platform/store/`、`backend/internal/creativecontent/`、`backend/internal/creativedocument/` | 扩展 | 目录、容量、版本前提和持有 |
| `backend/internal/creativeimagedoc/`、`backend/internal/creativeagent/` | 扩展 | 原生编辑、双队列、历史、工具和权限 |
| `frontend/src/creative-image/`、`frontend/src/creative-canvas/editor/`、`frontend/scripts/` | 扩展 | 面板、助手、草稿与接手验证 |

## 验证与交付

[32 项复验单](../../verification/m0-0-d1.md) 逐项记录范围和限制。真实 PostgreSQL 事务、接口及助手分发使用可控输入。对比浏览器、旧稿重开与容量，先安装兼容读端再开写，关闭新写仍须可重开、画笔保存与恢复。具体像素创作效果依 I5/D3 分工复验。

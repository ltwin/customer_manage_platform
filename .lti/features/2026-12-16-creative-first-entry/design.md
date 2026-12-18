# Design: Eurika 创意空间主入口与 CRM 分离及全站视觉精修

## 设计上下文与关键决策

本设计落实 [proposal.md](proposal.md) 与 [specs.md](specs.md)，沿用[调研与方向](discovery/research/creative-products.md)及两套定稿交互原型——主站创意空间原型 [docs/prototypes/creative-first-entry](../../../docs/prototypes/creative-first-entry/index.html)（v7）与 CRM 经营台视觉统一原型 [docs/prototypes/crm-redesign](../../../docs/prototypes/crm-redesign/index.html)（v1，含 Owner 2026-12-18 拍板的全部边界结论）：

1. **全站统一落地 Kettu + Lovart 风格视觉与交互精修**：覆盖创意首页、登录/注册、项目页、资产库、画布编辑器、**CRM 独立外壳与全部 6 大经营内页（仪表盘、客户列表/30 秒建档/档案详情、订单管理、档期日历、套系管理、跟进提醒）**以及共用账号中心；CRM 业务内页仅做样式令牌、浮起纸面与无侵入自定义下拉/分段控件升级，不改动其业务规则、状态流转与数据口径；3D 场景引擎（`creative-scene/`）与分层图像编辑器核心引擎（`creative-image/`）仅做入口衔接与暗房主题边界隔离，不重写其核心业务流程。
2. **全站（含画布编辑器）默认深色并支持切换浅色**：取消 `.cc-workspace` 的强制深色锁死，在全屏画布顶栏补齐桌面与移动端均可触达的主题切换入口；通过双主题语义令牌与主题响应绘制保证浅色画布下点阵、连线、节点文字、小地图与浮层清晰可读，同时确保 CRM 全套经营内页在深浅双主题下与主站 100% 视觉同源；对 3D 场景编辑器、分层图像编辑器与图片查看器左侧舞台显式加装暗房作用域隔离，避免混色崩坏。
3. **桌面端主容器采用「沉静桌面 + 8px 外边距与 14px 圆角浮起主纸面」**：非全屏工作区（创意首页/项目页/资产库/外部助手/CRM 全部经营页/账号中心）在桌面端呈现深沉底板 + `8px` 上右下外边距 + `14px` 圆角（`--r-sheet`）浮起主纸面；全屏画布页（`/creative/canvases/:canvasID`）与移动端自动铺满视口。

### 最高实施铁律：原型仅作视觉参考，严禁改动或删减既有业务逻辑

在进入 `tasks.md` 与 `lti-apply` 迁移全过程（含跨会话或子代理协作）时，以下三条原则优先级高于一切视觉重构细节，违反任一条即视为验收不通过：

1. **原型只定义「长什么样」，不定义「怎么工作」**：[docs/prototypes/creative-first-entry](../../../docs/prototypes/creative-first-entry/index.html) 与 [docs/prototypes/crm-redesign](../../../docs/prototypes/crm-redesign/index.html) 仅用于校准色彩令牌、Desk+Sheet 空间层次、圆角/细线、深浅对比、克制语义色阶与微动效手感；**严禁以任一原型的 `app.js` 为蓝本重写、替换或简化正式前端已有业务代码、状态机、API 调用与数据流**。
2. **非本需求范围的既有逻辑零改动**：除本设计明确列出的增量能力（`/` 访客首页与保稿登录、`/crm/*` 路径分离与兼容、账号中心来源返回与术语规范、全站深浅双主题与 8px/14px 浮起纸面、CRM 经营内页视觉统一、自定义弹层替换全站原生 `<select>`）外，**不得改动现有代码的业务规则、API 请求/响应语义、表单校验、快捷键绑定、权限控制、撤销重做、单窗口离线日志、并发收敛与 CRM 数据口径**。
3. **原型未覆盖项 100% 保留，绝不因演示省略而丢失**：凡是原型未涉及、折叠或仅以 Toast 占位的正式页面与交互——包括但不限于画布编组/裁切/压缩、视频生成（全能参考与首尾帧）、文档节点、3D 场景编辑器、分层图像编辑器、角色卡创建与多视角管理、资产导入/去重/批量整理/回收站恢复、创作助手消息排队/插队/停止/后台任务/历史引用预览/外发撤回、外部助手接入引导与断开、CRM 客户档案/头像/合并重复/私域账号/订单状态推进与收款应交日/档期冲突预览与夏令时重影时刻/转场缓冲/未来空档/套系定价/提醒扫描/经营规则/每周可约时段/Telegram 绑定/数据导出、旧策划工作区/现场模式/公开分享等——**必须原封不动保留其全部入口、代码逻辑与测试覆盖**；视觉迁移仅通过样式令牌、容器外壳与无侵入 UI 包装完成。

### 关键架构取舍

| 议题 | 采用方案 | 备选与放弃理由 |
|---|---|---|
| **旧经营地址兼容** | Canonical CRM 路径统一为 `/crm/*`，`App.tsx` 显式保留 6 条旧前缀（`/dashboard`、`/customers*`、`/orders`、`/calendar`、`/packages`、`/reminders`）挂 `<LegacyCrmRedirect>` 一次性 `replace` 重定向到 `/crm/*`，完整保留 `search + hash` 并透传 `location.state`；同步更新 `CalendarPage` / `pages/calendar/urlState.ts` 兼容 `/crm/calendar` | 在 `<Routes>` 双挂载两套业务页面 → 导致两套 canonical URL、导航高亮分裂、刷新与书签不一致；移除旧路由字面量则违背兼容性与 `prototype-contract.test.mjs` |
| **全站主题单一写入者** | 抽离顶层 `ThemeProvider` + `themeStore.ts`（`frontend/src/theme/`）挂在路由树之上，成为 `od-crm-theme` 的**唯一写入者**，与 `frontend/index.html` 同步内联读脚本协同实现零首帧闪烁；缺省解析由 `'light'` 改为 `'dark'`，支持 `document.startViewTransition` 原子切换并自动降级；`index.css` 直接承载权威 `:root` / `[data-theme="dark"]` 核心令牌块以避免层叠互相覆盖并保持契约测试兼容 | 继续将主题留在登录后才挂载的 `AppShell`，或单独引入 `tokens.css` 放在 `index.css` 之前被原 `:root` 覆写 → 前者使访客页/登录页无法切换主题，后者引发 CSS 层叠打架 |
| **访客登录与草稿交接（零竞态）** | 抽取共享 `LoginForm` 服务 `/login` 与访客首页同页 `SignInDialog`；访客草稿与待跳目标仅保存在**标签页内存** `guestDraftStore`，严禁写 URL 或 Web Storage；`AnonymousEntry` 与 `RootEntry` 在 `authenticated` 时直接消费经 `sanitizeReturnTo` 校验的回跳目标（消除 `SyncLane` 重渲染抢跑竞态）；草稿仅在**退出登录（`authenticated → anonymous`）或跨账号切换**时清空，匿名登录失败重试绝不清稿 | 在 `setAnonymous()` 无条件清稿，或由 `LoginPage` / `SignInDialog` 在 `await establishSession()` 后再 `navigate` → 前者在密码输错重试时误删草稿，后者被 `AnonymousEntry`/`RootEntry` 的同步重渲染抢先重定向到 `/creative` 覆盖原目标 |
| **认证外壳分层与时区解耦** | `<RequireAuth>` 下新增轻量 `<AuthenticatedRoot>` 持有 `AccountCenterProvider`（扩展 `timezoneRevision` / `invalidateTimezone()`）、全局 Toast 与 `AccountOrigin` 来源追踪；其下并列挂载 `CreativeLayout`、全屏 `CreativeCanvasPage`、`AppShell`（纯 CRM 独立外壳，监听 `timezoneRevision` 重载时区）与自适应来源外壳的 `AccountCenterShell`；`AccountSettingsPage` 改为消费 `useAccountCenter()` 的 `notify` 与 `invalidateTimezone()`，彻底移除对 CRM `ShellContext` 的依赖 | 直接删除 `AccountCenterLayout` 的 `ShellContext` 透传而不改 `AccountSettingsPage` → `/account/settings` 解构 `useShell()` 会立刻抛 `TypeError` 白屏崩溃 |
| **访客首屏包体积零污染** | 拆出零 `editor/*` 依赖的纯展示侧栏骨架 `CreativeSidebarChrome` 供 `GuestCreativeHome` 与 `AppSidebar` 共用；`/` 访客态仅渲染 `GuestCreativeHome` + `GuestHomeComposer` + 静态 `publicSamples.ts` + `SignInDialog`，**不引入** `projectList.ts`、`editor/api.ts`、`HomeComposer`、ReactFlow、3D 或图像引擎 chunk，不挂载 `preloadLinkTarget`/`usePreloadPages` | 直接在 `AppSidebar` 靠 `mode="guest"` 条件分支复用 → `AppSidebar` 顶层静态 import `projectList.ts → editor/api.ts`，仍会把编辑层代码拖入访客首屏且易误触发私有请求 |
| **全站共享 UI 基元与自定义下拉** | 在零业务依赖的 `frontend/src/components/ui/` 新增共用 `GlideScope`、`SegmentedControl` 与 `SelectField`（自定义圆角展开弹层 + 丝绒滑动悬停高亮 + 键盘/ARIA 完整支持），供创意空间、CRM 与账号中心共同复用而不把 `editor/*` 拉入访客或 CRM 首屏；保留 `creative-canvas/editor/Picker.tsx` 原路径并共享同一套丝绒高亮样式，替换创意空间 3 处与 CRM/账号设置 12 处原生 `<select>` | 将共用控件塞进 `creative-canvas/editor/` 导致 CRM/访客误引编辑层 chunk，或引入第三方 Select 依赖增加包体 |
| **CRM 内页视觉统一策略** | 通过 `index.css` 权威表面/细线/单色主操作令牌 + CRM 暗房语义色阶（`--crm-shoot` / `--amber` / `--ok` / `--danger`）配合 `dashboardV2.css`、`calendar.css`、`v1-hardening.css`、`settings.css`、`account-settings.css` 等样式层升级与无侵入 `SelectField`/`SegmentedControl` 包装完成视觉统一，严格保留全部 6 组 CRM 静态测试契约与后端口径 | 重写 CRM 页面 DOM 结构或直接搬运原型 JS → 破坏 `dashboard-v2-layout.test.mjs`、`v1-hardening.test.ts`、`prototype-contract.test.mjs` 等门禁守卫并引入业务回归 |

---

## 领域模型与业务规则

本变更不新增后端实体或数据库表，在前端引入 6 项轻量领域值对象与核心不变量（术语严格沿用 [glossary.md](../../contracts/glossary.md) 与项目规范，全站文案杜绝禁用称谓，统一使用「账号 / 创作者 / 客户」）：

```ts
export type AppDomain = 'creative' | 'crm'
export type ThemeMode = 'dark' | 'light'
export type RegistrationCapability = 'loading' | 'open' | 'closed' | 'unavailable'

export interface GuestDraft {
  readonly text: string
  readonly sampleId?: string
  readonly updatedAt: number
}

export interface AccountOrigin {
  readonly app: AppDomain
  readonly returnPath: string // 同域合法路径，缺省 '/creative'
}

export interface SafeReturnTarget {
  readonly to: string         // 归一化后的站内路径（含合法 search 与 hash）
  readonly fallback: boolean  // 是否触发了异常目标兜底
}
```

### 核心业务不变量

1. **匿名零泄漏与零计费**：`auth.status !== 'authenticated'` 时，绝不发起 `/api/v1/me`、`/api/v1/creative/*`、`/api/v1/customers*`、`/api/v1/orders*`、`/api/v1/calendar*` 等私有接口请求；访客仅允许调用公开 `GET /api/v1/auth/capabilities`。浏览示例、预填文字、编辑草稿均不创建项目、不上传、不外发、不计费。
2. **注册能力 Fail-Closed**：`GuestCreativeHome`、`SignInDialog`、`LoginPage`、`RegisterPage` 统一遵守 `GET /api/v1/auth/capabilities`——仅 `public_registration_enabled === true`（`capability === 'open'`）时展示注册入口与表单；`loading` / `closed` / `unavailable` 均隐藏或关闭注册，登录与 CRM 入口始终可用。
3. **草稿所有权、重试保留与防泄漏**：
   - `GuestDraft` 仅存于当前标签页内存，绝不写入 URL、`localStorage` 或 `sessionStorage`；
   - 登录取消、输错密码（401）、网络错误重试（`anonymous → anonymous`）**绝不清空**草稿；
   - 仅当**已登录态退回匿名**（`logoutSession()` 或 `setAnonymous()` 且变更前 `snapshot.status === 'authenticated'`）或**跨账号切换**（`prevAccountId !== null && prevAccountId !== nextAccountId`）时强制调用 `clearGuestDraft()` 与重置 `AccountOrigin`；
   - 登录成功后 `HomeComposer` 以 **StrictMode 幂等**方式承接草稿预填（且仅在 `sessionStorage` 无在途 `HomeStart` 恢复记录时应用，避免覆盖未完成提交恢复），**严禁自动发送**，创作者手动点击发送时沿用既有账号级「发送前说明与外发同意」（`creative/agent-run` Living Spec）。
4. **默认入口收敛与无竞态回跳**：已登录账号访问 `/`、`/login`、`/register`、`/forgot-password`，或无明确回跳目标登录、`VerifyEmailPage` 验证建会话成功，一律到达 `/creative`，不闪现 CRM，不受上次是否访问过 CRM 影响；存在合法回跳目标时直接落到目标页，不被中间重定向抢跑覆盖。
5. **专用流程隔离**：`/verify-email`、`/reset-password`、`/shared/plans/:token`、`/privacy` 保持跳过启动期会话恢复（`skipSessionRestore`），动作凭证 `#token=` 仅由 `consumeActionToken()` 一次性读取并立即从地址栏剥离，绝不进入通用回跳；`/oauth/consent` 保持独立授权确认流程，未登录携带 `?request=...` 经 `/login` 返回原确认页；`/shoot-plans/*` 与 `/shoot-plans/:id/run` 保持原路径与权限不变。
6. **主题单源、深色默认与暗房边界**：浏览器未保存 `od-crm-theme` 或值非法时一律解析为 `'dark'`；`localStorage.setItem('od-crm-theme', ...)` 全仓仅存在于 `frontend/src/theme/themeStore.ts` 一处；主题切换在首页、项目页、资产库、全屏画布、CRM 与账号中心均实时生效且保留当前草稿与编辑现场；3D 场景（`.cc-scene-editor`）、分层图像编辑器（`.cc-image-editor`）与查看器左侧舞台（`.v-stage`）保持独立暗房变量隔离，不受浅色切换破坏可读性。
7. **视觉克制、CRM 语义色阶与成熟交互零退化**：
   - 在创意空间与登录/注册页，琥珀色 `--run`（`#e2a453`）**严格仅用于运行中状态**（不将琥珀用作装饰/品牌强调）；待确认态使用静白点且优先级 `wait > run`；
   - 在 CRM 经营台，全局 chrome 与主按钮（`.btn-primary`）与主站一致收敛为**高对比单色**（`--strong` / `--on`），消除与主站的视觉割裂；业务数据编码采用克制暗房语义色阶：`--crm-shoot`（`#9ba8e2` 深 / `#4f5d9a` 浅）表已确认拍摄与焦点强调，`--amber` / `--warning` 严格用于预留档期、高危客户关注与转场缓冲提示，`--ok` / `--success` 表可约空档、已收款与活跃健康，`--danger` 仅用于档期冲突、逾期 SLA、流失与危险操作；收入瀑布与渠道矩阵使用中性单色至板岩蓝渐变阶；
   - 全站清除装饰性 AI 星芒（`AppSidebar` 首页改用 `Home`、`AuthPageShell` 移除 `Sparkles` 与 CRM 宣传语、`HomeComposer` 场景按钮移除 `Sparkles`）、霓虹渐变与虚构进度条；
   - 全局按钮按压使用 CSS 独立属性 `scale`（不覆盖 `transform` 居中位移，防止查看器翻页箭头、画布端口与连线剪刀跳动失灵）；
   - 完整保留既有生产画布、资产库与 CRM 全套交互（抽屉单击仅选中、拖拽或显式放入、双栏查看浮窗、滚轮默认自由平移 + `⌘/Ctrl+滚轮` 缩放、节点树双向同步与搜索筛选改名、单窗口离线日志与并发收敛，以及 CRM 全部业务流程与静态测试契约）。

---

## 模块职责与协作

### 顶层架构与主流程

```mermaid
flowchart TD
  Boot["frontend/index.html<br/>同步读 od-crm-theme -> data-theme(默认 dark)"] --> TP["ThemeProvider<br/>唯一主题读写 + ViewTransition"]
  TP --> App["App.tsx<br/>会话恢复门控 + 顶层路由分发"]
  App -->|公开/专用| Pub["/verify-email /reset-password<br/>/shared/plans/:token /privacy /oauth/consent"]
  App -->|匿名专用| AuthPages["/login /register /forgot-password<br/>(已登录 -> sanitizeReturnTo(state.from) ?? /creative)"]
  App -->|"/" 未登录| Guest["GuestCreativeHome<br/>零重型依赖侧栏 + 访客输入 + 公开示例 + SignInDialog"]
  App -->|"/" 已登录| RootDone["RootEntry<br/>消费 sanitizeReturnTo(takePostAuthTarget()) ?? /creative"]
  App -->|已登录 RequireAuth| AuthRoot["AuthenticatedRoot<br/>AccountCenterProvider(+invalidateTimezone) + Toast + AccountOrigin"]
  AuthRoot --> Creative["CreativeLayout (Desk+8px/14px Sheet)<br/>/creative /projects /library /agents"]
  AuthRoot --> Canvas["CreativeCanvasPage (全屏双主题 + 顶栏主题开关)<br/>/creative/canvases/:canvasID"]
  AuthRoot --> CRM["AppShell (CRM 独立 Desk+8px/14px Sheet)<br/>/crm /crm/customers* /crm/orders /crm/calendar /crm/packages /crm/reminders /shoot-plans*"]
  AuthRoot --> Legacy["LegacyCrmRedirect<br/>/dashboard /customers* /orders /calendar /packages /reminders -> /crm/* (保留 search/hash/state)"]
  AuthRoot --> Account["AccountCenterShell<br/>按 AccountOrigin 挂入 Creative(div.cs-main)/CRM 外壳 + 返回来源应用"]
```

### 模块边界与职责表

| 模块 | 职责与边界（含非职责） | 关键接口 / 导出 | 状态归属 | 依赖方向 | 代码位置 |
|---|---|---|---|---|---|
| **主题基础层** | 统一读写 `od-crm-theme`、同步 `<html data-theme>`、提供 `View Transition` 原子切换与窗口失焦动画暂停；**不依赖**路由或认证 | `ThemeProvider`, `useTheme()`, `readTheme()`, `writeTheme()`, `applyThemeWithTransition()` | `ThemeMode` 单源归本模块 | 无上游业务依赖，被全站消费 | `frontend/src/theme/{themeStore.ts,ThemeProvider.tsx,motion.css}`、`frontend/src/index.css` |
| **路由安全与域解析** | 纯函数段级白名单校验登录回跳、归一化旧 CRM 路径、识别日历路径、判定应用域与账号中心返回目标；**不执行**导航副作用 | `sanitizeReturnTo()`, `normalizeLegacyCrmPath()`, `isCalendarPath()`, `appDomainOf()`, `resolveAccountBackTarget()` | 无状态纯函数 | 无上游依赖，被 `App`、`auth`、`account`、`calendar` 消费 | `frontend/src/routing/routes.ts` |
| **访客草稿与登录表单** | 内存托管访客草稿与同页登录待跳目标（严禁写 Web Storage / URL）；共享 `LoginForm` 供 `/login` 与 `SignInDialog` 复用；统一 `useAuthCapabilities()` fail-closed 钩子 | `peekGuestDraft()`, `setGuestDraft()`, `clearGuestDraft()`, `setPostAuthTarget()`, `takePostAuthTarget()`, `LoginForm`, `SignInDialog` | 内存单源；仅在退登/切账号清零 | 依赖 `auth/session.ts`、`api/client.ts`、`routing/routes.ts` | `frontend/src/auth/{guestDraftStore.ts,LoginForm.tsx,SignInDialog.tsx}` |
| **顶层路由与认证外壳** | 会话恢复门控、`RequireAuth` 保留完整 `pathname+search+hash`、`AnonymousEntry`/`RootEntry` 无竞态消费回跳目标、`AuthenticatedRoot` 托管 `AccountCenterProvider`（含 `timezoneRevision` / `invalidateTimezone()`）、全局 Toast 与 `AccountOrigin` | `App`, `AuthenticatedRoot`, `useAccountOrigin()` | `AccountOrigin`、`timezoneRevision` 归 `AuthenticatedRoot` | 编排各子应用，不耦合页面业务 | `frontend/src/App.tsx`、`frontend/src/auth/AuthenticatedRoot.tsx` |
| **轻量侧栏骨架与访客首页** | 抽离零 `editor/*` 依赖的 `CreativeSidebarChrome`；匿名 `/` 渲染 `GuestCreativeHome` + `GuestHomeComposer` + 静态 `publicSamples.ts` + `SignInDialog`；**严禁**引入创作引擎 chunk 或调用私有接口 | `CreativeSidebarChrome`, `GuestCreativeHome`, `GuestHomeComposer`, `PUBLIC_SAMPLES` | 局部 UI 状态 + `guestDraftStore` | 依赖 `theme`、`auth`、`routing`、`api/client.ts(fetchAuthCapabilities)` | `frontend/src/creative-canvas/home/{CreativeSidebarChrome,GuestCreativeHome,GuestHomeComposer}.tsx`、`publicSamples.ts` |
| **创意空间外壳与首页** | `CreativeLayout`（桌面 Desk+8px/14px Sheet、移动端非 Portal 抽屉遵守 `blocked` 拦截）、`AppSidebar`（`SidebarView` 支持 `'none'`、首页 `Home` 图标、最近打开、`GlideScope`、`/crm` 互跳、主题开关与 `AccountMenu(slot="creative-sidebar"\|"drawer")`）、`HomePage` & `HomeComposer`（StrictMode 幂等承接草稿且不覆写 `HomeStart`、新账号空态展示示例、清除 `Sparkles`） | `CreativeLayout`, `AppSidebar`, `HomePage`, `HomeComposer` | 侧栏折叠偏好（既有 key）、最近项目缓存 | 依赖 `AccountCenterContext`、`ThemeProvider`、`guestDraftStore` | `frontend/src/creative-canvas/home/{CreativeLayout,AppSidebar,HomePage,HomeComposer,ProjectsPage}.tsx` |
| **共享精修 UI 基元** | 零业务依赖、零 `editor/*` 依赖的通用视觉与交互基元（滑动悬停胶囊、非对称前沿分段滑块、自定义圆角下拉选择框）；供创意空间、CRM 与账号中心共同复用 | `GlideScope`, `SegmentedControl`, `SelectField` | 纯受控/展示组件 | 仅依赖 `theme/` 与 React，被双系统复用 | `frontend/src/components/ui/{GlideScope.tsx,SegmentedControl.tsx,SelectField.tsx,ui.css}` |
| **CRM 独立外壳与经营内页** | `AppShell` 收敛为纯 CRM 独立外壳（`Desk + 8px/14px Sheet`、可折叠侧栏 + `GlideScope`、主导航仅含 6 项经营入口不混排、品牌回 `/crm`、消费 `useTheme` 且不引入旧 `.theme-toggle` 类名、监听 `timezoneRevision` 重载时区、桌面底部与移动端 `AccountMenu` 内提供「前往创意空间」互跳）；经营页与 `planning/panels/` 内部链接迁至 `/crm/*`，日历对账兼容 `/crm/calendar`；全套 6 大经营模块样式统一为 Kettu 表面/细线与暗房语义色阶，全部 11 处 CRM 表单原生 `<select>` 替换为 `SelectField`，筛选分段升级为 `SegmentedControl`，**严禁改动既有业务逻辑、API 调用与静态契约选择器** | `AppShell`, `ShellContext` | `timezone` 读状态归 `AppShell` | 依赖 `AccountCenterContext`、`ThemeProvider`、`components/ui/`、`routing/routes.ts` | `frontend/src/components/AppShell.tsx`、`frontend/src/pages/*`、`frontend/src/components/{customers,orders,schedule}/*`、`frontend/src/v1-hardening.css`、`frontend/src/planning/panels/*` |
| **共用账号中心** | 全量清理旧禁用称谓为「账号中心 / 账号资料」；`AccountSettingsPage` 改消费 `useAccountCenter().notify` 与 `invalidateTimezone()` 并将外观主题 `<select>` 升级为 `SegmentedControl`/`SelectField`；`AccountCenterShell` 按来源挂入 `CreativeLayout`（`div.cs-main` 避免嵌套 `<main>`）或 `AppShell` 并提供「返回创意空间 / 返回 CRM 经营台」；`AccountMenu` 保留 `desktop`/`mobile` 并新增 `creative-sidebar`/`drawer` 变体；样式表（`account-center.css`、`account-menu.css`、`account-settings.css`）全面统一双主题令牌 | `AccountCenterLayout`, `AccountMenu`, `ACCOUNT_MENU_ITEMS`, `AccountSettingsPage` | 资料读状态仍归 `AccountCenterContext` | 依赖 `AccountCenterContext`、`useAccountOrigin`、`ThemeProvider`、`components/ui/` | `frontend/src/account/*` |
| **画布/资产库双主题与精修** | 升级既有 `Picker.tsx` 共享丝绒滑动高亮并替换创意空间 3 处原生 `<select>`；`WorkspacePage.tsx` 顶栏新增主题开关；`.cc-workspace` 及画布/资产库接入双主题变量，`CanvasView.tsx` 4 处绘制（边线、点阵、小地图节点与遮罩）主题化；`.cc-scene-editor`/`.cc-image-editor`/`.v-stage` 暗房隔离 | `Picker`, `WorkspacePage`, `CanvasView` | 受控与画布视图层 | 依赖 `ThemeProvider`、`components/ui/` | `frontend/src/creative-canvas/{components,editor,assets,viewer,agents}/*`、`creative-scene/scene.css`、`creative-image/image.css` |

---

## 关键机制

### 4.1 根入口、会话恢复与路由分发

| 访问路径 | `auth.status === 'restoring'` | `auth.status === 'anonymous'` | `auth.status === 'authenticated'` |
|---|---|---|---|
| `/verify-email`、`/reset-password`、`/shared/plans/:token`、`/privacy` | **跳过恢复**，直接渲染 | 直接渲染（原规则不变） | 直接渲染（原规则不变） |
| `/oauth/consent?...` | 恢复中显示加载态 | `AgentConsentPage` 携 `from=/oauth/consent?<query>` 跳转 `/login` | 渲染授权确认页（原规则不变） |
| `/` | 恢复中显示轻量加载态（不渲染私有数据） | 渲染 `GuestCreativeHome`（零私有 API、零重型 chunk） | `RootEntry` 消费 `sanitizeReturnTo(takePostAuthTarget()).to`（无待跳目标时为 `/creative`）并 `replace` 跳转 |
| `/login`、`/register`、`/forgot-password` | 恢复中显示加载态 | 渲染对应认证页（中性创意品牌视觉，注册入口 fail-closed） | `AnonymousEntry` 读取 `sanitizeReturnTo(location.state?.from).to`（无 `from` 时为 `/creative`）并 `replace` 跳转，彻底消除与表单提交后的导航竞态 |
| `/creative`、`/creative/projects`、`/creative/library`、`/creative/agents`、`/creative/canvases/:canvasID` | 恢复中显示加载态 | `RequireAuth` 跳 `/login`，`state.from = pathname + search + hash` | 渲染对应创意空间页或全屏画布 |
| `/crm`、`/crm/customers`、`/crm/customers/new`、`/crm/customers/:id`、`/crm/orders`、`/crm/calendar`、`/crm/packages`、`/crm/reminders` | 恢复中显示加载态 | `RequireAuth` 跳 `/login`，`state.from = pathname + search + hash` | 渲染 CRM `AppShell` + 对应经营页 |
| 旧地址 `/dashboard`、`/customers`、`/customers/new`、`/customers/:id`、`/orders`、`/calendar`、`/packages`、`/reminders` | 恢复中显示加载态 | `RequireAuth` 先按归一化 `/crm/* + search + hash` 跳 `/login`（保留 `location.state`） | `<LegacyCrmRedirect>` 一次性 `replace` 到 `/crm/* + search + hash` 并透传 `state={location.state}`（无跳转循环，后退直接离开旧入口） |
| `/account`、`/account/profile`、`/account/security`、`/account/security/password`、`/account/settings`（及 `/settings`、`/change-password` 兼容重定向） | 恢复中显示加载态 | `RequireAuth` 跳 `/login`，保留完整路径（`/settings`、`/change-password` 归一化并剥离查询串） | 渲染 `AccountCenterShell`（依 `AccountOrigin` 挂入来源外壳并显示返回来源入口） |
| `/shoot-plans`、`/shoot-plans/:id`、`/shoot-plans/:id/ingestions/:sessionId`、`/shoot-plans/:id/run` | 恢复中显示加载态 | `RequireAuth` 跳 `/login`，保留完整路径 | 保持既有地址与访问规则不变 |
| 未知路径 `*` | 恢复中显示加载态 | `<Navigate to="/" replace />` | `<Navigate to="/creative" replace />` |

**日历路径兼容细节（已核实隐蔽依赖）**：
`frontend/src/pages/CalendarPage.tsx:232` 与 `frontend/src/pages/calendar/urlState.ts:96,119` 当前硬编码比较 `pathname !== '/calendar'`。本设计引入 `isCalendarPath(pathname)`（匹配 `'/crm/calendar'` 与 `'/calendar'`），并将经营页与 `planning/panels/` 内部链接统一迁至 `/crm/*`，避免内部点击二次重定向，同时保证旧链接直达与删档 URL 状态对账（`schedule.test.ts`）完全正常。

### 4.2 安全回跳规范化（段级精确匹配 `sanitizeReturnTo`）

`RequireAuth` 捕获 `location.pathname + location.search + location.hash` 传入 `state.from`；`AnonymousEntry`、`RootEntry`、`LoginPage` 与 `SignInDialog` 均通过 `sanitizeReturnTo(raw)` 裁决合法去向：

```ts
// 伪代码（实现于 frontend/src/routing/routes.ts）
const EXACT_ALLOWED = new Set([
  '/creative', '/creative/projects', '/creative/library', '/creative/agents',
  '/crm', '/crm/customers', '/crm/customers/new', '/crm/orders',
  '/crm/calendar', '/crm/packages', '/crm/reminders',
  '/account', '/account/profile', '/account/security',
  '/account/security/password', '/account/settings',
  '/shoot-plans',
])

const PATTERN_ALLOWED = [
  /^\/creative\/canvases\/[^/]+$/,
  /^\/crm\/customers\/[^/]+$/,
  /^\/shoot-plans\/[^/]+$/,
  /^\/shoot-plans\/[^/]+\/ingestions\/[^/]+$/,
  /^\/shoot-plans\/[^/]+\/run$/,
]

function sanitizeReturnTo(raw: unknown): SafeReturnTarget {
  if (typeof raw !== 'string') return { to: '/creative', fallback: false }
  const trimmed = raw.trim()
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || /[\\\r\n\t]/.test(trimmed)) {
    return { to: '/creative', fallback: true }
  }
  const url = new URL(trimmed, 'https://eurika.invalid')
  if (url.origin !== 'https://eurika.invalid') return { to: '/creative', fallback: true }

  // 1. 禁止一次性动作凭证进入通用回跳
  if (/(?:^|[#&?])token=/i.test(url.search + url.hash)) {
    return { to: '/creative', fallback: true }
  }

  // 2. 兼容旧账号快捷路径（剥离查询与片段，对齐既有账号中心守卫）
  if (url.pathname === '/settings') return { to: '/account/settings', fallback: false }
  if (url.pathname === '/change-password') return { to: '/account/security/password', fallback: false }

  // 3. 专用 OAuth 授权确认页：仅允许携带非空 request 查询参数
  if (url.pathname === '/oauth/consent') {
    const req = url.searchParams.get('request')
    return req ? { to: `/oauth/consent${url.search}`, fallback: false } : { to: '/creative', fallback: true }
  }

  // 4. 归一化旧 CRM 前缀，再执行段级精确白名单校验（拦截 /creative/unknown、/crm/fake、/creative-evil 等）
  const normalized = normalizeLegacyCrmPath(url.pathname)
  if (!EXACT_ALLOWED.has(normalized) && !PATTERN_ALLOWED.some((re) => re.test(normalized))) {
    return { to: '/creative', fallback: true }
  }
  return { to: `${normalized}${url.search}${url.hash}`, fallback: false }
}
```

- **失败与异常结果**：外部地址、双斜杠、未知子路径、匿名页、公开分享页或含 `#token=` 的异常目标一律回落 `/creative` 且不外传参数；`VerifyEmailPage` 建会话成功后固定 `navigate('/creative', { replace: true })`；`ResetPasswordPage` 保持原有匿名重置并跳 `/login` 流程。

### 4.3 访客草稿保存、同页登录与 StrictMode 幂等续接

```mermaid
stateDiagram-v2
  [*] --> GuestIdle: 打开 / (anonymous)
  GuestIdle --> GuestEditing: 输入文字或点击公开示例预填
  GuestEditing --> GuestConfirmReplace: 已有非空草稿时点击另一示例
  GuestConfirmReplace --> GuestEditing: 确认替换(更新内存草稿) / 取消(保持原稿)
  GuestEditing --> InPageSignIn: 点击发送(Enter) 或 侧栏私有项(设 postAuthTarget)
  GuestIdle --> InPageSignIn: 点击侧栏「登录」或 私有项(设 postAuthTarget)
  InPageSignIn --> GuestEditing: Esc / 取消 (清空 postAuthTarget, 内存草稿完好)
  InPageSignIn --> InPageSignIn: 401/网络失败 (anonymous->anonymous, 绝不清稿)
  InPageSignIn --> RootEntryJump: establishSession 成功 -> RootEntry 消费 postAuthTarget
  RootEntryJump --> AuthenticatedHome: 目标为 /creative (无特定私有目标)
  RootEntryJump --> PrivateTarget: 目标为 /creative/projects / /creative/library / /crm 等
  AuthenticatedHome --> ComposerPrefilled: HomeComposer StrictMode 幂等读取(无 HomeStart 冲突时预填, 不自动发送)
  ComposerPrefilled --> EgressCheck: 创作者手动点发送 -> 走既有发送前说明与外发同意
  AuthenticatedHome --> GuestIdle: logoutSession() / authenticated->anonymous / 跨账号切换 -> clearGuestDraft()
```

**关键防丢稿与防泄漏不变量**：
- **匿名重试绝不丢稿**：`session.ts` 仅在 `logoutSession()` 以及 `setAnonymous()` 中**变更前状态为 `'authenticated'`** 时通知清理 `guestDraftStore`；`establishSession()` 失败分支的 `anonymous → anonymous` 转换**绝不触发**清稿。
- **跨账号清稿不误杀首次登录**：`AuthenticatedRoot` 记录 `prevAccountIdRef`（初始为 `null`）；仅当 `prevAccountIdRef.current !== null && prevAccountIdRef.current !== account.id` 时才调用 `clearGuestDraft()`，绝不在首次登录 `null → accountA` 时抢先抹掉草稿。
- **StrictMode 幂等承接 + `HomeStart` 优先**：`HomeComposer` 在恢复 `sessionStorage` 中的 `HomeStart` 之后检查 `peekGuestDraft()`——若存在在途 `HomeStart` 恢复记录则不覆盖 `text` 并静默清理访客草稿；否则将草稿缓存到组件 `useRef` 预填至输入框，在首个有效提交或输入变更后清除内存草稿，确保 React 19 `<StrictMode>` 双挂载下绝不丢字。
- **公开示例降级与新账号空态**：`publicSamples.ts` 含标题、提示词与无图排版兜底；图片加载失败时保留完整卡片文案与点击预填能力；已登录但无项目的新账号首页展示同一批公开示例，列表加载报错时展示错误与「重试」按钮，不冒充空账号。

### 4.4 双系统分离、移动端可达与共用账号中心来源返回

1. **双系统独立外壳**：
   - **创意空间（`CreativeLayout` + `AppSidebar`）**：品牌回 `/creative`；主导航仅含「首页（`Home` 图标）/ 项目 / 资产库 / 外部助手」+「最近打开（前 5 项，保留 `wait > run` 7px 状态点）」；底栏提供「CRM 经营台」（`/crm`）、主题切换按钮与 `AccountMenu(slot="creative-sidebar")`；移动端（`<= 760px`）顶栏展开抽屉留在 `.cs-app` 子树内（遵守 `blocked` 离开拦截），内含全部导航、CRM 互跳、主题切换与 `AccountMenu(slot="drawer")`。
   - **CRM 经营台（`AppShell`）**：品牌回 `/crm`（副标「经营台」）；桌面侧栏与移动端 `.bottom-nav` 主导航**仅含 6 项经营入口**（仪表盘 / 客户 / 订单 / 档期 / 套系 / 提醒），绝不混排创意空间；桌面侧栏底部提供独立的「前往创意空间」跳转按钮（`/creative`），**CRM 移动端将「前往创意空间」独立置于 `AccountMenu` 菜单内**（不挤占 `.bottom-nav` 也不混排主导航）。
   - **`AccountMenu` 多槽位兼容**：保留 `slot="desktop" | "mobile"` 及既有 `860px` CSS 规则满足 CRM 与 `account-center.test.ts:158-168`；新增 `slot="creative-sidebar"`（支持 `56px` 折叠态通过 Portal / `position: fixed` 脱离 `.cs-side` 的 `overflow: hidden`，面板 `min-width: 220px`）与 `slot="drawer"`（在移动端抽屉内嵌展开）。
2. **账号中心来源外壳与时区解耦**：
   - `AuthenticatedRoot` 维护内存 `originRef`（访问 `/creative*` 记 `{ app: 'creative', returnPath }`，访问 `/crm*` 或 `/shoot-plans*` 记 `{ app: 'crm', returnPath }`；退登重置为 `{ app: 'creative', returnPath: '/creative' }`）。
   - 进入 `/account*` 时按 `location.state?.originApp ?? originRef.current.app`（缺失默认 `'creative'`）选择外壳：
     - `'creative'`：挂入 `CreativeLayout`（`SidebarView = 'none'` 不误亮首页、正常拉取最近打开），用 `<div className="cs-main">` 包裹 `<AccountCenterLayout />` 承接 8px/14px 浮起纸面且避免与子页 `<main className="content">` 产生非法嵌套 `<main>`；页眉提供 `← 返回创意空间`；
     - `'crm'`：挂入 CRM `AppShell`（品牌回 `/crm`），页眉提供 `← 返回 CRM 经营台`。
   - **时区刷新解耦**：`AccountCenterContext` 扩展 `invalidateTimezone(): void`（由 `AuthenticatedRoot` 维护递增 `timezoneRevision`），`AccountSettingsPage` 改调 `useAccountCenter().notify` 与 `invalidateTimezone()`，CRM `AppShell` 监听 `timezoneRevision` 自动重载 `/me` 时区；彻底移除 `AccountCenterLayout` 对 CRM `ShellContext` 的依赖。

### 4.5 全站双主题（含画布）、暗房隔离与零首帧闪烁

1. **零闪烁启动与原子切换**：
   - `frontend/index.html` 内联脚本同步执行 `localStorage.getItem('od-crm-theme') === 'light' ? 'light' : 'dark'` 并写入 `<html data-theme>`；
   - `ThemeProvider` 通过 `themeStore.ts` 唯一管理 `od-crm-theme` 写入、`<html data-theme>` 同步、`document.startViewTransition` 原子溶变（加 2 帧 `html.theme-switching` 过渡锁，降级直接切换）及窗口失焦 `data-window-inactive` 暂停脉冲动画。
2. **双主题令牌无冲突层叠（兼容 `prototype-contract.test.mjs`）**：
   - `frontend/src/index.css` 直接持有统一的权威 `:root`（浅色语义）与 `[data-theme="dark"]`（默认深色语义）基础令牌块（包含 `--bg`、`--surface`、`--surface-2`、`--fg`、`--muted`、`--border`、`--accent` 及新增 Desk+Sheet 令牌 `--desk`、`--sheet`、`--rim`、`--pop-glide`、`--cc-bg`、`--cc-dot`、`--cc-wire`、`--cc-wire-active`、`--cc-minimap-node`、`--cc-minimap-mask` 等），再 `@import './theme/motion.css'`，不存在两份 `:root` 互相覆盖；
   - `LoginPage.css` 改用中性主色与细线令牌（`--primary`、`--fg`、`--rim`），取消将琥珀 `--accent` 用作登录页装饰色。
3. **画布编辑器双主题与局部暗房隔离**：
   - `WorkspacePage.tsx` 在 `.cc-header`（紧邻返回/菜单或右侧工具区，不依赖 `activeProject` 存在，桌面与 `<= 760px` 移动端均可见）挂载消费 `useTheme()` 的深浅切换按钮，切换时仅改 `<html data-theme>`，画布视口、选区、未保存草稿零丢失；
   - `.cc-workspace` 解除 `color-scheme: dark` 与固定暗色写死，改为响应 `[data-theme="dark"]` 与 `[data-theme="light"]`：
     - 浅色画布实测语义值：`--cc-bg: #f3f3f6`、`--cc-dot: rgb(18 18 26 / 0.14)`、`--cc-wire: rgb(18 18 26 / 0.24)`、`--cc-wire-active: rgb(18 18 26 / 0.68)`、`--s1: #ffffff`、`--s2: #fefefe`、`--s3: #efeff3`、`--s4: #e4e4ea`、`--fg: #18181b`、`--primary: #18181b`、`--on-primary: #ffffff`、`--cc-minimap-node: #c6c6ce`、`--cc-minimap-mask: rgba(244, 244, 246, 0.72)`；
   - `CanvasView.tsx` 中 4 处暗色硬编码全部主题化（连线 stroke L1638-1639、`<Background color>` L2659、`<MiniMap nodeColor>` L2667、`<MiniMap maskColor>` L2668——按 `useTheme()` 解析实色/CSS 变量，确保 `@xyflow/react` 12 SVG/Canvas 渲染准确生效）；
   - 清理 `workspace.css`（L52 `.btn-primary:hover` / L494 `.cc-add-tool:hover` 写死 `#fff`、L106/121/157/174/190 等）、`cards.css`、`generation.css`（L17 `color-scheme: dark` 等）、`agent.css`（L30 `color-scheme: dark` 等）、`agentMarkdown.css`、`home.css`（L125 `+ 参考` 胶囊）、`composer.css`（L192 `.hc-drop`）、`cover.css`、`assets.css`、`organize.css`、`DarkroomSelect.css`、`SplitHandle.css` 与 `account-center.css` 的暗底/亮字硬编码；
   - **暗房边界隔离（防 3D/分层图像/看图舞台崩坏）**：在 `.cc-scene-editor`（`creative-scene/scene.css`）、`.cc-image-editor`（`creative-image/image.css`）及 `AssetViewer` 左侧舞台 `.v-stage`（`viewer.css`）根容器显式锁回暗房语义变量集与 `color-scheme: dark`（仅隔离宿主根变量，不改内部引擎），确保 3D 渲染、像素画板与暗房看图在全局切浅色时仍保持高对比与准确色彩判断，而 `AssetInfoPanel` 右侧信息栏跟随全站深浅主题。

### 4.6 桌面 8px/14px 浮起主纸面与组件交互精修

1. **Desk + Floating Sheet**：桌面端（`> 800px`）在 `CreativeLayout` 与 CRM `AppShell` 统一采用 `--desk` 底板、侧栏无生硬 `1px` 通顶竖线、右侧主区留出上/右/下 `8px` 外边距、`14px` 圆角（`--r-sheet`）与 `0.5px` 细线；保持 `.content`（`max-width: 1280px; margin-inline: auto;`）与 `.content.content-wide`（`max-width: 1760px`）宽屏居中契约；全屏画布与移动端铺满视口。
2. **共享精修基元（`frontend/src/components/ui/`）**：
   - `GlideScope`：免疫缩放的 `offset*` 滑动悬停胶囊（双侧栏导航、最近打开、资料库树、自定义下拉弹层、订单溢出菜单，危险项切柔红晕）；
   - `SegmentedControl`：非对称前沿滑块（前沿 `160ms` / 后沿 `220ms`，用于项目状态、资产类型、布局与抽屉标签，以及 CRM 客户状态、订单流水线、套系上下架、提醒状态、周/月日历切换、客户详情标签与账号中心导航）；
   - `SelectField`：零业务依赖自定义下拉选择组件（圆角展开浮层 + 丝绒滑动悬停 + 勾选标 + 键盘上下/回车/Esc 与 ARIA 语义，透传原有 `id`/`aria-label`/`disabled`）；
   - 独立 CSS `scale` 按压物理（`[aria-haspopup]` 跳过缩放，带位移按钮如查看器箭头与连线剪刀零跳动）；
   - 升级 `Picker.tsx` 共享同一套丝绒高亮样式并替换创意空间 3 处原生 `<select>`（`ProjectsPage.tsx:341` 项目排序、`TrashControls.tsx:62` 回收站自动清除时长、`ImageEditor.tsx:297` 裁切比例并保留 `aria-label="裁切比例"`），实现 `creative-canvas/` 零原生 `<select>`。
3. **既有业务逻辑与交互零改动、零丢失守卫**：本轮视觉与外壳迁移采用「样式层与外壳层升级、业务核心层不动」策略——`LibraryDrawer`、`AssetBrowser`、`AssetViewer`、`NodeOutline`、`CanvasView`（含滚轮自由平移 + `⌘/Ctrl` 缩放、磁吸连线、离线日志队列与并发收敛）、`NodeGenerationPanel`（含视频全能参考/首尾帧）、`AgentPanel`（含排队/插队/后台任务/外发同意）、`CharacterDialog`、`AssetImport`、`creative-scene/`、`creative-image/`、CRM 全部业务表单/状态机/口径计算与 `planning/` 均严禁以原型为参照做逻辑删减或行为重写；除本设计明确列出的增量改动点外，不得动既有业务逻辑。

### 4.7 CRM 经营台全站视觉统一与静态契约守卫

1. **视觉同源令牌映射（参照 [docs/prototypes/crm-redesign/tokens.css](../../../docs/prototypes/crm-redesign/tokens.css)）**：
   - 在 `frontend/src/index.css` 中，CRM 与创意空间共享同一套表面阶梯（深色 `--desk: #101012` / `--sheet: #161618` / `--surface: #1b1b1f` / `--surface-2: #222227`；浅色 `--desk: #f4f4f6` / `--sheet: #fefefe` / `--surface: #ffffff` / `--surface-2: #f6f6f9`）、`0.5px` 细线 `--rim` / `--rule`、微光顶边、圆角阶梯与 `tabular-nums` 等宽数字。
   - 全局主按钮（`.btn-primary`）、主聚焦态与选中态由暖橙琥珀统一收敛为高对比单色（`--strong` / `--on`）；`--accent` 令牌保留在 `index.css` 中以满足 `prototype-contract.test.mjs`，其视觉值收敛为克制中性/板岩强调，不再渲染刺眼暖橙。
   - 新增克制暗房 CRM 语义令牌组供 `dashboardV2.css`、`calendar.css`、`index.css` 与 `v1-hardening.css` 消费：
     - 拍摄与重点聚焦：`--crm-shoot`（`#9ba8e2` 深 / `#4f5d9a` 浅）、`--crm-shoot-bg`、`--crm-shoot-edge`；
     - 预留档期与高危关注：`--amber` / `--warning`（`#e2a453` 深 / `#b37218` 浅）；
     - 可约空档与已收款/活跃：`--ok` / `--success`（`#52b586` 深 / `#23875b` 浅）；
     - 冲突/逾期/流失/危险动作：`--danger`（`#e56b6b` 深 / `#cc4646` 浅）；
     - 收入瀑布与渠道矩阵：单色到冷板岩蓝分阶（实收/待收/在途与人像/Cosplay/其他/未归因明确可区分）。
2. **CRM 6 大经营模块 + 账号中心无侵入样式精修重点**：
   - **仪表盘（`dashboardV2.css`）**：统一焦点卡、今日时间轴（确保当前时间胶囊与邻近时段标签零重叠）、待办与交付 SLA、收入瀑布与待收弹窗、月度热力图与 14 天空档芯片、5 档客户健康度切换与渠道矩阵；
   - **客户列表/建档/详情（`index.css`、`v1-hardening.css`、`CustomerAvatar.css`、`CustomerPicker.css`）**：细线表头/悬停行、`CustomerPicker` 丝绒悬停高亮、桌面/移动端卡片无缝切换、详情双栏卡片与分段工作区；
   - **订单工作区（`index.css`、`OrderWorkspace.tsx`）**：状态边色阶卡片、单主动作按钮与统一圆角溢出菜单（危险项柔红晕）；
   - **档期日历（`calendar.css`、`CalendarToolbar.tsx`）**：月历日程条采用直边 `2.5px` 左侧色条（`border-radius: 2px 6px 6px 2px` 避免圆角裁弯）、周历时轴与 `SlotHoverCard` 阴影层次、`DayDetailPanel` 冲突红/转场琥珀语义提示与 `OpeningsDialog` / `ScheduleSlotDialog` 双主题适配；
   - **套系、提醒、经营设置与 OAuth 确认页（`index.css`、`settings.css`、`account-settings.css`、`AgentConsentPage.css`）**：统一三列卡片细线层次、表单输入框圆角与焦点环、开关与只读提示栏的双主题对比度。
3. **CRM 与账号设置 12 处原生 `<select>` 精确替换清单（全站零 `<select>`）**：
   - `frontend/src/pages/CustomerNewPage.tsx:105`（渠道）与 `:135`（私域平台）→ `SelectField`（保留 `<CustomerPicker candidateStatuses={['active']} />` 与 `prototype-contract.test.mjs` 断言）；
   - `frontend/src/components/customers/CustomerProfileForm.tsx:122`（渠道）→ `SelectField`；
   - `frontend/src/components/customers/IdentitySection.tsx:98`（私域平台）→ `SelectField`；
   - `frontend/src/pages/PackagesPage.tsx:510`（拍摄类型）与 `:516`（计价方式）→ `SelectField`；
   - `frontend/src/components/orders/OrderWorkspace.tsx:1187`（套系选择）与 `:1241`（订单状态）→ `SelectField`；
   - `frontend/src/components/schedule/ScheduleSlotDialog.tsx:1076`（夏令时重影时刻 `occurrence-select`）→ `SelectField`；
   - `frontend/src/components/schedule/ShootOrderFlow.tsx:179`（拍摄类型/订单选项）与 `:216`（套系）→ `SelectField`；
   - `frontend/src/account/settings/AccountSettingsPage.tsx:697`（外观主题）→ `SegmentedControl`（或 `SelectField`，仍通过 `useAccountCenter()` 切换，绝不出现 `od-crm-theme` 字符串）。
4. **CRM 既有静态测试契约红线（实施阶段严禁破坏）**：
   - `account-center.test.ts:227-229`：`AppShell.tsx` 严禁出现 `theme-toggle`、`index.css` 严禁出现 `.theme-toggle`（CRM 侧栏底部的主题切换按钮使用独立语义类名如 `sidebar-theme-btn`）；
   - `prototype-contract.test.mjs`：`index.css` 必须保留 `--bg`/`--surface`/`--fg`/`--muted`/`--border`/`--accent`、`[data-theme="dark"]` 及 `.app-shell`/`.sidebar`/`.bottom-nav`/`.stat-grid`/`.table-wrap`/`.detail-grid`/`.cal-grid`/`.pkg-grid`；`CustomerNewPage.tsx` 保留 `<CustomerPicker candidateStatuses={['active']} />`；
   - `app-shell-layout.test.mjs`：`index.css` 必须保留 `.content { ... max-width: 1280px; ... margin-inline: auto; }` 与 `.content.content-wide { ... max-width: 1760px; }`；
   - `avatar-layout.test.mjs`：`index.css` 必须保留 `.profile-head > div:not(.avatar) { ... flex: 1 1 0; }` 且不得写宽泛的 `.profile-head > div { flex: ... }`；
   - `dashboard-v2-layout.test.mjs`：`dashboardV2.css` 必须保留全部 14 个结构类、3 个瀑布段类、4 个矩阵类、4 个健康度类及 `@media (max-width: 430px)` 5 个移动端类与 `.dv2-mx-track { min-width: 100% }`；`DashboardPage.tsx` 必须保留 `className="content content-wide"`、3 个 `className="two-col section-gap"` 与全部既有口径文案/API 查询；
   - `v1-hardening.test.ts`：`v1-hardening.css` 必须保留 `.customer-mobile-results { display: none; }`、`@media (max-width: 768px)` 下 `.customers-desktop-results`/`.customer-mobile-results` 切换及 `pointer: coarse` 下 `44px × 44px` 触控尺寸；`calendar.css` 必须保留 `bottom-sheet` 下 `.calendar-v2-detail`（`max-height: min(78vh, 720px);`）、`.calendar-v2-detail-body`（`overflow-y: auto;`）与 `.calendar-v2-fab`（`right: max(72px, env(safe-area-inset-right)); display: grid;`）；`index.css` 必须保留 `.bottom-nav` 的 `env(safe-area-inset-bottom)` 与 `.bottom-nav a { min-height: 48px; }`。

---

## 接口与数据契约

- **契约状态：不变**
- **契约引用与变更**：无后端 API、OpenAPI schema、数据库表、鉴权令牌协议、OAuth 流程或公开分享契约变更，不需要 `contracts.md` delta。浏览器本地键 `od-crm-theme` 保持原键名与 `'light' | 'dark'` 值域，仅将「未设置或非法值」的缺省解析调整为 `'dark'`（曾显式保存 `'light'` 的浏览器继续保持浅色）。

---

## 挂载点

仅列出本变更确定新增、修改或删除的真实代码路径：

| 位置 | 动作 | 说明 |
|---|---|---|
| `frontend/index.html` | 修改 | 首帧同步脚本将 `od-crm-theme` 缺省解析改为 `'dark'`（仅显式 `'light'` 时浅色） |
| `frontend/src/theme/themeStore.ts` | 新增 | 全站 `od-crm-theme` 唯一读写模块、缺省 `'dark'` 解析与 `View Transition` 原子切换及降级 |
| `frontend/src/theme/ThemeProvider.tsx` | 新增 | 顶层主题 Context 与窗口失焦（`data-window-inactive`）动画卫生监听 |
| `frontend/src/theme/motion.css` | 新增 | 滑动悬停胶囊、非对称分段滑块、独立 `scale` 按压物理、原子主题切换锁与 `prefers-reduced-motion` |
| `frontend/src/routing/routes.ts` | 新增 | `sanitizeReturnTo`（段级精确白名单）、`normalizeLegacyCrmPath`、`isCalendarPath`、`appDomainOf`、`resolveAccountBackTarget` |
| `frontend/src/auth/guestDraftStore.ts` | 新增 | 纯内存访客草稿与同页登录待跳目标 store（零 Web Storage / URL 写入） |
| `frontend/src/auth/session.ts` | 修改 | 仅在 `logoutSession()` 与 `authenticated → anonymous` 的 `setAnonymous()` 触发清空内存访客草稿，匿名重试绝不清稿 |
| `frontend/src/auth/LoginForm.tsx` | 新增 | 从 `LoginPage` 抽取的可复用邮箱密码登录表单（复用 `establishSession` 与错误语义） |
| `frontend/src/auth/SignInDialog.tsx` | 新增 | 访客首页同页登录弹层（复用 `LoginForm`、遵守 fail-closed 注册开关、取消/失败保稿） |
| `frontend/src/auth/AuthenticatedRoot.tsx` | 新增 | `<RequireAuth>` 下共用认证壳，托管 `AccountCenterProvider`（含 `timezoneRevision` / `invalidateTimezone`）、全局 Toast、跨账号清稿与 `AccountOrigin` |
| `frontend/src/App.tsx` | 修改 | 顶层挂 `ThemeProvider`；移除 `WelcomePage`；`/` 匿名渲染 `GuestCreativeHome`、已登录由 `RootEntry` 消费待跳目标或回 `/creative`；`AnonymousEntry` 消费 `sanitizeReturnTo(state.from)` 消除竞态；`RequireAuth` 保留 `pathname+search+hash`；拆分 `/crm/*` 并显式保留 6 条旧路径 `<LegacyCrmRedirect>`（透传 `search/hash/state`）；`/account/*` 接入 `AccountCenterShell` |
| `frontend/src/index.css` | 修改 | 作为全站权威双主题令牌源（满足 `prototype-contract.test.mjs`、`app-shell-layout.test.mjs`、`avatar-layout.test.mjs`、`v1-hardening.test.ts` 与 `account-center.test.ts` 全部静态契约，新增 Desk+Sheet、单色主操作、CRM 暗房语义色阶与画布双主题变量）；引入 `theme/motion.css` 与 `components/ui/ui.css`；统一 CRM 桌面 `8px` 外边距 + `14px` 圆角浮起主纸面与各模块基础组件视觉 |
| `frontend/src/v1-hardening.css` | 修改 | 统一 `.state-notice`、移动端 `.customer-result-card` 与快录气泡为双主题细线层次（严格保留 `v1-hardening.test.ts` 断点与 `44px` 触控契约） |
| `frontend/src/components/ui/GlideScope.tsx` | 新增 | 全站共用零业务依赖滑动悬停胶囊容器（免疫缩放的 `offset*` 测量，支持危险项红晕） |
| `frontend/src/components/ui/SegmentedControl.tsx` | 新增 | 全站共用非对称前沿分段滑块组件（支持键盘与 `prefers-reduced-motion`） |
| `frontend/src/components/ui/SelectField.tsx` | 新增 | 全站共用自定义圆角下拉选择组件（丝绒滑动高亮、键盘/ARIA 支持，替换 CRM 与设置页原生 `<select>`，不引入 `editor/*` 依赖） |
| `frontend/src/components/ui/ui.css` | 新增 | `GlideScope`、`SegmentedControl` 与 `SelectField` 双主题共享样式 |
| `frontend/src/pages/WelcomePage.tsx` | 删除 | 取消传统经营欢迎页 |
| `frontend/src/pages/WelcomePage.css` | 删除 | 随 `WelcomePage.tsx` 一并移除 |
| `frontend/src/pages/auth/AuthPageShell.tsx` | 修改 | 替换为 Eurika 创意空间统一视觉与品牌文案，移除 `Sparkles` 图标与旧经营台宣传语 |
| `frontend/src/pages/auth/LoginPage.tsx` | 修改 | 复用 `LoginForm`，按 `fetchAuthCapabilities()` fail-closed 展示注册链接，经 `sanitizeReturnTo` 决定登录回跳（缺省 `/creative`） |
| `frontend/src/pages/auth/LoginPage.css` | 修改 | 改用中性双主题令牌（去除琥珀装饰色），对齐柔和圆角视觉 |
| `frontend/src/pages/auth/RegisterPage.tsx` | 修改 | 更新标题与文案为 Eurika 账号体系，保留 fail-closed 注册开关与现有表单校验 |
| `frontend/src/pages/auth/VerifyEmailPage.tsx` | 修改 | 邮箱验证建会话成功后固定跳转 `/creative`（原 `/dashboard`） |
| `frontend/src/pages/auth/AgentConsentPage.css` | 修改 | 对齐双主题中性细线令牌与柔和圆角卡片（不改授权逻辑） |
| `frontend/src/components/AppShell.tsx` | 修改 | 收敛为纯 CRM 独立外壳：移除 `studio` 分支、私有 `od-crm-theme` 写入与主导航中的 `'planning'` 项；消费 `useTheme`（侧栏主题按钮使用 `sidebar-theme-btn`，严禁出现 `theme-toggle`）并监听 `timezoneRevision` 重载时区；侧栏支持折叠与 `GlideScope`；品牌链接回 `/crm`；桌面侧栏底部提供独立「前往创意空间」入口，移动端 `.bottom-nav` 仅保留 6 项 CRM 主导航 |
| `frontend/src/components/BrandLockup.tsx` | 修改 | 支持创意空间（无经营台副标）与 CRM 经营台（副标「经营台」）双形态标识 |
| `frontend/src/account/AccountCenterContext.tsx` | 修改 | 消费顶层 `ThemeProvider`，新增 `invalidateTimezone()` 供设置页通知 CRM 壳层刷新时区 |
| `frontend/src/account/AccountCenterLayout.tsx` | 修改 | 移除对 CRM `ShellContext` 的耦合；将旧版禁用称谓统一规范为「账号中心 / 账号资料」；顶部增加按 `AccountOrigin` 返回「创意空间 / CRM 经营台」入口 |
| `frontend/src/account/AccountMenu.tsx` | 修改 | 清理旧版禁用称谓；新增 `slot="creative-sidebar" \| "drawer"` 适配创意空间折叠侧栏（脱离 `overflow: hidden` 裁切）与抽屉；CRM 场景菜单内提供「前往创意空间」独立互跳；进入 `/account*` 携带 `originApp` |
| `frontend/src/account/accountMenuModel.ts` | 修改 | 将导航项标签统一规范为「账号中心 / 账号资料」 |
| `frontend/src/account/AccountOverviewPage.tsx` | 修改 | 清理旧版禁用称谓为「账号资料 / 编辑账号资料」 |
| `frontend/src/account/AccountProfilePage.tsx` | 修改 | 清理旧版禁用称谓为「正在加载账号资料…」 |
| `frontend/src/account/security/securityCopy.ts` | 修改 | 清理旧版禁用称谓为「账号中心」 |
| `frontend/src/account/settings/AccountSettingsPage.tsx` | 修改 | 解除 `useShell()` 依赖，改为调用 `useAccountCenter().notify` 与 `invalidateTimezone()`；将外观主题 `<select>`（L697）升级为 `SegmentedControl`/`SelectField`（绝不写入 `od-crm-theme`） |
| `frontend/src/account/account-center.css` | 修改 | 替换硬编码浅色背景为双主题细线与表面令牌 |
| `frontend/src/account/account-menu.css` | 修改 | 保留 `desktop`/`mobile` `860px` 既有规则并补充 `creative-sidebar`/`drawer` 变体、丝绒滑动悬停胶囊与双主题适配 |
| `frontend/src/account/settings/account-settings.css` | 修改 | 统一经营规则行、提示条与外观行样式为双主题细线令牌 |
| `frontend/src/pages/settings/settings.css` | 修改 | 统一每周可约时段卡片与阈值区为双主题细线令牌 |
| `frontend/src/creative-canvas/home/CreativeSidebarChrome.tsx` | 新增 | 零 `editor/*` 依赖的纯展示创意侧栏骨架（供 `GuestCreativeHome` 与 `AppSidebar` 共用，隔离匿名首屏包体） |
| `frontend/src/creative-canvas/home/publicSamples.ts` | 新增 | 访客首页与新账号空态共用的公开示例清单与无图降级描述 |
| `frontend/src/creative-canvas/home/GuestHomeComposer.tsx` | 新增 | 轻量访客创作输入壳（纯内存草稿、示例替换确认弹窗、发送触发 `SignInDialog`） |
| `frontend/src/creative-canvas/home/GuestCreativeHome.tsx` | 新增 | 匿名 `/` 首屏页面（`CreativeSidebarChrome` + Desk+8px/14px Sheet + `GuestHomeComposer` + 公开示例 + `SignInDialog`，零私有 API、零重型 chunk） |
| `frontend/src/creative-canvas/home/CreativeLayout.tsx` | 修改 | 桌面端采用 Desk+8px/14px Sheet；`/account*` 映射 `SidebarView = 'none'` 并用 `div.cs-main` 避免嵌套 `<main>`；移动端抽屉留在 `.cs-app` 子树内遵守 `blocked` 离开保护 |
| `frontend/src/creative-canvas/home/AppSidebar.tsx` | 修改 | 复用 `CreativeSidebarChrome`；支持 `SidebarView = 'home' \| 'projects' \| 'library' \| 'agents' \| 'none'`；首页图标 `Sparkles` → `Home`；接入 `GlideScope`；底部提供 `/crm` 互跳、主题开关与 `AccountMenu(slot="creative-sidebar"\|"drawer")` |
| `frontend/src/creative-canvas/home/HomePage.tsx` | 修改 | 新账号空态展示公开示例并支持点击预填；保留 16:10 节点缩影与最近资产一键 `+ 参考` |
| `frontend/src/creative-canvas/home/HomeComposer.tsx` | 修改 | StrictMode 幂等承接访客草稿（不覆盖在途 `HomeStart`、绝不自动发送）；移除场景按钮的装饰性 `Sparkles` 图标 |
| `frontend/src/creative-canvas/home/ProjectsPage.tsx` | 修改 | 将排序原生 `<select>`（L341）替换为自定义 `Picker`，状态切换接入 `SegmentedControl` |
| `frontend/src/creative-canvas/home/sidebar.css` | 修改 | 改造为桌面沉静底板 + `8px` 外边距/`14px` 圆角主纸面、移动端顶栏与抽屉样式及双主题令牌 |
| `frontend/src/creative-canvas/home/home.css` | 修改 | 适配双主题、示例降级态并清理 `+ 参考` 暗底硬编码（L125） |
| `frontend/src/creative-canvas/home/composer.css` | 修改 | 适配双主题、`390×844` 窄屏工具栏紧凑布局并清理 `.hc-drop` 暗底硬编码（L192） |
| `frontend/src/creative-canvas/home/projects.css` | 修改 | 适配双主题与柔和卡片层次 |
| `frontend/src/creative-canvas/home/cover.css` | 修改 | 映射硬编码暗色为双主题缩影变量 |
| `frontend/src/creative-canvas/assets/TrashControls.tsx` | 修改 | 将回收站自动清除时长原生 `<select>`（L62）替换为自定义 `Picker` |
| `frontend/src/creative-canvas/assets/AssetsPage.tsx` | 修改 | 类型/布局分段接入 `SegmentedControl`，资料库树接入 `GlideScope` |
| `frontend/src/creative-canvas/assets/assets.css` | 修改 | 对齐双主题令牌与细线层次 |
| `frontend/src/creative-canvas/assets/organize.css` | 修改 | 替换硬编码暗色为双主题令牌 |
| `frontend/src/creative-canvas/assets/character.css` | 修改 | 适配双主题令牌 |
| `frontend/src/creative-canvas/agents/agents.css` | 修改 | 适配双主题令牌与浮起纸面留白 |
| `frontend/src/creative-canvas/editor/WorkspacePage.tsx` | 修改 | 在全屏画布 `.cc-header` 挂载桌面与移动端均可触达的主题切换入口（不依赖 `activeProject`，切换保留现场） |
| `frontend/src/creative-canvas/editor/CanvasView.tsx` | 修改 | 将连线 stroke（L1638-1639）、`<Background color>`（L2659）、`<MiniMap nodeColor>`（L2667）与 `<MiniMap maskColor>`（L2668）全部主题化（不改滚轮平移/`⌘/Ctrl` 缩放及交互逻辑） |
| `frontend/src/creative-canvas/editor/ImageEditor.tsx` | 修改 | 将 `CropControls` 裁切比例原生 `<select>`（L297）替换为 `Picker` 并保留 `aria-label="裁切比例"` |
| `frontend/src/creative-canvas/editor/Picker.tsx` | 修改 | 升级自定义弹层悬停滑动高亮（`GlideScope` / 危险项红晕）与展开箭头翻转 |
| `frontend/src/creative-canvas/editor/picker.css` | 修改 | 升级丝绒滑动高亮、细线顶光阴影与双主题令牌 |
| `frontend/src/creative-canvas/components/DarkroomSelect.css` | 修改 | 非暗房宿主跟随双主题令牌，暗房隔离容器内保持暗房语义 |
| `frontend/src/creative-canvas/components/SplitHandle.css` | 修改 | 替换硬编码分隔线颜色为双主题变量 |
| `frontend/src/creative-canvas/editor/workspace.css` | 修改 | 解除 `.cc-workspace` 强制深色锁死并映射深/浅双主题令牌；清理 `.btn-primary:hover`/`.cc-add-tool:hover` `#fff` 与空画布 `#d9dedb` 等暗色硬编码 |
| `frontend/src/creative-canvas/editor/cards.css` | 修改 | 替换硬编码暗底/白字为双主题变量 |
| `frontend/src/creative-canvas/editor/generation.css` | 修改 | 移除 L17 `color-scheme: dark` 与暗灰硬编码，接入双主题令牌 |
| `frontend/src/creative-canvas/editor/library.css` | 修改 | 适配双主题令牌并确保画布抽屉层级高于节点浮动工具栏 |
| `frontend/src/creative-canvas/editor/outline.css` | 修改 | 适配双主题令牌与节点树单行弹性对齐 |
| `frontend/src/creative-canvas/editor/agent.css` | 修改 | 移除 L30 `color-scheme: dark` 与白字硬编码，适配双主题令牌 |
| `frontend/src/creative-canvas/editor/agentMarkdown.css` | 修改 | 替换硬编码链接蓝与暗底块为双主题高对比变量 |
| `frontend/src/creative-canvas/viewer/viewer.css` | 修改 | 左侧舞台 `.v-stage` 显式锁定暗房语义防浅色混色，独立 `scale` 按压物理防箭头跳动，右侧 `AssetInfoPanel` 跟随双主题 |
| `frontend/src/creative-scene/scene.css` | 修改 | 仅在 `.cc-scene-editor` 根容器补齐暗房变量与 `color-scheme: dark` 隔离边界（不改 3D 业务样式与引擎） |
| `frontend/src/creative-image/image.css` | 修改 | 仅在 `.cc-image-editor` 根容器补齐暗房变量与 `color-scheme: dark` 隔离边界（不改图像编辑业务与引擎） |
| `frontend/src/pages/DashboardPage.tsx` | 修改 | 内部链接从 `/calendar`、`/customers*`、`/orders*`、`/reminders` 迁至 `/crm/*`（保留 `dashboard-v2-layout.test.mjs` 全部结构类名与后端口径断言） |
| `frontend/src/pages/dashboard/dashboardV2.css` | 修改 | 统一仪表盘 4 层卡片、时间轴防重叠标签、收入瀑布、热力图、5 档健康度与渠道矩阵为 Kettu 细线与克制暗房语义色阶（严格保留 `dashboard-v2-layout.test.mjs` 全部选择器与 `430px` 断点） |
| `frontend/src/pages/CustomersPage.tsx` | 修改 | 客户新建与详情跳转迁至 `/crm/customers*`，状态筛选接入 `SegmentedControl`（不改单次 `listCustomers` 查询与移动卡片逻辑） |
| `frontend/src/pages/CustomerNewPage.tsx` | 修改 | 建档成功与返回链接迁至 `/crm/customers*`；渠道（L105）与平台（L135）`<select>` 替换为 `SelectField`（保留 `<CustomerPicker candidateStatuses={['active']} />` 与 `prototype-contract.test.mjs` 契约） |
| `frontend/src/pages/CustomerDetailPage.tsx` | 修改 | 客户面包屑、合并跳转与查看档期链接迁至 `/crm/*`；备注/提醒/约单标签接入 `SegmentedControl` |
| `frontend/src/components/customers/CustomerProfileForm.tsx` | 修改 | 渠道 `<select>`（L122）替换为 `SelectField`（不改校验与提交逻辑） |
| `frontend/src/components/customers/IdentitySection.tsx` | 修改 | 私域平台 `<select>`（L98）替换为 `SelectField`（不改增删逻辑） |
| `frontend/src/components/customers/CustomerAvatar.css` | 修改 | 统一头像边框与双主题表面对比 |
| `frontend/src/components/customers/CustomerPicker.css` | 修改 | 统一搜索候选浮层细线阴影与丝绒悬停高亮 |
| `frontend/src/pages/OrdersPage.tsx` | 修改 | 订单阶段筛选接入 `SegmentedControl`（不改列表查询与状态语义） |
| `frontend/src/components/orders/OrderWorkspace.tsx` | 修改 | 订单关联客户跳转迁至 `/crm/customers/:id`；套系（L1187）与状态（L1241）`<select>` 替换为 `SelectField`，溢出菜单视觉对齐丝绒浮层 |
| `frontend/src/pages/CalendarPage.tsx` | 修改 | 使用 `isCalendarPath(window.location.pathname)` 兼容 `/crm/calendar` 与 `/calendar` |
| `frontend/src/pages/calendar/urlState.ts` | 修改 | 使用 `isCalendarPath(...)` 兼容 `/crm/calendar` 与 `/calendar` 删档 URL 对账 |
| `frontend/src/pages/calendar/CalendarToolbar.tsx` | 修改 | 周/月视图切换接入 `SegmentedControl`（不改快捷键与筛选逻辑） |
| `frontend/src/pages/calendar/DayDetailPanel.tsx` | 修改 | 查看订单链接迁至 `/crm/customers/:id`（保留 `v1-hardening.test.ts` 写操作按钮文案与绑定） |
| `frontend/src/pages/calendar/calendar.css` | 修改 | 统一月/周历网格、直边 `2.5px` 左侧色条、`SlotHoverCard`、当日详情冲突/转场语义与弹层双主题（严格保留 `v1-hardening.test.ts` 移动端 `bottom-sheet` 与 FAB 契约） |
| `frontend/src/components/schedule/ScheduleSlotDialog.tsx` | 修改 | 档期补录与查看客户/日历跳转迁至 `/crm/*`；夏令时重影时刻 `<select>`（L1076）替换为 `SelectField` |
| `frontend/src/components/schedule/ShootOrderFlow.tsx` | 修改 | 拍摄类型/关联订单（L179）与套系（L216）`<select>` 替换为 `SelectField` |
| `frontend/src/components/schedule/flow.ts` | 修改 | 档期引导链接迁至 `/crm/calendar*` |
| `frontend/src/pages/PackagesPage.tsx` | 修改 | 在售/下架筛选接入 `SegmentedControl`；拍摄类型（L510）与计价方式（L516）`<select>` 替换为 `SelectField` |
| `frontend/src/pages/RemindersPage.tsx` | 修改 | 提醒状态筛选接入 `SegmentedControl`（不改扫描与办结逻辑） |
| `frontend/src/planning/panels/BusinessPanel.tsx` | 修改 | 策划跳日历路径迁至 `/crm/calendar` |
| `frontend/src/planning/panels/CrmLinkPanel.tsx` | 修改 | 策划查看客户与档期链接迁至 `/crm/*` |
| `frontend/scripts/creative-first-entry.test.ts` | 新增 | 覆盖 `sanitizeReturnTo`（含段级白名单与异常输入）、`normalizeLegacyCrmPath`、`isCalendarPath`、`guestDraftStore`（匿名重试保留 / 退登清零 / StrictMode 幂等）、`themeStore`、访客首页零重型依赖与零禁用词单测 |
| `frontend/scripts/auth.test.ts` | 修改 | 将 `WelcomePage.tsx` 与 `LoginPage.tsx` 静态特征断言更新为 `GuestCreativeHome.tsx` / `SignInDialog.tsx` / `LoginForm.tsx`，保留零 `crm_token`、零认证存储与 `/shared/plans/:token` 隔离守卫 |
| `frontend/scripts/account-center.test.ts` | 修改 | 更新 `od-crm-theme` 单一写入者断言至 `themeStore.ts`、更新 `RequireAuth` 完整回跳路径断言、更新 CRM 导航不再含 `'planning'` 以及 `AccountSettingsPage` 解耦 `useShell()` 的断言 |
| `frontend/scripts/shoot-planning.test.ts` | 修改 | 更新 L163 `AppShell.tsx` 创意空间入口静态断言以匹配独立互跳按钮 |
| `frontend/scripts/v1-hardening.test.ts` | 修改 | 更新 L196-197 `AppShell.tsx` CRM 导航路径断言为 `/crm/customers` 与 `/crm/calendar` |
| `frontend/scripts/schedule.test.ts` | 修改 | 更新 `flow.ts` `/crm/calendar` 断言并补充 `/crm/calendar` 删档对账用例 |

---

## 验证与交付

### 验收矩阵与完成判据

| 关联验收 / 核心不变量 | 验证方法 | 完成判据 |
|---|---|---|
| **安全回跳、旧 CRM 兼容与日历对账** | 单测 `frontend/scripts/creative-first-entry.test.ts` + `frontend/scripts/schedule.test.ts` + `frontend/scripts/prototype-contract.test.mjs` | 8 类旧经营路径保留 `search/hash/state` 映射 `/crm/*`；外部/`//`/`#token=`/未知子路径（如 `/creative/unknown`、`/creative-evil`）/匿名页全部回落 `/creative`；`/oauth/consent?request=...` 保留；`/crm/calendar` 删档对账全绿；`prototype-contract.test.mjs` 绿灯 |
| **访客零私有请求、无竞态保稿登录与 StrictMode 幂等** | 单测 `creative-first-entry.test.ts` + `auth.test.ts` + 真实浏览器网络与交互走查 | `/` 匿名首屏 0 次私有 API 请求、未下载 ReactFlow/画布/3D chunk；发送触发同页登录，取消/401 输错重试均保留草稿；登录成功直达目标（无竞态抢跑覆盖）；`/creative` 预填后**不自动发送**且不覆盖 `HomeStart`；URL 与 Web Storage 零草稿；退出或跨账号后草稿清空 |
| **注册开关 Fail-Closed 与专用流程回归** | 单测 `auth.test.ts` + 回归 `plan-share.test.ts` + 浏览器模拟开关开启/关闭/500 | 仅 `public_registration_enabled=true` 在 `/`、弹层、`/login` 与 `/register` 显示注册入口；`/shared/plans/:token`、`/verify-email`、`/reset-password`、`/privacy`、`/oauth/consent`、`/shoot-plans/:id/run` 规则不变；邮箱验证成功进 `/creative` |
| **双系统分离、移动端可达与账号中心来源返回** | 回归 `account-center.test.ts` + `shoot-planning.test.ts` + `v1-hardening.test.ts` + `app-shell-layout.test.mjs` + 真实浏览器桌面/手机走查 | 创意空间与 CRM 主导航零混排（CRM 手机底栏仅 6 项经营入口，「前往创意空间」位于账号菜单）；两栖侧进 `/account` 分别显示「返回创意空间 / 返回 CRM 经营台」，直接访问回 `/creative`；`/account/settings` 从创意空间进入保存时区不报错且 CRM 切回刷新时区；桌面/折叠侧栏/`390×844` 移动端全可达；全仓 UI 零禁用称谓 |
| **全站默认深色、画布浅色对比、CRM 视觉统一与 8px/14px 浮起纸面** | 真实浏览器实测 `1440×900` 与 `390×844`（深色 + 浅色）计算样式与几何尺寸 + `prefers-reduced-motion` + 回归 `dashboard-v2-layout.test.mjs`/`avatar-layout.test.mjs`/`app-shell-layout.test.mjs`/`v1-hardening.test.ts` | 首次无偏好打开为 `data-theme="dark"`，首帧无白闪；画布顶栏可直接切换深浅并保留视口/选区/草稿；桌面非全屏区（含创意空间、CRM 6 大模块与账号中心）为 `8px` 外边距 + `14px` 圆角浮起纸面，全屏画布与移动端铺满且无横向溢出；浅色画布点阵、连线、节点文字、小地图与浮层实测可读；CRM 单色主操作与克制暗房语义色阶（拍摄/预留/空档/冲突）在深浅主题下对比清晰且今日时间轴零重叠；浅色下打开 3D 场景、分层图像与图片查看器无混色崩坏；零控制台报错与破损图 |
| **原型仅作视觉参考 · 既有逻辑零改动零丢失** | `git diff` 影响面审阅 + 全量回归既有前端测试集（`creative-canvas-*`、`creative-assets*`、`agent-*`、`creative-agent*`、`creative-scene*`、`dashboard-v2*`、`calendar-interaction.test.ts`、`schedule.test.ts`、`order-payment.test.ts`、`package-price.test.ts`、`customer-*`、`plan-share.test.ts`、`account-center.test.ts`、`auth.test.ts`）+ 浏览器抽检 | 非挂载点业务核心逻辑零改动；两套原型未涵盖的所有既有页面、子入口与交互（视频生成、文档节点、角色卡、资产导入/去重、助手排队/插队/后台任务、3D/图像编辑、CRM 业务流程与口径、旧策划/现场模式/分享）入口与行为 100% 保留；创意空间、CRM 与账号设置零原生 `<select>`；抽屉单击仅选中、查看器箭头按压零跳动、画布滚轮平移/`⌘/Ctrl` 缩放、节点树单行对齐均无退化 |
| **构建与门禁** | `cd frontend && npm run build` + `make test-frontend`；合回 `develop` 前按 `AGENTS.md` 执行 `make check-merge` | 前端构建通过、无 TypeScript/lint 错误、全量前端单测绿灯（另记录 3 个手动 E2E 脚本 `creative-canvas-commands.e2e.mjs:223`、`creative-media.e2e.mjs:490`、`creative-text-canvas.e2e.mjs:220` 登录默认等待路径由 `/dashboard` 对齐为 `/creative` 作为可选手工 E2E 同步项） |

### 交付顺序（实施依赖）

1. **底座与共享精修基元先行**：落 `frontend/index.html`、`frontend/src/theme/*`、`frontend/src/index.css` 权威双主题令牌（含 CRM 暗房语义色阶）、`frontend/src/components/ui/{GlideScope,SegmentedControl,SelectField,ui.css}`、`frontend/src/routing/routes.ts` 及对应纯函数单测。
2. **认证、外壳拆分与旧地址兼容**：落 `guestDraftStore`、`session.ts` 退登清稿、`LoginForm`、`SignInDialog`、`AuthenticatedRoot`（含 `invalidateTimezone`）、`App.tsx`、CRM `AppShell` 独立化（含折叠侧栏与无 `.theme-toggle` 冲突主题按钮）、经营页与 `planning/panels/` `/crm/*` 路径及日历对账兼容、`AccountCenter*` 规范化与解耦；立即跑通 `auth.test.ts`、`account-center.test.ts`、`shoot-planning.test.ts`、`v1-hardening.test.ts`、`schedule.test.ts`、`app-shell-layout.test.mjs`、`prototype-contract.test.mjs`。
3. **访客首页与创意首页闭环**：落零重型依赖 `CreativeSidebarChrome`、`GuestCreativeHome`、`GuestHomeComposer`、`publicSamples.ts`、`CreativeLayout`/`AppSidebar`（Desk+8px/14px Sheet 与移动端抽屉）、`HomePage`/`HomeComposer`（StrictMode 幂等草稿承接、清除 `Sparkles`），删除 `WelcomePage`，验证匿名首屏零私有请求与零重型 chunk。
4. **项目页、资产库与画布全量双主题、暗房隔离与组件精修**：升级 `Picker` 替换创意空间 3 处原生 `<select>`、`ProjectsPage`/`AssetsPage` 接入 `SegmentedControl`/`GlideScope`、`WorkspacePage` 顶栏主题开关、`CanvasView` 4 处绘制主题化、`.cc-workspace` 双主题化及 `.cc-scene-editor`/`.cc-image-editor`/`.v-stage` 暗房隔离。
5. **CRM 经营台全套内页视觉统一、自定义下拉替换与全站双主题验收**：对齐 `dashboardV2.css`、`calendar.css`、`v1-hardening.css`、`settings.css`、`account-settings.css`、`CustomerAvatar.css`、`CustomerPicker.css`、`AgentConsentPage.css`，将 CRM 与账号设置 12 处原生 `<select>` 替换为 `SelectField`/`SegmentedControl`、各列表/日历/详情标签接入 `SegmentedControl`，跑通全部前端单测（含 6 组 CRM 静态守卫）并完成创意空间 + CRM + 账号中心在 `1440×900` 与 `390×844` 深浅双主题下的浏览器实测验收。

### 回滚边界

本次无数据库迁移、无后端 API/契约变更、无存储格式破坏；若需回滚只需还原前端提交即可，浏览器已存 `od-crm-theme` 值（`'dark'` / `'light'`）保持前后向兼容。

---

## 未决事项

| 问题 / 假设 | 影响的设计或交付 | 解决方式 | 最晚解决时点 |
|---|---|---|---|
| 公开示例摄影素材的正式商用授权核对（当前原型使用 `docs/prototypes/creative-first-entry/media/` 评审素材） | `frontend/src/creative-canvas/home/publicSamples.ts` 所引用的生产公开示例图片资源 | Owner 确认授权清晰的公开示例摄影作品并放入 `frontend/public/samples/`（代码层已具备图片失败降级排版兜底，不阻塞开发与测试） | 正式发布上线前（`lti-close` 前核验完毕） |

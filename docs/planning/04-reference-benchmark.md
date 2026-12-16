# 参考项目对标与迭代清单（冰蓝桌面 / Lucent）

> 本文是增量迭代的评估文档，不是实施承诺。所有结论需经维护者确认后才进入批次排期。
>
> 参考对象：
> - 冰蓝桌面（keros68/binglan）：.NET 10 + WPF，桌面信息卡、分组盒、Dock、顶部信息条、Windows 任务栏外观。
> - Lucent（Ayoub-Yone/Lucent）：Tauri v2 + Rust + React 19 + Tailwind v4 + WebGL2，任务栏替代型浮动 Dock。
>
> 对标方式：只阅读公开 README、用户指南、开发说明与公开产品行为，不克隆、不打开参考项目源码。

---

## 0. 结论速览

| 方向 | 冰蓝可借鉴点 | Lucent 可借鉴点 | LuminaDesk 现状 | 结论 |
|---|---|---|---|---|
| 桌面信息卡 | 卡片级独立外观、卡片列表+详情、吸附对齐、卡片间距、标题按钮悬停显示 | 栏内小组件的信息密度与排列 | 已有 6 类组件、盒子拖动/缩放/折叠/锁定、Rust `widgets.json` 持久化；无卡片级外观 | 借鉴并改造适配，P0 |
| 分组盒 | 自动收起、失效路径占位、类型筛选、自动收纳、临时浮起、拖拽复制映射 | 无 | 已有拖动/缩放/锁定/卷起/重命名/盒内排序/跨盒拖拽/按类型整理 | 核心能力补齐，P0；临时浮起 P1 |
| Dock | 固定/运行/未读、窗口缩略图、悬停放大、智能隐藏、图标尺寸、选择显示器、拖放打开 | 搜索/媒体/日历/系统状态一体化、全屏自动避让、Win 键交互、每屏独立 | 桌面带内 Dock，磁吸放大、排序、自动隐藏、运行圆点、窗口/文件夹预览；Rust `dock.json` 持久化 | 借鉴交互，不搬实现；P0 配置与基础能力已完成，悬浮模式 P1 |
| 任务栏上置 | 自建顶部信息条（不是移动原生任务栏） | 用浮动栏替代任务栏 | 无任务栏模块；已有桌面带浮层与顶部灵动岛 | 推荐「自建顶部信息条」，P1；移动原生任务栏不推荐 |
| 任务栏重构 | 任务栏透明/模糊/自动隐藏 | 完整任务栏替代方案 | 无 | 仅做 P2 技术 Spike，不进入近期默认能力 |

一句话结论：**近期以「信息卡 + 分组盒 + Dock 配置化」为 P0，以「顶部信息条 + Dock 悬浮模式」为 P1，任务栏替代只做 P2 预研，不碰系统 shell。**

---

## 1. 许可证与合规边界

### 1.1 冰蓝桌面

- 许可证为 **PolyForm Noncommercial 1.0.0**，属于「源码可见但非 OSI 开源」：允许个人学习、研究与非商业用途，商业使用需另行书面授权。
- LuminaDesk 为 MIT 且面向 GitHub 公开仓库，**不能引入任何冰蓝源码、样式、资源、文案、数据结构或构建配置**，否则会形成许可污染，且与本项目 MIT 授权冲突。
- 只借鉴公开产品行为与交互范式；实现必须 clean-room 自研，并遵守 [02-specifications.md](./02-specifications.md) 第 4 节流程。
- 不在 UI、文档、提交信息中使用「冰蓝」「BingLan」等名称作为功能命名或卖点。

### 1.2 Lucent

- 许可证为 **MIT**，与本项目兼容，理论上可复用代码并保留版权声明。
- 但本项目仍执行「不直接搬运源码」的约束；Lucent 使用 Tailwind v4、React 19、WebGL2 与大量系统级能力（DXGI 桌面复制、WinEventHook、低级鼠标钩子、剪贴板监听），与 LuminaDesk 的 CSS Modules + zustand + 壁纸采样玻璃栈差异较大，硬拷会破坏现有架构。
- 只借鉴信息架构、交互流程与视觉方向，不复制组件、类名、变量命名与内部实现。

### 1.3 依赖与素材

- 不新增 GPL/LGPL/AGPL 依赖；新增依赖需记录名称、版本、许可证、用途、是否可替换。
- 不使用参考项目的图标、字体、截图、颜色组合与文案。
- 天气数据若引入，需遵守数据源署名要求，并做本地缓存与失败退避。

---

## 2. 三项目架构对照

| 维度 | 冰蓝桌面 | Lucent | LuminaDesk |
|---|---|---|---|
| 技术栈 | .NET 10 + WPF + C++/WinRT 组件 | Tauri v2 + Rust + React 19 + Tailwind v4 + WebGL2 | Tauri v2 + Rust + React 18 + CSS Modules + zustand |
| 桌面层 | WPF 窗口常驻桌面层，Win+D 可见 | 无桌面层，直接替代任务栏 | WorkerW 壁纸层 + 全屏浮层，Win+D 兼容 |
| 任务栏 | 顶部信息条 + 原生任务栏外观适配 | 隐藏原生任务栏，自建浮动任务栏 | 未涉及 |
| Dock | 底部 AppBar 式应用栏 | 浮动任务栏内置应用区 | 桌面带内玻璃 Dock |
| 分组盒 | 路径映射收纳盒，支持自动收起/自动收纳 | 无 | 路径映射收纳箱，支持拖动/缩放/卷起/整理 |
| 信息卡 | 独立卡片 + 卡片级外观 + 多数据源 | 栏内小组件 | 浮层组件盒子 + 全局外观 |
| 配置 | `%LOCALAPPDATA%\BingLanWidgets\widgets.json` | `%APPDATA%\lucent` | `settings.json` / `widgets.json` / `containers.json`，Rust 单写者 |
| 多屏 | 每屏独立桌面配置 | 每屏独立栏 | 显示器注册表 + 主屏完整，副屏可选接管 |

---

## 3. 模块逐一分析

### 3.1 桌面信息卡（小组件）

#### 冰蓝的实现思路

- 时间、问候、天气、CPU/RAM/网络、音频频谱作为独立卡片常驻桌面层，不遮挡普通窗口，Win+D 后仍可见。
- 卡片可拖动、缩放、锁定；靠近其他卡片自动对齐并保持「卡片间自动留白」，按住 Alt 临时关闭吸附。
- 全局外观 + 单卡独立外观两层模型：字体、字号、颜色、材质、尺寸可单卡覆盖，也可恢复跟随全局。
- 时间卡片提供 4 套版式与 24 小时制/日期/农历开关；待办卡片支持列表/周历、截止时间、倒数日；便签支持多行与折叠摘要。
- 设置中心「桌面卡片」页采用左侧卡片列表 + 右侧详情，详情顶部固定操作栏（重命名、显示/隐藏、锁定、恢复默认位置、移除）。
- 标题栏按钮默认仅在鼠标移上时显示，降低视觉噪音。

#### 优点

- 单卡可控，用户不需要为了一个颜色改全局。
- 设置路径清晰：列表选中 → 详情操作，符合 Windows 11 设置习惯。
- 吸附与留白规则成熟，卡片混排不容易乱。
- 卡片信息密度高，但通过版式与折叠控制噪音。

#### 缺点与适配难点

- WPF 卡片体系与 LuminaDesk 的 WebView 浮层不同，不能复用其材质、布局与资源。
- 卡片级外观需要扩展 `WidgetConfig` 并注入每卡 CSS 变量，涉及持久化、控制台、渲染三层。
- 天气与音频频谱是全新数据源：天气涉及网络、缓存、退避与署名；频谱涉及 WASAPI 环回采集，性能与隐私成本高。
- 卡片多时，浮层窗口的命中区上报与重渲染压力会上升。

#### LuminaDesk 现状

- 组件类型：`clock`、`date`、`cpuMem`、`notes`、`todo`、`music`，见 [ipc.ts](../src/lib/ipc.ts) 与 [widgets.rs](../src-tauri/src/commands/widgets.rs)。
- 盒子能力：整卡拖动、右下角缩放、双击折叠为胶囊、锁定、吸附，见 [WidgetBox.tsx](../src/components/widgets/WidgetBox.tsx)。
- 持久化：`widgets.json` 已有 `schema_version`，字段为 `id/kind/x/y/w/h/collapsed/locked/name/display_id`。
- 外观：只有全局主题、强调色、字体、透明度，没有单卡覆盖。
- 设置入口：控制台只在「通用设置」里提供组件 X/Y 调位与删除，没有卡片列表/详情/独立外观。

#### 结论

**适合借鉴，需要改造适配。** 借鉴「卡片级配置模型 + 列表/详情信息架构 + 吸附留白 + 标题控件悬停显示」，不引入 WPF 材质与音频频谱的现成实现。

---

### 3.2 分组盒（收纳箱）

#### 冰蓝的实现思路

- 只记录路径映射，不移动、不改写原文件；添加、排序、移除只影响映射。
- 折叠为标题条，可选「鼠标离开 5 秒后自动收起」；折叠态显示项目数。
- 全局快捷键可把收纳盒临时浮起到当前窗口上层，拿文件/拖文件后按 Esc 退回。
- 盒内拖拽排序、跨盒转移，按住 Ctrl 复制映射；右键可修改映射显示名称。
- 失效路径保留并显示「已失效」，支持重新定位；U 盘/网络盘未连接不误删。
- 可选「自动刷新」：桌面新文件按类型自动入盒，原文件删除后映射自动清理。
- 每个盒可勾选收纳类型或自定义扩展名。
- 默认只移除映射；「删除原文件」需显式开启并二次确认，删除进回收站。
- 未归类区域可切换「仅显示图标、隐藏底纹和边框」，空白处点击穿透给原生桌面。

#### 优点

- 数据安全边界清晰：默认只动映射。
- 折叠、自动收起、失效占位、类型筛选都是高频真实需求。
- 设置中心与桌面卡片双向同步，用户不需要在两处维护。

#### 缺点与适配难点

- 临时浮起需要置顶窗口与全局热键，涉及新的窗口层级与命中测试。
- 自动收纳需要文件监听与类型判定，需避免与现有「按类型整理」互相打架。
- 未归类透明模式与现有「双击隐藏桌面内容」是两套语义，需要明确取舍。

#### LuminaDesk 现状

- `GroupEntry` 已有 `id/name/x/y/w/h/locked/item_paths/display_id`，见 [container.rs](../src-tauri/src/commands/container.rs)。
- [IconBox.tsx](../src/components/icons/IconBox.tsx) 已有标题栏拖动、缩放、锁定、双击卷起、内联重命名、盒内拖拽排序、跨盒拖拽、拖出回桌面、右键菜单。
- 已有「按类型整理」与文件监听 `fs-changed`。
- 卷起态只保留在会话内，不写盘，避免下次启动全是窄条。
- 缺少：自动收起、失效路径占位与重新定位、类型筛选、自动收纳、拖拽复制映射、临时浮起。

#### 结论

**适合借鉴，低风险增量。** 自动收起、失效占位、类型筛选、自动收纳可以完全在现有 `IconBox` + `containers.json` 内完成，列为 P0；临时浮起需要新窗口与热键，列为 P1。

---

### 3.3 Dock

#### 冰蓝的实现思路

- 屏幕底部应用栏：固定应用、运行状态、未读提醒、实时窗口缩略图、悬停放大、智能隐藏、拖放打开。
- 支持图标大小（小/标准/大）、选择显示器、单行外观摘要与独立外观。
- 右键可「发送到文件收纳盒」，与分组盒形成联动。
- 总览卡（默认 `Ctrl+Alt+F`）整合应用分类、常用文件夹与本机搜索。

#### Lucent 的实现思路

- 直接替代 Windows 任务栏：固定应用、运行应用、搜索、音乐、日历、AI 用量、系统状态、音量、时钟集中到一条浮动栏。
- Win 键打开/关闭 Lucent 菜单；开始按钮支持自定义图片/GIF。
- 全屏游戏/视频时自动隐藏（WinEventHook），鼠标触边唤出。
- 每屏独立栏，任意屏幕底边可唤出。
- 实时液态玻璃通过 DXGI 桌面复制 + WebGL2 实现；另有剪贴板历史、托盘面板、USB 弹出、外设电量等系统级能力。
- 提供 `Ctrl+Alt+Shift+R` 随时恢复原生任务栏的逃生通道。

#### 优点

- 信息密度高，常用操作一屏可达。
- 全屏避让、每屏独立、恢复逃生通道是任务栏级产品的必备体验。
- 右键联动收纳盒，形成「入口 → 收纳」闭环。

#### 缺点与适配难点

- Lucent 的大量能力依赖系统级钩子与桌面复制，和 LuminaDesk「不新增全局钩子」的既有约束冲突，安全软件误报风险高。
- 替代任务栏意味着接管 Win 键、托盘、开始菜单、全屏判定、Explorer 重启恢复，故障面远大于桌面组件。
- 实时液态玻璃与 WebGL2 渲染栈和现有壁纸采样玻璃不兼容。

#### LuminaDesk 现状

- Dock 渲染在 `widgets-0` 浮层窗口内，属于桌面带（桌面图标之上、普通窗口之下），见 [WidgetsPage.tsx](../src/windows/widgets/WidgetsPage.tsx) 与 [widgets_layer.rs](../src-tauri/src/widgets_layer.rs)。
- 已有磁吸放大、拖拽排序、自动隐藏、运行圆点、窗口缩略图预览、文件夹预览、右键菜单。
- 配置保存在 localStorage，通过 BroadcastChannel 跨窗口同步，见 [dock.ts](../src/stores/dock.ts)。
- 缺少：Rust 持久化、图标尺寸、悬浮于普通窗口之上、未读角标、拖放打开、选择显示器、多屏 Dock。
- 当前底部固定 `bottom: 58px`，用于避开系统任务栏，见 [Dock.module.css](../src/components/dock/Dock.module.css)。

#### 结论

**借鉴交互，不搬实现。** 先把配置迁入 Rust 并补齐图标尺寸/放大开关/发送到收纳箱，列为 P0；「悬浮于普通窗口之上」需要新的顶层窗口与命中测试改造，列为 P1，并必须先确认产品语义。文件拖放打开受 Tauri 窗口级拖放与桌面文件拖放冲突影响，拆到 P1-8 Spike。

---

### 3.4 任务栏上置

#### 三种可能含义

| 方案 | 含义 | 可行性 | 风险 |
|---|---|---|---|
| A. 自建顶部信息条 | 在屏幕顶部放一条自有栏，展示时钟、媒体、状态、快捷入口 | 高，和现有浮层/灵动岛同源 | 中，需处理全屏避让与多屏 |
| B. 移动 Windows 原生任务栏到顶部 | 通过 `SetWindowPos`/AppBar 改 `Shell_TrayWnd` 位置 | 低，Windows 11 不提供原生支持 | 极高，Explorer 更新即失效，安全软件误报 |
| C. 隐藏原生任务栏并自建替代 | Lucent 路线 | 中高，但工作量与故障面最大 | 极高，需接管 Win 键、托盘、开始菜单、全屏判定 |

#### 冰蓝的做法

- 不做「移动原生任务栏」，而是提供**顶部信息条**：可放顶部或底部，集成时钟、搜索、托盘、音量、电量、网络、输入法、外设电量等模块；支持模块顺序、高度、选择显示器、显示桌面图标时自动隐藏。
- 另提供原生任务栏外观适配（透明、模糊、自动隐藏）与可选的「完全隐藏原生任务栏」，由独立守护进程负责异常恢复。

#### LuminaDesk 现状

- 没有任务栏模块；`display` 注册表已提供逐屏工作区与任务栏内缩信息，可直接用于顶部栏定位。
- 已有顶部居中灵动岛（媒体会话时出现），可作为顶部信息条的视觉与交互起点，见 [DynamicIsland.tsx](../src/components/island/DynamicIsland.tsx)。
- 现有浮层位于桌面带，若顶部栏也放在桌面带，会被普通窗口遮挡；若要常驻可见，必须新增顶层窗口。

#### 结论

**推荐 A：自建顶部信息条，不移动原生任务栏。** 这是「任务栏上置」在 LuminaDesk 架构下风险最低、用户价值最高的落地方式。B 不推荐；C 仅作为 P2 预研。

---

### 3.5 任务栏重构（参考 Lucent）

#### 可借鉴

- 信息架构：固定应用、运行应用、搜索、媒体、系统状态、时钟分区组织，一眼可扫。
- 交互：Win 键开合、全屏自动隐藏、鼠标触边唤出、每屏独立、恢复原生任务栏的逃生快捷键。
- 视觉：栏体与按钮的层级、间距、悬停反馈、玻璃状态切换。
- 工程：Tauri v2 + React 的窗口/状态拆分方式可作为架构对照（不复制代码）。

#### 不建议引入

- 隐藏并替代原生任务栏、接管 Win 键与开始菜单。
- DXGI 桌面复制 + WebGL2 实时液态玻璃。
- 低级鼠标钩子、剪贴板历史、USB 弹出、外设电量、AI 用量等外围系统能力。
- 这些能力与 LuminaDesk 的「桌面工作台」定位、既有「不新增全局钩子」约束、性能预算和开源审查成本不匹配。

#### 结论

**近期不做任务栏替代。** 若坚持探索，先做 P2 Spike，并设置硬门槛：默认关闭、可一键恢复原生任务栏、异常退出自动恢复、不新增默认开启的全局钩子、全屏/多屏/混合 DPI 全部通过。Spike 通过前不进入主干。

---

## 4. 兼容性、迁移成本与风险

| 模块 | 与现有架构兼容性 | 迁移成本 | 主要风险 | 决策 |
|---|---|---|---|---|
| 卡片级外观 | 高，扩展 `WidgetConfig` 与 CSS 变量 | S–M | schema 升级、旧配置回填、控制台复杂度 | 借鉴，P0 |
| 卡片列表/详情 | 高，复用控制台卡片布局 | S | 页面变长、窄窗口布局 | 借鉴，P0 |
| 收纳箱自动收起/失效占位/类型筛选 | 高，全部在现有组件内 | S–M | 与卷起态、拖拽状态互相干扰 | 借鉴，P0 |
| 收纳箱自动收纳 | 中，依赖文件监听与类型规则 | M | 误收纳、与「按类型整理」重叠 | 借鉴，P1 |
| 收纳箱临时浮起 | 低，需要置顶窗口与热键 | L | 层级、命中、Esc 退出、焦点 | 借鉴，P1 |
| Dock 配置迁入 Rust | 高，复制 groups/widgets 持久化模式 | M | localStorage 双写、迁移丢失 | 改造，P0 |
| Dock 图标尺寸/放大开关/收纳箱联动 | 高 | S–M | 命中区、图标缓存 | 已完成，P0 |
| Dock 文件拖放打开 | 中 | M | Tauri 窗口拖放与桌面拖放冲突 | 仅 Spike，P1 |
| Dock 悬浮模式 | 中，需要新顶层窗口与逐窗命中区 | L | z 序、全屏、任务栏、内存 | 已完成首版，P1 |
| 顶部信息条 | 中，需要新窗口或复用灵动岛 | M–L | 全屏避让、多屏、性能 | 借鉴，P1 |
| 任务栏替代 | 低 | XL | shell 接管、Win 键、托盘、误报 | 仅 Spike，P2 |
| 移动原生任务栏 | 极低 | XL | 系统不兼容、更新失效 | 不引入 |

---

## 5. P0 / P1 / P2 迭代清单

> 复杂度：S（小，单模块）、M（中，跨前后端）、L（大，涉及窗口/架构）、XL（系统级）。  
> P0 不改变现有窗口层级；P1 允许新增窗口；P2 只做预研。

### 5.1 P0：不改窗口架构，先提升现有五大功能

| 编号 | 方向 | 交付内容 | 主要改动 | 验收要点 |
|---|---|---|---|---|
| P0-1 | 信息卡 | 单卡外观（强调色、文字色、字体、材质、圆角、不透明度）；控制台新增卡片列表 + 详情 + 恢复跟随全局 | [widgets.rs](../src-tauri/src/commands/widgets.rs)、[ipc.ts](../src/lib/ipc.ts)、[widgetStyle.ts](../src/lib/widgetStyle.ts)、[WidgetBox.tsx](../src/components/widgets/WidgetBox.tsx)、[ControlPage.tsx](../src/windows/control/ControlPage.tsx) | 旧 `widgets.json` 无损读取；单卡改动即改即生效；重启保持；恢复全局可用 |
| P0-2 | 信息卡 | 卡片间距/对齐规则与标题按钮悬停显示；锁定位置后不可误拖；卡片列表支持重命名/显示隐藏/恢复默认位置/移除 | `WidgetBox` 的 `snapMove`、控制台组件行 | 拖动吸附可预期；Alt 临时关闭吸附；窄窗口无横向滚动 |
| P0-3 | 分组盒 | 自动收起（每盒可配、默认关闭）、失效路径占位与重新定位、类型筛选/自定义扩展名 | [container.rs](../src-tauri/src/commands/container.rs)、[IconBox.tsx](../src/components/icons/IconBox.tsx)、[groups.ts](../src/stores/groups.ts) | 离开 5 秒折叠；U 盘/网络盘断开显示失效且不误删；筛选后盒内只显示匹配项 |
| P0-4 | 分组盒 | 新盒命名流程与盒标题双向同步；盒内标题按钮悬停显示；整理预演（展示将移动项，确认后执行） | `ContainerPage`、`IconBox`、`tidy.ts` | 新建即进入命名；取消预演无副作用 |
| P0-5 | Dock | 固定项与开关迁入 Rust `dock.json`（schemaVersion、enabled、items、initialized、auto_hide、icon_size、magnification），IPC + 事件广播；localStorage 一次性迁移（已完成） | 新增 `src-tauri/src/commands/dock.rs`、[dock.ts](../src/stores/dock.ts)、[ipc.ts](../src/lib/ipc.ts)、`lib.rs` | 重启保持；两个窗口同时改动后收敛；旧 localStorage 配置不丢 |
| P0-6 | Dock | 图标尺寸三档、悬停放大开关、右键「添加到收纳箱」（已完成；拖放打开拆到 P1-8） | `Dock.tsx`、`Dock.module.css`、`groups.ts` | 三档尺寸命中区正确；关闭放大后排序仍可用；发送后收纳箱实时更新 |
| P0-7 | 设置 | 控制台导航新增「桌面组件」「Dock 与栏」分组，承载上述开关与卡片详情；只读模式下控件禁用 | [ControlPage.tsx](../src/windows/control/ControlPage.tsx)、`ControlPage.module.css` | 不新增页面也能直达；窄窗口自适应；只读横幅一致 |

### 5.2 P1：新增能力，需要窗口或新数据源

| 编号 | 方向 | 交付内容 | 主要改动 | 前置条件 |
|---|---|---|---|---|
| P1-1 | 顶部信息条 | 顶部/底部可选信息条：时钟、媒体、系统状态、快捷入口；选择显示器、高度、模块顺序、全屏自动隐藏（已完成首版：`chrome-0` + `topbar.json`；"显示桌面图标时自动隐藏"后置） | 新增 `chrome_window.rs`、`TopBar` 组件、`topbar` 配置、控制台入口 | 确认「上置」采用自建栏；完成逐窗命中区改造（均已满足） |
| P1-2 | Dock | 悬浮模式：Dock 浮于普通窗口之上，支持全屏自动隐藏与触边唤出；默认仍为桌面带模式（已完成首版：`dock.json.floating` + chrome-0 渲染；多屏 Dock 归入 P1-7） | `chrome_window.rs`、Dock 渲染迁移、全屏检测 | 完成 P0-5；确认悬浮语义与逃生方式（控制台开关 + Dock 右键切换） |
| P1-3 | 信息卡 | 天气卡片：缓存、失败退避、手动刷新、数据源署名、离线降级（已完成首版：Rust 天气服务 + `weather.json` + `Weather.tsx`；Open-Meteo 主源、wttr.in 备用、30 分钟缓存、1/5/15/60 分钟退避、控制台城市搜索与 CC BY 4.0 署名） | Rust 网络命令、`Weather.tsx`、`widgets.rs` 新 kind | 数据源与隐私说明确认（已确认：免密钥公共源 + 城市搜索） |
| P1-4 | 信息卡 | 音频频谱卡片：WASAPI 环回采集、静音降级、可关闭；不录音、不落盘（已完成首版：Rust `spectrum` 模块 + `Spectrum.tsx`；默认渲染端点共享模式 LOOPBACK、50ms/约 20 fps、32 对数频段、Hann + 自研 radix-2 FFT、静音/无端点全零降级、引用计数按需启停；前端仅订阅挂载卡片时采集） | 新增 `src-tauri/src/spectrum/mod.rs`、`Spectrum.tsx`、`widgets.rs` 新 kind、Cargo `Win32_Media_Audio` feature | 性能与隐私评审通过（已确认：只输出频谱电平、按需采集、约 20 fps） |
| P1-5 | 分组盒 | 临时浮起：全局热键 + 置顶副本窗口 + Esc 退回 | `RegisterHotKey`、置顶窗口、`IconBox` 复用 | 热键冲突与焦点方案确认 |
| P1-6 | 分组盒 | 自动收纳：桌面新文件按盒类型自动入盒；原文件删除自动清理映射 | `fs_watch`、`groups.ts`、`containers.json` | 与「按类型整理」边界确认 |
| P1-7 | Dock | 未读角标、每屏 Dock/信息条、窗口预览性能治理 | `runningWindowApps`、Dock 多实例 | 多屏实机验证 |
| P1-8 | Dock | 文件拖放打开 Spike：验证 Tauri 窗口级拖放、Dock 区域命中与桌面文件拖放不冲突 | `onDragDropEvent`、命中判断、打开语义 | 桌面拖放零回归后再实现 |

### 5.3 P2：探索与不建议

| 编号 | 方向 | 内容 | 结论 |
|---|---|---|---|
| P2-1 | 任务栏重构 | Lucent 式任务栏替代 Spike：AppBar、Win 键、托盘、全屏判定、恢复原生任务栏 | 仅 Spike，默认关闭，不进入主干 |
| P2-2 | 任务栏上置 | 移动原生任务栏到顶部 | 不引入 |
| P2-3 | 任务栏外观 | 原生任务栏透明/模糊/自动隐藏 | 版本脆弱，暂不做 |
| P2-4 | 视觉 | DXGI 桌面复制 + WebGL2 实时液态玻璃 | 不引入，维护现有壁纸采样玻璃 |
| P2-5 | 外围 | 剪贴板历史、USB 弹出、外设电量、AI 用量 | 不引入，超出产品定位 |
| P2-6 | 分组盒 | 未归类区域「仅显示图标、隐藏底纹」透明模式 | 与双击隐藏语义冲突，暂不做 |

---

## 6. 模块设计草案

### 6.1 数据模型

#### 组件配置（`widgets.json` 增量字段）

```rust
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct WidgetStyle {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub accent_color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text_color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub font_family: Option<String>,
    /// glass / solid / none
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub material: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub radius: Option<u32>,
    /// 整体不透明度 0-100
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub opacity: Option<u32>,
}
```

- `WidgetConfig` 增加 `#[serde(default)] pub style: WidgetStyle`；旧文件缺省为空对象，等价于「跟随全局」。
- 全部为可选增量字段，不提升 `schema_version`；旧配置可直接读取，Rust 侧在加载与写入时统一做颜色/材质/数值校验。
- 不改变 `x/y/w/h/collapsed/locked/name/display_id` 语义。
- 前端以 CSS 变量注入单卡样式，避免为每张卡写独立样式类。
- 字号缩放需要逐组件改造排版，本批次不做，后续作为独立排版任务评估。

#### 收纳箱（`containers.json` 后续增量）

```rust
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GroupEntry {
    // 既有字段保持不变
    #[serde(default)]
    pub auto_collapse_secs: u32, // 0 = 关闭
    #[serde(default)]
    pub auto_ingest: bool,
    #[serde(default)]
    pub include_types: Vec<String>,
}
```

- 默认全部关闭，旧配置行为不变。
- 失效路径不落盘为独立字段，由前端根据 `fs_exists` 结果派生，避免持久化脏数据。

#### Dock（`dock.json`，已落地）

```rust
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DockStore {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    #[serde(default = "default_enabled")]
    pub enabled: bool,
    #[serde(default)]
    pub items: Vec<String>,
    /// 是否已用桌面图标播种过（只自动播种一次）
    #[serde(default)]
    pub initialized: bool,
    #[serde(default)]
    pub auto_hide: bool,
    /// 40 / 44 / 48
    #[serde(default = "default_icon_size")]
    pub icon_size: u32,
    #[serde(default = "default_magnification")]
    pub magnification: bool,
}
```

- 采用与 `groups`/`widgets` 相同的 Rust 单写者 + 原子写 + `.bak` 回退 + `lumina://dock-changed` 事件广播。
- 前端启动时若 `dock.json` 不存在且 localStorage `lumina.dock.v1` 有旧数据，调用一次 `dock_save` 迁移；成功后才删除旧键，失败保留旧数据。
- 播种逻辑必须等待 `hydrated=true`，避免远端配置到达前覆盖用户已有 Dock。
- 后续多屏 `display_id` 与悬浮模式字段按 `serde(default)` 增量添加，不升级全局 schema。

#### 顶部信息条（独立 `topbar.json`，已落地。）

```rust
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TopBarSettings {
    #[serde(default)]
    pub enabled: bool,
    /// top / bottom
    #[serde(default = "default_top")]
    pub position: String,
    #[serde(default = "crate::persistence::default_display_id")]
    pub display_id: String,
    #[serde(default = "default_bar_height")]
    pub height: u32,
    #[serde(default)]
    pub modules: Vec<String>,
    #[serde(default = "default_true")]
    pub auto_hide_fullscreen: bool,
}
```

- 模块建议先做：时钟、媒体、CPU/内存、快捷入口；托盘、音量、输入法等系统模块后置。
- 首版已实现：时钟、媒体（播放/暂停）、CPU/内存、快捷入口（打开控制台）；模块勾选与顺序可在控制台调整。
- 默认关闭，避免首次启动改变用户桌面。
- 写入路径与 `dock.json` 一致：Rust 单写者 → 原子写 → `lumina://topbar-changed` 广播；只读模式拒绝写入。

### 6.2 窗口与层级

- `widgets-0` 继续承载桌面带内容：桌面图标、收纳箱、信息卡、桌面模式 Dock。
- 新增 `chrome-0`（P1）承载需要浮于普通窗口之上的 UI：顶部信息条、悬浮模式 Dock（已完成）。
- 悬浮 Dock 与顶部信息条共用同一 chrome 窗口：二者都关闭时窗口隐藏，至少开启其一时窗口常驻；悬浮 Dock 跟随 chrome 窗口所在显示器（默认主屏，开启顶部信息条时为信息条所选屏幕）。
- `chrome-0` 必须复用 `window_assembly` 的无边框、免激活、去 DWM 装饰逻辑；每个窗口使用独立 `userDataDir`，避免 WebView2 并发初始化失败。
- z 序策略：`chrome-0` 默认置顶但免激活；全屏应用前台时隐藏；退出全屏后恢复。必须提供托盘/快捷键逃生入口。
- 几何统一取 `display` 注册表的工作区与 DPI，禁止窗口内自行读主屏。

### 6.3 逐窗命中区改造（P1 前置，已完成）

现有 [hit_test.rs](../src-tauri/src/utils/hit_test.rs) 已由**全局单例**改为按窗口 label 隔离：`REGIONS` 与 `HIT_LOCKS` 均以窗口 label 为键，`widgets-0` 与 `chrome-0` 的命中区和拖动锁互不覆盖。

```rust
pub fn set_regions(label: &str, regions: Vec<HitRegion>);
pub fn regions_snapshot(label: &str) -> Vec<HitRegion>;
pub fn set_hit_locked(label: &str, locked: bool);
pub fn hit_locked(label: &str) -> bool;
```

- 前端 `hitTestSetRegions` 已增加 `label` 参数（`widgets-0` / `chrome-0`）。
- `WM_NCHITTEST` 子类化按窗口 label 查询自己的区域与锁。
- 保留现有纯函数单测，新增「两窗口互不影响」用例。
- 这是 P1 的硬前置，已完成；`chrome-0` 已按此机制接入。

### 6.4 事件与状态

| 事件 | 方向 | 说明 |
|---|---|---|
| `lumina://widgets-changed` | Rust → 所有窗口 | 组件配置变更（已有） |
| `lumina://groups-changed` | Rust → 所有窗口 | 分组配置变更（已有） |
| `lumina://settings-changed` | Rust → 所有窗口 | 设置变更（已有） |
| `lumina://display-changed` | Rust → 所有窗口 | 显示器拓扑变化（已有） |
| `lumina://dock-changed` | Rust → 所有窗口 | 新增，Dock 配置变更 |
| `lumina://topbar-changed` | Rust → 所有窗口 | 新增，顶部信息条配置变更 |

- 所有写路径保持「IPC → Rust 落盘 → 广播 → 各窗口收敛」，禁止前端直接写文件。
- 高频操作（拖动 Dock、拖动卡片）仍在前端即时更新，松手后串行落盘。

### 6.5 渲染与交互

- 卡片级样式通过 CSS 变量注入，`WidgetBox` 与内容组件不感知具体颜色值。
- 自动收起使用指针离开定时器；盒内悬停、菜单打开、拖拽中不触发。
- 失效路径用弱化样式 + 「重新定位」入口，不自动删除映射。
- 顶部信息条与悬浮 Dock 共用 `GlassSurface` 的视觉语言，但背景来源仍走现有玻璃服务。
- 动画统一 160–200ms，遵循 `prefers-reduced-motion` 与现有主题令牌。

---

## 7. 与现有代码的衔接

| 能力 | 复用 | 需要新增/调整 |
|---|---|---|
| 组件持久化 | `persistence::atomic_write`、`with_config_write`、`load_with_fallback` | `WidgetStyle` 增量字段与校验 |
| 分组持久化 | `ContainerStore`、`GroupEntry` | 三个默认为空的配置字段 |
| 跨窗口同步 | 现有事件命名与 `onEvent` | `dock-changed`、`topbar-changed` |
| 窗口装配 | `window_assembly`、`desktop_layer::webview_args_for` | 新 `chrome_window.rs`，独立 userDataDir |
| 穿透 | `hit_test` 纯函数与子类化 | 改为按 label 隔离 |
| 显示器 | `display` 注册表、工作区、DPI | 顶部栏/Dock 选择显示器 |
| Dock 数据 | `runningWindowApps`、`shortcutTargetName`、`window_thumbnail` | `dock.json` 与前端 store |
| 收纳箱 | `IconBox`、`groups` store、`fs_watch` | 自动收起、失效占位、类型筛选 |
| 控制台 | 导航、卡片、分段控件、只读横幅 | 新增「桌面组件」「Dock 与栏」分组 |

---

## 8. 风险清单与备选方案

| 风险 | 概率 | 影响 | 缓解 | 备选 |
|---|---|---|---|---|
| 新增浮层与现有桌面层 z 序冲突 | 中 | 高 | 逐窗命中区改造；全屏检测；逃生入口 | 顶部栏/Dock 仍留在桌面带 |
| 全屏游戏/视频中栏体遮挡 | 高 | 中 | 前台窗口全屏检测 + 自动隐藏 | 默认关闭悬浮模式 |
| 第二个 WebView2 内存超预算 | 中 | 中 | 仅一个 `chrome-0` 承载两栏；空闲暂停 | 顶部栏用原生 Win32 实现 |
| 逐窗命中区改造引入穿透回归 | 中 | 高 | 纯函数单测 + 双窗口实机回归 | 暂不新增窗口，P0 先行 |
| `dock.json` 与 localStorage 双写冲突 | 中 | 中 | 一次性迁移 + 迁移标记 + 只读单写者 | 首版只读 Rust，前端不写 |
| 配置增量字段丢失 | 低 | 高 | 迁移前备份、单测覆盖旧文件、失败回滚 | 字段全部 `serde(default)`，不强制重写 |
| 参考项目许可污染 | 低 | 极高 | 只读公开文档、clean-room、审查清单 | 无法解释相似度时重写 |
| 系统级钩子触发安全软件误报 | 中 | 高 | 不新增默认开启钩子；文档透明说明 | 不做任务栏替代 |
| 天气/频谱引入性能与隐私问题 | 中 | 中 | 缓存、退避、可关闭、不落盘 | 只做天气，频谱延后 |
| 控制台页面膨胀 | 高 | 低 | 分组折叠、搜索、窄窗口适配 | 拆分子页面 |

---

## 9. 验收与测试要点

### 9.1 质量门

- `pnpm typecheck`、`pnpm lint`、`pnpm test`、`pnpm build` 全部通过。
- `cargo test`、`cargo clippy`、`cargo fmt --check` 全部通过。
- 新增纯函数必须有单测；配置迁移必须有旧文件反序列化用例。
- 不新增 GPL/LGPL/AGPL 依赖；新增依赖记录许可证。

### 9.2 实机冒烟矩阵

- 单屏 100%、125%、150% 缩放。
- 双屏同 DPI、双屏混合 DPI、副屏在主屏左侧（负坐标）。
- 全屏游戏/视频、任务栏自动隐藏、Win+D、Explorer 重启。
- 浅色/深色/跟随系统切换。
- 配置只读模式、异常退出后重启、WebView2 子进程残留。
- Dock 自动隐藏与触边唤出；顶部信息条全屏避让。

### 9.3 性能

- 空闲 CPU、隐藏态 CPU、常驻内存相对当前基线不劣化超过 10%。
- 新增 `chrome-0` 后内存增量需记录，并给出「仅桌面模式」回退。
- 窗口预览、图标加载、配置落盘不阻塞 UI。

---

## 10. 文档更新建议

1. 本文纳入 [规划文档索引](./README.md) 第 6 节。
2. 决策确认后更新 [01-milestones.md](./01-milestones.md)，新增 M1-10（组件/Dock 配置化）与 M2-06（顶部信息条/悬浮 Dock），不要把任务栏替代写入 M1。
3. 更新 [02-specifications.md](./02-specifications.md)：`widgets.json` 增量字段、`containers.json` 后续增量、`dock.json`、逐窗命中区、顶部信息条配置。
4. 每次窗口层级改动新增 `docs/spike/` 实测报告，记录 z 序、全屏、Win+D、多屏结果。
5. README 功能列表只写已交付能力，不提前写「任务栏替代」。
6. 提交说明记录「参考了什么公开行为」，不记录参考项目源码细节。

---

## 11. 待确认问题

1. 「任务栏上置」是否接受**自建顶部信息条**，而不是移动 Windows 原生任务栏？推荐前者。
2. Dock 是否需要**浮于普通窗口之上**？若需要，接受新增一个常驻 WebView2 窗口的内存开销与全屏避让逻辑。
3. 「重构任务栏（参考 Lucent）」是否限定为**交互与信息架构借鉴**，不替代系统任务栏？推荐限定。
4. 卡片级外观做到什么粒度：仅颜色/字体/透明度，还是包含材质预设与独立圆角？
5. 天气与音频频谱是否进入 P1？音频频谱的采集与隐私成本明显高于天气。
6. 顶部信息条首版是否需要托盘、音量、输入法等系统模块，还是先做时钟/媒体/性能/快捷入口？

---

## 12. 建议的下一步

- P0-1/P0-2（信息卡）与 P0-5/P0-6（Dock 配置化）已完成；下一步评估 P1-1（顶部信息条）与 P1-2（Dock 悬浮模式）。
- P0 完成并实机回归后，再评估 P1-1（顶部信息条）与 P1-2（Dock 悬浮模式）。
- 任务栏替代相关只做 Spike，不进入主干，直到有明确产品决策与风险接受记录。

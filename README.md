# LuminaDesk

[![CI](https://github.com/chunlong1115/LuminaDesk/actions/workflows/ci.yml/badge.svg)](https://github.com/chunlong1115/LuminaDesk/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Release](https://img.shields.io/github/v/release/chunlong1115/LuminaDesk)](https://github.com/chunlong1115/LuminaDesk/releases)

Windows 11 x64 桌面美化与效率工具：把桌面图标、文件夹与小组件收进壁纸层，配一个 macOS 风格 Dock，**不移动、不改写你的原始文件**。

> 桌面层直接挂在 WorkerW 壁纸层（桌面图标之下）；窗口异常退出后会在下次启动自动重绘壁纸、恢复系统图标，不留残影。

## 最近更新（v0.1.5）

- **音乐卡片内嵌频谱**：频谱随音乐卡片展示，移除独立的频谱组件；修复播放音乐时频谱无响应的问题。
- **全局唯一时钟**：修复每次启动出现两个时钟的问题，并过滤顶栏重复时钟模块。
- **小组件防重叠**：拖拽、缩放与启动自愈均避免遮挡；重叠时自动迁移到最近空位，并保持 8px 间距。
- **收纳箱防重叠**：收纳箱之间、收纳箱与小组件之间互相避让；新建收纳箱自动寻找空位，历史重叠布局启动时自动整理；支持卷起态与缩放碰撞限制。

## 历史更新（v0.1.4）

- **外观个性化**：浅色 / 深色 / 跟随系统主题、主题色、图标背景、全局图标与文字透明度、字体与字号、网格宽高、图标发光、隐藏扩展名；全部即改即生效并持久化。
- **毛玻璃**：控制台新增总开关、画质档位（自动 / 高清 / 均衡 / 性能）、选中玻璃与重新采样；共享壁纸纹理 + GPU 模糊，默认关闭。
- **桌面右键菜单**：分组面板、线性图标、二级飞出、边缘翻转与键盘操作；`Shift + 右键` 保留 Windows 原生菜单，菜单内可直接打开控制台。
- **日历与性能组件**：日期改为整月日历，显示农历、二十四节气与节日，初一显示月名（十一月→冬月、十二月→腊月）；性能组件改为 CPU / 内存进度条 + CPU 历史曲线。
- **控制台**：修复无滚动条、下方控件不可点击的问题；设置项常显细滚动条，窄窗口下控件自适应。

## 功能

- **桌面容器**：接管桌面图标区域，图标网格自动排布、拖拽排序、框选；文件夹双击展开为虚拟滚动面板（支持拖入移动、重命名等文件操作）。
- **分组盒子**：把常用文件/文件夹收纳成桌面上的盒子，支持锁定、缩放与拖入拖出；双击标题栏可像 Fences 一样卷起/展开。
- **外观个性化**：主题（浅色 / 深色 / 跟随系统）、主题色、图标背景、图标与文字透明度、字体与字号、网格宽高、图标发光、隐藏扩展名；可选全局毛玻璃与画质档位。
- **快速隐藏**：接管桌面后，双击桌面空白处即可隐藏/显示全部桌面内容，再双击恢复；隐藏态顶部常驻「恢复显示」胶囊，从托盘隐藏也一定能找回。
- **一键整理**：桌面空白处右键「按类型整理」，自动把图片、文档、音视频、压缩包、安装包与文件夹收进同名收纳箱，快捷方式保持原位。
- **Dock**：底部玻璃 Dock，磁吸放大、拖拽排序、自动隐藏；悬停运行中的应用直接预览窗口缩略图，文件夹悬停预览内容。
- **小组件**：时钟、整月日历、CPU/内存性能、便签、待办与音乐；日期显示农历 / 节气 / 节日并支持月份切换，性能显示实时进度条与 CPU 历史曲线；浮层按组件矩形精确穿透，不挡桌面点击，可折叠为胶囊；桌面右键可直接在指针处新建。
- **系统集成**：托盘菜单（打开控制台 / 重新挂载 / 隐藏或显示桌面内容 / 修复桌面残影 / 打开日志目录）、开机自启开关、桌面右键菜单替换（`Shift + 右键` 使用系统菜单）。
- **自愈**：崩溃/强杀后启动时自动恢复桌面图标并重绘壁纸；Dock 中已删除的固定项自动清理（离线磁盘不会被误删）。

## 系统要求

- Windows 11（x64）。Windows 10 未做完整验证。
- WebView2 运行时（Win11 自带；Win10 缺失时安装包会自动引导安装）。

## 安装（普通用户）

从 [Releases](https://github.com/chunlong1115/LuminaDesk/releases) 下载 `LuminaDesk_x.x.x_x64-setup.exe`，双击安装即可。安装完成后从开始菜单或托盘启动。

> 首次运行会接管桌面图标层。可在控制台「桌面」设置中随时关闭接管，恢复系统原桌面。

## 开发

环境要求：Node.js 20+、pnpm 10+、Rust stable（含 `rustfmt`、`clippy`）、WebView2 运行时。

```bash
pnpm install
pnpm tauri dev      # 开发（控制窗口 + 托盘）
pnpm test           # 前端 vitest
pnpm typecheck      # TypeScript 类型检查
pnpm lint           # ESLint
cargo test          # Rust 单测（在 src-tauri 下执行）
```

打安装包（输出在 `src-tauri/target/release/bundle/nsis/`）：

```bash
pnpm tauri build
```

## 目录结构

| 路径 | 说明 |
|---|---|
| `src/windows/` | 三个窗口视图：容器（桌面层）、浮层（组件）、控制台 |
| `src/components/dock/` | Dock、文件夹预览、窗口预览 |
| `src/components/widgets/` | 五类小组件与组件盒子 |
| `src/lib/` | 纯函数库（布局、吸附、虚拟滚动、路径重映射、菜单定位等）及单测 |
| `src/stores/` | zustand：dock、groups、widgets、notes、settings |
| `src-tauri/src/desktop_layer/` | WorkerW 挂载、几何、看门狗、事件驱动重挂 |
| `src-tauri/src/widgets_layer.rs` | 浮层窗口与 `WM_NCHITTEST` 精确穿透 |
| `src-tauri/src/commands/` | 文件/图标/窗口/组件/分组等 IPC 命令 |
| `src-tauri/src/utils/` | 命中测试、壁纸自愈（含可注入后端的集成测试） |
| `src-tauri/src/session.rs` | 异常退出标记（区分正常退出与崩溃） |
| `src-tauri/src/autostart.rs` | 开机自启（HKCU Run） |
| `src-tauri/tests/` | 托盘菜单、壁纸自愈等集成测试 |
| `docs/spike/` | 阶段 0–3 实测报告、方案与验收清单（项目权威上下文） |
| `scripts/` | 回归脚本（点击免激活 / Win+D / 防节流遮挡） |

## 回归脚本

PowerShell 5.1 脚本，全部 **ASCII-only**（PS 5.1 会按 GBK 解析无 BOM UTF-8，中文注释可能吞换行）；坐标均为物理像素，脚本内部自行提升 DPI awareness。

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\s3-noactivate.ps1
```

详细场景与预期结果见 [`docs/spike/2026-11-03-phase3-e2e-checklist.md`](docs/spike/2026-11-03-phase3-e2e-checklist.md)。

## 已知限制

- 仅适配 Windows 11 x64 单屏；多显示器/缩放混合场景尚未完整验证。
- 桌面层依赖 Explorer 的 WorkerW；Explorer 重启后由看门狗自动重挂。
- 窗口预览不覆盖部分 UWP/商店应用（按 exe 名与 AUMID 匹配，仍有遗漏）。

## 文档

- M1 路线图与实施计划：[`docs/planning/01-milestones.md`](docs/planning/01-milestones.md)、[`docs/planning/03-m1-implementation-plan.md`](docs/planning/03-m1-implementation-plan.md)
- 批次 4 毛玻璃自测：[`docs/spike/2026-12-04-batch4-glass.md`](docs/spike/2026-12-04-batch4-glass.md)
- 批次 5 外观与组件自测：[`docs/spike/2026-12-04-batch5-appearance.md`](docs/spike/2026-12-04-batch5-appearance.md)
- 阶段 0 Spike 实测报告（S1–S13、四大根因修复）：[`docs/spike/2026-10-31.md`](docs/spike/2026-10-31.md)
- 阶段 2 收尾回归：[`docs/spike/2026-11-01.md`](docs/spike/2026-11-01.md)
- 阶段 3 五组件：[`docs/spike/2026-11-02-phase3-widgets.md`](docs/spike/2026-11-02-phase3-widgets.md)
- 阶段 3 浮层穿透：[`docs/spike/2026-11-02-phase3-widgets-layer.md`](docs/spike/2026-11-02-phase3-widgets-layer.md)
- 阶段 3 组件管理器：[`docs/spike/2026-11-03-phase3-widget-manager.md`](docs/spike/2026-11-03-phase3-widget-manager.md)
- 阶段 3 E2E 验收清单：[`docs/spike/2026-11-03-phase3-e2e-checklist.md`](docs/spike/2026-11-03-phase3-e2e-checklist.md)

## 参与贡献

- 开发流程、代码约定与提交前自检清单：[CONTRIBUTING.md](CONTRIBUTING.md)
- 安全问题请走私密报告，不要公开提交 Issue：[SECURITY.md](SECURITY.md)
- CI 会在 Windows 上执行与前文「校验」同等的检查（类型、Lint、前端/Rust 单测、fmt、clippy）。

## 许可证

[MIT](LICENSE)

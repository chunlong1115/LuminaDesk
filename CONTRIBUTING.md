# 贡献指南

感谢参与 LuminaDesk。提交代码前请先阅读本指南与 [README](README.md)。

## 开发环境

- Windows 11 x64（开发与运行均只支持该平台）
- Node.js 20+ 与 pnpm 10+
- Rust stable（含 `rustfmt`、`clippy`）
- WebView2 运行时（Win11 自带）

```bash
pnpm install
pnpm tauri dev
```

## 提交前自检

本地必须全部通过，CI 也会执行同样的检查：

```bash
pnpm typecheck
pnpm lint
pnpm test -- --run
pnpm build            # tauri::generate_context! 编译期依赖 dist
cd src-tauri
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test
```

## 代码约定

- **不移动/不改写用户文件**：所有文件操作必须显式确认，删除走回收站语义由前端确认弹窗兜底。
- 纯逻辑（坐标换算、布局、路径处理、虚拟滚动等）放 `src/lib/` 或 Rust 侧独立模块，并补单元测试。
- Windows 相关 Win32 调用集中在 `src-tauri/src/desktop_layer/`、`widgets_layer.rs`、`window_assembly.rs`，避免散落到命令层。
- 注释用中文；提交信息沿用 `type: 摘要`（`feat` / `fix` / `chore` / `docs` / `refactor`）。
- 新增 IPC 命令必须同时更新 `src/lib/ipc.ts`，并在 `lib.rs` 的 `invoke_handler` 注册。
- 新增事件名统一收口到 `src-tauri/src/events.rs`。

## 提交 PR

1. Fork 并从 `main` 切出功能分支。
2. 保持改动聚焦；无关重构请单独提交。
3. 在 PR 描述中说明：动机、实现要点、测试方式、已知限制。
4. 涉及 Win32 行为（桌面层、点击穿透、窗口样式）时，附上系统版本与复现步骤。

## 桌面层注意事项

桌面容器挂在 Explorer 的 WorkerW 壁纸层，调试时避免用强杀方式结束进程：异常退出可能导致桌面图标被隐藏、壁纸残留最后一帧。应用已在下次启动自动恢复，托盘菜单也提供「修复桌面残影」。

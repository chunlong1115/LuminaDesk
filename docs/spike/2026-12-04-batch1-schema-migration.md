# 批次 1 自测报告：Schema 迁移与配置单写者

> **许可证合规提示**：本仓库为 MIT。DeskZero 为 GPL-3.0。本批次所有实现均为 clean-room 自研，未复制参考项目源码、样式或资源。

- 日期：2026-12-04
- 分支建议：`feat/m1-schema-migration`
- 范围：配置模型 v2、v1→v2 迁移、迁移前备份、失败回滚、未来版本只读、Rust 单写者、设置 IPC
- 状态：完成（界面接入在批次 2）

---

## 1. 交付内容

| 文件 | 变更 |
|---|---|
| `src-tauri/src/persistence/models.rs` | Settings v2：主题、强调色、透明度、玻璃、字体、网格、备份、多屏、菜单等字段；默认值与校验 |
| `src-tauri/src/persistence/migration.rs` | v1→v2 迁移链、迁移前备份、失败回滚、未来版本只读、迁移测试 |
| `src-tauri/src/persistence/settings.rs` | 设置读取、补丁合并、原子写入、损坏回退测试 |
| `src-tauri/src/persistence/mod.rs` | `schema_version` 常量、只读状态、写入门禁、单写者事务 |
| `src-tauri/src/commands/container.rs` | `ContainerStore` v2、`display_id`、读写统一、命令事务化 |
| `src-tauri/src/commands/widgets.rs` | `WidgetStore` v2、`display_id`、读写统一、命令事务化 |
| `src-tauri/src/lib.rs` | 启动时迁移、`settings_get` / `settings_patch` / `config_status`、设置变更广播 |
| `src-tauri/src/events.rs` | 新增 `lumina://settings-changed` |
| `src/lib/ipc.ts` | `AppSettings`、`ConfigStatus`、新旧字段类型、三个新命令与事件 |

---

## 2. 数据模型

### 2.1 版本

- `settings.json`、`containers.json`、`widgets.json` 根级统一 `schema_version`。
- 当前版本：2。
- 旧文件缺失版本号按 1 处理；读取时同时兼容 `schemaVersion`。
- 应用只写当前版本，不主动降级。

### 2.2 settings v2 新增字段

主题模式、强调色、选中图标背景、图标/字体不透明度、图标发光、隐藏扩展名、字体族、字号、网格宽高、玻璃开关/档位/选中玻璃、备份开关/保留数、首选屏幕、副屏接管。

旧字段 `theme` 在迁移时映射为 `theme_mode`，随后移除；`desktop_layer_enabled`、`container_opacity`、`desktop_menu_enabled`、`quick_hide_enabled` 原值保留。

### 2.3 containers / widgets v2

- 两者均增加 `schema_version`。
- 每个布局项、分组、组件增加 `display_id`，旧数据统一迁移为 `primary`。
- 组件、便签、待办数据原样保留，不改变坐标与尺寸。

---

## 3. 迁移行为

1. 启动时在任何设置读取与窗口创建之前执行迁移。
2. 检测到任一文件版本高于当前版本：全局只读，不写回任何文件，返回明确原因。
3. 存在 v1 文件时，先把三个配置文件与 `.bak` 复制到 `backups/pre-migration-v{版本}-{时间}`。
4. 逐文件执行迁移链，写回失败或校验失败时恢复备份，并进入只读模式。
5. 迁移完成后再启动窗口；迁移失败不阻塞应用启动，但禁止写入。
6. 迁移幂等：第二次启动不会重复备份或改写。

---

## 4. 单写者与只读

- 所有配置写入必须经过 `with_config_write`：先检查只读，再持有全局互斥锁，执行「读 → 改 → 写」。
- 容器、组件、便签、待办、布局、设置命令均已接入。
- 只读模式下：
  - `settings_patch`、桌面菜单/双击隐藏设置、容器/组件/便签/待办写入全部拒绝。
  - 读取与界面展示仍可用，不删除用户数据。
- 桌面图标隐藏与持久化失败时会回滚系统图标可见性，避免状态不一致。

---

## 5. 自测结果

### 5.1 Rust

| 检查 | 结果 |
|---|---|
| `cargo test` | 109 个库测试通过；6 个 + 12 个集成测试通过；0 失败 |
| `cargo clippy --all-targets -- -D warnings` | 通过 |
| `cargo fmt --check` | 通过 |
| `cargo check` | 通过 |

迁移测试覆盖：

1. 缺失文件 → 可写、当前版本。
2. settings v1 → v2，`theme` 映射、默认值补齐、原字段保留、生成备份；空主题与 0 透明度会被规范化。
3. containers v1 → v2，布局/分组补 `display_id`。
4. widgets v1 → v2，组件补 `display_id`，便签/待办保留。
5. 未来版本 → 只读、文件未被修改。
6. 主文件损坏且无 `.bak` → 只读。
7. 主文件损坏、`.bak` 可用 → 从 `.bak` 恢复并迁移。
8. 第二次迁移幂等，不重复备份。
9. 结构非法 → 回滚已迁移文件并只读。

### 5.2 前端

| 检查 | 结果 |
|---|---|
| `pnpm typecheck` | 通过 |
| `pnpm lint` | 通过 |
| `pnpm test` | 255 个测试通过，0 失败 |
| `pnpm build` | 通过（245.62 kB JS / 38.57 kB CSS） |

### 5.3 真实配置兼容性

已检查本机 `%APPDATA%\com.luminadesk.app` 的 v1 结构：

- `settings.json`：`theme: ""`、`container_opacity: 0.0`、桌面层关闭、右键/双击隐藏开启。
- `containers.json`：17 个布局项、2 个分组、`desktop_icons_hidden: true`。
- `widgets.json`：5 个组件、2 条待办、便签为空。

字段形状与迁移规则匹配。为避免改动用户现有数据，未直接对真实目录执行迁移；下次应用启动时由启动流程自动执行。

---

## 6. 已知限制

1. 本批次只落数据模型与 IPC，控制台页面尚未接入 `settings_get` / `settings_patch`（批次 2）。
2. 只读状态的界面提示尚未展示（批次 2）。
3. 天气/日历/倒计时组件类型尚未加入可选列表（批次 8）。
4. 多显示器、毛玻璃、主题渲染均未在本批次实现。
5. `cargo fmt` 同时对 4 个既有文件做了格式化（仅换行/导入顺序，无逻辑变化），用于满足 `cargo fmt --check`。

---

## 7. 下一步

进入批次 2：设计令牌、控制台导航骨架、通用设置页与关于页接入 `settings_get` / `settings_patch`。批次 2 开始前，建议先在测试配置副本上重启一次应用，确认迁移备份目录与字段写回符合预期。

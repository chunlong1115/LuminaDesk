# 批次 3 自测报告：显示器抽象

> **许可证合规提示**：本仓库为 MIT。DeskZero 为 GPL-3.0。本批次全部实现为 clean-room 自研，未复制参考项目源码、样式、资源或文案。

- 日期：2026-12-04
- 分支建议：`feat/m1-display-abstraction`
- 范围：M1-08a 显示器枚举、稳定标识、工作区、DPI、变化事件、兜底
- 状态：完成；混合 DPI 与热插拔留待双屏实机（PR9 门禁）

---

## 1. 交付内容

| 文件 | 变更 |
|---|---|
| `src-tauri/src/display.rs` | 新建：显示器注册表（`EnumDisplayMonitors` + `GetMonitorInfoW` + `GetDpiForMonitor`）、稳定标识、逐屏工作区、DPI 换算、并集边界、拓扑比较、变化广播 |
| `src-tauri/src/events.rs` | 新增 `lumina://display-changed` |
| `src-tauri/src/lib.rs` | 注册 `display_list` / `display_refresh` 命令；启动时初始化注册表并记录逐屏信息 |
| `src-tauri/src/desktop_layer/mod.rs` | 容器几何改为「注册表优先，tauri 主屏查询兜底」 |
| `src-tauri/src/desktop_layer/attach.rs` | 挂载时的显示器原点改为注册表优先，`MonitorFromPoint` 仅兜底 |
| `src-tauri/src/desktop_layer/watchdog.rs` | `DisplayChange` / `SettingChange` 时刷新注册表；**仅拓扑变化**才广播并重排浮层 |
| `src-tauri/src/widgets_layer.rs` | 几何/缩放/逻辑工作区统一取注册表；新增 `realign`；`SPI_GETWORKAREA` 降为最终兜底 |
| `src-tauri/Cargo.toml` | `windows` 增加 `Win32_UI_HiDpi`（调用 `GetDpiForMonitor`，无新增依赖） |
| `src/lib/ipc.ts` | 新增 `RectPx` / `DisplayInsets` / `DisplayInfo` / `DisplaySnapshot` 与 `displayList` / `displayRefresh` |

---

## 2. 设计

### 2.1 坐标与单位

- 显示器 `bounds`（`rcMonitor`）与 `work_area`（`rcWork`）一律**物理像素**，虚拟桌面绝对坐标，允许负值。
- 布局持久化仍为「`display_id` + 屏内逻辑坐标」；逻辑换算只在建窗/渲染边界发生。
- 每屏工作区逐台读取，**不再以全局 `SPI_GETWORKAREA` 为唯一来源**；全局值只在 `EnumDisplayMonitors` 失败的极端情况下兜底。

### 2.2 稳定标识

| 条件 | 规则 | 示例 |
|---|---|---|
| 设备名存在 | `disp-` + 清洗后的设备名（小写、去 `\\.\`、仅保留字母数字与 `-_`） | `\\.\DISPLAY1` → `disp-display1` |
| 设备名缺失 | `geo-{序号}-{宽}x{高}-{x}_{y}` | `geo-0-1920x1080--1920_0` |
| 标识重复 | 追加 `-2`、`-3`… | `disp-display1-2` |

设备名在同一台机器上跨分辨率、位置、会话保持稳定，因此优先使用；几何组合仅作缺失兜底。

### 2.3 工作区与 DPI

- `work_area_insets()` 计算工作区相对整屏的四边缩进，用于识别任务栏位置（底/左/右/顶）与厚度。
- `scale_factor = dpi / 96`；DPI 不在 `48..=480` 时回退 `1.0`（远程会话/异常适配器防御）。
- `logical_work_area()` 直接给出建窗所需的屏内逻辑几何，避免各模块重复折算。

### 2.4 变化事件与去抖

- `WM_DISPLAYCHANGE`、`WM_SETTINGCHANGE` → `refresh_if_changed`：重新枚举，仅当
  `id / primary / bounds / work_area / dpi` 任一变化时广播并重排浮层。
- `last_seen` 不参与拓扑比较，避免每次枚举都误判变化。
- 手动 `display_refresh` 命令总是刷新并广播。
- `lumina://display-changed` payload 为 `DisplaySnapshot { displays, primary_id, virtual_bounds }`，供后续毛玻璃裁剪与副屏恢复直接消费。

### 2.5 兜底链路

1. 注册表主屏 → 2. 注册表首台（系统未标主屏时）→ 3. tauri `monitor_from_point(0,0)` → 4. 全局工作区 / 固定 1920×1080（容器建窗）。
   注册表为空时不会缓存「假显示器」，避免把错误几何写进后续计算。

### 2.6 注册表持久化决策

显示器拓扑由系统实时提供，注册表先做**进程内缓存**：启动、显示事件、手动刷新时重建；
`last_seen` 仅记录会话内最近出现时间。按屏布局恢复所需的历史屏列表与跨会话时间戳
放到 M1-08b（PR9）与布局恢复一起持久化，避免在 M1-08a 引入无人消费的磁盘模型。

---

## 3. 集成与回归控制

- **容器**：`primary_monitor_rect` 改为注册表优先，建窗与挂载共用同一几何来源；
  `attach` 的宿主客户区偏移也改为注册表显示器原点，消除 `MonitorFromPoint(0,0)` 的第二来源。
- **浮层**：建窗几何取注册表逐屏工作区与逻辑工作区；`realign` 在拓扑变化后按物理工作区
  `SetWindowPos`，WebView2 由 `WM_DPICHANGED` / `WM_SIZE` 自行适配。
- **看门狗**：事件分支先做拓扑比较，未变化时保持原有重挂节奏，不引入额外重排抖动。
- **单屏零回归**：真实配置为 `desktop_layer_enabled=false`，启动仍走 `skip attach`；
  容器、浮层几何与批次 2 冒烟值逐项一致（见 4.3）。

---

## 4. 自测结果

### 4.1 静态检查与构建

| 检查 | 结果 |
|---|---|
| `pnpm typecheck` | 通过 |
| `pnpm lint` | 通过 |
| `pnpm test` | 33 个测试文件、255 个测试全部通过 |
| `pnpm build` | 通过：JS 253.08 kB（gzip 81.64 kB）、CSS 45.54 kB（gzip 9.26 kB） |
| `cargo fmt --all` | 通过 |
| `cargo test --lib` | 117 个测试通过（新增显示器模块 8 个） |
| `cargo clippy --all-targets -- -D warnings` | 通过 |
| 真实枚举冒烟（`--ignored`） | 通过（见 4.2） |

### 4.2 纯函数与真实枚举

自动化用例覆盖实施计划 M1-08a 的五项要求：

| 用例 | 覆盖点 |
|---|---|
| `stable_id_prefers_device_name_across_geometry_changes` | 稳定标识：设备名优先，分辨率/位置变化不改变 ID |
| `stable_id_falls_back_to_geometry_and_dedupes` | 稳定标识回退与重复序号 |
| `scale_from_dpi_handles_common_and_invalid_values` | DPI 换算：100/125/150/175%，非法值回退 |
| `normalize_assigns_single_primary_and_sorts_primary_first` | 枚举映射：单一主屏、主屏优先排序 |
| `topology_equal_ignores_last_seen_but_detects_changes` | 变化事件：分辨率/任务栏/DPI 变化可识别，时间戳不误报 |
| `virtual_bounds_unions_negative_positions` | 并集边界：负坐标、三屏排布 |
| `work_area_insets_detect_taskbar_edges` | 工作区与任务栏扣除：底/左任务栏 |
| `logical_work_area_scales_by_dpi` | 工作区逻辑换算（125% → 1536×825.6） |

真实枚举冒烟（本机单屏）：

```text
runtime display: id=disp-display6 name=DISPLAY6 primary=true
  bounds=(0,0 1920x1080) work=(0,0 1920x1032) dpi=96 scale=1 insets=(0,0,0,48)
virtual bounds: (0,0 1920x1080)
```

说明：`GetDpiForMonitor` 在本机返回 96，工作区正确扣除底部 48px 任务栏。

### 4.3 真实 Tauri 启动冒烟（已执行）

环境：`cargo build` 调试版 `src-tauri/target/debug/luminadesk.exe`，真实配置 `schema v2`、`desktop_layer_enabled=false`。

| 日志 | 结果 |
|---|---|
| `display disp-display6 ... work=(0,0 1920x1032) dpi=96 insets=(0,0,0,48)` | 通过：逐屏枚举与工作区正确 |
| `display registry initialized: 1 monitor(s) [disp-display6 1920x1080@1]` | 通过：注册表启动初始化 |
| `native container geometry: physical=(0,0) size=(1920,1080)` | 通过：容器几何与批次 2 一致 |
| `desktop layer disabled at startup — skip attach` | 通过：尊重持久化开关，无行为变化 |
| `widgets layer geometry: ... work=(0,0,1920,1032) -> logical=(0,0), size=(1920,1032)` | 通过：浮层几何与批次 2 逐项一致 |
| `widgets band: desktop host=... above=false` | 通过：桌面带逻辑未受影响 |

冒烟后已停止进程并清理 `running.flag`；桌面层未挂载，系统桌面图标保持可见。

### 4.4 Gate 3 判定

| 条件 | 结论 |
|---|---|
| 主屏零回归 | 通过：容器/浮层几何、桌面带、桌面层开关行为均与批次 2 一致 |
| 混合 DPI 无漂移 | **未实机验证**：本机单屏 100%。DPI 换算、逻辑工作区、并集已由纯函数单测覆盖；双屏实机为 PR9 门禁 |
| 找不到原屏回退主屏 | 设计已预留（`primary_id` + 注册表主屏优先）；布局侧回写策略随 M1-08b 落地 |
| 坐标不漂移、不崩溃 | 单屏路径通过；热插拔事件已接线，未实机拔插 |

---

## 5. 已知限制

1. 单屏环境无法覆盖 100% + 150% 混合缩放、负坐标副屏、副屏任务栏等场景，需双屏实机（PR9 门禁）。
2. `WM_DISPLAYCHANGE` / `WM_SETTINGCHANGE` 的热插拔重排路径已接线，但未做真机拔插验证。
3. 显示器注册表仅进程内缓存，未持久化；跨会话 `last_seen` 与按屏布局恢复随 M1-08b 落地。
4. 容器挂载仍以主屏为基准（M1 只承诺主屏完整），副屏接管在 M1-08b。
5. 分辨率切换后的 WebView2 `dpr` 适配未实机验证；`realign` 只保证窗口矩形与工作区一致。

---

## 6. 下一步

进入批次 4：基础毛玻璃（`M1-06`）——共享壁纸纹理、GPU 模糊、画质档位、自动刷新与降级；
裁剪直接使用本批次的 `DisplaySnapshot` 与逐屏工作区/DPI。

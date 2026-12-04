# 批次 4 自测报告：基础毛玻璃

> **许可证合规提示**：本仓库为 MIT。DeskZero 为 GPL-3.0。本批次全部实现为 clean-room 自研，未复制参考项目源码、样式、资源或文案。

- 日期：2026-12-04
- 分支建议：`feat/m1-glass`
- 范围：M1-06 共享壁纸纹理、GPU 模糊、画质档位、自动刷新、降级与兜底
- 状态：实现完成；视觉/GPU 实测需在开启玻璃后人工确认（默认关闭）

---

## 1. 交付内容

| 文件 | 变更 |
|---|---|
| `src-tauri/src/glass.rs` | 新建：壁纸源解析（`TranscodedWallpaper` → 注册表原图）、降采样 PNG 编码、画质档位解析、采样指纹、代次、进程内缓存、300ms 防抖监听线程 |
| `src-tauri/src/events.rs` | 新增 `lumina://glass-changed` |
| `src-tauri/src/lib.rs` | 注册 `glass_get` / `glass_refresh`；启动时启动玻璃监听线程 |
| `src-tauri/src/desktop_layer/watchdog.rs` | `WM_SETTINGCHANGE` / `WM_DISPLAYCHANGE` 时通知玻璃重采样（内部防抖） |
| `src-tauri/Cargo.toml` | `image` 增加 `jpeg` 解码特性（读取系统 JPEG 壁纸；无新增 crate 家族） |
| `src/lib/glass.ts` | 新建：档位→模糊半径、面板背景几何、可用性判定、帧预算判定（纯函数） |
| `src/lib/ipc.ts` | 新增 `GlassTexture` 类型、`glassGet` / `glassRefresh`、`glassChanged` 事件 |
| `src/stores/glass.ts` | 新建：纹理状态、设置镜像、拖动降级、代次丢弃、启动 3 秒帧时间降档 |
| `src/components/glass/GlassSurface.tsx` + `.module.css` | 新建：共享纹理层 + 纯色 tint + 轻噪点兜底 |
| `src/components/icons/IconBox.tsx` / `.module.css` | 收纳箱接入玻璃层与层级修正 |
| `src/components/widgets/WidgetBox.tsx` / `.module.css` | 组件卡片接入玻璃层与层级修正 |
| `src/windows/widgets/WidgetsPage.tsx` | 浮层启动时水合玻璃纹理 |

---

## 2. 设计

### 2.1 共享纹理，不逐容器裁剪

- 每台显示器只解码/降采样**一张**壁纸纹理，Rust 侧完成一次缩放与 PNG 编码。
- 前端所有玻璃面板从同一张纹理按**虚拟桌面坐标**取区域：
  - 纹理在窗口内的逻辑尺寸 = `纹理像素 × 降采样 / 缩放因子`；
  - 虚拟桌面原点在窗口内的逻辑位置 = `(virtual.x - workArea.x) / 缩放因子`；
  - 面板模糊层外扩 `2 × 模糊半径`，父层 `overflow: hidden` 裁掉边缘透明渗出。
- 模糊由 WebView2 合成器执行（CSS `filter: blur()`），**没有**任何逐容器 CPU 截图/像素模糊。

### 2.2 画质档位

| 档位 | 降采样 | 模糊半径（CSS px） | 说明 |
|---|---|---|---|
| high | 1/4 | 26 | 独显/高性能核显 |
| balanced（默认） | 1/8 | 18 | `auto` 在普通桌面下的落点 |
| performance | 1/16 | 8 | 远程桌面、省电、低端设备 |
| 兜底 | 不采样 | 0 | 采样失败/关闭玻璃，纯色 + 噪点 |

`auto` 解析规则：远程桌面 → performance；否则 balanced。非法档位回退 `auto`。

### 2.3 采样与刷新

- 壁纸源：`%APPDATA%\Microsoft\Windows\Themes\TranscodedWallpaper`（已按填充/适应等样式合成）
  → 注册表 `HKCU\Control Panel\Desktop\WallPaper` 原图 → 无（纯色兜底）。
- 指纹包含：开关、档位、降采样、虚拟桌面、工作区、缩放、来源路径、修改时间、文件大小。
  指纹不变时复用缓存，避免无谓解码。
- 变化触发：`WM_SETTINGCHANGE` / `WM_DISPLAYCHANGE`（看门狗转发）+ 8 秒低频指纹兜底；
  事件内部 **300ms 防抖**合并连续通知。
- **代次**：每次采样递增 `generation`；前端只接受不旧于当前代次的纹理，旧结果不会覆盖新结果。
- 壁纸变化后目标为 1 秒内更新（防抖 300ms + 解码约 10–20ms）。

### 2.4 运行时降级

| 场景 | 行为 |
|---|---|
| 拖动/缩放容器或图标 | 命中锁置位 → 关闭纹理层，半透明纯色；松开即恢复（同一帧内） |
| 启动 3 秒帧时间超预算 | 平均 > 20ms 或掉帧率 > 10% → 会话内单向降档（关闭模糊，保留纹理） |
| 采样失败/纹理不可用 | 半透明纯色 + 轻噪点，绝不出现黑块或全透明 |
| 关闭玻璃总开关 | 不采样、不渲染玻璃层，保持原有纯色观感 |

---

## 3. 自测

### 3.1 自动化

| 检查 | 结果 |
|---|---|
| `pnpm typecheck` | 通过 |
| `pnpm lint` | 通过 |
| `pnpm test` | 34 个测试文件、263 个用例通过（新增 `glass.test.ts` 8 例） |
| `pnpm build` | 通过 |
| `cargo fmt --check` | 通过（已执行 `cargo fmt`） |
| `cargo clippy --all-targets -- -D warnings` | 通过 |
| `cargo test --lib` | 123 passed / 1 ignored（新增 6 例纯函数测试 + 1 例真实采样冒烟） |

新增纯函数测试覆盖：

- 档位解析：显式档位优先；`auto` 在远程/省电下降档；非法档位回落。
- 降采样表：4/8/16/0。
- 纹理尺寸：按虚拟桌面整除、非法边界不为 0。
- 指纹：修改时间、档位变化必须触发重采样。
- 前端几何：100% 缩放、125% 缩放、负虚拟桌面原点、除零防御。
- 可用性判定：关闭/拖动/降档/无纹理均回退纯色。
- 帧预算：平均帧时间与掉帧率阈值。

### 3.2 真实壁纸采样冒烟

```
cargo test --lib glass::tests::sample_runtime_smoke -- --ignored --nocapture
```

本机结果：

```
glass runtime: source=transcoded path=...\Themes\TranscodedWallpaper
virtual=1920x1080 work=1920x1032 scale=1
glass texture: 240x135 downsample=8 base64_len=77002
```

验证了真实系统 JPEG 壁纸可解码、按均衡档降采样到 240×135、编码为 PNG data URL。

### 3.3 待人工确认

以下项目需要开启玻璃后在真实窗口确认（当前默认关闭，设置 UI 属批次 5）：

1. 静态壁纸、幻灯片壁纸、纯色壁纸下无偏移/拉伸/黑块。
2. 壁纸变更后 1 秒内玻璃更新。
3. 拖动结束 1 帧内恢复模糊。
4. 静态 6 面板 GPU ≤ 8%、拖动 ≥ 55fps（1080p，目标值，批次 10 统一实测）。
5. 远程桌面下自动使用性能优先。
6. 混合 DPI / 多屏（留待 PR9 双屏实机）。

---

## 4. 已知限制

1. **默认关闭**：`glass_enabled=false`；启用入口在批次 5 的外观页，本批次可通过 `settings_patch` 或配置文件开启。
2. **仅主屏纹理**：M1 副屏默认不接管，纹理只覆盖主屏所在虚拟桌面范围；副屏纹理随 M1-08b/PR9 接入。
3. **省电模式自动降档未接线**：`resolve_tier` 已支持 `battery_saver` 入参并有单测，运行时暂传 `false`；
   远程桌面与启动帧时间降档已生效。
4. **GPU/帧率未实测**：预研 S1 已给出预算，正式数据在批次 10 汇总。
5. **壁纸样式差异**：优先用 `TranscodedWallpaper` 规避自行复刻填充/跨屏；若系统未生成该文件，回退注册表原图并按虚拟桌面拉伸，可能与实际平铺/居中存在细微差异。

---

## 5. 合规自检

- 未复制参考项目代码、样式、资源或文案；纹理几何与降级链路为独立推导。
- 未新增 GPL/LGPL/AGPL 依赖；`image` 的 `jpeg` 特性仍为 MIT/Apache-2.0。
- 未使用参考项目图标/字体/壁纸；噪点为自绘 SVG。
- 壁纸只在本机内存与 data URL 中使用，不上传、不写入日志（日志仅记录尺寸/字节数）。

---

## 6. 建议提交信息

```
feat(glass): 共享壁纸纹理、降采样与画质档位
feat(glass): 壁纸变化防抖、代次与降级链路
test(glass): 裁剪几何、档位解析与兜底链路
```

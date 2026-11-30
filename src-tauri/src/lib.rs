//! LuminaDesk 主库：插件注册、托盘、窗口创建、桌面层接线、命令分发。

mod autostart;
mod commands;
mod desktop_layer;
mod desktop_menu;
mod events;
mod fs_watch;
mod persistence;
mod session;
mod shell_window;
mod stats;
pub mod tray_menu;
pub mod utils;
mod widgets_layer;
mod window_assembly;

use tauri::{AppHandle, Manager};
use tauri_plugin_opener::OpenerExt;

/// 控制窗口：关闭即销毁（destroy，非 hide）——省内存（WebView2 视图不驻留）
fn create_control_window(app: &AppHandle) -> tauri::Result<()> {
    if let Some(w) = app.get_webview_window("control") {
        w.show()?;
        w.set_focus()?;
        return Ok(());
    }
    tauri::WebviewWindowBuilder::new(
        app,
        "control",
        tauri::WebviewUrl::App("index.html?role=control".into()),
    )
    .title("LuminaDesk")
    .inner_size(860.0, 640.0)
    // 与容器窗口参数完全一致（共享 WebView2 环境约束——spike 0x8007139F 根因）
    .additional_browser_args(desktop_layer::DESKTOP_LAYER_ARGS)
    .build()?;
    Ok(())
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    use tauri::menu::{MenuBuilder, MenuItemBuilder};
    use tauri::tray::TrayIconBuilder;
    use tray_menu::{
        run_manual_heal, tray_action, TrayAction, MENU_HEAL_DESKTOP, MENU_LAYER_ATTACH,
        MENU_OPEN_CONTROL, MENU_OPEN_LOGS, MENU_QUIT,
    };

    let open = MenuItemBuilder::with_id(MENU_OPEN_CONTROL, "打开控制台").build(app)?;
    let attach = MenuItemBuilder::with_id(MENU_LAYER_ATTACH, "重新挂载桌面层").build(app)?;
    let heal = MenuItemBuilder::with_id(MENU_HEAL_DESKTOP, "修复桌面残影").build(app)?;
    let logs = MenuItemBuilder::with_id(MENU_OPEN_LOGS, "打开日志目录").build(app)?;
    let quit = MenuItemBuilder::with_id(MENU_QUIT, "退出").build(app)?;
    let menu = MenuBuilder::new(app)
        .item(&open)
        .item(&attach)
        .item(&heal)
        .item(&logs)
        .separator()
        .item(&quit)
        .build()?;

    let mut tray = TrayIconBuilder::with_id("lumina-main")
        .tooltip("LuminaDesk 桌面工作台")
        .menu(&menu)
        .show_menu_on_left_click(true)
        .on_menu_event(|app, event| match tray_action(event.id().as_ref()) {
            TrayAction::OpenControl => {
                if let Err(e) = create_control_window(app) {
                    log::error!("open control failed: {e}");
                }
            }
            TrayAction::AttachLayer => {
                if let Err(e) = desktop_layer::attach_container(app, "manual") {
                    log::warn!("manual attach failed: {e}");
                }
            }
            TrayAction::HealWallpaper => {
                // 手动自愈：重设壁纸，清除容器异常退出烧进壁纸层的残影。
                // 放到独立线程，避免 SPI 调用阻塞托盘消息循环。
                std::thread::spawn(|| {
                    run_manual_heal(utils::wallpaper::refresh_wallpaper);
                });
            }
            TrayAction::OpenLogDir => {
                // 诊断便利：直接打开日志目录，便于反馈问题时取日志
                match app.path().app_log_dir() {
                    Ok(dir) => {
                        let _ = std::fs::create_dir_all(&dir);
                        if let Err(e) = app
                            .opener()
                            .open_path(dir.to_string_lossy().into_owned(), None::<&str>)
                        {
                            log::warn!("open log dir failed: {e}");
                        }
                    }
                    Err(e) => log::warn!("resolve log dir failed: {e}"),
                }
            }
            TrayAction::Quit => app.exit(0),
            TrayAction::Ignore => {}
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

#[tauri::command]
fn ping() -> String {
    "pong".into()
}

/// 诊断滴答计数（S4 回归基础设施）：容器页在 ?diag=1 时每秒上报一次，
/// 验证遮挡下 JS 定时器不节流。仅诊断路径，产品零开销。
static DIAG_TICKS: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);

#[tauri::command]
fn diag_tick() -> u32 {
    let n = DIAG_TICKS.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
    println!("[lumina-diag] tick={n}");
    n
}

#[tauri::command]
fn layer_status(app: AppHandle) -> String {
    desktop_layer::layer_status(&app)
}

#[tauri::command]
fn layer_attach_now(app: AppHandle) -> Result<String, String> {
    desktop_layer::attach_container(&app, "manual")
}

#[tauri::command]
fn layer_detach_now(app: AppHandle) -> Result<String, String> {
    desktop_layer::detach_container(&app)
}

// ---- 桌面右键替换设置（persistence/settings.json） ----

fn settings_path(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|d| d.join("settings.json"))
        .map_err(|e| e.to_string())
}

fn load_settings(app: &AppHandle) -> persistence::models::Settings {
    settings_path(app)
        .ok()
        .and_then(|p| persistence::load_with_fallback(&p))
        .unwrap_or_default()
}

fn save_settings(app: &AppHandle, s: &persistence::models::Settings) -> Result<(), String> {
    let p = settings_path(app)?;
    persistence::atomic_write(&p, s).map_err(|e| e.to_string())
}

#[tauri::command]
fn desktop_menu_set(app: AppHandle, enabled: bool) -> Result<bool, String> {
    let mut s = load_settings(&app);
    s.desktop_menu_enabled = enabled;
    save_settings(&app, &s)?;
    if enabled {
        desktop_menu::enable();
    } else {
        desktop_menu::disable();
    }
    Ok(enabled)
}

#[tauri::command]
fn desktop_menu_get(app: AppHandle) -> bool {
    load_settings(&app).desktop_menu_enabled
}

/// 开机自启状态（HKCU Run 值是否指向当前 exe）
#[tauri::command]
fn autostart_get() -> bool {
    autostart::is_enabled()
}

/// 开启/关闭开机自启
#[tauri::command]
fn autostart_set(enabled: bool) -> Result<bool, String> {
    autostart::set(enabled)
}

#[tauri::command]
fn stats_subscribe(app: AppHandle, enabled: bool) -> usize {
    stats::set_subscribed(app, enabled)
}

#[tauri::command]
fn hit_test_set_regions(regions: Vec<utils::hit_test::HitRegion>) {
    utils::hit_test::set_regions(regions);
}

/// 拖动/缩放命中锁：置位期间浮层整窗可点（指针越出组件矩形不中断拖动）
#[tauri::command]
fn widgets_hit_lock(locked: bool) {
    utils::hit_test::set_hit_locked(locked);
}

#[tauri::command]
fn widgets_set_active(window: tauri::Window, active: bool) {
    if let Ok(h) = window.hwnd() {
        widgets_layer::set_active(
            windows::Win32::Foundation::HWND(h.0 as *mut core::ffi::c_void),
            active,
        );
    }
}

/// 组件合并进容器模式已下线：容器挂在 WorkerW 壁纸层（桌面图标层之下），
/// 全屏的 SHELLDLL_DefView 会吃掉所有点击，容器内组件只能看不能操作。
/// 组件交互统一由 widgets-0 浮层窗口承载（见 widgets_layer.rs）。

pub fn run() {
    let _app = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            // 第二实例：唤起已有控制窗口
            if let Err(e) = create_control_window(app) {
                log::error!("single-instance focus failed: {e}");
            }
        }))
        .plugin(
            tauri_plugin_log::Builder::new()
                .level(log::LevelFilter::Info)
                .targets([
                    tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Stdout),
                    tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::LogDir {
                        file_name: Some("luminadesk".into()),
                    }),
                ])
                .build(),
        )
        .invoke_handler(tauri::generate_handler![
            ping,
            diag_tick,
            layer_status,
            layer_attach_now,
            layer_detach_now,
            desktop_menu_set,
            desktop_menu_get,
            autostart_get,
            autostart_set,
            stats_subscribe,
            hit_test_set_regions,
            widgets_hit_lock,
            widgets_set_active,
            commands::container_list_items,
            commands::container_move_item,
            commands::container_save_layout,
            commands::container_load_layout,
            commands::container_open_item,
            commands::container_reveal_item,
            commands::container_icon,
            commands::list_directory,
            commands::fs_rename,
            commands::fs_delete,
            commands::fs_move,
            commands::fs_exists,
            commands::group_list,
            commands::group_create,
            commands::group_update,
            commands::group_remove,
            commands::group_add_item,
            commands::group_remove_item,
            commands::desktop_icons_get,
            commands::desktop_icons_set,
            commands::running_window_apps,
            commands::shortcut_target_name,
            commands::window_list,
            commands::window_thumbnail,
            commands::activate_window,
            commands::widgets_list,
            commands::widgets_upsert,
            commands::widgets_remove,
            commands::notes_list,
            commands::notes_upsert,
            commands::notes_remove,
            commands::todos_list,
            commands::todos_upsert,
            commands::todos_remove
        ])
        .setup(|app| {
            // 1. 隐藏 shell 监听窗口（TaskbarCreated/DisplayChange/SettingChange/PowerBroadcast）
            let rx = shell_window::spawn_shell_listener();

            // 2. 看门狗线程（5s 校验 + 事件驱动重挂）
            let handle = app.handle().clone();
            std::thread::Builder::new()
                .name("layer-watchdog".into())
                .spawn(move || desktop_layer::watchdog::run(handle, rx))?;

            // 3. 创建容器窗口（主显示器）+ 初始挂载
            //    spike 修复 1：先 show 等 tao 一次性样式应用落定（1.5s），再 attach——实测零断裂
            if desktop_layer::create_container_window(app.handle(), "container-0").is_none() {
                log::error!("initial container window creation failed");
                return Ok(());
            }
            // 3.5 会话标记：上次是否异常退出，决定启动时是否需要壁纸自愈。
            //     正常重启跳过重绘，避免每次启动都触发壁纸闪烁。
            let dirty_exit = match app.path().app_data_dir().ok().as_deref() {
                Some(dir) => match session::begin_session(dir) {
                    Ok(dirty) => dirty,
                    Err(e) => {
                        log::warn!("session flag write failed: {e}");
                        // 无法记录时保守自愈：宁可多一次重绘，也不留下残影
                        true
                    }
                },
                None => true,
            };
            if dirty_exit {
                log::info!("previous session did not exit cleanly; wallpaper self-heal scheduled");
                // 接管模式下应用会隐藏系统桌面图标，崩溃/强杀不会执行退出清理，
                // 启动时按持久化设置决定是否恢复；接管开启时随后会立即重新隐藏
                commands::heal_desktop_icons_on_startup(app.handle());
            }
            let handle = app.handle().clone();
            std::thread::Builder::new()
                .name("layer-attach".into())
                .spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(600));
                    if let Some(w) = handle.get_webview_window(&desktop_layer::container_label()) {
                        // 预挂载阶段需要真实 show 让 tao 一次性样式落定，但必须在 show
                        // 之后立即清除框架样式/DWM 边框并停到屏外：否则 tao 重算样式时
                        // 会把 WS_CAPTION 加回来，Win11 给全屏窗口画一圈边框
                        // （用户可见的「启动时覆盖整个桌面的窗口边框」）
                        let _ = w.set_position(tauri::PhysicalPosition::new(-32000, -32000));
                        desktop_layer::prepare_pre_attach(&w);
                    }
                    std::thread::sleep(std::time::Duration::from_millis(1500));
                    match desktop_layer::attach_container(&handle, "startup") {
                        Ok(_) => {
                            let status = desktop_layer::layer_status(&handle);
                            log::info!("startup status:\n{status}");
                        }
                        Err(e) => log::warn!("startup attach failed: {e}"),
                    }
                    // 启动自愈与挂载结果无关：上次崩溃/强杀烧进壁纸的残帧
                    // （桌面上删不掉的图标/窗口）必须清除，挂载失败时残帧更显眼。
                    // 正常重启时 dirty_exit=false，跳过重绘避免壁纸闪烁。
                    if dirty_exit {
                        if utils::wallpaper::startup_self_heal(
                            utils::wallpaper::STARTUP_HEAL_DELAY,
                            std::thread::sleep,
                            utils::wallpaper::refresh_wallpaper,
                        ) {
                            log::info!("startup wallpaper self-heal done");
                        } else {
                            log::warn!("startup wallpaper self-heal failed");
                        }
                    }
                })?;

            // 4. 桌面目录文件监听（300ms 去抖 → fs-changed 事件）
            match commands::desktop_dir_path() {
                Ok(dir) => {
                    if let Err(e) = fs_watch::spawn(app.handle().clone(), dir) {
                        log::warn!("fs watcher start failed: {e}");
                    }
                }
                Err(e) => log::warn!("desktop dir resolve failed: {e}"),
            }

            // 5. 托盘
            let handle = app.handle().clone();
            build_tray(&handle)?;

            // 6. 桌面右键替换钩子线程（默认不安装钩子，设置开关后按需安装/卸载）
            desktop_menu::init(app.handle().clone());
            if load_settings(app.handle()).desktop_menu_enabled {
                desktop_menu::enable();
            }

            // 7. 小组件层：组件固定走浮层窗口（合并进容器模式已下线，见上方注释）
            if let Err(e) = widgets_layer::create(app.handle()) {
                log::warn!("widgets layer startup failed: {e}");
            }

            // 8. 控制窗口改为纯托盘懒加载：桌面常驻部分不再额外常开一个 WebView2
            //    （托盘「打开控制台」按需创建，显著降低常驻内存）
            // 9. 接管桌面图标：按上次持久化状态隐藏系统图标（退出时恢复）
            commands::apply_saved_desktop_icons(app.handle());
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            // 进程正常退出前恢复系统桌面图标、重绘壁纸，并清除会话标记，
            // 这样下次正常启动就不会再触发一次无谓的壁纸重绘。
            if let tauri::RunEvent::Exit = event {
                commands::restore_desktop_icons();
                utils::wallpaper::refresh_wallpaper();
                if let Ok(dir) = app.path().app_data_dir() {
                    session::end_session(&dir);
                }
            }
        });
}

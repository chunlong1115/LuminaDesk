//! LuminaDesk 主库：插件注册、托盘、窗口创建、桌面层接线、命令分发。

mod autostart;
mod chrome_window;
mod commands;
mod desktop_layer;
mod desktop_menu;
mod display;
mod events;
mod fs_watch;
mod glass;
mod media;
mod persistence;
mod session;
mod shell_window;
mod spectrum;
mod stats;
pub mod tray_menu;
pub mod utils;
mod widgets_layer;
mod window_assembly;

use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_opener::OpenerExt;

/// 控制窗口：关闭即销毁（destroy，非 hide）——省内存（WebView2 视图不驻留）
fn create_control_window(app: &AppHandle) -> tauri::Result<()> {
    if let Some(w) = app.get_webview_window("control") {
        let _ = w.unminimize();
        w.show()?;
        w.set_focus()?;
        return Ok(());
    }
    let w = tauri::WebviewWindowBuilder::new(
        app,
        "control",
        tauri::WebviewUrl::App("index.html?role=control".into()),
    )
    .title("LuminaDesk")
    .inner_size(960.0, 680.0)
    .min_inner_size(820.0, 560.0)
    // 独立 userDataDir：控制台与浮层/桌面层窗口共用默认目录时，
    // 上次强杀残留的 WebView2 会锁目录，导致控制台空白/白屏（硬约束：每窗独立目录）
    .additional_browser_args(&desktop_layer::webview_args_for(app, "control"))
    // 首帧前的底色用应用主背景，避免 WebView2 初始化期间整窗白屏闪烁
    .background_color(tauri::webview::Color(11, 15, 23, 255))
    .build()?;
    // 新建窗口不会主动抢占前台：从托盘/第二实例打开时可能被其它窗口盖住，
    // 用户看到的是其它窗口（常被误判为控制台白屏），这里显式置前并聚焦。
    let _ = w.unminimize();
    let _ = w.show();
    let _ = w.set_focus();
    Ok(())
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    use tauri::menu::{MenuBuilder, MenuItemBuilder};
    use tauri::tray::TrayIconBuilder;
    use tray_menu::{
        run_manual_heal, tray_action, TrayAction, MENU_HEAL_DESKTOP, MENU_LAYER_ATTACH,
        MENU_OPEN_CONTROL, MENU_OPEN_LOGS, MENU_QUIT, MENU_TOGGLE_DESKTOP,
    };

    let open = MenuItemBuilder::with_id(MENU_OPEN_CONTROL, "打开控制台").build(app)?;
    let attach = MenuItemBuilder::with_id(MENU_LAYER_ATTACH, "重新挂载桌面层").build(app)?;
    let toggle_desktop =
        MenuItemBuilder::with_id(MENU_TOGGLE_DESKTOP, "隐藏 / 显示桌面内容").build(app)?;
    let heal = MenuItemBuilder::with_id(MENU_HEAL_DESKTOP, "修复桌面残影").build(app)?;
    let logs = MenuItemBuilder::with_id(MENU_OPEN_LOGS, "打开日志目录").build(app)?;
    let quit = MenuItemBuilder::with_id(MENU_QUIT, "退出").build(app)?;
    let menu = MenuBuilder::new(app)
        .item(&open)
        .item(&attach)
        .item(&toggle_desktop)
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
            TrayAction::ToggleDesktopContent => {
                // 与双击桌面空白处同一事件：前端切换隐藏/显示（托盘兜底，避免忘记恢复方式）
                use tauri::Emitter;
                let _ = app.emit(
                    events::DESKTOP_QUICK_HIDE,
                    serde_json::json!({ "onDesktop": false }),
                );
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
    desktop_layer::set_enabled(true);
    let r = desktop_layer::attach_container(&app, "manual");
    if r.is_ok() {
        // 挂载后按接管设置决定是否隐藏系统图标
        commands::apply_saved_desktop_icons(&app);
    }
    r
}

#[tauri::command]
fn layer_detach_now(app: AppHandle) -> Result<String, String> {
    desktop_layer::set_enabled(false);
    let r = desktop_layer::detach_container(&app);
    // 卸载后恢复系统图标，避免“接管开启 + 层未挂载”导致桌面空白
    commands::restore_desktop_icons();
    r
}

// ---- 设置（persistence/settings.json，Rust 单写者 + 版本迁移） ----

#[tauri::command]
fn settings_get(app: AppHandle) -> persistence::models::Settings {
    persistence::settings::load(&app)
}

/// 合并式更新：只传需要改的字段；未知字段忽略；只读模式下拒绝
#[tauri::command]
fn settings_patch(
    app: AppHandle,
    patch: serde_json::Value,
) -> Result<persistence::models::Settings, String> {
    let s = persistence::settings::patch(&app, patch)?;
    let _ = app.emit(events::SETTINGS_CHANGED, &s);
    Ok(s)
}

/// 从桌面右键菜单/浮层按钮打开控制台（已存在则聚焦）
#[tauri::command]
async fn open_control(app: AppHandle) -> Result<(), String> {
    // 异步命令跑在工作线程：WebView2 建窗必须投递到主线程，
    // 否则只会建出裸窗口（控制台纯白/纯黑）且命令卡住不返回。
    let handle = app.clone();
    window_assembly::on_main_thread(&app, move || {
        if let Err(e) = create_control_window(&handle) {
            log::error!("open control failed: {e}");
        }
    });
    Ok(())
}

#[tauri::command]
fn config_status() -> persistence::ConfigStatus {
    persistence::config_status()
}

// ---- 基础毛玻璃（M1-06）：共享壁纸纹理 + 画质档位 ----

/// 读取当前共享壁纸纹理（指纹未变时复用缓存；设置关闭/采样失败时 available=false）
#[tauri::command]
fn glass_get(app: AppHandle) -> glass::GlassTexture {
    glass::current(&app)
}

/// 强制重新采样并广播 `lumina://glass-changed`（设置变更/手动刷新）
#[tauri::command]
fn glass_refresh(app: AppHandle) -> glass::GlassTexture {
    glass::refresh_and_emit(&app)
}

// ---- 显示器抽象（M1-08a）：枚举、工作区、DPI、稳定标识 ----

#[tauri::command]
fn display_list() -> display::DisplaySnapshot {
    display::snapshot()
}

/// 手动刷新显示器拓扑并广播 `lumina://display-changed`
#[tauri::command]
fn display_refresh(app: AppHandle) -> display::DisplaySnapshot {
    display::refresh_and_emit(&app);
    display::snapshot()
}

#[tauri::command]
fn desktop_menu_set(app: AppHandle, enabled: bool) -> Result<bool, String> {
    let s = persistence::with_config_write(|| {
        let mut s = persistence::settings::load(&app);
        s.desktop_menu_enabled = enabled;
        persistence::settings::save(&app, &s)?;
        Ok(s)
    })?;
    // 右键菜单与双击隐藏共用同一鼠标钩子
    desktop_menu::configure(s.desktop_menu_enabled, s.quick_hide_enabled);
    let _ = app.emit(events::SETTINGS_CHANGED, &s);
    Ok(enabled)
}

#[tauri::command]
fn desktop_menu_get(app: AppHandle) -> bool {
    persistence::settings::load(&app).desktop_menu_enabled
}

#[tauri::command]
fn quick_hide_set(app: AppHandle, enabled: bool) -> Result<bool, String> {
    let s = persistence::with_config_write(|| {
        let mut s = persistence::settings::load(&app);
        s.quick_hide_enabled = enabled;
        persistence::settings::save(&app, &s)?;
        Ok(s)
    })?;
    desktop_menu::configure(s.desktop_menu_enabled, s.quick_hide_enabled);
    let _ = app.emit(events::SETTINGS_CHANGED, &s);
    Ok(enabled)
}

#[tauri::command]
fn quick_hide_get(app: AppHandle) -> bool {
    persistence::settings::load(&app).quick_hide_enabled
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
fn hit_test_set_regions(app: AppHandle, label: String, regions: Vec<utils::hit_test::HitRegion>) {
    utils::hit_test::set_regions(&label, regions.clone());
    // chrome-0 是全屏置顶窗：必须同步裁剪窗口区域，否则透明区会吞掉系统点击
    if label == chrome_window::CHROME_LABEL {
        chrome_window::apply_click_region(&app, &regions);
    }
}

/// 拖动/缩放命中锁：置位期间该浮层整窗可点（指针越出组件矩形不中断拖动）。
/// label 区分 widgets-0 / chrome-0，两个浮层的锁互不影响。
#[tauri::command]
fn widgets_hit_lock(app: AppHandle, label: String, locked: bool) {
    utils::hit_test::set_hit_locked(&label, locked);
    // 拖动期间取消 chrome-0 的区域裁剪，释放后按最新命中区恢复
    if label == chrome_window::CHROME_LABEL {
        chrome_window::set_click_region_unrestricted(&app, locked);
    }
}

#[tauri::command]
fn widgets_set_active(window: tauri::Window, active: bool) {
    if let Ok(h) = window.hwnd() {
        widgets_layer::set_active(windows::Win32::Foundation::HWND(h.0), active);
    }
}

/// 组件合并进容器模式已下线：容器挂在 WorkerW 壁纸层（桌面图标层之下），
/// 全屏的 SHELLDLL_DefView 会吃掉所有点击，容器内组件只能看不能操作。
/// 组件交互统一由 widgets-0 浮层窗口承载（见 widgets_layer.rs）。
///
/// 绑定当前进程到 JobObject（KILL_ON_JOB_CLOSE）：主进程退出时操作系统自动杀所有子进程，
/// 防止 WebView2 残留锁住 userDataDir 导致下次启动报 0x800700AA。
fn bind_job_object() -> Option<windows::Win32::Foundation::HANDLE> {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    use windows::Win32::System::Threading::{GetCurrentProcessId, OpenProcess, PROCESS_ALL_ACCESS};

    unsafe {
        let job = match CreateJobObjectW(None, PCWSTR::null()) {
            Ok(h) => h,
            Err(e) => {
                log::warn!("JobObject 创建失败: {e}");
                return None;
            }
        };
        let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if let Err(e) = SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            &info as *const _ as *const std::ffi::c_void,
            std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        ) {
            log::warn!("SetInformationJobObject 失败: {e}");
            let _ = CloseHandle(job);
            return None;
        }
        let pid = GetCurrentProcessId();
        let proc = match OpenProcess(PROCESS_ALL_ACCESS, false, pid) {
            Ok(h) => h,
            Err(e) => {
                log::warn!("OpenProcess 失败: {e}");
                let _ = CloseHandle(job);
                return None;
            }
        };
        if let Err(e) = AssignProcessToJobObject(job, proc) {
            log::warn!("AssignProcessToJobObject 失败: {e}");
            let _ = CloseHandle(job);
            let _ = CloseHandle(proc);
            return None;
        }
        let _ = CloseHandle(proc);
        log::info!("JobObject 绑定成功（KILL_ON_JOB_CLOSE）");
        Some(job)
    }
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            // 第二实例：唤起已有控制窗口
            if let Err(e) = create_control_window(app) {
                log::error!("single-instance focus failed: {e}");
            }
        }))
        .plugin({
            // 日志目录改到 Roaming（LocalAppData\...\logs 实测写入失败，文件恒 0 字节）
            let log_dir = std::path::PathBuf::from(std::env::var("APPDATA").unwrap_or_default())
                .join("com.luminadesk.app")
                .join("logs");
            let _ = std::fs::create_dir_all(&log_dir);
            tauri_plugin_log::Builder::new()
                .level(log::LevelFilter::Info)
                .targets([
                    tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Stdout),
                    tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Folder {
                        path: log_dir,
                        file_name: Some("luminadesk".into()),
                    }),
                ])
                .build()
        })
        .invoke_handler(tauri::generate_handler![
            ping,
            diag_tick,
            layer_status,
            layer_attach_now,
            layer_detach_now,
            desktop_menu_set,
            desktop_menu_get,
            quick_hide_set,
            quick_hide_get,
            settings_get,
            settings_patch,
            open_control,
            config_status,
            glass_get,
            glass_refresh,
            display_list,
            display_refresh,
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
            commands::dock_get,
            commands::dock_save,
            commands::topbar_get,
            commands::topbar_save,
            commands::weather_get,
            commands::weather_search_city,
            commands::weather_set_location,
            commands::weather_refresh,
            commands::widgets_list,
            commands::widgets_upsert,
            commands::widgets_remove,
            commands::notes_list,
            commands::notes_upsert,
            commands::notes_remove,
            commands::todos_list,
            commands::todos_upsert,
            commands::todos_remove,
            media::media_get,
            media::media_subscribe,
            media::media_play_pause,
            media::media_next,
            media::media_previous,
            spectrum::spectrum_get,
            spectrum::spectrum_subscribe
        ])
        .setup(|app| {
            // 0. 记录主线程 id：异步命令里创建的 WebView2 窗口需要投递回主线程。
            window_assembly::init_main_thread();
            // 0.1 JobObject：主进程退出时自动杀死所有子进程（msedgewebview2 等）。
            //    防止前一次强杀/崩溃后 WebView2 子进程残留锁住 userDataDir，
            //    导致下次启动 create_container_window 报 0x800700AA。
            let _job = bind_job_object();

            // 0.5 配置迁移：v1→v2、迁移前备份、失败回滚、未来版本只读。
            //     必须在任何设置读取与窗口创建之前完成。
            let config = persistence::migration::init(app.handle());
            if config.read_only {
                log::warn!("配置只读：{:?}", config.reason);
            }

            // 0.6 桌面层开关：尊重上次持久化状态；关闭时启动不挂载，看门狗也不重挂
            let startup_settings = persistence::settings::load(app.handle());
            desktop_layer::set_enabled(startup_settings.desktop_layer_enabled);
            log::info!(
                "desktop layer enabled at startup: {}",
                startup_settings.desktop_layer_enabled
            );

            // 0.7 显示器注册表：容器/浮层几何与工作区统一从这里取，禁止各处自行查主屏
            let displays = display::refresh();
            log::info!(
                "display registry initialized: {} monitor(s){}",
                displays.len(),
                displays
                    .iter()
                    .map(|d| format!(
                        " [{} {}x{}@{}]",
                        d.id, d.bounds.width, d.bounds.height, d.scale_factor
                    ))
                    .collect::<String>()
            );

            // 1. 隐藏 shell 监听窗口（TaskbarCreated/DisplayChange/SettingChange/PowerBroadcast）
            let rx = shell_window::spawn_shell_listener();

            // 1.5 毛玻璃监听：壁纸/显示器变化后 300ms 防抖重采样，低频指纹兜底。
            //     采样只在纹理指纹变化时发生，未开启玻璃时直接返回不可用。
            glass::spawn_watcher(app.handle().clone());

            // 2. 看门狗线程（5s 校验 + 事件驱动重挂）
            let handle = app.handle().clone();
            std::thread::Builder::new()
                .name("layer-watchdog".into())
                .spawn(move || desktop_layer::watchdog::run(handle, rx))?;

            // 3. 创建容器窗口（主显示器）+ 初始挂载
            //    P0 优化：容器改用纯 Win32 原生窗口（无 WebView2），不再有 0x800700AA 并发
            //    初始化问题；保留重试以应对偶发的 CreateWindowExW 失败。
            let mut retry = 0;
            let _container = loop {
                match desktop_layer::create_container_native(app.handle()) {
                    Some(h) => break h,
                    None if retry < 3 => {
                        retry += 1;
                        log::warn!("container build 失败，第 {retry}/3 次重试 (1s)...");
                        std::thread::sleep(std::time::Duration::from_secs(1));
                    }
                    None => {
                        log::error!("container build 3 次都失败，退出");
                        app.handle().exit(1);
                        return Ok(());
                    }
                }
            };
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
            if startup_settings.desktop_layer_enabled {
                let handle = app.handle().clone();
                std::thread::Builder::new()
                    .name("layer-attach".into())
                    .spawn(move || {
                        std::thread::sleep(std::time::Duration::from_millis(600));
                        // 预挂载：show + 清框架 + 停屏外（原生窗口无 tao 样式重算，逻辑简化）
                        if let Some(hwnd) = desktop_layer::container_hwnd(&handle) {
                            desktop_layer::prepare_pre_attach(hwnd);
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
            } else {
                log::info!("desktop layer disabled at startup — skip attach");
            }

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

            // 6. 桌面右键替换 + 双击空白隐藏：共用钩子线程（默认不安装，设置开关后按需安装/卸载）
            desktop_menu::init(app.handle().clone());
            let settings = persistence::settings::load(app.handle());
            desktop_menu::configure(settings.desktop_menu_enabled, settings.quick_hide_enabled);

            // 7. 小组件层：组件固定走浮层窗口（合并进容器模式已下线，见上方注释）
            if let Err(e) = widgets_layer::create(app.handle()) {
                log::warn!("widgets layer startup failed: {e}");
            }

            // 7.5 顶部信息条 / 悬浮 Dock（chrome-0）：默认关闭；开启时创建置顶免激活窗口。
            //     全屏避让看门狗常驻空转，配置开启后即时接管显示/隐藏。
            if let Err(e) = chrome_window::refresh(app.handle()) {
                log::warn!("chrome window startup failed: {e}");
            }
            chrome_window::start_watchdog(app.handle().clone());

            // 8. 控制窗口改为纯托盘懒加载：桌面常驻部分不再额外常开一个 WebView2
            //    （托盘「打开控制台」按需创建，显著降低常驻内存）
            // 9. 接管桌面图标：仅在桌面层启用时按持久化状态隐藏系统图标；
            //    层未启用时保持系统图标可见，避免“图标隐藏 + 层未挂载”导致桌面空白
            if startup_settings.desktop_layer_enabled {
                commands::apply_saved_desktop_icons(app.handle());
            } else {
                commands::restore_desktop_icons();
            }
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

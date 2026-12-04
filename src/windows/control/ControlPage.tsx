import { useCallback, useEffect, useState, type ReactNode } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  autostartGet,
  autostartSet,
  configStatus,
  desktopIconsGet,
  desktopIconsSet,
  desktopMenuSet,
  EVENTS,
  groupCreate,
  groupList,
  groupRemove,
  groupUpdate,
  layerAttachNow,
  layerDetachNow,
  layerStatus,
  onEvent,
  quickHideSet,
  settingsGet,
  settingsPatch,
  widgetsList,
  widgetsRemove,
  widgetsUpsert,
  type AppSettings,
  type ConfigStatus,
  type GroupEntry,
  type WidgetConfig,
  type WidgetKind,
} from "../../lib/ipc";
import { useSettings } from "../../stores/settings";
import { useDock } from "../../stores/dock";
import { defaultWidgetSize } from "../../lib/widgetLayout";
import { newWidgetId, nextWidgetPos, parsePos, WIDGET_KIND_LABELS } from "./widgetPanel";
import styles from "./ControlPage.module.css";

/** 与 Rust DESKTOP_GROUP_ID 对齐：内置「桌面」组不可删除 */
const DESKTOP_GROUP_ID = "desktop";
const REPO_URL = "https://github.com/chunlong1115/LuminaDesk";

type ControlTab = "general" | "appearance" | "backup" | "about";

const NAV_ITEMS: { id: ControlTab; label: string; desc: string; icon: IconName }[] = [
  { id: "general", label: "通用设置", desc: "桌面层、启动、组件与收纳", icon: "sliders" },
  { id: "appearance", label: "外观个性化", desc: "主题、透明度、毛玻璃与字体", icon: "palette" },
  { id: "backup", label: "备份管理", desc: "快照、恢复与配置迁移", icon: "archive" },
  { id: "about", label: "关于", desc: "版本、许可与配置状态", icon: "info" },
];

type IconName = "sliders" | "palette" | "archive" | "info";

function NavIcon({ name }: { name: IconName }) {
  const common = {
    width: 17,
    height: 17,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.8,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };
  switch (name) {
    case "sliders":
      return (
        <svg {...common}>
          <path d="M4 7h9M17 7h3M4 17h3M11 17h9" />
          <circle cx="15" cy="7" r="2" />
          <circle cx="9" cy="17" r="2" />
        </svg>
      );
    case "palette":
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="8" />
          <path d="M12 4a8 8 0 0 1 0 16c-1.6 0-2.2-1-1.4-2.2.8-1.2.2-2.3-1.2-2.3H7.8A3.8 3.8 0 0 1 4 11.7 8 8 0 0 1 12 4Z" />
          <circle cx="8.5" cy="9" r=".7" fill="currentColor" stroke="none" />
          <circle cx="12" cy="7.5" r=".7" fill="currentColor" stroke="none" />
        </svg>
      );
    case "archive":
      return (
        <svg {...common}>
          <path d="M4 7h16v13H4zM3 4h18v3H3zM9 12h6" />
        </svg>
      );
    default:
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="9" />
          <path d="M12 11v5" />
          <circle cx="12" cy="7.6" r=".9" fill="currentColor" stroke="none" />
        </svg>
      );
  }
}

/** 组件行：类型 + X/Y 调位（失焦/回车提交，非法输入回退原值）+ 删除 */
function WidgetRow({
  w,
  onUpsert,
  onRemove,
  disabled,
}: {
  w: WidgetConfig;
  onUpsert: (config: WidgetConfig) => void;
  onRemove: (id: string) => void;
  disabled?: boolean;
}) {
  const [x, setX] = useState(String(w.x));
  const [y, setY] = useState(String(w.y));
  const [name, setName] = useState(w.name ?? "");

  const commitPos = (nx: string, ny: string) => {
    if (disabled) return;
    const px = parsePos(nx, w.x);
    const py = parsePos(ny, w.y);
    if (px === w.x && py === w.y) return;
    onUpsert({ ...w, x: px, y: py });
  };

  const commitName = (v: string) => {
    if (disabled) return;
    const trimmed = v.trim();
    if ((trimmed || undefined) === w.name) return;
    onUpsert({ ...w, name: trimmed || undefined });
  };

  return (
    <div className={styles.widgetRow}>
      <input
        className={styles.widgetName}
        placeholder={WIDGET_KIND_LABELS[w.kind]}
        value={name}
        disabled={disabled}
        onChange={(e) => setName(e.target.value)}
        onBlur={() => commitName(name)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            (e.target as HTMLInputElement).blur();
          }
        }}
      />
      <label className={styles.widgetField}>
        X
        <input
          value={x}
          disabled={disabled}
          onChange={(e) => setX(e.target.value)}
          onBlur={() => commitPos(x, y)}
          onKeyDown={(e) => {
            if (e.key === "Enter") commitPos(x, y);
          }}
        />
      </label>
      <label className={styles.widgetField}>
        Y
        <input
          value={y}
          disabled={disabled}
          onChange={(e) => setY(e.target.value)}
          onBlur={() => commitPos(x, y)}
          onKeyDown={(e) => {
            if (e.key === "Enter") commitPos(x, y);
          }}
        />
      </label>
      <button
        className={styles.widgetRemove}
        disabled={disabled}
        onClick={() => onUpsert({ ...w, locked: !w.locked })}
      >
        {w.locked ? "解锁" : "锁定"}
      </button>
      <button
        className={styles.widgetRemove}
        disabled={disabled}
        onClick={() => onRemove(w.id)}
      >
        删除
      </button>
    </div>
  );
}

/** 分组行：重命名（失焦/回车提交）+ 锁定 + 删除（默认组不可删） */
function GroupRow({
  g,
  onSave,
  onRemove,
  disabled,
}: {
  g: GroupEntry;
  onSave: (group: GroupEntry) => void;
  onRemove: (id: string) => void;
  disabled?: boolean;
}) {
  const [name, setName] = useState(g.name);

  useEffect(() => setName(g.name), [g.name]);

  const commit = () => {
    if (disabled) return;
    const v = name.trim();
    if (v && v !== g.name) onSave({ ...g, name: v });
    else setName(g.name);
  };

  return (
    <div className={styles.groupRow}>
      <input
        className={styles.groupName}
        value={name}
        disabled={disabled}
        onChange={(e) => setName(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
        }}
      />
      <button
        className={styles.widgetRemove}
        disabled={disabled}
        onClick={() => onSave({ ...g, locked: !g.locked })}
      >
        {g.locked ? "解锁" : "锁定"}
      </button>
      {g.id === DESKTOP_GROUP_ID ? (
        <span className={styles.groupDefault}>默认</span>
      ) : (
        <button
          className={styles.widgetRemove}
          disabled={disabled}
          onClick={() => onRemove(g.id)}
        >
          删除
        </button>
      )}
    </div>
  );
}

/** 统一开关：隐藏原生 checkbox，使用轨道 + 滑块 */
function Toggle({
  checked,
  onChange,
  label,
  desc,
  disabled,
}: {
  checked: boolean;
  onChange: (on: boolean) => void;
  label: string;
  desc?: string;
  disabled?: boolean;
}) {
  return (
    <label className={`${styles.toggle} ${disabled ? styles.toggleDisabled : ""}`}>
      <input
        className={styles.toggleInput}
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className={styles.track} aria-hidden>
        <span className={styles.thumb} />
      </span>
      <span className={styles.toggleText}>
        {label}
        {desc && <em>{desc}</em>}
      </span>
    </label>
  );
}

function Card({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <section className={styles.card}>
      <div className={styles.cardHead}>
        <h2>{title}</h2>
        {hint && <span className={styles.cardHint}>{hint}</span>}
      </div>
      {children}
    </section>
  );
}

function SettingRow({
  label,
  desc,
  control,
}: {
  label: string;
  desc?: string;
  control: ReactNode;
}) {
  return (
    <div className={styles.settingRow}>
      <div className={styles.settingText}>
        <strong>{label}</strong>
        {desc && <span>{desc}</span>}
      </div>
      <div className={styles.settingControl}>{control}</div>
    </div>
  );
}

function PlaceholderPage({
  title,
  hint,
  items,
}: {
  title: string;
  hint: string;
  items: { label: string; desc: string }[];
}) {
  return (
    <>
      <Card title={title} hint={hint}>
        {items.map((item) => (
          <SettingRow
            key={item.label}
            label={item.label}
            desc={item.desc}
            control={<span className={styles.badge}>待接入</span>}
          />
        ))}
      </Card>
      <p className={styles.pageNote}>
        设计令牌与页面骨架已就绪；该页功能将在对应批次接入，当前不提供可编辑控件。
      </p>
    </>
  );
}

/** 主控制窗口（设置、容器/组件管理、文件整理；关闭即销毁） */
export function ControlPage() {
  const [tab, setTab] = useState<ControlTab>("general");
  const [status, setStatus] = useState("检测中…");
  const [busy, setBusy] = useState(false);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [config, setConfig] = useState<ConfigStatus | null>(null);
  const [appVersion, setAppVersion] = useState("—");
  const [desktopMenuEnabled, setDesktopMenuEnabled] = useState(false);
  const [quickHideEnabled, setQuickHideEnabled] = useState(false);
  const [autoStart, setAutoStart] = useState(false);
  const [widgets, setWidgets] = useState<WidgetConfig[]>([]);
  const [addKind, setAddKind] = useState<WidgetKind>("clock");
  const [groups, setGroups] = useState<GroupEntry[]>([]);
  const [takeover, setTakeover] = useState(false);
  const { desktopLayerEnabled, set } = useSettings();
  const dockEnabled = useDock((s) => s.enabled);
  const setDockEnabled = useDock((s) => s.setEnabled);
  const dockAutoHide = useDock((s) => s.autoHide);
  const setDockAutoHide = useDock((s) => s.setAutoHide);

  const readOnly = config?.read_only ?? false;

  useEffect(() => {
    void settingsGet()
      .then((s) => {
        setSettings(s);
        setDesktopMenuEnabled(s.desktop_menu_enabled);
        setQuickHideEnabled(s.quick_hide_enabled);
        set({
          desktopLayerEnabled: s.desktop_layer_enabled,
          containerOpacity: s.container_opacity,
        });
      })
      .catch((e) => setStatus(`读取设置失败: ${e}`));
    void configStatus().then(setConfig).catch(() => {});
    void autostartGet().then(setAutoStart).catch(() => {});
    void getVersion().then(setAppVersion).catch(() => {});
  }, [set]);

  // 设置广播：Rust 落盘后各窗口收敛
  useEffect(() => {
    let un: (() => void) | undefined;
    void onEvent<AppSettings>(EVENTS.settingsChanged, (s) => {
      setSettings(s);
      setDesktopMenuEnabled(s.desktop_menu_enabled);
      setQuickHideEnabled(s.quick_hide_enabled);
      set({
        desktopLayerEnabled: s.desktop_layer_enabled,
        containerOpacity: s.container_opacity,
      });
    }).then((f) => {
      un = f;
    });
    return () => un?.();
  }, [set]);

  useEffect(() => {
    void widgetsList().then(setWidgets).catch(() => {});
  }, []);

  // 桌面图标分组：加载 + 订阅浮层/其它窗口的变更广播
  useEffect(() => {
    void groupList().then(setGroups).catch(() => {});
    void desktopIconsGet().then(setTakeover).catch(() => {});
    let unGroups: (() => void) | undefined;
    let unTakeover: (() => void) | undefined;
    void onEvent<GroupEntry[]>(EVENTS.groupsChanged, setGroups).then((f) => {
      unGroups = f;
    });
    void onEvent<boolean>(EVENTS.desktopIconsChanged, setTakeover).then((f) => {
      unTakeover = f;
    });
    return () => {
      unGroups?.();
      unTakeover?.();
    };
  }, []);

  const toggleTakeover = async (on: boolean) => {
    try {
      setTakeover(await desktopIconsSet(on));
    } catch (e) {
      setStatus(`接管桌面失败: ${e}`);
    }
  };

  const addGroup = async () => {
    try {
      setGroups(await groupCreate("收纳箱"));
    } catch (e) {
      setStatus(`新建收纳箱失败: ${e}`);
    }
  };

  const saveGroup = async (g: GroupEntry) => {
    try {
      setGroups(await groupUpdate(g));
    } catch (e) {
      setStatus(`分组保存失败: ${e}`);
    }
  };

  const removeGroup = async (id: string) => {
    try {
      setGroups(await groupRemove(id));
    } catch (e) {
      setStatus(`分组删除失败: ${e}`);
    }
  };

  const toggleDesktopMenu = async (enabled: boolean) => {
    try {
      const next = await desktopMenuSet(enabled);
      setDesktopMenuEnabled(next);
      setSettings((prev) => (prev ? { ...prev, desktop_menu_enabled: next } : prev));
    } catch (e) {
      setStatus(`桌面右键设置失败: ${e}`);
    }
  };

  const toggleQuickHide = async (enabled: boolean) => {
    try {
      const next = await quickHideSet(enabled);
      setQuickHideEnabled(next);
      setSettings((prev) => (prev ? { ...prev, quick_hide_enabled: next } : prev));
    } catch (e) {
      setStatus(`双击隐藏设置失败: ${e}`);
    }
  };

  const toggleAutoStart = async (enabled: boolean) => {
    try {
      setAutoStart(await autostartSet(enabled));
    } catch (e) {
      setStatus(`开机自启设置失败: ${e}`);
    }
  };

  const upsertWidget = async (config: WidgetConfig) => {
    try {
      setWidgets(await widgetsUpsert(config));
    } catch (e) {
      setStatus(`组件保存失败: ${e}`);
    }
  };

  const removeWidget = async (id: string) => {
    try {
      setWidgets(await widgetsRemove(id));
    } catch (e) {
      setStatus(`组件删除失败: ${e}`);
    }
  };

  const addWidget = async () => {
    const pos = nextWidgetPos(widgets);
    const size = defaultWidgetSize(addKind);
    await upsertWidget({
      id: newWidgetId(addKind),
      kind: addKind,
      x: pos.x,
      y: pos.y,
      ...size,
      collapsed: false,
      locked: false,
    });
  };

  const refresh = useCallback(async () => {
    try {
      setStatus(await layerStatus());
    } catch (e) {
      setStatus(`查询失败: ${e}`);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const toggleLayer = async (enable: boolean) => {
    setBusy(true);
    try {
      const r = enable ? await layerAttachNow() : await layerDetachNow();
      setStatus(`${r}\n${await layerStatus()}`);
      set({ desktopLayerEnabled: enable });
      try {
        const next = await settingsPatch({ desktop_layer_enabled: enable });
        setSettings(next);
      } catch (e) {
        setStatus((prev) => `${prev}\n保存设置失败: ${e}`);
      }
    } catch (e) {
      setStatus(String(e));
    } finally {
      setBusy(false);
    }
  };

  const statusLine = (status.split("\n")[0] ?? "").slice(0, 60);
  const active = NAV_ITEMS.find((n) => n.id === tab) ?? NAV_ITEMS[0]!;

  const renderGeneral = () => (
    <>
      <Card title="桌面层" hint="WorkerW 壁纸层">
        <div className={styles.row}>
          <button
            className={styles.btnPrimary}
            disabled={busy || readOnly}
            onClick={() => void toggleLayer(true)}
          >
            挂载
          </button>
          <button
            className={styles.btn}
            disabled={busy || readOnly}
            onClick={() => void toggleLayer(false)}
          >
            卸载
          </button>
          <button
            className={styles.btnGhost}
            disabled={busy}
            onClick={() => void refresh()}
          >
            刷新状态
          </button>
          <Toggle
            checked={desktopLayerEnabled}
            onChange={(v) => void toggleLayer(v)}
            label="启用桌面层"
            disabled={busy || readOnly}
          />
        </div>
        <pre className={styles.status}>{status}</pre>
      </Card>

      <Card title="外观与启动" hint="主题与透明度见「外观个性化」">
        <Toggle
          checked={dockEnabled}
          onChange={setDockEnabled}
          label="玻璃 Dock 栏"
          desc="屏幕底部吸附放大，支持自动隐藏"
          disabled={readOnly}
        />
        <Toggle
          checked={dockAutoHide}
          onChange={setDockAutoHide}
          label="Dock 自动隐藏"
          desc="靠近屏幕底部热区时呼出"
          disabled={readOnly}
        />
        <Toggle
          checked={autoStart}
          onChange={(v) => void toggleAutoStart(v)}
          label="登录 Windows 时自动启动"
          desc="写入当前用户启动项，无需管理员权限"
          disabled={readOnly}
        />
        <SettingRow
          label="主题、强调色与不透明度"
          desc="统一在设计令牌与外观页中调整"
          control={
            <button className={styles.btnGhost} onClick={() => setTab("appearance")}>
              前往外观个性化
            </button>
          }
        />
      </Card>

      <Card title="小组件" hint={`${widgets.length} 个`}>
        <div className={styles.widgetAddRow}>
          <select
            value={addKind}
            disabled={readOnly}
            onChange={(e) => setAddKind(e.target.value as WidgetKind)}
          >
            {(Object.entries(WIDGET_KIND_LABELS) as [WidgetKind, string][]).map(
              ([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ),
            )}
          </select>
          <button disabled={readOnly} onClick={() => void addWidget()}>
            添加
          </button>
        </div>
        <div className={styles.widgetList}>
          {widgets.map((w) => (
            <WidgetRow
              key={w.id}
              w={w}
              disabled={readOnly}
              onUpsert={(c) => void upsertWidget(c)}
              onRemove={(id) => void removeWidget(id)}
            />
          ))}
        </div>
        <p className={styles.hint}>
          桌面空白处右键 →「新建小组件」，可直接在指针位置创建。
        </p>
      </Card>

      <Card title="桌面图标收纳" hint={`${groups.length} 个收纳箱`}>
        <Toggle
          checked={takeover}
          onChange={(v) => void toggleTakeover(v)}
          label="接管桌面图标"
          desc="隐藏系统图标，全部由「桌面」盒子展示；退出程序时自动恢复"
          disabled={readOnly}
        />
        <p className={styles.hint}>
          把桌面图标拖进箱子即收起，拖出箱子或右键「移出分组」即放回桌面；
          拖标题栏移动、拖右下角缩放、<b>双击标题栏卷起/展开</b>、双击图标打开。
          桌面空白处右键还提供「按类型整理」，一键把图片/文档/压缩包等收进同名收纳箱。
        </p>
        <div className={styles.row}>
          <button className={styles.btn} disabled={readOnly} onClick={() => void addGroup()}>
            新建收纳箱
          </button>
        </div>
        <div className={styles.groupList}>
          {groups.map((g) => (
            <GroupRow
              key={g.id}
              g={g}
              disabled={readOnly}
              onSave={(x) => void saveGroup(x)}
              onRemove={(id) => void removeGroup(id)}
            />
          ))}
        </div>
      </Card>

      <Card title="实验功能">
        <Toggle
          checked={desktopMenuEnabled}
          onChange={(v) => void toggleDesktopMenu(v)}
          label="桌面右键替换"
          desc="拦截桌面右键，显示 LuminaDesk 菜单（含新建小组件）"
          disabled={readOnly}
        />
        <Toggle
          checked={quickHideEnabled}
          onChange={(v) => void toggleQuickHide(v)}
          label="双击桌面空白处隐藏内容"
          desc="再次双击恢复；未开启时也可点击屏幕顶部「恢复」按钮"
          disabled={readOnly}
        />
        <p className={styles.hint}>
          忘记恢复方式时，可用托盘菜单「隐藏 / 显示桌面内容」兜底。
        </p>
      </Card>
    </>
  );

  const renderAbout = () => (
    <>
      <Card title="LuminaDesk" hint={`v${appVersion}`}>
        <div className={styles.aboutBrand}>
          <span className={styles.logoLarge}>L</span>
          <div>
            <strong>LuminaDesk</strong>
            <p>Windows 桌面整理与组件工作台，专注稳定接管、收纳与低占用。</p>
          </div>
        </div>
        <SettingRow label="开源许可" desc="MIT License" control={<span className={styles.badge}>MIT</span>} />
        <SettingRow
          label="开源仓库"
          desc={REPO_URL.replace("https://", "")}
          control={
            <button
              className={styles.btnGhost}
              onClick={() => void openUrl(REPO_URL).catch((e) => setStatus(`打开仓库失败: ${e}`))}
            >
              打开
            </button>
          }
        />
        <SettingRow
          label="配置文件"
          desc={config?.config_dir ?? "—"}
          control={
            <span className={styles.badge}>{readOnly ? "只读" : "可写"}</span>
          }
        />
        <SettingRow
          label="配置版本"
          desc={`schema v${config?.schema_version ?? "—"}`}
          control={
            <span className={styles.badge}>{readOnly ? "受保护" : "正常"}</span>
          }
        />
        <SettingRow
          label="桌面层偏好"
          desc={settings?.desktop_layer_enabled ? "上次退出时为启用" : "上次退出时为关闭"}
          control={<span className={styles.badge}>已持久化</span>}
        />
        {config?.reason && <p className={styles.hint}>只读原因：{config.reason}</p>}
      </Card>

      <Card title="第三方与数据来源" hint="批次 8 接入">
        <SettingRow
          label="天气数据"
          desc="Open-Meteo（CC BY 4.0，非商用免费额度）"
          control={<span className={styles.badge}>待接入</span>}
        />
        <SettingRow
          label="开源依赖"
          desc="React、Tauri、Zustand 等，许可证随安装包附随"
          control={<span className={styles.badge}>MIT / Apache-2.0</span>}
        />
      </Card>
    </>
  );

  return (
    <div className={styles.shell}>
      <aside className={styles.sidebar}>
        <div className={styles.brand}>
          <span className={styles.logo}>L</span>
          <div className={styles.brandText}>
            <strong>LuminaDesk</strong>
            <span>桌面工作台</span>
          </div>
        </div>
        <nav className={styles.nav} aria-label="设置导航">
          {NAV_ITEMS.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`${styles.navItem} ${tab === item.id ? styles.navItemActive : ""}`}
              aria-current={tab === item.id ? "page" : undefined}
              onClick={() => setTab(item.id)}
            >
              <span className={styles.navIcon}>
                <NavIcon name={item.icon} />
              </span>
              <span>{item.label}</span>
            </button>
          ))}
        </nav>
        <div className={styles.sidebarFooter}>
          <span>v{appVersion}</span>
          <span>MIT</span>
        </div>
      </aside>

      <main className={styles.main}>
        <header className={styles.topbar}>
          <div>
            <h1 className={styles.pageTitle}>{active.label}</h1>
            <p className={styles.pageDesc}>{active.desc}</p>
          </div>
          <span className={styles.statusChip} title={status}>
            {statusLine}
          </span>
        </header>

        {readOnly && (
          <div className={styles.banner} role="alert">
            <strong>配置处于只读模式</strong>
            <span>
              {config?.reason ??
                "迁移失败或配置版本高于当前应用，已禁止写回以保护数据。"}
            </span>
          </div>
        )}

        <div className={styles.content}>
          {tab === "general" && renderGeneral()}
          {tab === "appearance" && (
            <PlaceholderPage
              title="外观个性化"
              hint="批次 3 / 批次 4 接入"
              items={[
                { label: "主题模式", desc: "浅色 / 深色 / 跟随系统" },
                { label: "强调色", desc: "统一开关、焦点环与选中态" },
                { label: "图标与字体不透明度", desc: "桌面图标与文字透明度" },
                { label: "全局毛玻璃", desc: "壁纸采样、区域裁剪与画质档位" },
                { label: "全局字体与字号", desc: "字体族、图标文字大小" },
                { label: "桌面网格", desc: "图标水平/垂直间距" },
              ]}
            />
          )}
          {tab === "backup" && (
            <PlaceholderPage
              title="备份管理"
              hint="批次 4 接入"
              items={[
                { label: "自动备份", desc: "启动、退出与迁移前自动快照" },
                { label: "保留数量", desc: "自动快照保留最近 N 份" },
                { label: "手动快照", desc: "为当前桌面布局创建命名快照" },
                { label: "恢复与回滚", desc: "恢复前二次确认，失败不破坏当前配置" },
              ]}
            />
          )}
          {tab === "about" && renderAbout()}
        </div>
      </main>
    </div>
  );
}

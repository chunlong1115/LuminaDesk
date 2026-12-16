import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  autostartGet,
  autostartSet,
  configStatus,
  desktopIconsGet,
  desktopIconsSet,
  desktopMenuSet,
  displayList,
  EVENTS,
  glassRefresh,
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
  weatherGet,
  weatherRefresh,
  weatherSearchCity,
  weatherSetLocation,
  type AppSettings,
  type CityHit,
  type ConfigStatus,
  type DisplayInfo,
  type GroupEntry,
  type WeatherLocation,
  type WidgetConfig,
  type WidgetKind,
  type WidgetStyle,
} from "../../lib/ipc";
import { useSettings } from "../../stores/settings";
import { useDock } from "../../stores/dock";
import {
  TOPBAR_MODULE_LABELS,
  TOPBAR_MODULES,
  useTopbar,
} from "../../stores/topbar";
import {
  ACCENT_PRESETS,
  clampOpacity,
  fontLooksAvailable,
  type ThemeMode,
} from "../../lib/appearance";
import { hasWidgetStyle } from "../../lib/widgetStyle";
import { defaultWidgetSize } from "../../lib/widgetLayout";
import { newWidgetId, nextWidgetPos, parsePos, WIDGET_KIND_LABELS } from "./widgetPanel";
import styles from "./ControlPage.module.css";

/** 与 Rust DESKTOP_GROUP_ID 对齐：内置「桌面」组不可删除 */
const DESKTOP_GROUP_ID = "desktop";
const REPO_URL = "https://github.com/chunlong1115/LuminaDesk";

type ControlTab = "general" | "widgets" | "appearance" | "backup" | "about";

const NAV_ITEMS: { id: ControlTab; label: string; desc: string; icon: IconName }[] = [
  { id: "general", label: "通用设置", desc: "桌面层、启动与收纳", icon: "sliders" },
  { id: "widgets", label: "桌面组件", desc: "卡片外观、位置与显示", icon: "grid" },
  { id: "appearance", label: "外观个性化", desc: "主题、透明度、毛玻璃与字体", icon: "palette" },
  { id: "backup", label: "备份管理", desc: "快照、恢复与配置迁移", icon: "archive" },
  { id: "about", label: "关于", desc: "版本、许可与配置状态", icon: "info" },
];

type IconName = "sliders" | "grid" | "palette" | "archive" | "info";

const THEME_OPTIONS: { value: ThemeMode; label: string }[] = [
  { value: "light", label: "浅色" },
  { value: "dark", label: "深色" },
  { value: "system", label: "跟随系统" },
];

const GLASS_TIER_OPTIONS = [
  { value: "auto", label: "自动（推荐）" },
  { value: "high", label: "高清" },
  { value: "balanced", label: "均衡" },
  { value: "performance", label: "性能优先" },
];

const FONT_OPTIONS = [
  { value: "", label: "系统默认" },
  { value: "Microsoft YaHei UI", label: "微软雅黑" },
  { value: "Source Han Sans SC", label: "思源黑体" },
  { value: "LXGW WenKai", label: "霞鹜文楷" },
  { value: "DengXian", label: "等线" },
];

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
    case "grid":
      return (
        <svg {...common}>
          <rect x="4" y="4" width="6.5" height="6.5" rx="1.4" />
          <rect x="13.5" y="4" width="6.5" height="6.5" rx="1.4" />
          <rect x="4" y="13.5" width="6.5" height="6.5" rx="1.4" />
          <rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.4" />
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

/** 颜色行：拖动取色时只更新本地草稿，失焦/回车才落盘，避免连续写盘 */
function ColorRow({
  label,
  desc,
  value,
  fallback,
  disabled,
  onCommit,
  onReset,
}: {
  label: string;
  desc?: string;
  /** 已覆盖的颜色；undefined 表示跟随全局 */
  value?: string;
  fallback: string;
  disabled?: boolean;
  onCommit: (color: string) => void;
  onReset: () => void;
}) {
  const [draft, setDraft] = useState(value ?? fallback);
  useEffect(() => setDraft(value ?? fallback), [value, fallback]);

  const commit = () => {
    if (disabled) return;
    if (draft !== (value ?? fallback)) onCommit(draft);
  };

  return (
    <SettingRow
      label={label}
      desc={desc}
      control={
        <div className={styles.colorControl}>
          <input
            type="color"
            className={styles.colorInput}
            value={draft}
            disabled={disabled}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onKeyUp={(e) => {
              if (e.key === "Enter") commit();
            }}
            aria-label={label}
          />
          <button
            className={styles.btnGhost}
            disabled={disabled || !value}
            onClick={onReset}
          >
            跟随全局
          </button>
        </div>
      }
    />
  );
}

/** 单张卡片详情：名称、位置/尺寸、锁定、删除与单卡外观覆盖 */
function WidgetDetail({
  w,
  disabled,
  globalAccent,
  onUpsert,
  onRemove,
}: {
  w: WidgetConfig;
  disabled?: boolean;
  globalAccent: string;
  onUpsert: (config: WidgetConfig) => void;
  onRemove: (id: string) => void;
}) {
  const [name, setName] = useState(w.name ?? "");
  const [x, setX] = useState(String(w.x));
  const [y, setY] = useState(String(w.y));
  const [width, setWidth] = useState(String(w.w));
  const [height, setHeight] = useState(String(w.h));

  // 切换卡片或落盘后返回值变化时，同步本地草稿
  useEffect(() => {
    setName(w.name ?? "");
    setX(String(w.x));
    setY(String(w.y));
    setWidth(String(w.w));
    setHeight(String(w.h));
  }, [w.id, w.name, w.x, w.y, w.w, w.h]);

  const style = w.style ?? {};

  /** 写入单个外观字段；undefined 表示删除覆盖、回到跟随全局 */
  const setStyleField = <K extends keyof WidgetStyle>(
    key: K,
    value: WidgetStyle[K] | undefined,
  ) => {
    if (disabled) return;
    const next: WidgetStyle = { ...style };
    if (value === undefined) delete next[key];
    else next[key] = value as WidgetStyle[K];
    onUpsert({ ...w, style: next });
  };

  const commitName = () => {
    if (disabled) return;
    const trimmed = name.trim();
    if ((trimmed || undefined) === w.name) return;
    onUpsert({ ...w, name: trimmed || undefined });
  };

  const commitFrame = () => {
    if (disabled) return;
    const nx = parsePos(x, w.x);
    const ny = parsePos(y, w.y);
    const nw = Math.max(160, parsePos(width, w.w));
    const nh = Math.max(96, parsePos(height, w.h));
    if (nx === w.x && ny === w.y && nw === w.w && nh === w.h) return;
    onUpsert({ ...w, x: nx, y: ny, w: nw, h: nh });
  };

  return (
    <div className={styles.widgetDetail}>
      <div className={styles.widgetDetailHead}>
        <input
          className={styles.widgetName}
          placeholder={WIDGET_KIND_LABELS[w.kind]}
          value={name}
          disabled={disabled}
          onChange={(e) => setName(e.target.value)}
          onBlur={commitName}
          onKeyDown={(e) => {
            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          }}
        />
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

      {w.kind === "notes" ? (
        <p className={styles.hint}>
          便签是独立浮卡，位置与尺寸请直接在桌面拖动；外观暂跟随全局。
        </p>
      ) : (
        <>
          <div className={styles.widgetDetailGrid}>
            <label className={styles.widgetField}>
              X
              <input
                value={x}
                disabled={disabled}
                onChange={(e) => setX(e.target.value)}
                onBlur={commitFrame}
                onKeyDown={(e) => {
                  if (e.key === "Enter") commitFrame();
                }}
              />
            </label>
            <label className={styles.widgetField}>
              Y
              <input
                value={y}
                disabled={disabled}
                onChange={(e) => setY(e.target.value)}
                onBlur={commitFrame}
                onKeyDown={(e) => {
                  if (e.key === "Enter") commitFrame();
                }}
              />
            </label>
            <label className={styles.widgetField}>
              宽
              <input
                value={width}
                disabled={disabled}
                onChange={(e) => setWidth(e.target.value)}
                onBlur={commitFrame}
                onKeyDown={(e) => {
                  if (e.key === "Enter") commitFrame();
                }}
              />
            </label>
            <label className={styles.widgetField}>
              高
              <input
                value={height}
                disabled={disabled}
                onChange={(e) => setHeight(e.target.value)}
                onBlur={commitFrame}
                onKeyDown={(e) => {
                  if (e.key === "Enter") commitFrame();
                }}
              />
            </label>
          </div>

          <ColorRow
            label="强调色"
            desc="图标的强调色与悬停高亮，留空时跟随全局"
            value={style.accent_color}
            fallback={globalAccent}
            disabled={disabled}
            onCommit={(v) => setStyleField("accent_color", v)}
            onReset={() => setStyleField("accent_color", undefined)}
          />

          <ColorRow
            label="文字色"
            desc="卡片主文字颜色，留空时跟随全局"
            value={style.text_color}
            fallback="#eef2f8"
            disabled={disabled}
            onCommit={(v) => setStyleField("text_color", v)}
            onReset={() => setStyleField("text_color", undefined)}
          />

          <SettingRow
            label="字体"
            desc="仅影响该卡片，留空时跟随全局字体"
            control={
              <select
                className={styles.select}
                value={style.font_family ?? ""}
                disabled={disabled}
                onChange={(e) =>
                  setStyleField("font_family", e.target.value || undefined)
                }
              >
                <option value="">跟随全局</option>
                {FONT_OPTIONS.filter((o) => o.value).map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            }
          />

          <SettingRow
            label="材质"
            desc="玻璃跟随壁纸；纯色为稳定深色底板；无底板只保留内容"
            control={
              <select
                className={styles.select}
                value={style.material ?? ""}
                disabled={disabled}
                onChange={(e) =>
                  setStyleField(
                    "material",
                    (e.target.value || undefined) as WidgetStyle["material"],
                  )
                }
              >
                <option value="">跟随全局</option>
                <option value="glass">玻璃</option>
                <option value="solid">纯色</option>
                <option value="none">无底板</option>
              </select>
            }
          />

          <SliderRow
            label="圆角"
            desc="0-32 像素"
            value={style.radius ?? 18}
            min={0}
            max={32}
            unit="px"
            disabled={disabled}
            onCommit={(v) => setStyleField("radius", v)}
          />

          <SliderRow
            label="不透明度"
            desc="100% 为完全不透明"
            value={style.opacity ?? 100}
            min={20}
            max={100}
            unit="%"
            disabled={disabled}
            onCommit={(v) => setStyleField("opacity", v)}
          />

          <div className={styles.row}>
            <button
              className={styles.btnGhost}
              disabled={disabled || !hasWidgetStyle(style)}
              onClick={() => onUpsert({ ...w, style: {} })}
            >
              恢复跟随全局
            </button>
          </div>
        </>
      )}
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

/** 滑杆：拖动时只更新本地草稿，松手/回车/失焦才落盘，避免每格一次写盘 */
function SliderRow({
  label,
  desc,
  value,
  min,
  max,
  step = 1,
  unit,
  disabled,
  onCommit,
}: {
  label: string;
  desc?: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  disabled?: boolean;
  onCommit: (v: number) => void;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);

  const commit = () => {
    if (disabled) return;
    if (draft !== value) onCommit(draft);
  };

  return (
    <SettingRow
      label={label}
      desc={desc}
      control={
        <div className={styles.sliderWrap}>
          <input
            className={styles.slider}
            type="range"
            min={min}
            max={max}
            step={step}
            value={draft}
            disabled={disabled}
            onChange={(e) => setDraft(Number(e.target.value))}
            onPointerUp={commit}
            onKeyUp={commit}
            onBlur={commit}
            aria-label={label}
          />
          <span className={styles.sliderValue}>
            {draft}
            {unit ?? ""}
          </span>
        </div>
      }
    />
  );
}

/** 天气城市：搜索（Open-Meteo 地理编码）→ 选择 → 保存并立即刷新 */
function WeatherCityPicker({
  disabled,
  onStatus,
}: {
  disabled?: boolean;
  onStatus: (status: string) => void;
}) {
  const [current, setCurrent] = useState<WeatherLocation | null>(null);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<CityHit[]>([]);
  const [searching, setSearching] = useState(false);

  useEffect(() => {
    void weatherGet()
      .then((s) => setCurrent(s.location))
      .catch(() => {});
  }, []);

  const search = async () => {
    const q = query.trim();
    if (!q || disabled || searching) return;
    setSearching(true);
    try {
      const list = await weatherSearchCity(q);
      setHits(list);
      if (list.length === 0) onStatus("没有找到匹配的城市");
    } catch (e) {
      onStatus(`城市搜索失败: ${e}`);
    } finally {
      setSearching(false);
    }
  };

  const choose = async (hit: CityHit) => {
    if (disabled) return;
    try {
      await weatherSetLocation({
        name: hit.name,
        latitude: hit.latitude,
        longitude: hit.longitude,
        country: hit.country,
        admin1: hit.admin1,
        timezone: hit.timezone,
      });
      setCurrent({
        name: hit.name,
        latitude: hit.latitude,
        longitude: hit.longitude,
        country: hit.country,
        admin1: hit.admin1,
        timezone: hit.timezone,
      });
      setHits([]);
      setQuery("");
      const result = await weatherRefresh(true);
      onStatus(
        result.error
          ? `城市已保存，但天气获取失败: ${result.error}`
          : "天气已更新",
      );
    } catch (e) {
      onStatus(`保存城市失败: ${e}`);
    }
  };

  return (
    <>
      <SettingRow
        label="当前城市"
        desc="天气卡共用同一城市；只保存名称与经纬度，不做 IP 定位"
        control={
          <span className={styles.badge}>
            {current
              ? [current.name, current.admin1, current.country]
                  .filter(Boolean)
                  .join(" · ")
              : "未设置"}
          </span>
        }
      />
      <div className={styles.citySearch}>
        <input
          className={styles.cityInput}
          placeholder="输入城市名，如：北京 / Shanghai"
          value={query}
          disabled={disabled || searching}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void search();
          }}
        />
        <button
          className={styles.btn}
          disabled={disabled || searching || !query.trim()}
          onClick={() => void search()}
        >
          {searching ? "搜索中…" : "搜索"}
        </button>
      </div>
      {hits.length > 0 && (
        <div className={styles.cityList}>
          {hits.map((h) => (
            <button
              key={`${h.id}-${h.latitude}-${h.longitude}`}
              type="button"
              className={styles.cityItem}
              disabled={disabled}
              onClick={() => void choose(h)}
            >
              <span className={styles.cityItemName}>{h.name}</span>
              <em className={styles.cityItemMeta}>
                {[h.admin1, h.country].filter(Boolean).join(" · ") || "—"}
              </em>
            </button>
          ))}
        </div>
      )}
      <p className={styles.hint}>
        天气数据由 Open-Meteo 提供（CC BY 4.0）；请求失败时自动降级展示本地缓存并标注更新时间。
      </p>
    </>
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
  const contentRef = useRef<HTMLDivElement>(null);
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
  const [selectedWidgetId, setSelectedWidgetId] = useState<string | null>(null);
  const [groups, setGroups] = useState<GroupEntry[]>([]);
  const [takeover, setTakeover] = useState(false);
  const [displays, setDisplays] = useState<DisplayInfo[]>([]);
  const { desktopLayerEnabled, set } = useSettings();
  const dockEnabled = useDock((s) => s.enabled);
  const setDockEnabled = useDock((s) => s.setEnabled);
  const dockAutoHide = useDock((s) => s.auto_hide);
  const setDockAutoHide = useDock((s) => s.setAutoHide);
  const dockIconSize = useDock((s) => s.icon_size);
  const setDockIconSize = useDock((s) => s.setIconSize);
  const dockMagnification = useDock((s) => s.magnification);
  const setDockMagnification = useDock((s) => s.setMagnification);
  const dockFloating = useDock((s) => s.floating);
  const setDockFloating = useDock((s) => s.setFloating);
  const dockHydrated = useDock((s) => s.hydrated);

  const topbarEnabled = useTopbar((s) => s.enabled);
  const setTopbarEnabled = useTopbar((s) => s.setEnabled);
  const topbarPosition = useTopbar((s) => s.position);
  const setTopbarPosition = useTopbar((s) => s.setPosition);
  const topbarDisplayId = useTopbar((s) => s.display_id);
  const setTopbarDisplayId = useTopbar((s) => s.setDisplayId);
  const topbarHeight = useTopbar((s) => s.height);
  const setTopbarHeight = useTopbar((s) => s.setHeight);
  const topbarModules = useTopbar((s) => s.modules);
  const toggleTopbarModule = useTopbar((s) => s.toggleModule);
  const moveTopbarModule = useTopbar((s) => s.moveModule);
  const topbarAutoHide = useTopbar((s) => s.auto_hide_fullscreen);
  const setTopbarAutoHide = useTopbar((s) => s.setAutoHide);
  const topbarHydrated = useTopbar((s) => s.hydrated);

  const readOnly = config?.read_only ?? false;

  /** 字体缺失提示：仅当用户填了自定义字体且浏览器实际回退到系统栈时显示 */
  const fontMissing = useMemo(() => {
    const family = settings?.font_family ?? "";
    if (!family) return false;
    try {
      const ctx = document.createElement("canvas").getContext("2d");
      if (!ctx) return false;
      return !fontLooksAvailable(family, (cssFont) => {
        ctx.font = cssFont;
        return ctx.measureText("mmmmmmmmmmlli0O").width;
      });
    } catch {
      return false;
    }
  }, [settings?.font_family]);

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
    void displayList()
      .then((snapshot) => setDisplays(snapshot.displays))
      .catch(() => {});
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

  // 选中项跟随列表变化：删除/重载后自动落到第一张卡
  useEffect(() => {
    const first = widgets[0];
    if (!first) {
      if (selectedWidgetId !== null) setSelectedWidgetId(null);
      return;
    }
    if (!selectedWidgetId || !widgets.some((w) => w.id === selectedWidgetId)) {
      setSelectedWidgetId(first.id);
    }
  }, [widgets, selectedWidgetId]);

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
    if (addKind === "clock" && widgets.some((w) => w.kind === "clock")) {
      setStatus("时钟组件已存在，无需重复添加");
      return;
    }
    const size = defaultWidgetSize(addKind);
    const display = displays.find((d) => d.primary) ?? displays[0];
    const scale = display?.scale_factor || 1;
    const viewport = display
      ? {
          vw: Math.round(display.work_area.width / scale),
          vh: Math.round(display.work_area.height / scale),
        }
      : { vw: 1536, vh: 816 };
    const pos = nextWidgetPos(widgets, size, viewport);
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

  // 切换页签回到顶部，避免停在上一个页面滚动后的位置
  useEffect(() => {
    contentRef.current?.scrollTo({ top: 0 });
  }, [tab]);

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

  /** 外观类设置：乐观更新 + 落盘失败回滚（只读模式直接忽略） */
  const saveSetting = async (patch: Partial<AppSettings>, label: string) => {
    if (!settings || readOnly) return;
    const prev = settings;
    setSettings({ ...prev, ...patch });
    try {
      setSettings(await settingsPatch(patch));
      setStatus(`${label}已保存`);
    } catch (e) {
      setSettings(prev);
      setStatus(`${label}保存失败: ${e}`);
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
          disabled={readOnly || !dockHydrated}
        />
        <SettingRow
          label="Dock 显示模式"
          desc="桌面带：仅桌面可见；悬浮：浮于所有窗口之上"
          control={
            <div className={styles.segmented}>
              <button
                type="button"
                className={`${styles.segment} ${
                  !dockFloating ? styles.segmentActive : ""
                }`}
                disabled={readOnly || !dockHydrated}
                onClick={() => setDockFloating(false)}
              >
                桌面带
              </button>
              <button
                type="button"
                className={`${styles.segment} ${
                  dockFloating ? styles.segmentActive : ""
                }`}
                disabled={readOnly || !dockHydrated}
                onClick={() => setDockFloating(true)}
              >
                悬浮
              </button>
            </div>
          }
        />
        <Toggle
          checked={dockAutoHide}
          onChange={setDockAutoHide}
          label="Dock 自动隐藏"
          desc={
            dockFloating
              ? "悬浮模式下收起，指针移到屏幕底边热区可再次唤出"
              : "靠近屏幕底部热区时呼出"
          }
          disabled={readOnly || !dockHydrated}
        />
        <SettingRow
          label="Dock 图标尺寸"
          desc="磁吸放大与拖动排序命中会随尺寸同步"
          control={
            <div className={styles.segmented}>
              {[40, 44, 48].map((size) => (
                <button
                  key={size}
                  type="button"
                  className={`${styles.segment} ${
                    dockIconSize === size ? styles.segmentActive : ""
                  }`}
                  disabled={readOnly || !dockHydrated}
                  onClick={() => setDockIconSize(size)}
                >
                  {size}
                </button>
              ))}
            </div>
          }
        />
        <Toggle
          checked={dockMagnification}
          onChange={setDockMagnification}
          label="Dock 悬停放大"
          desc="关闭后图标不再磁吸放大，拖动排序仍可用"
          disabled={readOnly || !dockHydrated}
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

      <Card title="顶部信息条" hint="自建栏，不移动系统任务栏">
        <Toggle
          checked={topbarEnabled}
          onChange={setTopbarEnabled}
          label="启用顶部信息条"
          desc="置顶显示时钟、媒体与系统状态；默认关闭"
          disabled={readOnly || !topbarHydrated}
        />
        <SettingRow
          label="位置"
          desc="贴显示器工作区的顶部或底部"
          control={
            <div className={styles.segmented}>
              <button
                type="button"
                className={`${styles.segment} ${
                  topbarPosition === "top" ? styles.segmentActive : ""
                }`}
                disabled={readOnly || !topbarHydrated}
                onClick={() => setTopbarPosition("top")}
              >
                顶部
              </button>
              <button
                type="button"
                className={`${styles.segment} ${
                  topbarPosition === "bottom" ? styles.segmentActive : ""
                }`}
                disabled={readOnly || !topbarHydrated}
                onClick={() => setTopbarPosition("bottom")}
              >
                底部
              </button>
            </div>
          }
        />
        <SettingRow
          label="显示器"
          desc="多屏时选择信息条所在屏幕"
          control={
            <select
              className={styles.select}
              value={topbarDisplayId}
              disabled={readOnly || !topbarHydrated}
              onChange={(e) => setTopbarDisplayId(e.target.value)}
              aria-label="顶部信息条显示器"
            >
              <option value="primary">主显示器</option>
              {displays.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                  {d.primary ? "（主）" : ""}
                </option>
              ))}
            </select>
          }
        />
        <SliderRow
          label="信息条高度"
          desc="逻辑像素，28–72；过高会遮挡桌面内容"
          value={topbarHeight}
          min={28}
          max={72}
          unit="px"
          disabled={readOnly || !topbarHydrated}
          onCommit={setTopbarHeight}
        />
        <SettingRow
          label="模块与顺序"
          desc="勾选启用；箭头调整显示顺序"
          control={
            <div className={styles.moduleList}>
              {TOPBAR_MODULES.map((m) => {
                const on = topbarModules.includes(m);
                const at = topbarModules.indexOf(m);
                return (
                  <div key={m} className={styles.moduleRow}>
                    <label className={styles.moduleName}>
                      <input
                        type="checkbox"
                        checked={on}
                        disabled={readOnly || !topbarHydrated}
                        onChange={(e) => toggleTopbarModule(m, e.target.checked)}
                      />
                      {TOPBAR_MODULE_LABELS[m]}
                    </label>
                    {on && (
                      <div className={styles.moduleOrder}>
                        <button
                          type="button"
                          className={styles.miniBtn}
                          disabled={readOnly || !topbarHydrated || at <= 0}
                          onClick={() => moveTopbarModule(m, -1)}
                          aria-label={`${TOPBAR_MODULE_LABELS[m]}上移`}
                        >
                          ↑
                        </button>
                        <button
                          type="button"
                          className={styles.miniBtn}
                          disabled={
                            readOnly ||
                            !topbarHydrated ||
                            at < 0 ||
                            at >= topbarModules.length - 1
                          }
                          onClick={() => moveTopbarModule(m, 1)}
                          aria-label={`${TOPBAR_MODULE_LABELS[m]}下移`}
                        >
                          ↓
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          }
        />
        <Toggle
          checked={topbarAutoHide}
          onChange={setTopbarAutoHide}
          label="全屏时自动隐藏"
          desc="检测到全屏应用前台时收起，退出全屏后恢复"
          disabled={readOnly || !topbarHydrated}
        />
      </Card>

      <Card title="桌面组件" hint={`${widgets.length} 个`}>
        <p className={styles.hint}>
          卡片外观、位置、锁定与删除已集中到「桌面组件」页；桌面空白处右键 →
          「新建小组件」可直接在指针位置创建。
        </p>
        <div className={styles.row}>
          <button className={styles.btn} onClick={() => setTab("widgets")}>
            管理桌面组件
          </button>
        </div>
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

  const renderWidgets = () => {
    const selected = widgets.find((w) => w.id === selectedWidgetId) ?? widgets[0];
    const globalAccent = settings?.accent_color ?? "#4cc2ff";
    return (
      <>
        <Card title="添加组件" hint="也可在桌面空白处右键新建">
          <div className={styles.widgetAddRow}>
            <select
              value={addKind}
              disabled={readOnly}
              onChange={(e) => setAddKind(e.target.value as WidgetKind)}
            >
              {(Object.entries(WIDGET_KIND_LABELS) as [WidgetKind, string][]).map(
                ([k, label]) => {
                  const clockExists = k === "clock" && widgets.some((w) => w.kind === "clock");
                  return (
                    <option key={k} value={k} disabled={clockExists}>
                      {clockExists ? `${label}（已存在）` : label}
                    </option>
                  );
                },
              )}
            </select>
            <button
              className={styles.btn}
              disabled={readOnly || (addKind === "clock" && widgets.some((w) => w.kind === "clock"))}
              onClick={() => void addWidget()}
            >
              添加
            </button>
          </div>
          <p className={styles.hint}>
            新建后会出现在桌面右上角附近，可直接拖动调整位置与大小。
          </p>
        </Card>

        <Card title="天气城市" hint="Open-Meteo · CC BY 4.0">
          <WeatherCityPicker disabled={readOnly} onStatus={setStatus} />
        </Card>

        <div className={styles.widgetManager}>
          <Card title="卡片列表" hint={`${widgets.length} 个`}>
            {widgets.length === 0 ? (
              <p className={styles.hint}>还没有组件，先在上方添加一张。</p>
            ) : (
              <div className={styles.widgetPickList}>
                {widgets.map((w) => (
                  <button
                    key={w.id}
                    type="button"
                    className={`${styles.widgetPick} ${
                      selected?.id === w.id ? styles.widgetPickActive : ""
                    }`}
                    onClick={() => setSelectedWidgetId(w.id)}
                  >
                    <span>{w.name?.trim() || WIDGET_KIND_LABELS[w.kind]}</span>
                    <em>
                      {WIDGET_KIND_LABELS[w.kind]}
                      {w.locked ? " · 已锁定" : ""}
                    </em>
                  </button>
                ))}
              </div>
            )}
          </Card>

          <Card
            title="卡片设置"
            hint={selected ? WIDGET_KIND_LABELS[selected.kind] : "未选择"}
          >
            {selected ? (
              <WidgetDetail
                key={selected.id}
                w={selected}
                disabled={readOnly}
                globalAccent={globalAccent}
                onUpsert={(c) => void upsertWidget(c)}
                onRemove={(id) => void removeWidget(id)}
              />
            ) : (
              <p className={styles.hint}>从左侧选择一张卡片进行设置。</p>
            )}
          </Card>
        </div>
      </>
    );
  };

  const renderAppearance = () => {
    if (!settings) {
      return <p className={styles.pageNote}>正在读取外观设置…</p>;
    }
    const s = settings;
    const themeMode: ThemeMode =
      s.theme_mode === "light" || s.theme_mode === "system" ? s.theme_mode : "dark";
    const accent = s.accent_color.toLowerCase();

    return (
      <>
        <Card title="主题" hint="保存后立即生效">
          <SettingRow
            label="主题模式"
            desc="跟随系统时，Windows 主题变化会即时同步"
            control={
              <div className={styles.segmented} role="group" aria-label="主题模式">
                {THEME_OPTIONS.map((o) => (
                  <button
                    key={o.value}
                    type="button"
                    className={`${styles.segment} ${
                      themeMode === o.value ? styles.segmentActive : ""
                    }`}
                    aria-pressed={themeMode === o.value}
                    disabled={readOnly}
                    onClick={() => void saveSetting({ theme_mode: o.value }, "主题模式")}
                  >
                    {o.label}
                  </button>
                ))}
              </div>
            }
          />
          <SettingRow
            label="主题色"
            desc="开关、焦点环、桌面选中态与拖拽提示共用"
            control={
              <div className={styles.swatches}>
                {ACCENT_PRESETS.map((p) => (
                  <button
                    key={p.value}
                    type="button"
                    className={`${styles.swatch} ${
                      accent === p.value ? styles.swatchActive : ""
                    }`}
                    style={{ background: p.value }}
                    title={p.name}
                    aria-label={p.name}
                    aria-pressed={accent === p.value}
                    disabled={readOnly}
                    onClick={() =>
                      void saveSetting({ accent_color: p.value }, "强调色")
                    }
                  />
                ))}
                <input
                  className={styles.colorInput}
                  type="color"
                  value={/^#[0-9a-f]{6}$/i.test(s.accent_color) ? s.accent_color : "#4cc2ff"}
                  disabled={readOnly}
                  aria-label="自定义强调色"
                  onChange={(e) =>
                    void saveSetting({ accent_color: e.target.value }, "强调色")
                  }
                />
              </div>
            }
          />
          <SettingRow
            label="图标背景"
            desc="桌面图标被选中时的背景明暗"
            control={
              <div className={styles.segmented} role="group" aria-label="图标背景">
                {[
                  { value: "dark", label: "深色" },
                  { value: "light", label: "浅色" },
                ].map((o) => (
                  <button
                    key={o.value}
                    type="button"
                    className={`${styles.segment} ${
                      s.selected_icon_background === o.value ? styles.segmentActive : ""
                    }`}
                    aria-pressed={s.selected_icon_background === o.value}
                    disabled={readOnly}
                    onClick={() =>
                      void saveSetting({ selected_icon_background: o.value }, "选中图标底色")
                    }
                  >
                    {o.label}
                  </button>
                ))}
              </div>
            }
          />
        </Card>

        <Card title="桌面图标" hint="不透明度、文字与发光">
          <SliderRow
            label="全局图标透明度"
            desc="桌面自由图标与收纳箱内图标"
            value={Math.round(clampOpacity(s.icon_opacity) * 100)}
            min={0}
            max={100}
            unit="%"
            disabled={readOnly}
            onCommit={(v) => void saveSetting({ icon_opacity: v / 100 }, "图标不透明度")}
          />
          <SliderRow
            label="文字不透明度"
            desc="图标名称的透明度"
            value={Math.round(clampOpacity(s.label_opacity) * 100)}
            min={0}
            max={100}
            unit="%"
            disabled={readOnly}
            onCommit={(v) => void saveSetting({ label_opacity: v / 100 }, "文字不透明度")}
          />
          <SliderRow
            label="全局字体大小"
            desc="图标名称字号（10–32 px）"
            value={s.font_size}
            min={10}
            max={32}
            unit="px"
            disabled={readOnly}
            onCommit={(v) => void saveSetting({ font_size: v }, "文字字号")}
          />
          <Toggle
            checked={s.icon_glow}
            onChange={(v) => void saveSetting({ icon_glow: v }, "图标发光")}
            label="图标发光"
            desc="用强调色给图标加一层柔和外发光"
            disabled={readOnly}
          />
          <Toggle
            checked={s.hide_extension}
            onChange={(v) => void saveSetting({ hide_extension: v }, "隐藏扩展名")}
            label="隐藏文件扩展名"
            desc="快捷方式始终隐藏 .lnk / .url；开启后普通文件也隐藏扩展名"
            disabled={readOnly}
          />
        </Card>

        <Card title="字体与网格" hint="桌面排版">
          <SettingRow
            label="全局字体"
            desc={
              fontMissing
                ? `未检测到「${s.font_family}」，已回退系统字体`
                : "应用于桌面图标、收纳箱与控制台"
            }
            control={
              <select
                className={styles.select}
                value={s.font_family}
                disabled={readOnly}
                onChange={(e) =>
                  void saveSetting({ font_family: e.target.value }, "全局字体")
                }
              >
                {(FONT_OPTIONS.some((o) => o.value === s.font_family)
                  ? FONT_OPTIONS
                  : [{ value: s.font_family, label: `自定义：${s.font_family}` }, ...FONT_OPTIONS]
                ).map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            }
          />
          <SliderRow
            label="网格宽度"
            desc="桌面自由网格单元格宽度（40–160 px）"
            value={s.grid_width}
            min={40}
            max={160}
            unit="px"
            disabled={readOnly}
            onCommit={(v) => void saveSetting({ grid_width: v }, "网格宽度")}
          />
          <SliderRow
            label="网格高度"
            desc="调小时会自动保证图标与文字不重叠"
            value={s.grid_height}
            min={40}
            max={160}
            unit="px"
            disabled={readOnly}
            onCommit={(v) => void saveSetting({ grid_height: v }, "网格高度")}
          />
          <p className={styles.hint}>
            网格偏小或字号偏大时，实际单元格会自动放大到不重叠的下限；收纳箱内的图标网格同步缩放。
          </p>
        </Card>

        <Card title="毛玻璃" hint="默认关闭，可随时回退">
          <Toggle
            checked={s.glass_enabled}
            onChange={(v) => void saveSetting({ glass_enabled: v }, "毛玻璃")}
            label="全局毛玻璃"
            desc="共享壁纸纹理 + GPU 模糊；关闭后保持纯色面板"
            disabled={readOnly}
          />
          <SettingRow
            label="画质档位"
            desc={
              s.glass_enabled
                ? "自动档会按面板与屏幕选择模糊半径"
                : "先启用毛玻璃，再选择档位"
            }
            control={
              <select
                className={styles.select}
                value={s.glass_tier}
                disabled={readOnly || !s.glass_enabled}
                onChange={(e) =>
                  void saveSetting({ glass_tier: e.target.value }, "画质档位")
                }
              >
                {GLASS_TIER_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            }
          />
          <Toggle
            checked={s.selected_glass}
            onChange={(v) => void saveSetting({ selected_glass: v }, "选中玻璃背景")}
            label="选中图标使用玻璃背景"
            desc="在选中底色上叠加半透明玻璃质感"
            disabled={readOnly}
          />
          <div className={styles.row}>
            <button
              className={styles.btnGhost}
              disabled={readOnly || !s.glass_enabled}
              onClick={() =>
                void glassRefresh()
                  .then(() => setStatus("壁纸纹理已重新采样"))
                  .catch((e) => setStatus(`重新采样失败: ${e}`))
              }
            >
              重新采样壁纸
            </button>
          </div>
          <p className={styles.hint}>
            壁纸变化会自动刷新纹理；采样失败或拖动中自动降级为半透明纯色，不会出现黑块。
          </p>
        </Card>
      </>
    );
  };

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

      <Card title="第三方与数据来源" hint="许可证与署名">
        <SettingRow
          label="天气数据"
          desc="Open-Meteo（CC BY 4.0，免密钥、非商用免费额度）；wttr.in 作为备用源"
          control={
            <button
              className={styles.btnGhost}
              onClick={() =>
                void openUrl("https://open-meteo.com/").catch((e) =>
                  setStatus(`打开署名页失败: ${e}`),
                )
              }
            >
              署名
            </button>
          }
        />
        <SettingRow
          label="开源依赖"
          desc="React、Tauri、Zustand 等，许可证随安装包附随"
          control={<span className={styles.badge}>MIT / Apache-2.0</span>}
        />
      </Card>

      <Card title="隐私与本地数据" hint="全部在本机处理">
        <SettingRow
          label="音频频谱"
          desc="仅读取系统混音输出的频段能量用于绘制柱状图；不录音、不上传、不落盘"
          control={<span className={styles.badge}>本机</span>}
        />
        <SettingRow
          label="组件与设置"
          desc={`所有配置仅保存在 ${config?.config_dir ?? "本地配置目录"}，不上传`}
          control={<span className={styles.badge}>本机存储</span>}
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

        <div className={styles.content} ref={contentRef}>
          {tab === "general" && renderGeneral()}
          {tab === "widgets" && renderWidgets()}
          {tab === "appearance" && renderAppearance()}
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

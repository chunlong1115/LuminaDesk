import { useCallback, useEffect, useState } from "react";
import {
  autostartGet,
  autostartSet,
  desktopIconsGet,
  desktopIconsSet,
  desktopMenuGet,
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
  quickHideGet,
  quickHideSet,
  widgetsList,
  widgetsRemove,
  widgetsUpsert,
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

/** 组件行：类型 + X/Y 调位（失焦/回车提交，非法输入回退原值）+ 删除 */
function WidgetRow({
  w,
  onUpsert,
  onRemove,
}: {
  w: WidgetConfig;
  onUpsert: (config: WidgetConfig) => void;
  onRemove: (id: string) => void;
}) {
  const [x, setX] = useState(String(w.x));
  const [y, setY] = useState(String(w.y));
  const [name, setName] = useState(w.name ?? "");

  const commitPos = (nx: string, ny: string) => {
    const px = parsePos(nx, w.x);
    const py = parsePos(ny, w.y);
    if (px === w.x && py === w.y) return;
    onUpsert({ ...w, x: px, y: py });
  };

  const commitName = (v: string) => {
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
          onChange={(e) => setY(e.target.value)}
          onBlur={() => commitPos(x, y)}
          onKeyDown={(e) => {
            if (e.key === "Enter") commitPos(x, y);
          }}
        />
      </label>
      <button className={styles.widgetRemove} onClick={() => onUpsert({ ...w, locked: !w.locked })}>
        {w.locked ? "解锁" : "锁定"}
      </button>
      <button className={styles.widgetRemove} onClick={() => onRemove(w.id)}>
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
}: {
  g: GroupEntry;
  onSave: (group: GroupEntry) => void;
  onRemove: (id: string) => void;
}) {
  const [name, setName] = useState(g.name);

  useEffect(() => setName(g.name), [g.name]);

  const commit = () => {
    const v = name.trim();
    if (v && v !== g.name) onSave({ ...g, name: v });
    else setName(g.name);
  };

  return (
    <div className={styles.groupRow}>
      <input
        className={styles.groupName}
        value={name}
        onChange={(e) => setName(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
        }}
      />
      <button className={styles.widgetRemove} onClick={() => onSave({ ...g, locked: !g.locked })}>
        {g.locked ? "解锁" : "锁定"}
      </button>
      {g.id === DESKTOP_GROUP_ID ? (
        <span className={styles.groupDefault}>默认</span>
      ) : (
        <button className={styles.widgetRemove} onClick={() => onRemove(g.id)}>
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
}: {
  checked: boolean;
  onChange: (on: boolean) => void;
  label: string;
  desc?: string;
}) {
  return (
    <label className={styles.toggle}>
      <input
        className={styles.toggleInput}
        type="checkbox"
        checked={checked}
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

/** 主控制窗口（设置、容器/组件管理、文件整理；关闭即销毁） */
export function ControlPage() {
  const [status, setStatus] = useState("检测中…");
  const [busy, setBusy] = useState(false);
  const [desktopMenuEnabled, setDesktopMenuEnabled] = useState(false);
  const [quickHideEnabled, setQuickHideEnabled] = useState(false);
  const [autoStart, setAutoStart] = useState(false);
  const [widgets, setWidgets] = useState<WidgetConfig[]>([]);
  const [addKind, setAddKind] = useState<WidgetKind>("clock");
  const [groups, setGroups] = useState<GroupEntry[]>([]);
  const [takeover, setTakeover] = useState(false);
  const { desktopLayerEnabled, containerOpacity, set } = useSettings();
  const dockEnabled = useDock((s) => s.enabled);
  const setDockEnabled = useDock((s) => s.setEnabled);
  const dockAutoHide = useDock((s) => s.autoHide);
  const setDockAutoHide = useDock((s) => s.setAutoHide);

  useEffect(() => {
    void desktopMenuGet().then(setDesktopMenuEnabled).catch(() => {});
    void quickHideGet().then(setQuickHideEnabled).catch(() => {});
    void widgetsList().then(setWidgets).catch(() => {});
    void autostartGet().then(setAutoStart).catch(() => {});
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
      setDesktopMenuEnabled(await desktopMenuSet(enabled));
    } catch (e) {
      setStatus(`桌面右键设置失败: ${e}`);
    }
  };

  const toggleQuickHide = async (enabled: boolean) => {
    try {
      setQuickHideEnabled(await quickHideSet(enabled));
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
    } catch (e) {
      setStatus(String(e));
    } finally {
      setBusy(false);
    }
  };

  const statusLine = (status.split("\n")[0] ?? "").slice(0, 60);

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <div className={styles.brand}>
          <span className={styles.logo}>L</span>
          <div>
            <strong>LuminaDesk</strong>
            <span className={styles.subtitle}>桌面工作台 · 控制台</span>
          </div>
        </div>
        <span className={styles.statusChip} title={status}>
          {statusLine}
        </span>
      </header>
      <main className={styles.grid}>
      <section className={`${styles.card} ${styles.span2}`}>
        <div className={styles.cardHead}>
          <h2>桌面层</h2>
          <span className={styles.cardHint}>WorkerW 壁纸层</span>
        </div>
        <div className={styles.row}>
          <button
            className={styles.btnPrimary}
            disabled={busy}
            onClick={() => void toggleLayer(true)}
          >
            挂载
          </button>
          <button className={styles.btn} disabled={busy} onClick={() => void toggleLayer(false)}>
            卸载
          </button>
          <button className={styles.btnGhost} disabled={busy} onClick={() => void refresh()}>
            刷新状态
          </button>
          <Toggle
            checked={desktopLayerEnabled}
            onChange={(v) => void toggleLayer(v)}
            label="启用桌面层"
          />
        </div>
        <pre className={styles.status}>{status}</pre>
      </section>
      <section className={styles.card}>
        <div className={styles.cardHead}>
          <h2>外观与启动</h2>
        </div>
        <Toggle
          checked={dockEnabled}
          onChange={setDockEnabled}
          label="玻璃 Dock 栏"
          desc="屏幕底部吸附放大，支持自动隐藏"
        />
        <Toggle
          checked={dockAutoHide}
          onChange={setDockAutoHide}
          label="Dock 自动隐藏"
          desc="靠近屏幕底部热区时呼出"
        />
        <label className={styles.slider}>
          容器不透明度 {Math.round(containerOpacity * 100)}%
          <input
            type="range"
            min={30}
            max={100}
            value={Math.round(containerOpacity * 100)}
            onChange={(e) => set({ containerOpacity: Number(e.target.value) / 100 })}
          />
        </label>
        <Toggle
          checked={autoStart}
          onChange={(v) => void toggleAutoStart(v)}
          label="登录 Windows 时自动启动"
          desc="写入当前用户启动项，无需管理员权限"
        />
      </section>
      <section className={styles.card}>
        <div className={styles.cardHead}>
          <h2>小组件</h2>
          <span className={styles.cardHint}>{widgets.length} 个</span>
        </div>
        <div className={styles.widgetAddRow}>
          <select
            value={addKind}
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
          <button onClick={() => void addWidget()}>添加</button>
        </div>
        <div className={styles.widgetList}>
          {widgets.map((w) => (
            <WidgetRow
              key={w.id}
              w={w}
              onUpsert={(c) => void upsertWidget(c)}
              onRemove={(id) => void removeWidget(id)}
            />
          ))}
        </div>
        <p className={styles.hint}>桌面空白处右键 →「新建小组件」，可直接在指针位置创建。</p>
      </section>
      <section className={`${styles.card} ${styles.span2}`}>
        <div className={styles.cardHead}>
          <h2>桌面图标收纳</h2>
          <span className={styles.cardHint}>{groups.length} 个收纳箱</span>
        </div>
        <Toggle
          checked={takeover}
          onChange={(v) => void toggleTakeover(v)}
          label="接管桌面图标"
          desc="隐藏系统图标，全部由「桌面」盒子展示；退出程序时自动恢复"
        />
        <p className={styles.hint}>
          把桌面图标拖进箱子即收起，拖出箱子或右键「移出分组」即放回桌面；
          拖标题栏移动、拖右下角缩放、<b>双击标题栏卷起/展开</b>、双击图标打开。
          桌面空白处右键还提供「按类型整理」，一键把图片/文档/压缩包等收进同名收纳箱。
        </p>
        <div className={styles.row}>
          <button className={styles.btn} onClick={() => void addGroup()}>
            新建收纳箱
          </button>
        </div>
        <div className={styles.groupList}>
          {groups.map((g) => (
            <GroupRow
              key={g.id}
              g={g}
              onSave={(x) => void saveGroup(x)}
              onRemove={(id) => void removeGroup(id)}
            />
          ))}
        </div>
      </section>
      <section className={styles.card}>
        <div className={styles.cardHead}>
          <h2>实验功能</h2>
        </div>
        <Toggle
          checked={desktopMenuEnabled}
          onChange={(v) => void toggleDesktopMenu(v)}
          label="桌面右键替换"
          desc="拦截桌面右键，显示 LuminaDesk 菜单（含新建小组件）"
        />
        <Toggle
          checked={quickHideEnabled}
          onChange={(v) => void toggleQuickHide(v)}
          label="双击桌面空白处隐藏内容"
          desc="再次双击恢复；未开启时也可点击屏幕顶部「恢复」按钮"
        />
        <p className={styles.hint}>
          忘记恢复方式时，可用托盘菜单「隐藏 / 显示桌面内容」兜底。
        </p>
      </section>
      </main>
    </div>
  );
}

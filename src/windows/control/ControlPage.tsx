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

  const commit = (nx: string, ny: string) => {
    const px = parsePos(nx, w.x);
    const py = parsePos(ny, w.y);
    if (px === w.x && py === w.y) return;
    onUpsert({ ...w, x: px, y: py });
  };

  return (
    <div className={styles.widgetRow}>
      <span className={styles.widgetKind}>{WIDGET_KIND_LABELS[w.kind]}</span>
      <label className={styles.widgetField}>
        X
        <input
          value={x}
          onChange={(e) => setX(e.target.value)}
          onBlur={() => commit(x, y)}
          onKeyDown={(e) => {
            if (e.key === "Enter") commit(x, y);
          }}
        />
      </label>
      <label className={styles.widgetField}>
        Y
        <input
          value={y}
          onChange={(e) => setY(e.target.value)}
          onBlur={() => commit(x, y)}
          onKeyDown={(e) => {
            if (e.key === "Enter") commit(x, y);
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

/** 主控制窗口（设置、容器/组件管理、文件整理；关闭即销毁） */
export function ControlPage() {
  const [status, setStatus] = useState("检测中…");
  const [busy, setBusy] = useState(false);
  const [desktopMenuEnabled, setDesktopMenuEnabled] = useState(false);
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

  return (
    <div className={styles.page}>
      <h1>LuminaDesk</h1>
      <section className={styles.card}>
        <h2>桌面层</h2>
        <div className={styles.row}>
          <button disabled={busy} onClick={() => void toggleLayer(true)}>
            挂载
          </button>
          <button disabled={busy} onClick={() => void toggleLayer(false)}>
            卸载
          </button>
          <button disabled={busy} onClick={() => void refresh()}>
            刷新状态
          </button>
          <label className={styles.check}>
            <input
              type="checkbox"
              checked={desktopLayerEnabled}
              onChange={(e) => void toggleLayer(e.target.checked)}
            />
            启用桌面层
          </label>
        </div>
        <pre className={styles.status}>{status}</pre>
      </section>
      <section className={styles.card}>
        <h2>外观</h2>
        <label className={styles.check}>
          <input
            type="checkbox"
            checked={dockEnabled}
            onChange={(e) => setDockEnabled(e.target.checked)}
          />
          显示底部玻璃 Dock 栏
        </label>
        <label className={styles.check}>
          <input
            type="checkbox"
            checked={dockAutoHide}
            onChange={(e) => setDockAutoHide(e.target.checked)}
          />
          Dock 自动隐藏（靠近屏幕底部呼出）
        </label>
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
        <label className={styles.check}>
          <input
            type="checkbox"
            checked={autoStart}
            onChange={(e) => void toggleAutoStart(e.target.checked)}
          />
          登录 Windows 时自动启动
        </label>
      </section>
      <section className={styles.card}>
        <h2>组件管理</h2>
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
          <button onClick={() => void addWidget()}>添加组件</button>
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
      </section>
      <section className={styles.card}>
        <h2>桌面图标收纳</h2>
        <label className={styles.check}>
          <input
            type="checkbox"
            checked={takeover}
            onChange={(e) => void toggleTakeover(e.target.checked)}
          />
          接管桌面图标（隐藏系统图标，退出程序时自动恢复）
        </label>
        <p className={styles.hint}>
          箱子会直接显示在桌面：把桌面图标拖进箱子即收起（桌面网格不再显示），
          拖出箱子或右键「移出分组」即放回桌面；拖标题栏移动、拖右下角缩放、双击图标打开。
          开启接管后桌面图标全部由「桌面」盒子展示。
        </p>
        <div className={styles.row}>
          <button onClick={() => void addGroup()}>新建收纳箱</button>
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
        <h2>实验功能</h2>
        <label className={styles.check}>
          <input
            type="checkbox"
            checked={desktopMenuEnabled}
            onChange={(e) => void toggleDesktopMenu(e.target.checked)}
          />
          桌面右键替换（拦截桌面右键显示 LuminaDesk 菜单，替代系统默认菜单）
        </label>
      </section>
    </div>
  );
}

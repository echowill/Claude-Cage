import { isMac } from "./platform.mjs";
import { resolveWorkbenchShortcut } from "./workbench-shortcuts.mjs";
import {
  DEFAULT_SIDEBAR_WIDTH,
  MIN_SIDEBAR_WIDTH,
  SIDEBAR_WIDTH_STEP,
  clampSidebarWidth,
  maxSidebarWidth,
  nextSidebarWidth,
} from "./sidebar-width.mjs";
import logo from "./logo.png";
import React, { useEffect, useRef, useState } from "react";
import {
  Clock3,
  Globe2,
  LoaderCircle,
  MapPin,
  MoreHorizontal,
  Power,
  RefreshCw,
  Shield,
} from "lucide-react";
import { api, normalizeURL, native, nativeAvailable } from "./api";
import { clientKeyboard, clientStorageKey, getClientContext, isRemoteClient, runtimeURL, runtimeSocketURL } from "./client-context.mjs";
import { shareClipboard } from "./shared-clipboard.mjs";
import { RemoteView, Modal } from "./views";
import { usePasswordVault } from "./password-vault";
import { SettingsPanel } from "./settings";
import { SetupProgress } from "./setup-progress";
import { GuestSystemPicker, validGuestChoice } from "./guest-system-picker";
import { AppearanceProvider } from "./appearance";
import { EnvironmentShield } from "./environment-shield";
import { WorkspaceSidebar } from "./workspace-sidebar";
import { InitializationGate } from "./initialization";
import { workbenchAudioEnabled } from "./account-desktop-state.mjs";
import { AccountProvider, AccountGate, useAccount } from "./account";
import { BrowserHeader, BrowserTabRail, ExpandSidebar, ExpandPane } from "./pane-headers";
import { useDownloadNotifications } from "./browser-downloads";
import { BrowserUploads } from "./browser-uploads";
import { BrowserSettingsPage } from "./browser-settings";
import { AudioControls, MicrophoneIndicator, useAudioInput, useAudioOutput } from "./audio";
import { EnvironmentClock } from "./environment-clock";
import {
  readLocal,
  orderedTabs,
  focusTab,
  splitTab,
  tabName,
  sameState,
  mergeTabs,
  mergeBrowserTabs,
  shouldShowBrowserError,
} from "./workspace-state.mjs";
import { SafetyPanel } from "./safety";
import { SafetyChecklistContext, SafetyMessage } from "./safety-message";
import { networkState, isGuestLocalURL } from "./safety-state.mjs";
import { needsProxySetup } from "./onboarding-state.mjs";
import { NetworkLatency } from "./network-latency";
import { NetworkSpeed } from "./network-speed";
import { useWindowVisibility } from "./window-visibility";
import { AppUpdateButton, AppUpdateDialog, useAppUpdates } from "./app-updates";
import "./appearance.css";
import { stopAndExit } from "./quit";
import { useTranslation } from "./interface-language.mjs";
import { localizeBackendMessage } from "./backend-message.mjs";

function App() {
  const tr = useTranslation();
  const { account } = useAccount();
  const [, refreshClientPreferences] = useState(0);
  useEffect(() => {
    const refresh = () => refreshClientPreferences((value) => value + 1);
    window.addEventListener("cage-client-preferences", refresh);
    return () => window.removeEventListener("cage-client-preferences", refresh);
  }, []);
  useEffect(() => {
    const timers = new WeakMap();
    const onScroll = (event) => {
      const target = event.target === document ? document.documentElement : event.target;
      if (!(target instanceof Element)) return;
      target.dataset.scrolling = "true";
      const prev = timers.get(target);
      if (prev) clearTimeout(prev);
      timers.set(target, setTimeout(() => {
        delete target.dataset.scrolling;
        timers.delete(target);
      }, 800));
    };
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => document.removeEventListener("scroll", onScroll, { capture: true });
  }, []);

  const appUpdates = useAppUpdates();
  const windowVisible = useWindowVisibility();
  const windowVisibleRef = useRef(windowVisible);
  windowVisibleRef.current = windowVisible;

  const [serverStatus, setStatus] = useState(null),
    [settings, setSettings] = useState(null),
    [proxy, setProxy] = useState(null),
    [tabs, setTabs] = useState([]),
    [layout, setLayout] = useState(() => ({ active: localStorage.getItem(clientStorageKey("cage-active")) || "" })),
    [browser, setBrowser] = useState({ tabs: [] }),
    [browserSettingsRevision, setBrowserSettingsRevision] = useState(0),
    [settingsOpen, setSettingsOpen] = useState(false),
    [guestSystem, setGuestSystem] = useState(undefined),
    [startRequest, setStartRequest] = useState(null),
    [settingsSection, setSettingsSection] = useState("keyboard"),
    [home, setHome] = useState(true),
    [sidebarCollapsed, setSidebarCollapsed] = useState(
      readLocal(clientStorageKey("cage-sidebar-collapsed"), false),
    ),
    [sidebarWidth, setSidebarWidth] = useState(() =>
      clampSidebarWidth(
        readLocal(clientStorageKey("cage-sidebar-width"), DEFAULT_SIDEBAR_WIDTH),
        0,
      ),
    ),
    [sidebarResizing, setSidebarResizing] = useState(false),
    sidebarDrag = useRef(null),
    [browserTabLayout, setBrowserTabLayout] = useState(
      readLocal(clientStorageKey("cage-browser-tab-layout"), "horizontal"),
    ),
    [savedTabs, setSavedTabs] = useState(readLocal(clientStorageKey("cage-tab-layout"), {})),
    [privateTabMetadata, setPrivateTabMetadata] = useState({}),
    [rename, setRename] = useState(null),
    [toast, setToast] = useState(""),
    [toastTone, setToastTone] = useState(""),
    [fatal, setFatal] = useState(""),
    [connectionError, setConnectionError] = useState(""),
    [browserError, setBrowserError] = useState(""),
    [dialog, setDialog] = useState(null),
    [transfer, setTransfer] = useState(null),
    [details, setDetails] = useState(false),
    [safetyOpen, setSafetyOpen] = useState(false),
    [quitting, setQuitting] = useState(null);

  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth);
  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const shownSidebarWidth = clampSidebarWidth(sidebarWidth, viewportWidth);

  const clientStatus = serverStatus && { ...serverStatus, keyboard: clientKeyboard(serverStatus.keyboard) };
  const status = clientStatus && startRequest
    ? { ...clientStatus, job: { running: true, kind: "start", message: "正在启动 Cage 环境…" } }
    : clientStatus;
  const { active } = layout;
  const setActive = (id) => setLayout((previous) => focusTab(previous, id));

  const workspaceBox = useRef(null);
  const [dropTarget, setDropTarget] = useState(null);
  const remote = useRef(),
    activeRef = useRef(active),
    lastBrowserTab = useRef(""),
    readyRef = useRef(false),
    browserIds = useRef(new Set()),
    initialized = useRef(false),
    browserStreamReady = useRef(false),
    browserSnapshot = useRef({ tabs: [] }),
    refreshStatus = useRef(null),
    launchAcknowledged = useRef(false),
    lastJob = useRef(""),
    quitAfterStop = useRef(null),
    userReturnedHome = useRef(false);

  activeRef.current = active;
  readyRef.current = Boolean(status?.ready);
  const storageRecovery = status?.storage_recovery?.required;
  const current = tabs.find((t) => t.id === active);
  const busy = Boolean(status?.job?.running);
  const showHome = storageRecovery || home || !status?.vm_running || !current;
  const setupProgress = status?.job?.setup_progress && (busy || status.job.error);

  useEffect(() => {
    if (storageRecovery) {
      setHome(true);
      setStartRequest(null);
    }
  }, [storageRecovery]);

  const other = tabs.find((tab) => tab.id === layout.other);
  const split = Boolean(other && current && !showHome);
  const panes = !split
    ? [current].filter(Boolean)
    : layout.side === "left"
      ? [current, other]
      : [other, current];
  const webPanes = panes.filter((tab) => tab.kind !== "terminal");
  const passwordVault = usePasswordVault(Boolean(status?.ready), browser.active);
  const dualBrowser = split && webPanes.length === 2;
  const leftId = dualBrowser ? panes[0].id : "";
  const rightId = dualBrowser ? panes[1].id : "";
  const nativeSplit = browser.split;
  const splitReady = dualBrowser
    ? nativeSplit?.left === leftId && nativeSplit?.right === rightId
    : !nativeSplit;
  const liveBrowser = webPanes.find((tab) => tab.id === browser.active) || webPanes[0];
  const liveBrowserVisible = !showHome && status?.ready &&
    liveBrowser && splitReady && (!split || browser.active === liveBrowser.id);
  const browserVisible = !showHome && webPanes.length > 0;

  const splitQueue = useRef(Promise.resolve());
  const requestedSplit = useRef(false);
  const nativeSplitRef = useRef(null);
  nativeSplitRef.current = nativeSplit;
  useEffect(() => {
    if (!status?.ready) { requestedSplit.current = false; return; }
    if (!leftId && !requestedSplit.current && !nativeSplitRef.current) return;
    requestedSplit.current = Boolean(leftId);
    let cancelled = false;
    const apply = async () => {
      if (cancelled) return;
      const id = activeRef.current;
      try {
        const result = await api("/browser/split", {
          left: leftId,
          right: rightId,
          id: leftId ? (id === rightId ? rightId : leftId) : id,
        });
        if (!cancelled) setBrowser((previous) => ({ ...previous, split: result.split }));
      } catch {
        if (!cancelled) {
          setToast(tabs.some((tab) => [leftId, rightId].includes(tab.id) && tab.incognito)
            ? "两个网页分屏目前仅支持普通标签。"
            : "无法调整浏览器分屏。请确认环境组件已更新，两个网页属于同一浏览器配置，且客机 Chromium 为 155 或更高版本。");
          setLayout((previous) => ({ active: previous.active }));
        }
      }
    };
    splitQueue.current = splitQueue.current.then(apply);
    return () => { cancelled = true; };
  }, [leftId, rightId, status?.ready, Boolean(!leftId && nativeSplit)]);

  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  useEffect(() => {
    if (!layout.other) return;
    if (!status?.vm_running || !other || !current) {
      const survivor = current || other;
      setLayout({ active: survivor?.id || "" });
      if (!current && survivor && status?.ready) {
        api("/browser/activate", { id: survivor.id }).catch((error) => setToast(error.message));
      }
    }
  }, [layout, other, current, status?.vm_running, status?.ready]);

  const paneSide = (id) => (!split ? "" : id === active ? layout.side : layout.side === "left" ? "right" : "left");
  const running = Boolean(status?.vm_running);
  const currentClient = getClientContext();

  useEffect(() => {
    if (!running) {
      userReturnedHome.current = false;
    }
  }, [running]);

  const notify = (text, tone) => { setToast(text); setToastTone(tone === "error" ? "error" : ""); };

  const audioEnabled = workbenchAudioEnabled({
    running,
    storageRecovery,
    environmentUpdateRequired: status?.environment_update_required,
    connectionError,
  });
  const audio = useAudioOutput(audioEnabled);
  const mic = useAudioInput(audioEnabled);
  useEffect(() => {
    if (audio.error) setToast(audio.error);
  }, [audio.error]);

  const setupProxy = needsProxySetup(settings, status, proxy);
  const network = connectionError
    ? { mode: "unknown", label: "外网状态待确认" }
    : networkState(status);
  const runtimeLabel = tr(connectionError
    ? "连接中断"
    : busy
      ? network.mode === "checking" || status?.job?.kind === "safety"
        ? "检查中"
        : status?.job?.kind === "stop"
          ? "停止中"
          : running
            ? "应用中"
            : "启动中"
      : status?.ready
        ? network.mode === "open"
          ? "运行中"
          : "离线可用"
        : running
          ? status?.environment_update_required ? "环境待更新" : "浏览器待恢复"
          : "已停止");

  const clipboardConnection = currentClient.connection_id;
  const clipboardRef = useRef(null);
  useEffect(() => {
    if (!status?.ready || !nativeAvailable()) return;
    const clipboard = shareClipboard({
      connect: () => new WebSocket(runtimeSocketURL("/clipboard")),
      native,
      onStatus: setToast,
      setActive: (activeClipboard) => { window.cageSharedClipboardActive = activeClipboard; },
      isVisible: () => windowVisibleRef.current,
    });
    clipboardRef.current = clipboard;
    window.cageSyncClipboard = () => clipboard.sync();
    return () => { clipboardRef.current = null; clipboard.dispose(); delete window.cageSyncClipboard; };
  }, [status?.ready, clipboardConnection]);
  useEffect(() => {
    clipboardRef.current?.setVisible(windowVisible);
  }, [windowVisible]);

  const downloads = browser.downloads || [];
  useDownloadNotifications(downloads, notify, Boolean(browser.uploads?.length));

  const refreshSettings = async () => {
    const results = await Promise.allSettled([api("/settings"), api("/proxy")]);
    if (results[0].status === "fulfilled") setSettings(results[0].value);
    else notify(results[0].reason.message);
    if (results[1].status === "fulfilled") setProxy(results[1].value);
    else setProxy(null);
  };

  const confirm = (options) =>
    new Promise((resolve) => setDialog({ ...options, resolve }));

  const openSettings = (section = "keyboard") => {
    setSafetyOpen(false);
    setSettingsSection(section);
    setSettingsOpen(true);
  };

  const select = async (id, focusContent = true) => {
    const tab = tabs.find((t) => t.id === id);
    if (tab) {
      userReturnedHome.current = false;
      if (browserError || !browserStreamReady.current) refreshStatus.current?.();
    }
    setHome(false);
    if (tab?.kind === "browser-settings") setLayout({ active: id });
    else setActive(id);
    if (!tab?.incognito) localStorage.setItem(clientStorageKey("cage-active"), id);
    if (tab) {
      try {
        await api("/browser/activate", { id });
        setBrowserError("");
        if (activeRef.current === id) {
          setBrowser((previous) => ({ ...previous, active: id }));
          if (focusContent) remote.current?.focus();
        }
      } catch (e) {
        setBrowserError(e.message);
        notify(e.message);
      }
    }
  };

  const destination = (id, x, y) => {
    const box = workspaceBox.current?.getBoundingClientRect();
    const dragged = tabs.find((tab) => tab.id === id);
    if (!box || !dragged || busy || !running || tabs.length < 2 ||
        dragged.kind === "browser-settings" || current?.kind === "browser-settings" ||
        x < box.left || x > box.right || y < box.top || y > box.bottom) return null;
    const underPointer = document.elementFromPoint(x, y);
    if (underPointer?.closest(".chrome")) return null;
    const side = x < box.left + box.width * (dualBrowser && nativeSplit?.fraction || 0.5) ? "left" : "right";
    return { side };
  };

  const splitDrag = {
    clear: () => setDropTarget(null),
    hover(id, x, y) {
      const target = destination(id, x, y);
      setDropTarget(target);
      return target?.side;
    },
    drop(id, x, y) {
      const target = destination(id, x, y);
      if (!target) return false;
      setLayout(splitTab(layout, tabs, id, target.side));
      void select(id);
      return true;
    },
  };

  const action = async (path, body = {}) => {
    try {
      return await api(path, body);
    } catch (e) {
      notify(e.message);
      return null;
    }
  };

  const starting = useRef(false);
  const startEnvironment = async (options = {}) => {
    if (starting.current) return;
    starting.current = true;
    userReturnedHome.current = false;
    setStartRequest({ id: null });
    try {
      const result = await action("/start", options);
      setStartRequest(result ? { id: result.id } : null);
      if (result) refreshStatus.current?.();
    } finally {
      starting.current = false;
    }
  };

  const openBrowserPage = async (
    url = settings?.browser_home_url || "https://www.bing.com/",
    incognito = Boolean(current?.incognito),
  ) => {
    userReturnedHome.current = false;
    const result = await action("/browser/new", { url, incognito });
    if (result) {
      setHome(false);
      setTabs((list) =>
        list.some((t) => t.id === result.id)
          ? list
          : [
              ...list,
              {
                id: result.id,
                incognito,
                kind: "web",
                url,
                title: "新标签页",
              },
            ],
      );
      setActive(result.id);
    }
    return result;
  };
  const newPage = () => openBrowserPage();

  const showBrowserResult = (result) => {
    if (!result?.id) return;
    userReturnedHome.current = false;
    setHome(false);
    setTabs((previous) => previous.some((tab) => tab.id === result.id)
      ? previous.map((tab) => (tab.id === result.id ? { ...tab, ...result } : tab))
      : [...previous, result]);
    setLayout({ active: result.id });
  };

  const openBrowserSettings = async (section = "general") => {
    const result = await action("/browser/settings", { mode: section });
    if (result) showBrowserResult(result);
  };

  const openInternalPage = async (mode, id) => {
    const result = await action("/browser/internal-page", { mode, id });
    if (result) showBrowserResult(result);
  };

  const openSettingsPageResult = (result) => (result.id ? showBrowserResult(result) : openBrowserPage(result.url, false));

  const openBrowser = () => {
    userReturnedHome.current = false;
    const tab =
      tabs.find((t) => t.id === lastBrowserTab.current) ||
      tabs.find((t) => t.id === browser.active) ||
      tabs[0];
    return tab ? select(tab.id) : newPage();
  };

  const closeTab = async (tab) => {
    if (!(await action("/browser/close", { id: tab.id }))) return;
    setTabs((list) => list.filter((t) => t.id !== tab.id));
    if (split && (tab.id === active || tab.id === other?.id)) {
      const remaining = tab.id === active ? other.id : active;
      setLayout({ active: remaining });
      await select(remaining);
    } else if (active === tab.id) {
      const at = displayTabs.findIndex((item) => item.id === tab.id);
      const next = displayTabs[at + 1] || displayTabs[at - 1];
      if (next) await select(next.id);
      else setActive("");
    }
  };

  const navigate = async (id, address) => {
    try {
      const internal = /^cage:\/\/settings(?:#(general|appearance|privacy|extensions|about))?\/?$/.exec(address.trim());
      if (internal) { await openBrowserSettings(internal[1] || "general"); return; }
      const url = normalizeURL(address);
      if (network.mode !== "open" && !isGuestLocalURL(url)) {
        setSafetyOpen(true);
        notify("请先完成关键检查，再访问外部网站。");
        return;
      }
      await action("/browser/navigate", { id, url });
      remote.current?.focus();
    } catch (error) {
      notify(error.message);
    }
  };

  const stop = async () => {
    if (
      await confirm({
        title: setupProgress ? "停止安装环境？" : "停止当前环境？",
        body: setupProgress
          ? "当前安装任务会停止。下次启动环境时可以继续安装。"
          : "浏览器将停止运行，已保存的登录状态、扩展和下载记录会保留。",
        confirm: setupProgress ? "停止安装" : "停止环境",
      })
    )
      await action("/stop");
  };

  const cancelAutomaticExit = () => {
    quitAfterStop.current = null;
    setQuitting(null);
  };

  const quitDesktopOnly = async () => {
    cancelAutomaticExit();
    try {
      await native("quitNow");
    } catch (error) {
      setQuitting({ error: error.message });
    }
  };

  const stopAndQuit = async () => {
    const request = { id: null };
    quitAfterStop.current = request;
    setQuitting({ error: "" });
    try {
      await stopAndExit({
        stop: () => api("/stop", {}),
        readStatus: () => api("/status"),
        exit: () => native("quitNow"),
        isCancelled: () => quitAfterStop.current !== request,
        onStatus: setStatus,
        tr,
      });
    } catch (error) {
      if (quitAfterStop.current === request) {
        quitAfterStop.current = null;
        setQuitting({ error: error.message });
      }
    }
  };

  useEffect(() => {
    let live = true,
      timer,
      polling = false;
    const poll = async () => {
      if (!live || polling) return;
      clearTimeout(timer);
      polling = true;
      let jobRunning = false;
      try {
        const next = await api("/status");
        if (!live) return;
        jobRunning = next.job.running;
        setStatus((previous) => (sameState(previous, next) ? previous : next));
        setStartRequest((pending) => (pending?.id && pending.id === next.job.id ? null : pending));
        setConnectionError("");
        if (
          !next.job.running &&
          next.job.id &&
          lastJob.current !== next.job.id
        ) {
          lastJob.current = next.job.id;
          await refreshSettings();
          if (next.job.error) notify(next.job.error);
        }
        if (next.ready) {
          const fetchBrowser = !next.environment_update_required && (!browserStreamReady.current || !initialized.current);
          const browserResult = fetchBrowser
            ? await api("/browser/tabs").then((result) => {
                if (live) setBrowserError("");
                return result;
              }).catch((error) => {
                if (live) setBrowserError(error.message);
                return null;
              })
            : null;
          if (!live) return;
          const b = browserResult || browserSnapshot.current;
          browserSnapshot.current = b;
          setBrowser((previous) => (sameState(previous, b) ? previous : b));
          const all = (b.tabs || []).filter((item) => item.kind !== "editor");
          setTabs((previous) => mergeTabs(previous, all));
          if (!userReturnedHome.current && all.length > 0) {
            setHome(false);
          }
          if (
            !activeRef.current ||
            !all.some((item) => item.id === activeRef.current) ||
            (!userReturnedHome.current && initialized.current && b.active && !browserIds.current.has(b.active))
          ) {
            const activeExists = all.some((item) => item.id === activeRef.current);
            if (activeExists || !layoutRef.current.other) {
              setActive(b.active || all[0]?.id || "");
            }
          }
          browserIds.current = new Set(all.map((item) => item.id));
          initialized.current = true;
        }
      } catch (e) {
        if (live) setConnectionError(e.message);
      } finally {
        polling = false;
        if (live)
          timer = setTimeout(
            poll,
            jobRunning ? 1200 : windowVisibleRef.current ? 3000 : 15000,
          );
      }
    };
    (async () => {
      try {
        const token = location.hash.slice(1);
        if (token) {
          await api("/session", { token });
          history.replaceState(null, "", location.pathname);
        }
        const config = await api("/settings");
        window.dispatchEvent(new Event("cage-session-ready"));
        if (!live) return;
        setSettings(config);
        try {
          const proxyState = await api("/proxy");
          if (!live) return;
          setProxy(proxyState);
        } catch {
          // Network settings remain available when the core cannot be read.
        }
        refreshStatus.current = poll;
        await poll();
      } catch (e) {
        if (live) setFatal(e.message);
      }
    })();
    return () => {
      live = false;
      refreshStatus.current = null;
      clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    if (windowVisible) refreshStatus.current?.();
  }, [windowVisible]);

  const statusLoaded = Boolean(status);
  useEffect(() => {
    if (!settings || !statusLoaded || fatal || connectionError || launchAcknowledged.current || !nativeAvailable()) return;
    let live = true;
    let timer;
    const acknowledge = () => {
      native("workbenchReady").then((accepted) => {
        if (!live) return;
        if (accepted === true) launchAcknowledged.current = true;
        else timer = setTimeout(acknowledge, 3000);
      }).catch(() => {
        if (live) timer = setTimeout(acknowledge, 3000);
      });
    };
    acknowledge();
    return () => { live = false; clearTimeout(timer); };
  }, [settings, statusLoaded, fatal, connectionError]);

  useEffect(() => {
    if (!status?.ready) return;
    const stream = new EventSource(runtimeURL("/browser/events"));
    stream.addEventListener("clipboard", (event) => {
      remote.current?.receiveCopy?.(JSON.parse(event.data));
    });
    stream.onopen = () => { browserStreamReady.current = true; };
    stream.onerror = () => { browserStreamReady.current = false; };
    stream.onmessage = (event) => {
      const b = JSON.parse(event.data);
      setBrowserError("");
      const previousPair = browserSnapshot.current.split;
      const local = layoutRef.current;
      if (previousPair && !b.split && [local.active, local.other].includes(previousPair.left) &&
          [local.active, local.other].includes(previousPair.right)) {
        const survivor = b.tabs.some((tab) => tab.id === local.active) ? local.active : local.other;
        setLayout({ active: survivor });
      }
      const browserOnlyTabs = (b.tabs || []).filter((item) => item.kind !== "editor");
      const filtered = { ...b, tabs: browserOnlyTabs };
      browserSnapshot.current = filtered;
      setBrowser((previous) => {
        const merged = { ...previous, ...filtered };
        return sameState(previous, merged) ? previous : merged;
      });
      setTabs((previous) => mergeBrowserTabs(previous, browserOnlyTabs));
      if (!userReturnedHome.current && filtered.active && (filtered.focus || browserOnlyTabs.length > 0)) {
        setHome(false);
      }
      if (
        filtered.active &&
        ((!userReturnedHome.current && filtered.focus) ||
          !activeRef.current ||
          !layoutRef.current.other)
      ) {
        setActive(filtered.active);
      }
      browserIds.current = new Set(browserOnlyTabs.map((t) => t.id));
    };
    return () => {
      browserStreamReady.current = false;
      stream.close();
    };
  }, [status?.ready]);

  useEffect(() => {
    if (current) lastBrowserTab.current = current.id;
    document.title =
      (current?.title && current.title !== "新标签页"
        ? current.title + " · "
        : "") + "Cage Chrome";
    if (active && !current?.incognito) localStorage.setItem(clientStorageKey("cage-active"), active);
  }, [current?.url, current?.title, current?.incognito, active]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(""), 4500);
    return () => clearTimeout(timer);
  }, [toast]);

  const tabLayoutKey = status?.environment_identity_directory || status?.environment_directory || status?.workspace;
  const metadata = { ...(savedTabs[tabLayoutKey] || {}), ...(privateTabMetadata[tabLayoutKey] || {}) };
  const displayTabs = orderedTabs(tabs, metadata);
  const browserTabs = displayTabs;

  const retainBrowser = browserTabs.length > 0 && !browserTabs.some((tab) => tab.incognito || tab.login || tab.routeScoped)
    && running && status?.ready && !connectionError && !storageRecovery && !status?.environment_update_required && !showHome;

  const switchTabs = dualBrowser
    ? browserTabs.filter((tab) => (current?.id === rightId ? tab.id === rightId : tab.id !== rightId))
    : browserTabs;

  useEffect(() => {
    const key = (event) => {
      window.dispatchEvent(new Event("cage-input-interrupted"));
      const intent = resolveWorkbenchShortcut(event, {
        isMac,
        inEnvironmentDialog: Boolean(document.querySelector("[data-environment-dialog]")),
        inBrowserDialog: Boolean(document.querySelector("[data-browser-dialog]")),
        hasDialog: Boolean(dialog),
        hasModal: Boolean(
          settingsOpen ||
          transfer ||
          details ||
          safetyOpen ||
          rename,
        ),
        inDesktopPane: false,
        inTerminal: false,
        hasProjectDialog: false,
        hasRename: Boolean(rename),
        hasCurrentTab: Boolean(current),
        desktopOpen: false,
        switchTabCount: switchTabs.length,
      });
      if (!intent) return;
      if (intent.type === "close-modal") {
        event.preventDefault();
        event.stopImmediatePropagation();
        document.dispatchEvent(new Event("cage-close-modal"));
        return;
      }
      if (intent.type === "close-dialog") {
        event.preventDefault();
        event.stopImmediatePropagation();
        void finishDialog(false);
        return;
      }
      if (intent.type === "open-settings") {
        event.preventDefault();
        event.stopImmediatePropagation();
        openSettings();
        return;
      }
      if (intent.type === "show-favorites") {
        event.preventDefault();
        event.stopImmediatePropagation();
        document.dispatchEvent(new Event("cage-show-favorites"));
        return;
      }
      let handle;
      if (intent.type === "new-page") handle = newPage;
      else if (intent.type === "new-incognito") handle = () => openBrowserPage(undefined, true);
      else if (intent.type === "add-favorite") handle = () => document.dispatchEvent(new Event("cage-add-favorite"));
      else if (intent.type === "show-history") handle = () => document.dispatchEvent(new Event("cage-show-history"));
      else if (intent.type === "focus-address") {
        handle = () => {
          const input = [...document.querySelectorAll("[data-browser-tab]")].find((node) => node.dataset.browserTab === active)?.querySelector(".address-bar input");
          input?.focus();
          input?.select();
        };
      } else if (intent.type === "close-tab") {
        handle = () => closeTab(current);
      } else if (intent.type === "switch-index") {
        const tab = intent.digit === 9 ? switchTabs.at(-1) : switchTabs[intent.digit - 1];
        if (tab) handle = () => select(tab.id);
      } else if (intent.type === "switch-relative") {
        const at = switchTabs.findIndex((t) => t.id === active);
        const tab = switchTabs[(at + intent.direction + switchTabs.length) % switchTabs.length];
        if (tab) handle = () => select(tab.id);
      }
      if (handle) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!busy && status?.ready) void handle();
      }
    };
    window.addEventListener("keydown", key, true);
    window.cageEditAction = (command) => {
      if (settingsOpen || transfer || dialog || details || safetyOpen || rename || showHome) {
        return false;
      }
      return remote.current?.edit(command) || false;
    };
    window.cageWorkbenchAction = async (command) => {
      window.dispatchEvent(new Event("cage-input-interrupted"));
      if (document.querySelector("[data-environment-dialog]")) {
        if (command === "closeTab") document.dispatchEvent(new Event("cage-close-modal"));
        return;
      }
      if (command === "settings") {
        if (!rename && !dialog) openSettings();
        return;
      }
      if (storageRecovery && command === "newTab") {
        openSettings("project");
        return;
      }
      if ((settingsOpen || dialog || rename) && command === "newTab") return;
      if (command === "newTab" && status?.ready) await newPage();
      if (command === "closeTab") {
        if (document.querySelector("[data-browser-dialog]")) {
          document.dispatchEvent(new Event("cage-close-modal"));
          return;
        }
        if (dialog) {
          void finishDialog(false);
        } else if (settingsOpen || transfer || details || safetyOpen || rename) {
          document.dispatchEvent(new Event("cage-close-modal"));
        } else if (current) {
          await closeTab(current);
        }
      }
      if (command === "quit") {
        if (quitAfterStop.current) return;
        if (isRemoteClient()) {
          await native("quitNow");
          return;
        }
        if (status && !connectionError && !status.vm_running && !busy) {
          try {
            await native("quitNow");
          } catch (error) {
            setQuitting({ error: error.message });
          }
          return;
        }
        setDialog({
          title: tr("退出 Cage Chrome？"),
          body: tr("环境正在运行。你可以先停止环境再退出，也可以保留环境在后台运行。"),
          confirm: tr("停止环境并退出"),
          secondary: tr("仅退出桌面应用"),
          resolve: async (result) => {
            if (result === "secondary") {
              await quitDesktopOnly();
            } else if (result) {
              await stopAndQuit();
            }
          },
        });
      }
    };
    return () => {
      window.removeEventListener("keydown", key, true);
      delete window.cageWorkbenchAction;
      delete window.cageEditAction;
    };
  }, [
    status,
    settingsOpen,
    safetyOpen,
    details,
    transfer,
    dialog,
    current,
    tabs,
    busy,
    active,
    connectionError,
    fatal,
    rename,
    showHome,
    savedTabs,
  ]);

  const renameTab = (tab) =>
    setRename({ id: tab.id, title: tabName({ ...tab, incognito: false }, metadata, "", tr) });

  const pinTab = (id) => {
    changeTabMetadata({
      ...metadata,
      [id]: { ...metadata[id], pinned: !metadata[id]?.pinned },
    });
  };

  const persist = (key, value, setter) => {
    try {
      localStorage.setItem(clientStorageKey(key), JSON.stringify(value));
      setter(value);
    } catch {
      notify("未能保存界面偏好，请检查本地存储空间。");
    }
  };

  const changeTabMetadata = (next) => {
    const currentPrivateIDs = new Set(tabs.filter((tab) => tab.incognito).map((tab) => tab.id));
    const privateIDs = new Set([
      ...currentPrivateIDs,
      ...Object.keys(privateTabMetadata[tabLayoutKey] || {}).filter((id) => id !== "order"),
    ]);
    const persistent = Object.fromEntries(Object.entries(next).filter(([id]) => !privateIDs.has(id)));
    if (next.order) persistent.order = next.order.filter((id) => !privateIDs.has(id) && tabs.some((tab) => tab.id === id));
    setPrivateTabMetadata((previous) => ({
      ...previous,
      [tabLayoutKey]: {
        ...Object.fromEntries(Object.entries(next).filter(([id]) => currentPrivateIDs.has(id))),
        ...(next.order ? { order: next.order } : {}),
      },
    }));
    persist(
      "cage-tab-layout",
      { ...savedTabs, [tabLayoutKey]: persistent },
      setSavedTabs,
    );
  };

  const reorder = (from, to, scopeOrder) => {
    if (scopeOrder) {
      const ids = new Set(scopeOrder);
      let index = 0;
      const order = displayTabs.map((tab) => (ids.has(tab.id) ? scopeOrder[index++] : tab.id));
      changeTabMetadata({ ...metadata, order });
      return;
    }
    if (from === to) return;
    const order = displayTabs.map((tab) => tab.id).filter((id) => id !== from);
    order.splice(order.indexOf(to), 0, from);
    changeTabMetadata({ ...metadata, order });
  };

  const finishDialog = async (value) => {
    if (!dialog || dialog.pending) return;
    if (value === true && dialog.submit) {
      setDialog({ ...dialog, pending: true, error: "" });
      try { await dialog.submit(); }
      catch (error) {
        setDialog({ ...dialog, pending: false, error: error.message });
        return;
      }
    }
    const resolve = dialog.resolve;
    setDialog(null);
    resolve(value === true && dialog.check ? { checked: Boolean(dialog.checked) } : value);
  };

  const sidebarButton = (side) => sidebarCollapsed && side !== "right" &&
    <ExpandSidebar onClick={() => persist("cage-sidebar-collapsed", false, setSidebarCollapsed)} />;

  const expandButton = (tab) => split && tab && (
    <ExpandPane onClick={() => {
      setLayout({ active: tab.id });
      void select(tab.id);
    }} />
  );

  const focusHeader = (tab) => {
    if (tab && tab.id !== activeRef.current) void select(tab.id, false);
  };

  const paneTabs = (tab) => (!dualBrowser ? browserTabs : browserTabs.filter((item) =>
    item.id === tab.id || (tab.id === leftId && item.id !== rightId)));

  const browserHeader = (tab) => (
    <BrowserHeader
      vault={passwordVault}
      onManageVault={() => openSettings("vault")}
      tab={tab}
      tabs={paneTabs(tab)}
      metadata={metadata}
      vertical={browserTabLayout === "vertical"}
      ready={status.ready}
      busy={busy}
      focused={active === tab.id}
      compact={split}
      splitDrag={splitDrag}
      sidebarButton={sidebarButton(paneSide(tab.id))}
      exitButton={expandButton(tab)}
      back={tab.kind !== "browser-settings" && (browser.split?.history?.[tab.id]?.back ?? (tab.id === browser.active && browser.back))}
      forward={tab.kind !== "browser-settings" && (browser.split?.history?.[tab.id]?.forward ?? (tab.id === browser.active && browser.forward))}
      action={action}
      onSelect={select}
      onClose={closeTab}
      onRename={renameTab}
      onPin={pinTab}
      onReorder={reorder}
      onNew={newPage}
      onNavigate={(address) => navigate(tab.id, address)}
      onOpen={openBrowserPage}
      onNewPrivate={() => openBrowserPage(undefined, true)}
      onNewRegular={() => openBrowserPage(undefined, false)}
      onSettings={openBrowserSettings}
      onReload={() => (tab.kind === "browser-settings" ? setBrowserSettingsRevision((value) => value + 1) : action("/browser/reload", { id: tab.id }))}
      downloads={downloads}
      onStatus={notify}
    />
  );

  const dialogs = (
    <>
      <AppUpdateDialog updates={appUpdates} onStatus={setStatus} />
      {dialog && (
        <Modal
          title={dialog.title}
          anchor={dialog.anchor}
          onClose={dialog.pending ? undefined : () => finishDialog(false)}
          footer={
            <>
              <button disabled={dialog.pending} onClick={() => finishDialog(false)}>{tr("取消")}</button>
              {dialog.secondary && (
                <button disabled={dialog.pending} onClick={() => finishDialog("secondary")}>
                  {tr(dialog.secondary)}
                </button>
              )}
              <button className={dialog.danger ? "primary danger" : "primary"} disabled={dialog.pending} onClick={() => finishDialog(true)}>
                {tr(dialog.pending ? dialog.pendingLabel : dialog.confirm)}
              </button>
            </>
          }
        >
          <div className="modal-body">
            <p>{tr(dialog.body)}</p>
            {dialog.check && (
              <label className="modal-check">
                <input
                  type="checkbox"
                  checked={Boolean(dialog.checked)}
                  disabled={dialog.pending}
                  onChange={(event) => setDialog((currentDialog) => currentDialog && { ...currentDialog, checked: event.target.checked })}
                />
                <span>{tr(dialog.check)}</span>
              </label>
            )}
            {dialog.error && <div className="error-message" role="alert"><SafetyMessage message={dialog.error} /></div>}
          </div>
        </Modal>
      )}
      {quitting && (
        <Modal
          title={quitting.error ? tr("未能完成退出") : tr("正在停止环境")}
          onClose={cancelAutomaticExit}
          footer={
            <>
              <button onClick={cancelAutomaticExit}>
                {quitting.error ? tr("留在 Cage") : tr("取消自动退出")}
              </button>
              <button onClick={quitDesktopOnly}>{tr("仅退出桌面应用")}</button>
              {quitting.error && (
                <button className="primary" onClick={stopAndQuit}>
                  {tr("重试停止并退出")}
                </button>
              )}
            </>
          }
        >
          <div className="modal-body" role={quitting.error ? "alert" : "status"}>
            <p>
              {quitting.error ||
                (connectionError
                  ? tr("正在恢复工作台连接，恢复后会继续确认停止结果。")
                  : tr("停止完成后 Cage 会自动退出。取消自动退出只保留窗口，环境仍会停止。"))}
            </p>
            {!quitting.error && (
              <p>
                <LoaderCircle size={16} className="spin" />{" "}
                {status?.job?.running
                  ? localizeBackendMessage(status.job.message, tr)
                  : tr("正在确认环境已停止…")}
              </p>
            )}
          </div>
        </Modal>
      )}
    </>
  );

  if (fatal) {
    return (
      <>
        <div className="boot-screen">
          <Shield size={36} />
          <h1>{tr("连接 Cage Chrome")}</h1>
          <p>{fatal}</p>
          <p className="muted">
            {tr("请从 Cage 应用打开，或在终端运行") + " "}<code>cage desktop</code>。
          </p>
          <button
            className="primary"
            onClick={() => (nativeAvailable() ? native("reconnect") : location.reload())}
          >
            {tr("重新连接")}
          </button>
        </div>
        {dialogs}
      </>
    );
  }

  if (!status || !settings) {
    return (
      <>
        <div className="boot-screen">
          <div className="brand-mark">C</div>
          <h1>Cage Chrome</h1>
          <p>
            <LoaderCircle size={16} className="spin" />
            {tr("正在连接浏览器环境…")}
          </p>
        </div>
        {dialogs}
      </>
    );
  }

  const currentSidebarMax = maxSidebarWidth(typeof window !== "undefined" ? window.innerWidth : 0);
  const startSidebarResize = (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const rtl = document.documentElement.dir === "rtl";
    sidebarDrag.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: shownSidebarWidth, rtl, latest: shownSidebarWidth };
    setSidebarResizing(true);
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* noop */ }
  };
  const moveSidebarResize = (event) => {
    const drag = sidebarDrag.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const width = nextSidebarWidth(drag.startWidth, event.clientX - drag.startX, drag.rtl, window.innerWidth);
    drag.latest = width;
    setSidebarWidth(width);
  };
  const finishSidebarResize = (event) => {
    const drag = sidebarDrag.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    sidebarDrag.current = null;
    setSidebarResizing(false);
    try {
      if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    } catch { /* noop */ }
    persist("cage-sidebar-width", drag.latest, setSidebarWidth);
  };
  const resetSidebarWidth = () => {
    persist("cage-sidebar-width", clampSidebarWidth(DEFAULT_SIDEBAR_WIDTH, window.innerWidth), setSidebarWidth);
  };
  const onSidebarResizeKeyDown = (event) => {
    const rtl = document.documentElement.dir === "rtl";
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      const step = event.key === "ArrowRight" ? SIDEBAR_WIDTH_STEP : -SIDEBAR_WIDTH_STEP;
      const width = nextSidebarWidth(shownSidebarWidth, step, rtl, window.innerWidth);
      persist("cage-sidebar-width", width, setSidebarWidth);
    } else if (event.key === "Home") {
      event.preventDefault();
      persist("cage-sidebar-width", MIN_SIDEBAR_WIDTH, setSidebarWidth);
    } else if (event.key === "End") {
      event.preventDefault();
      persist("cage-sidebar-width", maxSidebarWidth(window.innerWidth), setSidebarWidth);
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      resetSidebarWidth();
    }
  };

  return (
    <SafetyChecklistContext.Provider value={() => setSafetyOpen(true)}>
      <div className={`app ${sidebarCollapsed ? "sidebar-collapsed" : ""}`}>
        <div
          className={`workbench-shell ${sidebarResizing ? "sidebar-resizing" : ""}`}
          style={sidebarWidth === DEFAULT_SIDEBAR_WIDTH ? undefined : { "--sidebar-width": `${shownSidebarWidth}px` }}
          inert={settingsOpen || undefined}
        >
          {!sidebarCollapsed && (
            <>
              <WorkspaceSidebar
                updateAction={<AppUpdateButton updates={appUpdates} />}
                tabs={browserTabs}
                saved={metadata}
                active={active}
                home={showHome}
                busy={busy || storageRecovery}
                ready={status.ready}
                running={running}
                runtimeLabel={runtimeLabel}
                network={network}
                onHome={() => { userReturnedHome.current = true; setHome(true); }}
                onBrowser={openBrowser}
                onNewPage={newPage}
                onNewPrivate={() => openBrowserPage(undefined, true)}
                onBrowserSettings={() => openBrowserSettings("general")}
                onSelect={select}
                onClose={closeTab}
                onRename={renameTab}
                onPin={pinTab}
                onReorder={reorder}
                splitDrag={splitDrag}
                onSettings={openSettings}
                onAccountConfirm={confirm}
                onAccountStatus={notify}
                onSafety={() => setSafetyOpen(true)}
                onCollapse={() => persist("cage-sidebar-collapsed", true, setSidebarCollapsed)}
              />
              <div
                className="sidebar-resize-handle"
                role="separator"
                tabIndex={0}
                aria-orientation="vertical"
                aria-label={tr("调整侧栏宽度")}
                aria-valuemin={MIN_SIDEBAR_WIDTH}
                aria-valuemax={currentSidebarMax}
                aria-valuenow={shownSidebarWidth}
                onPointerDown={startSidebarResize}
                onPointerMove={moveSidebarResize}
                onPointerUp={finishSidebarResize}
                onPointerCancel={finishSidebarResize}
                onDoubleClick={resetSidebarWidth}
                onKeyDown={onSidebarResizeKeyDown}
              />
            </>
          )}
          <div className="workbench-main">
            {showHome && (sidebarCollapsed || busy) && (
              <div className="home-floating-chrome">
                {sidebarButton()}
                {busy && <div className="progress-line" />}
              </div>
            )}
            {shouldShowBrowserError({ browserError, browserVisible, managementPage: "", running, connectionError }) && (
              <div className="connection-banner" role="status">
                <span>{tr("客机浏览器暂时无法连接。")}{browserError}</span>
                <button onClick={() => refreshStatus.current?.()}>{tr("重试")}</button>
              </div>
            )}
            {connectionError && (
              <div className="connection-banner" role="alert">
                {tr("工作台连接中断，后台状态暂时未知。")}
                <button onClick={() => (nativeAvailable() ? native("reconnect") : location.reload())}>
                  {tr("重新连接工作台")}
                </button>
              </div>
            )}
            <main
              className={`workspace ${split ? "workspace-split" : ""}`}
              ref={workspaceBox}
              style={{ "--split-left": `${100 * (dualBrowser && nativeSplit?.fraction || 0.5)}%` }}
            >
              {dropTarget && (
                <div aria-hidden="true" className={`split-drop split-${dropTarget.side}`} style={dropTarget.style}>
                  {dropTarget.side === "left" ? tr("放到左侧") : tr("放到右侧")}
                </div>
              )}
              {status.environment_update_required && !busy && (
                <div className="environment-update-banner" role="status">
                  <span>{status.environment_update_error || tr("浏览器环境组件需要更新。")}</span>
                  <button onClick={() => openSettings("project")}>{tr("查看并更新")}</button>
                </div>
              )}
              {!storageRecovery && status.vm_running && (browserVisible || retainBrowser) && (
                <section
                  hidden={!browserVisible}
                  className={`pane-lane browser-lane ${browserTabLayout === "vertical" ? "vertical-browser" : ""} ${dualBrowser ? "" : "split-" + paneSide(webPanes[0]?.id)}`}
                >
                  {browserTabLayout === "vertical" && (
                    <BrowserTabRail
                      tabs={browserTabs}
                      metadata={metadata}
                      active={liveBrowser?.id}
                      ready={status.ready}
                      busy={busy}
                      splitDrag={splitDrag}
                      sidebarButton={sidebarButton(paneSide(webPanes[0]?.id))}
                      onSelect={select}
                      onClose={closeTab}
                      onRename={renameTab}
                      onPin={pinTab}
                      onReorder={reorder}
                      onNew={newPage}
                    />
                  )}
                  <div className="browser-headers">
                    {webPanes.map((tab) => (
                      <div
                        key={paneSide(tab.id) || "single"}
                        className="browser-header-cell"
                        data-focused={active === tab.id}
                        onPointerDownCapture={() => focusHeader(tab)}
                        onFocusCapture={() => focusHeader(tab)}
                      >
                        {browserHeader(tab)}
                      </div>
                    ))}
                  </div>
                  <div
                    className="pane-body"
                    onPointerDownCapture={() => {
                      if (!dualBrowser && liveBrowser?.id !== active) focusHeader(liveBrowser);
                    }}
                  >
                    {status.ready && liveBrowser?.kind === "browser-settings" && (
                      <BrowserSettingsPage
                        key={`${liveBrowser.id}:${browserSettingsRevision}`}
                        tab={liveBrowser}
                        tabs={tabs}
                        currentHome={settings.browser_home_url}
                        layout={browserTabLayout}
                        onLayoutChange={(value) => persist("cage-browser-tab-layout", value, setBrowserTabLayout)}
                        onSectionChange={openBrowserSettings}
                        onSaved={(next) => setSettings((previous) => ({ ...previous, ...next }))}
                        onInternal={openInternalPage}
                        onOpenPage={openSettingsPageResult}
                        onConfirm={confirm}
                      />
                    )}
                    {status.ready && (
                      <RemoteView
                        ref={remote}
                        retainWhileHidden={retainBrowser}
                        visible={Boolean(liveBrowserVisible && !settingsOpen && liveBrowser?.kind !== "browser-settings")}
                        copyScope={webPanes.map((tab) => `${tab.id}:${tab.document || ""}`).join("|")}
                        focused={dualBrowser || liveBrowser?.id === active}
                        keyboard={status.keyboard}
                        systemClipboard={browser.capabilities?.systemClipboard !== false}
                        tabId={liveBrowser?.id}
                        onStatus={notify}
                        onFallback={(text, message) => setTransfer({ text, message })}
                      />
                    )}
                    {!status.ready && (
                      <div className="view-overlay">
                        <RefreshCw />
                        <h3>{tr("浏览器连接暂时不可用")}</h3>
                        <p>{tr("环境仍在运行，点击下方按钮即可恢复浏览器连接。")}</p>
                        <button className="primary" disabled={busy} onClick={() => startEnvironment({})}>
                          {tr("恢复浏览器")}
                        </button>
                      </div>
                    )}
                    {status.ready && !splitReady && (
                      <div className="view-overlay">{tr("正在调整浏览器布局…")}</div>
                    )}
                  </div>
                </section>
              )}
              {showHome && (
                <div className="welcome">
                  <div className="welcome-content">
                    <img className="welcome-logo" src={logo} alt="Cage Chrome" />
                    {storageRecovery ? (
                      <>
                        <h1>{tr("环境存储需要恢复")}</h1>
                        <p className="welcome-subtitle"><SafetyMessage message={status.storage_recovery.error} /></p>
                        <p className="field-help">{tr("在设置中恢复环境存储后，再启动隔离浏览器。诊断包可以从同一页面导出。")}</p>
                        <button className="primary" onClick={() => openSettings("project")}>{tr("恢复环境存储")}</button>
                      </>
                    ) : setupProgress ? (
                      <>
                        <h1>{status.job.error ? tr("环境安装未完成") : tr("正在安装 Cage Chrome 环境")}</h1>
                        <SetupProgress
                          job={status.job}
                          onDetails={() => setDetails(true)}
                          onStop={stop}
                          onRetry={() => startEnvironment(status.job.kind === "guest-install" ? { guest_system: status.job.setup_progress.system } : {})}
                          disconnected={Boolean(connectionError)}
                        />
                      </>
                    ) : (
                      <>
                        <h1>
                          {busy
                            ? status.job.kind === "stop"
                              ? tr("正在停止 Cage 环境")
                              : status.job.kind === "storage"
                                ? tr("正在调整环境存储")
                                : tr("正在准备 Cage Chrome 环境")
                            : running
                              ? !status.ready
                                ? tr("正在连接隔离浏览器")
                                : tr("Cage Chrome 已就绪")
                              : setupProxy
                                ? tr("准备独立隔离浏览器")
                                : "Cage Chrome"}
                        </h1>
                        {(busy || (running && (!status.ready || network.mode !== "open"))) && (
                          <p className="welcome-subtitle">
                            <SafetyMessage
                              message={busy
                                ? localizeBackendMessage(status.job.message, tr)
                                : !status.ready
                                  ? status.environment_update_error || "浏览器连接尚未就绪，请点击恢复连接。"
                                  : tr("{0}。完成检查后即可访问外部网站。", tr(network.label))}
                            />
                          </p>
                        )}
                        {!running && setupProxy && (
                          <ol className="onboarding-steps" aria-label={tr("开始使用 Cage Chrome")}>
                            {["配置代理", "启动环境", "开始浏览"].map((label, index) => (
                              <li key={label} aria-current={index === 0 ? "step" : undefined}>
                                <span>{index + 1}</span>
                                {tr(label)}
                              </li>
                            ))}
                          </ol>
                        )}
                        <div className="start-project-box">
                          <div className="start-project-row">
                            <div className="environment-summary">
                              <span className="environment-shield-badge" aria-hidden="true">
                                <EnvironmentShield healthy={status.ready && network.mode === "open"} size={20} />
                              </span>
                              <span className="environment-summary-copy">
                                <strong>{tr("Cage 隔离浏览器环境")}</strong>
                                <small className="environment-status-line">
                                  <i className={`status-dot ${network.mode}`} />
                                  {busy
                                    ? runtimeLabel
                                    : running
                                      ? tr(network.label)
                                      : setupProxy
                                        ? tr("等待配置代理")
                                        : tr("环境已停止")}
                                </small>
                              </span>
                            </div>
                            <button
                              className="primary"
                              disabled={busy || Boolean(connectionError) || (!running && !setupProxy &&
                                ((!account?.guest_system && status.local_vm_storage && !isRemoteClient() && guestSystem === undefined) || !validGuestChoice(guestSystem)))}
                              onClick={() => {
                                if (!running && setupProxy) openSettings("network");
                                else if (!running || !status.ready) {
                                  startEnvironment(!running && guestSystem ? { guest_system: guestSystem.guest_system } : {});
                                } else {
                                  void openBrowser();
                                }
                              }}
                            >
                              {busy ? (
                                <LoaderCircle size={16} className="spin" />
                              ) : !running && setupProxy ? (
                                <Globe2 size={16} />
                              ) : !running ? (
                                <Power size={16} />
                              ) : !status.ready ? (
                                <RefreshCw size={16} />
                              ) : (
                                <Globe2 size={16} />
                              )}
                              {busy
                                ? tr("正在处理…")
                                : !running
                                  ? setupProxy
                                    ? tr("配置网络与代理")
                                    : guestSystem?.pending ? tr("继续安装") : tr("启动隔离浏览器")
                                  : !status.ready
                                    ? tr("恢复浏览器")
                                    : tr("打开浏览器")}
                            </button>
                          </div>
                          {!busy && !running && !account?.guest_system && status.local_vm_storage && !isRemoteClient() && (
                            <GuestSystemPicker system={guestSystem} onChange={setGuestSystem} />
                          )}
                        </div>
                      </>
                    )}
                    {status.abandoned_guests?.length > 0 && (
                      <div className="start-error" role="status">
                        <strong>
                          {status.abandoned_guests.map((name) => ({ macos: "macOS", windows: "Windows", ubuntu: "Ubuntu" })[name] || name).join(" / ")}
                          {" " + tr("客机已不再支持")}
                        </strong>
                        <p>{tr("原有客机数据仍原样保留在磁盘上，未做任何改动；如不再需要，可以手动删除。")}</p>
                        {status.abandoned_environment && !running && status.local_vm_storage && !isRemoteClient() && (
                          <button
                            className="text-button"
                            disabled={busy}
                            onClick={async () => {
                              if (await confirm({
                                title: tr("保留旧 Ubuntu 环境并新建 Debian？"),
                                body: tr("旧 Ubuntu 环境会原样移到数据目录的 state/guests-removed 文件夹，不删除任何文件。随后 Cage 下载并创建新的 Debian 环境；旧环境里的文件和登录状态不会带到新环境。"),
                                confirm: tr("保留并新建 Debian"),
                              })) startEnvironment({ set_aside_abandoned: true });
                            }}
                          >
                            {tr("保留旧 Ubuntu 环境并新建 Debian")}
                          </button>
                        )}
                      </div>
                    )}
                    {!storageRecovery && !setupProgress && status.job?.error && (
                      <div className="start-error" role="alert">
                        <strong>{status.job.message ? localizeBackendMessage(status.job.message, tr) : tr("本次操作未完成")}</strong>
                        <p><SafetyMessage message={status.job.error} /></p>
                        {status.can_restore && (
                          <button className="text-button" onClick={() => openSettings("project")}>
                            {tr("查看恢复选项")}
                          </button>
                        )}
                      </div>
                    )}
                    {!setupProgress && status.job?.log && (busy || Boolean(status.job?.error) || !running || !status.ready) && (
                      <button className="text-button details-link" onClick={() => setDetails(true)}>
                        {tr("查看操作详情")}
                      </button>
                    )}
                  </div>
                </div>
              )}
            </main>
            <footer className="status-bar">
              {sidebarCollapsed && <AppUpdateButton updates={appUpdates} />}
              <button onClick={() => setSafetyOpen(true)} title={tr("网络与隔离检查")}>
                <EnvironmentShield size={14} healthy={status.ready && network.mode === "open"} />
                <span>{running ? tr(network.label) : tr("网络检查")}</span>
              </button>
              <span className="status-divider" />
              <button onClick={() => openSettings("network")}>
                <MapPin size={12} />
                <span className={!status.network_error && (status.location || status.safety?.exit_ip) ? "status-network-value" : undefined}>
                  {status.network_error
                    ? tr("出口待确认")
                    : status.location || status.safety?.exit_ip
                      ? [
                          status.safety?.exit_ip || status.location?.ip,
                          status.location?.country,
                          status.location?.city,
                        ].filter(Boolean).join(" · ")
                      : tr("指定代理出口")}
                </span>
              </button>
              <span className="status-divider" />
              <button onClick={() => openSettings("region")}>
                <Clock3 size={12} />
                {settings.timezone}
                {settings.auto_timezone ? " " + tr("· 自动") : ""}
              </button>
              <span className="status-divider" />
              <NetworkLatency
                key={`${proxy?.selected}:${proxy?.revision}:${running}:${busy}:${Boolean(connectionError)}`}
                enabled={running && !busy && !connectionError}
                revision={proxy?.revision}
                selected={proxy?.selected}
              />
              <NetworkSpeed
                key={`speed:${proxy?.selected}:${proxy?.revision}:${running}:${busy}:${Boolean(connectionError)}`}
                enabled={running && !busy && !connectionError && windowVisible}
              />
              <span className="status-spacer" />
              <MicrophoneIndicator mic={mic} />
              <AudioControls audio={audio} />
              <EnvironmentClock timezone={settings.timezone} clock12Hour={settings.clock_12_hour} />
              <span className={`status-feedback${toast && toastTone ? ` ${toastTone}` : ""}`} role="status">
                <SafetyMessage
                  message={toast ||
                    (busy
                      ? status.job.message
                      : running
                        ? status.ready
                          ? isRemoteClient() ? "浏览器数据保存在云端" : ""
                          : "环境运行中 · 浏览器待恢复"
                        : "")}
                />
              </span>
              {status.job?.log && (
                <button title={tr("操作详情")} onClick={() => setDetails(true)}>
                  <MoreHorizontal size={15} />
                </button>
              )}
              {(running || busy) && (
                <button
                  onClick={stop}
                  disabled={Boolean(startRequest) || (status?.job?.kind === "stop" && busy)}
                  title={tr("停止当前环境")}
                >
                  <Power size={12} />
                  <span>{tr("停止环境")}</span>
                </button>
              )}
            </footer>
          </div>
        </div>
        <BrowserUploads requests={status.ready ? browser.uploads : []} onStatus={notify} />
        {settingsOpen && (
          <SettingsPanel
            current={settings}
            status={status}
            initialSection={settingsSection}
            onClose={() => setSettingsOpen(false)}
            onSaved={refreshSettings}
            onConfirm={confirm}
          />
        )}
        {rename && (
          <Modal
            title={tr("重命名标签")}
            onClose={rename.saving ? undefined : () => setRename(null)}
            footer={
              <>
                <span className="save-note">{tr("仅修改工作台中显示的名称")}</span>
                <button disabled={rename.saving} onClick={() => setRename(null)}>{tr("取消")}</button>
                <button
                  className="primary"
                  form="rename-tab"
                  type="submit"
                  disabled={!rename.title.trim() || rename.saving}
                >
                  {tr("保存名称")}
                </button>
              </>
            }
          >
            <form
              className="modal-body project-form"
              id="rename-tab"
              onSubmit={(event) => {
                event.preventDefault();
                if (!rename.title.trim() || rename.saving) return;
                changeTabMetadata({
                  ...metadata,
                  [rename.id]: {
                    ...metadata[rename.id],
                    title: rename.title.trim(),
                  },
                });
                setRename(null);
              }}
            >
              <label htmlFor="tab-title">{tr("标签名称")}</label>
              <input
                id="tab-title"
                autoFocus
                disabled={rename.saving}
                maxLength={100}
                value={rename.title}
                onChange={(event) => setRename({ ...rename, title: event.target.value, error: "" })}
              />
              {rename.error && (
                <div className="error-message" role="alert">
                  <SafetyMessage message={rename.error} />
                </div>
              )}
            </form>
          </Modal>
        )}
        {transfer && (
          <Modal
            title={tr("文本传递")}
            onClose={() => setTransfer(null)}
            footer={
              <>
                <span className="save-note">{tr("仅在你的操作下传递文本")}</span>
                <button onClick={() => setTransfer(null)}>{tr("关闭")}</button>
                <button
                  className="primary"
                  onClick={() => {
                    remote.current?.pasteText(transfer.text);
                    setTransfer(null);
                  }}
                >
                  {tr("粘贴到 Cage")}
                </button>
              </>
            }
          >
            <div className="modal-body">
              <p>{tr(transfer.message)}</p>
              <textarea
                aria-label={tr("待传递文本")}
                className="transfer-text"
                value={transfer.text}
                onChange={(e) => setTransfer({ ...transfer, text: e.target.value })}
              />
            </div>
          </Modal>
        )}
        {details && (
          <Modal title={tr("操作详情")} wide onClose={() => setDetails(false)}>
            <div className="modal-body">
              <p><SafetyMessage message={status.job.message} /></p>
              {status.job.error && (
                <div className="error-message"><SafetyMessage message={status.job.error} /></div>
              )}
              <pre className="job-log">{status.job.log || tr("暂无日志")}</pre>
            </div>
          </Modal>
        )}
        {safetyOpen && (
          <SafetyPanel
            status={
              connectionError
                ? {
                    ...status,
                    safety: {
                      ...status.safety,
                      gate: null,
                      error: "控制服务连接中断，无法确认当前外网状态",
                    },
                  }
                : status
            }
            onClose={() => setSafetyOpen(false)}
            onSettings={openSettings}
            onOpenPage={openBrowserPage}
            onConfirm={confirm}
          />
        )}
        {dialogs}
      </div>
    </SafetyChecklistContext.Provider>
  );
}

export default function Workbench() {
  return (
    <AccountProvider>
      <AppearanceProvider>
        <AccountGate>
          <InitializationGate>
            <App />
          </InitializationGate>
        </AccountGate>
      </AppearanceProvider>
    </AccountProvider>
  );
}

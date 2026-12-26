import { useEffect, useMemo, useRef, useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { createDemoApi, isTauriRuntime } from './api/demo';
import { createTauriApi } from './api/tauri';
import type {
  BackgroundRotationMode,
  BackgroundSource,
  BackgroundStatus,
  BackendInfo,
  CacheMode,
  DownloadProgress,
  LaunchAlert,
  LaunchStage,
  LauncherApi,
  LatestVersions,
  PendingDownload,
  RunEvent,
  ServerId,
  StatusInfo,
  ToolId,
  ToolJobKind,
  UpdatePlan,
  UpdateReminder,
  WallpaperPackStatus,
  WallpaperProgress,
} from './api/types';
import { serverById } from './data/mock';
import { WALLPAPERS, type WallpaperAsset } from './data/wallpapers';
import type { WallpaperTheme } from './data/wallpaperTypes';
import { useWallpaperRotation } from './hooks/useWallpaperRotation';
import { customWallpapers, packWallpapers } from './lib/wallpaperPack';
import { wallpaperStyle } from './lib/tideWallpapers';
import type {
  ActivityStatus,
  BusyState,
  LogEntry,
  LogTone,
  ToastState,
  ToastTone,
} from './types';
import { ConfirmDialog } from './components/ConfirmDialog';
import { FullBleedBackdrop } from './components/FullBleedBackdrop';
import { TitleBar, type ConnectionState, type WindowAction } from './components/TitleBar';
import { ToolDialog } from './components/ToolDialog';
import { SetupDialog } from './components/SetupDialog';
import { LaunchAlertDialog } from './components/TransferDialogs';
import {
  BackendDialog,
  GameDownloadDialog,
  TierDialog,
  WallpaperPackDialog,
} from './components/TideDialogs';
import {
  TideHelm,
  TideRail,
  TideToast,
  TideUtilityPanel,
  TideWallpaperControls,
  type TideChip,
} from './components/TideSurface';
import { progressPercent } from './components/TideTransfer';

const wait = (milliseconds: number) =>
  new Promise<void>((resolve) => window.setTimeout(resolve, milliseconds));

function clockTime(date = new Date()) {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function errorText(error: unknown): string {
  if (typeof error === 'string') return error;
  if (error instanceof Error) return error.message;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

const EMPTY_STATUS: StatusInfo = {
  ok: false,
  server: '',
  version: '',
  tier: '',
  tierLabel: '',
  tierUnfinished: false,
  toolVersion: '',
  latestVersion: null,
  gameDir: '',
  error: null,
};

const LOG_TONES: LogTone[] = ['default', 'command', 'success', 'warn', 'error'];

function asLogTone(tone: string | null): LogTone {
  return tone && (LOG_TONES as string[]).includes(tone) ? (tone as LogTone) : 'default';
}

function isCacheMode(value: string): value is CacheMode {
  return value === 'auto' || value === 'full' || value === 'patch';
}

const CACHE_LABEL: Record<CacheMode, string> = {
  auto: '自动',
  full: '完整',
  patch: '补丁',
};

/**
 * Run-log lifecycle (kept from v0.3–v0.5):
 * - A successful run keeps its record for a short read-out, then leaves by itself.
 * - A failed run keeps the record until the person clears it or starts a new run.
 * - While the pointer rests on the panel or keyboard focus is inside it, the
 *   automatic dismissal waits, so nobody loses text they are reading.
 */
const ACTIVITY_LINGER_MS = 2800;
const ACTIVITY_EXIT_MS = 380;
const ACTIVITY_ENGAGED_RECHECK_MS = 500;
const ACTIVITY_MAX_ENTRIES = 24;
const DONE_BEAT_MS = 850;

type ActivityPhase = 'closed' | 'open' | 'leaving';

export default function App() {
  const api = useMemo<LauncherApi>(
    () => (isTauriRuntime() ? createTauriApi() : createDemoApi()),
    [],
  );
  const [officialWallpapers, setOfficialWallpapers] = useState<WallpaperAsset[]>(WALLPAPERS);
  const [bgStatus, setBgStatus] = useState<BackgroundStatus | null>(null);
  const [customThemes, setCustomThemes] = useState<Record<string, WallpaperTheme>>({});
  const [backgroundBusy, setBackgroundBusy] = useState(false);

  const [status, setStatus] = useState<StatusInfo>(EMPTY_STATUS);
  const [statusPhase, setStatusPhase] = useState<ConnectionState>('loading');
  const [cacheMode, setCacheMode] = useState<CacheMode>('auto');
  const [cacheSaving, setCacheSaving] = useState(false);
  const [onlySwitch, setOnlySwitch] = useState(false);
  const [forceVerify, setForceVerify] = useState(false);
  const [busy, setBusy] = useState<BusyState | null>(null);
  const [toolJob, setToolJob] = useState<ToolJobKind | null>(null);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [activityPhase, setActivityPhase] = useState<ActivityPhase>('closed');
  const [runError, setRunError] = useState(false);
  const [openTool, setOpenTool] = useState<ToolId | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [liveMessage, setLiveMessage] = useState('准备就绪');
  const [refreshing, setRefreshing] = useState(false);
  const [killConfirmOpen, setKillConfirmOpen] = useState(false);
  const [killBusy, setKillBusy] = useState(false);
  const [latestVersions, setLatestVersions] = useState<LatestVersions | null>(null);
  const [versionsChecking, setVersionsChecking] = useState(true);
  const [download, setDownload] = useState<DownloadProgress | null>(null);
  const [pendingDownload, setPendingDownload] = useState<PendingDownload | null>(null);
  const [resumePromptOpen, setResumePromptOpen] = useState(false);
  const [resumeBusy, setResumeBusy] = useState(false);
  const [launchAlert, setLaunchAlert] = useState<LaunchAlert | null>(null);
  const [launchAlertBusy, setLaunchAlertBusy] = useState(false);
  const [launchAlertTarget, setLaunchAlertTarget] = useState<ServerId | null>(null);
  const [updateReminder, setUpdateReminder] = useState<UpdateReminder | null>(null);
  const [updateReminderDismissed, setUpdateReminderDismissed] = useState(false);
  const [updatePlan, setUpdatePlan] = useState<UpdatePlan | null>(null);
  const [updatePlanDismissed, setUpdatePlanDismissed] = useState(false);
  const [selectedServer, setSelectedServer] = useState<ServerId | ''>('');
  const [toolMenuOpen, setToolMenuOpen] = useState(false);
  const [applyConfirmOpen, setApplyConfirmOpen] = useState(false);
  const [backendInfo, setBackendInfo] = useState<BackendInfo | null>(null);
  const [setupDismissed, setSetupDismissed] = useState(false);
  const [setupRequested, setSetupRequested] = useState(false);
  const [runtimeSupported, setRuntimeSupported] = useState(false);

  useEffect(() => {
    if (api.mode !== 'native') {
      setRuntimeSupported(false);
      return;
    }
    let alive = true;
    api
      .runtimeStatus()
      .then((next) => {
        if (alive) setRuntimeSupported(next.supported);
      })
      .catch(() => {
        if (alive) setRuntimeSupported(false);
      });
    return () => {
      alive = false;
    };
  }, [api]);
  const [backendBusy, setBackendBusy] = useState<'update' | null>(null);
  const [backendChecking, setBackendChecking] = useState(false);
  const [backendError, setBackendError] = useState<string | null>(null);
  const [backendDialogOpen, setBackendDialogOpen] = useState(false);
  const [packJob, setPackJob] = useState<'tier' | 'game-download' | null>(null);
  const [tierDialogOpen, setTierDialogOpen] = useState(false);
  const [gameDownloadOpen, setGameDownloadOpen] = useState(false);
  const [wallpaperDialogOpen, setWallpaperDialogOpen] = useState(false);
  const [wallpaperBusy, setWallpaperBusy] = useState(false);
  const [wallpaperPack, setWallpaperPack] = useState<WallpaperPackStatus | null>(null);
  const [wallpaperProgress, setWallpaperProgress] = useState<WallpaperProgress | null>(null);

  const bgSettings = bgStatus?.settings ?? null;
  const customImageList = bgStatus?.images ?? [];
  const customImageKey = customImageList.map((image) => image.path).join('\n');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const customPool = useMemo(() => customWallpapers(customImageList, WALLPAPERS[0].theme), [customImageKey]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const customPaths = useMemo(() => new Set(customImageList.map((image) => image.path)), [customImageKey]);
  const wallpaperPool = useMemo(
    () =>
      bgSettings?.source === 'custom' && customPool.length > 0 ? customPool : officialWallpapers,
    [bgSettings?.source, customPool, officialWallpapers],
  );
  const wallpaper = useWallpaperRotation(wallpaperPool, {
    mode: bgSettings?.rotationMode ?? 'interval',
    intervalMs: (bgSettings?.intervalSeconds ?? 15) * 1000,
    fixedKey: bgSettings?.fixedKey ?? null,
    onFixedKey: (key) => {
      void api.setFixedBackground(key).catch(() => {});
      setBgStatus((previous) =>
        previous && previous.settings.fixedKey !== key
          ? { ...previous, settings: { ...previous.settings, fixedKey: key } }
          : previous,
      );
    },
  });
  const themeTriedRef = useRef<Set<string>>(new Set());
  const displayWallpaper = useMemo(() => {
    if (bgSettings?.source !== 'custom') return wallpaper.current;
    const theme = customThemes[wallpaper.current.id];
    return theme ? { ...wallpaper.current, theme } : wallpaper.current;
  }, [wallpaper.current, bgSettings?.source, customThemes]);

  const runLock = useRef(false);
  const launchLock = useRef(false);
  const logId = useRef(0);
  const toastId = useRef(0);
  const dismissTimer = useRef<number | null>(null);
  const leaveTimer = useRef<number | null>(null);
  const operationActiveRef = useRef(false);
  const busyRef = useRef<BusyState | null>(null);
  const downloadRef = useRef<DownloadProgress | null>(null);
  const downloadVisibleRef = useRef(false);
  const toolJobRef = useRef<ToolJobKind | null>(null);
  const toolPromiseRef = useRef<Promise<void> | null>(null);
  const utilityToggleRef = useRef<HTMLButtonElement>(null);
  const utilityPanelRef = useRef<HTMLDivElement>(null);
  const planIdentityRef = useRef('');
  const backendBusyRef = useRef(false);

  const backendUpdating = backendBusy !== null;
  const packJobActive = packJob !== null;
  const running = busy !== null || toolJob !== null || backendUpdating || packJobActive;
  const downloadActive = download !== null;
  const hardToolJob = toolJob !== null && toolJob !== 'download';
  const operationActive =
    running || cacheSaving || killBusy || killConfirmOpen || resumeBusy || applyConfirmOpen;
  operationActiveRef.current = operationActive;
  busyRef.current = busy;
  toolJobRef.current = toolJob;
  backendBusyRef.current = backendUpdating;
  downloadRef.current = download;

  const publishDownload = (progress: DownloadProgress | null) => {
    downloadRef.current = progress;
    setDownload(progress);
  };

  const handleDownloadEvent = (progress: DownloadProgress) => {
    if (!progress.downloading && !downloadVisibleRef.current) return;
    downloadVisibleRef.current = true;
    publishDownload(progress);
  };

  const clearDownloadIfOwned = () => {
    // A launch of the current server may run while a cache-only predownload
    // continues in the background. In that case the launch finishing must not
    // dismiss the predownload's progress card.
    if (downloadRef.current?.action === 'incremental-download' && toolJobRef.current === 'download') {
      return;
    }
    downloadVisibleRef.current = false;
    publishDownload(null);
  };

  const applyStatus = (next: StatusInfo) => {
    setStatus(next);
    setStatusPhase(next.ok ? 'ready' : 'error');
  };

  const clearDismissTimer = () => {
    if (dismissTimer.current === null) return;
    window.clearTimeout(dismissTimer.current);
    dismissTimer.current = null;
  };

  const clearLeaveTimer = () => {
    if (leaveTimer.current === null) return;
    window.clearTimeout(leaveTimer.current);
    leaveTimer.current = null;
  };

  const finishActivity = () => {
    leaveTimer.current = null;
    setLogs([]);
    setRunError(false);
    setActivityPhase('closed');
  };

  const exitActivity = () => {
    clearLeaveTimer();
    setActivityPhase('leaving');
    leaveTimer.current = window.setTimeout(finishActivity, ACTIVITY_EXIT_MS);
  };

  /** Called only after a run finished without an error. */
  const scheduleActivityDismiss = () => {
    clearDismissTimer();
    clearLeaveTimer();
    const check = () => {
      dismissTimer.current = null;
      if (busyRef.current !== null || toolJobRef.current !== null || backendBusyRef.current) {
        dismissTimer.current = window.setTimeout(check, ACTIVITY_ENGAGED_RECHECK_MS);
        return;
      }
      const panel = document.querySelector('.tide-activity');
      const reading =
        panel !== null &&
        (panel.matches(':hover') || panel.contains(document.activeElement));
      if (reading) {
        dismissTimer.current = window.setTimeout(check, ACTIVITY_ENGAGED_RECHECK_MS);
        return;
      }
      exitActivity();
    };
    dismissTimer.current = window.setTimeout(check, ACTIVITY_LINGER_MS);
  };

  const appendLog = (text: string, tone: LogTone = 'default') => {
    clearDismissTimer();
    clearLeaveTimer();
    setActivityPhase('open');
    logId.current += 1;
    const entry: LogEntry = {
      id: logId.current,
      time: clockTime(),
      text,
      tone,
    };
    setLogs((previous) => [...previous.slice(-(ACTIVITY_MAX_ENTRIES - 1)), entry]);
  };

  const notify = (message: string, tone: ToastTone = 'success') => {
    toastId.current += 1;
    setToast({ id: toastId.current, message, tone });
  };

  /** Read-only online check: official latest versions for all three servers. */
  const refreshLatestVersions = async () => {
    setVersionsChecking(true);
    try {
      setLatestVersions(await api.getLatestVersions());
    } catch (error) {
      const reason = errorText(error);
      const failed = { ok: false, version: '', error: reason };
      setLatestVersions({
        ok: false,
        error: reason,
        cn: failed,
        bilibili: failed,
        global: failed,
      });
    } finally {
      setVersionsChecking(false);
    }
  };

  /**
   * Upstream-backed incremental reminder. Best-effort and non-blocking:
   * network/context failures resolve to available:false and stay silent.
   */
  const refreshUpdateReminder = async () => {
    try {
      const reminder = await api.getUpdateReminder();
      setUpdateReminder(reminder && reminder.available ? reminder : null);
    } catch {
      // Never turn a reminder probe failure into an error dialog.
    }
  };

  /**
   * Read-only view of ww-manager's already-downloaded plan. It lets the deck
   * surface a real ready state (and manual apply) without ever inventing a
   * plan or writing into the update cache itself.
   */
  const refreshUpdatePlan = async () => {
    try {
      const plan = await api.getUpdatePlan();
      const usable = Boolean(plan && plan.available);
      setUpdatePlan(usable ? plan : null);
      if (!usable || !plan?.ready) setApplyConfirmOpen(false);
    } catch {
      setUpdatePlan(null);
      setApplyConfirmOpen(false);
    }
  };

  /** Launcher-managed backend / first-run state; only meaningful in the native app. */
  const refreshBackendInfo = async () => {
    if (api.mode !== 'native') return;
    try {
      setBackendInfo(await api.backendInfo());
    } catch {
      // Backend info is best-effort; the status error still explains what failed.
    }
  };

  const handleRunEvent = (event: RunEvent) => {
    if (event.kind === 'log' && event.text) {
      const tone = asLogTone(event.tone);
      appendLog(event.text, tone);
      // A child process can emit one final line just after its Tauri command
      // settled. Do not let that late success/warn line reopen a read-out
      // forever: restart the normal linger timer when no job is active.
      if (
        tone !== 'error' &&
        busyRef.current === null &&
        toolJobRef.current === null &&
        !backendBusyRef.current &&
        !runError
      ) {
        scheduleActivityDismiss();
      }
      return;
    }
    if (event.kind === 'stage' && event.stage && event.action === 'launch') {
      setBusy((previous) =>
        previous === null
          ? previous
          : {
              ...previous,
              stage: event.stage as LaunchStage,
              progress: event.progress ?? previous.progress,
            },
      );
    }
  };

  // Toast lifecycle: errors stay long enough to read; success fades sooner.
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(
      () => setToast(null),
      toast.tone === 'error' ? 5200 : 3600,
    );
    return () => window.clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    document.documentElement.classList.add('is-tauri');
  }, []);

  useEffect(() => {
    if (status.ok && status.server) setSelectedServer(status.server);
  }, [status.ok, status.server]);

  useEffect(() => {
    const identity = updatePlan?.available
      ? `${updatePlan.server}|${updatePlan.tier}|${updatePlan.targetVersion}|${updatePlan.predownload}`
      : '';
    if (identity !== planIdentityRef.current) {
      planIdentityRef.current = identity;
      setUpdatePlanDismissed(false);
    }
  }, [updatePlan]);

  useEffect(
    () => () => {
      if (dismissTimer.current !== null) window.clearTimeout(dismissTimer.current);
      if (leaveTimer.current !== null) window.clearTimeout(leaveTimer.current);
    },
    [],
  );

  // Official wallpaper pack: load status once and follow fetch progress.
  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    void api
      .wallpaperStatus()
      .then((next) => {
        if (cancelled) return;
        setWallpaperPack(next);
        if (api.mode === 'native') {
          const assets = packWallpapers(next.items);
          setOfficialWallpapers(assets.length > 0 ? assets : WALLPAPERS);
        }
      })
      .catch(() => {});
    void api
      .listenWallpaperEvents((progress) => {
        if (!cancelled) setWallpaperProgress(progress);
      })
      .then((dispose) => {
        if (cancelled) dispose();
        else unlisten = dispose;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      unlisten?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api]);

  // Custom local background: load saved settings and chosen images once.
  useEffect(() => {
    let cancelled = false;
    void api
      .backgroundStatus()
      .then((next) => {
        if (!cancelled) setBgStatus(next);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [api]);

  // Derive a palette for the current custom image on demand.
  useEffect(() => {
    if (bgSettings?.source !== 'custom') return;
    const id = wallpaper.current.id;
    if (!customPaths.has(id)) return;
    if (customThemes[id] || themeTriedRef.current.has(id)) return;
    themeTriedRef.current.add(id);
    let cancelled = false;
    void api
      .customBackgroundTheme(id)
      .then((theme) => {
        if (cancelled) return;
        setCustomThemes((previous) => (previous[id] ? previous : { ...previous, [id]: theme }));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [api, bgSettings?.source, wallpaper.current.id, customPaths, customThemes]);

  // Connect to the real host (or the browser-only demo adapter) on mount.
  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    let unlistenDownload: (() => void) | undefined;
    void refreshLatestVersions();
    void refreshUpdateReminder();
    void refreshUpdatePlan();
    void refreshBackendInfo();
    (async () => {
      try {
        unlisten = await api.listenRunEvents((event) => {
          if (!cancelled) handleRunEvent(event);
        });
        unlistenDownload = await api.listenDownloadEvents((progress) => {
          if (!cancelled) handleDownloadEvent(progress);
        });
      } catch (error) {
        if (!cancelled) {
          setStatusPhase('error');
          setStatus((previous) => ({
            ...previous,
            ok: false,
            error: `无法监听任务事件：${errorText(error)}`,
          }));
        }
      }
      try {
        const [nextStatus, nextCache] = await Promise.all([api.getStatus(), api.getCacheMode()]);
        if (cancelled) return;
        applyStatus(nextStatus);
        if (isCacheMode(nextCache)) setCacheMode(nextCache);
        setLiveMessage(nextStatus.ok ? '状态已读取，准备就绪' : '状态读取失败，请检查启动配置');
        void api
          .getPendingDownload()
          .then((pending) => {
            if (cancelled || !pending) return;
            setPendingDownload(pending);
            setResumePromptOpen(true);
          })
          .catch(() => {});
      } catch (error) {
        if (cancelled) return;
        const detail = errorText(error);
        setStatus({ ...EMPTY_STATUS, error: detail });
        setStatusPhase('error');
        setLiveMessage(`状态读取失败：${detail}`);
      }
    })();
    return () => {
      cancelled = true;
      unlisten?.();
      unlistenDownload?.();
    };
    // The adapter is stable for the app lifetime.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api]);

  const handleClearActivity = () => {
    clearDismissTimer();
    clearLeaveTimer();
    if (busy !== null || toolJob !== null) {
      setLogs([]);
      setRunError(false);
      setActivityPhase('closed');
      return;
    }
    if (logs.length === 0) {
      finishActivity();
      return;
    }
    exitActivity();
  };

  const handleLaunch = async (target: ServerId, options?: { forceDirect?: boolean }) => {
    const forceDirect = options?.forceDirect ?? false;
    if (launchLock.current || busy !== null || cacheSaving || killBusy || killConfirmOpen || hardToolJob) {
      return;
    }
    if (downloadActive && status.ok && status.server && target !== status.server) {
      notify('有下载正在进行：可以启动当前服务器；切换其他服务器请先让下载完成。', 'error');
      return;
    }
    launchLock.current = true;
    // Entering the game always wins: hide the reminder and, when an update
    // download is running, freeze it and keep its progress before launching.
    setUpdateReminderDismissed(true);
    setToolMenuOpen(false);
    let pausedUpdateForLaunch = false;
    let pausedPending: PendingDownload | null = null;
    if (toolJob === 'download' && downloadActive) {
      setLiveMessage('进入游戏前先暂停更新并保存进度…');
      const task = toolPromiseRef.current;
      try {
        let accepted = false;
        if (task) {
          // The worker may still be starting up (resume shows saved progress
          // immediately); retry briefly until pause_download accepts it or
          // the worker settles on its own.
          for (let attempt = 0; attempt < 40; attempt += 1) {
            accepted = await api.pauseDownload();
            if (accepted) break;
            const settled = await Promise.race([
              task.then(
                () => true,
                () => true,
              ),
              wait(75).then(() => false),
            ]);
            if (settled) break;
          }
          await task.catch(() => {});
        } else {
          accepted = await api.pauseDownload();
        }
        pausedUpdateForLaunch = accepted;
        if (accepted) {
          pausedPending = await api.getPendingDownload().catch(() => null);
          if (pausedPending) setPendingDownload(pausedPending);
        }
      } catch {
        // Pausing is best-effort; never block entering the game on it.
      }
    }
    operationActiveRef.current = true;
    if (resumePromptOpen) setResumePromptOpen(false);

    const targetName = serverById(target)?.name ?? target;
    clearDismissTimer();
    clearLeaveTimer();
    setRunError(false);
    setLogs([]);
    setActivityPhase('open');
    if (pausedUpdateForLaunch) {
      appendLog(
        pausedPending
          ? '[提示] 更新已暂停，进度已保留；随后启动游戏。'
          : '[提示] 更新已暂停；随后启动游戏。',
        'warn',
      );
    }
    busyRef.current = { server: target, stage: 'checking', progress: 8 };
    setBusy(busyRef.current);
    setLiveMessage(
      forceDirect
        ? `正在跳过辅助工具，直接启动${targetName}`
        : `正在检查游戏环境，准备${target === status.server ? '启动' : '切换后启动'}${targetName}`,
    );
    const pausedSuffix = pausedUpdateForLaunch
      ? pausedPending
        ? ' · 更新已暂停，进度已保留'
        : ' · 更新已暂停'
      : '';

    let succeeded = false;
    try {
      const result = await api.launch({
        target,
        onlySwitch,
        forceVerify,
        cacheMode,
        forceDirect,
      });
      if (result.status) applyStatus(result.status);
      if (result.ok) {
        succeeded = true;
        const successMessage = `${result.message}${pausedSuffix}`;
        setLiveMessage(successMessage);
        notify(successMessage, 'success');
        setBusy((previous) =>
          previous === null ? previous : { ...previous, stage: 'done', progress: 100 },
        );
        await wait(DONE_BEAT_MS);
      } else {
        setRunError(true);
        setLiveMessage(`${result.message} 运行记录已保留，可查看或清空。`);
        notify(`${result.message} 运行记录已保留`, 'error');
        if (result.alert) {
          setLaunchAlert(result.alert);
          setLaunchAlertTarget(target);
        }
        if (pausedUpdateForLaunch && pausedPending) setResumePromptOpen(true);
      }
    } catch (error) {
      const reason = errorText(error);
      appendLog(`[错误] ${reason}`, 'error');
      setRunError(true);
      setLiveMessage(`${reason}，运行记录已保留，可查看或清空。`);
      notify(`${reason} · 运行记录已保留`, 'error');
      if (pausedUpdateForLaunch && pausedPending) setResumePromptOpen(true);
    } finally {
      busyRef.current = null;
      setBusy(null);
      launchLock.current = false;
      clearDownloadIfOwned();
      operationActiveRef.current =
        toolJobRef.current !== null || cacheSaving || killBusy || killConfirmOpen || resumeBusy;
      if (succeeded) scheduleActivityDismiss();
      void refreshBackendInfo();
      void refreshUpdateReminder();
      void refreshUpdatePlan();
    }
  };

  const handleDirectLaunchFromAlert = async () => {
    if (!launchAlertTarget || launchAlertBusy) return;
    const target = launchAlertTarget;
    setLaunchAlertBusy(true);
    setLaunchAlert(null);
    setLaunchAlertTarget(null);
    try {
      await handleLaunch(target, { forceDirect: true });
    } finally {
      setLaunchAlertBusy(false);
    }
  };

  const handleResumeDownload = async () => {
    if (resumeBusy || runLock.current || operationActiveRef.current || !pendingDownload) return;
    const saved = pendingDownload;
    runLock.current = true;
    operationActiveRef.current = true;
    setResumeBusy(true);
    setResumePromptOpen(false);

    const isCacheOnly = saved.action === 'incremental-download';
    clearDismissTimer();
    clearLeaveTimer();
    setRunError(false);
    setLogs([]);
    setActivityPhase('open');
    toolJobRef.current = isCacheOnly ? 'download' : 'verify';
    setToolJob(toolJobRef.current);
    setLiveMessage(`正在继续${saved.label || '上次的下载'}…`);
    downloadVisibleRef.current = true;
    publishDownload({
      ...saved.progress,
      downloading: true,
      speedBps: 0,
      updatedAtMs: Date.now(),
    });

    let succeeded = false;
    try {
      const result = await api.resumeDownload();
      if (result.status) applyStatus(result.status);
      if (result.paused) {
        const pending = await api.getPendingDownload().catch(() => null);
        if (pending) setPendingDownload(pending);
        const message = result.message || '更新已暂停，进度已保留';
        setLiveMessage(message);
        notify(message, 'success');
      } else if (result.ok) {
        succeeded = true;
        setPendingDownload(null);
        setLiveMessage(result.message);
        notify(result.message, 'success');
        await wait(DONE_BEAT_MS);
      } else {
        setRunError(true);
        setLiveMessage(`${result.message} 运行记录已保留，可查看或清空。`);
        notify(`${result.message} 运行记录已保留`, 'error');
        if (result.alert) setLaunchAlert(result.alert);
      }
    } catch (error) {
      const reason = errorText(error);
      appendLog(`[错误] ${reason}`, 'error');
      setRunError(true);
      setLiveMessage(`${reason}，运行记录已保留，可查看或清空。`);
      notify(`${reason} · 运行记录已保留`, 'error');
    } finally {
      setToolJob(null);
      toolJobRef.current = null;
      runLock.current = false;
      setResumeBusy(false);
      downloadVisibleRef.current = false;
      publishDownload(null);
      operationActiveRef.current = busy !== null || cacheSaving || killBusy || killConfirmOpen;
      if (!succeeded) {
        void api
          .getPendingDownload()
          .then((pending) => setPendingDownload(pending))
          .catch(() => {});
      }
      if (succeeded) scheduleActivityDismiss();
      void refreshUpdateReminder();
      void refreshUpdatePlan();
    }
  };

  const handleDiscardPendingDownload = async () => {
    if (resumeBusy) return;
    setResumeBusy(true);
    try {
      await api.discardPendingDownload();
      setPendingDownload(null);
      setResumePromptOpen(false);
      setLiveMessage('已丢弃上次保存的下载进度');
      notify('已丢弃上次保存的下载进度', 'success');
    } catch (error) {
      notify(`丢弃下载进度失败：${errorText(error)}`, 'error');
    } finally {
      setResumeBusy(false);
    }
  };

  const startToolJob = async (kind: ToolJobKind, fromApplyConfirmation = false) => {
    if (runLock.current || (operationActiveRef.current && !fromApplyConfirmation)) return;
    runLock.current = true;
    const opening =
      kind === 'verify'
        ? '准备校验游戏文件…'
        : kind === 'download'
          ? '准备下载增量更新包…'
          : '准备应用已下载的增量包…';

    if (resumePromptOpen) setResumePromptOpen(false);
    setOpenTool(null);
    setToolMenuOpen(false);
    setApplyConfirmOpen(false);
    clearDismissTimer();
    clearLeaveTimer();
    setRunError(false);
    setLogs([]);
    setActivityPhase('open');
    setToolJob(kind);
    toolJobRef.current = kind;
    downloadVisibleRef.current = false;
    publishDownload(null);
    setLiveMessage(opening);

    let succeeded = false;
    try {
      const result =
        kind === 'verify'
          ? await api.runSync()
          : await api.runIncremental({ mode: kind, confirmed: kind === 'apply' });
      if (result.status) applyStatus(result.status);
      if (result.paused) {
        const pending = await api.getPendingDownload().catch(() => null);
        setPendingDownload(pending);
        const message = result.message || '更新已暂停，进度已保留';
        setLiveMessage(message);
        notify(message, 'success');
      } else if (result.ok) {
        succeeded = true;
        if (kind === 'download') setPendingDownload(null);
        setLiveMessage(result.message);
        notify(result.message, 'success');
        await wait(DONE_BEAT_MS);
      } else {
        const cancelled = (result.message ?? '').startsWith('已取消');
        if (cancelled) {
          setLiveMessage(result.message);
          notify(result.message, 'success');
        } else {
          setRunError(true);
          setLiveMessage(`${result.message} 运行记录已保留，可查看或清空。`);
          notify(`${result.message} 运行记录已保留`, 'error');
        }
      }
    } catch (error) {
      const reason = errorText(error);
      appendLog(`[错误] ${reason}`, 'error');
      setRunError(true);
      setLiveMessage(`${reason}，运行记录已保留，可查看或清空。`);
      notify(`${reason} · 运行记录已保留`, 'error');
    } finally {
      setToolJob(null);
      toolJobRef.current = null;
      runLock.current = false;
      downloadVisibleRef.current = false;
      publishDownload(null);
      void api.getPendingDownload().then(setPendingDownload).catch(() => {});
      if (succeeded) scheduleActivityDismiss();
      void refreshUpdateReminder();
      void refreshUpdatePlan();
    }
  };

  const handleSetupFinished = () => {
    setSetupRequested(false);
    setSetupDismissed(true);
    void api
      .backgroundStatus()
      .then(applyBackgroundStatus)
      .catch(() => {});
    void refreshBackendInfo();
    void (async () => {
      try {
        applyStatus(await api.getStatus());
      } catch {
        // The regular status panel already shows the error if this fails.
      }
    })();
    void refreshLatestVersions();
    void refreshUpdateReminder();
    void refreshUpdatePlan();
  };

  const handleBackendUpdate = async () => {
    if (backendBusyRef.current || busyRef.current !== null || toolJobRef.current !== null) return;
    setBackendBusy('update');
    backendBusyRef.current = true;
    clearDismissTimer();
    clearLeaveTimer();
    setRunError(false);
    setLogs([]);
    setActivityPhase('open');
    setLiveMessage('正在更新 ww-manager…');
    try {
      const next = await api.backendUpdate();
      setBackendInfo(next);
      const message = next.version ? `ww-manager 已更新到 ${next.version}` : 'ww-manager 已更新';
      setLiveMessage(message);
      notify(message, 'success');
      try {
        applyStatus(await api.getStatus());
      } catch {
        // Status refresh is best-effort after an upgrade.
      }
      scheduleActivityDismiss();
    } catch (error) {
      const reason = errorText(error);
      if (reason.startsWith('已取消')) {
        setLiveMessage(reason);
        notify(reason, 'success');
      } else {
        appendLog(`[错误] ${reason}`, 'error');
        setRunError(true);
        setLiveMessage(`更新 ww-manager 失败：${reason}`);
        notify(`更新 ww-manager 失败：${reason}`, 'error');
      }
    } finally {
      backendBusyRef.current = false;
      setBackendBusy(null);
    }
  };

  const applyWallpaperPack = (next: WallpaperPackStatus) => {
    setWallpaperPack(next);
    if (api.mode === 'native') {
      const assets = packWallpapers(next.items);
      setOfficialWallpapers(assets.length > 0 ? assets : WALLPAPERS);
    }
  };

  const applyBackgroundStatus = (next: BackgroundStatus) => {
    setBgStatus(next);
    setCustomThemes({});
    themeTriedRef.current.clear();
  };

  const handleBackgroundSource = async (source: BackgroundSource) => {
    try {
      applyBackgroundStatus(await api.setBackgroundSource(source));
    } catch (error) {
      notify(`切换背景来源失败：${errorText(error)}`, 'error');
    }
  };

  const handlePickBackgroundDir = async () => {
    if (backgroundBusy) return;
    setBackgroundBusy(true);
    try {
      const next = await api.pickBackgroundDir();
      if (!next) return;
      applyBackgroundStatus(next);
      notify(`已选择自定义目录（${next.images.length} 张图片）`, 'success');
    } catch (error) {
      notify(`选择自定义背景目录失败：${errorText(error)}`, 'error');
    } finally {
      setBackgroundBusy(false);
    }
  };

  const handlePickBackgroundFile = async () => {
    if (backgroundBusy) return;
    setBackgroundBusy(true);
    try {
      const next = await api.pickBackgroundFile();
      if (!next) return;
      applyBackgroundStatus(next);
      notify(`已选择自定义背景图片${next.images[0] ? `：${next.images[0].name}` : ''}`, 'success');
    } catch (error) {
      notify(`选择自定义背景图片失败：${errorText(error)}`, 'error');
    } finally {
      setBackgroundBusy(false);
    }
  };

  const handleClearCustomBackground = async () => {
    if (backgroundBusy) return;
    setBackgroundBusy(true);
    try {
      applyBackgroundStatus(await api.clearCustomBackground());
      notify('已清除自定义背景', 'success');
    } catch (error) {
      notify(`清除自定义背景失败：${errorText(error)}`, 'error');
    } finally {
      setBackgroundBusy(false);
    }
  };

  const handleBackgroundRotation = async (
    mode: BackgroundRotationMode,
    intervalSeconds: number,
  ) => {
    try {
      setBgStatus(await api.setBackgroundRotation(mode, intervalSeconds));
    } catch (error) {
      notify(`更新轮播设置失败：${errorText(error)}`, 'error');
    }
  };

  const handleWallpaperFetch = async () => {
    if (wallpaperBusy) return;
    setWallpaperBusy(true);
    setWallpaperProgress(null);
    try {
      const next = await api.wallpaperFetch();
      applyWallpaperPack(next);
      if (next.ok) {
        notify(
          next.installedCount > 0
            ? `壁纸包已就绪（${next.installedCount}/${next.totalCount}）`
            : '壁纸包没有新增内容',
          next.complete ? 'success' : 'error',
        );
      } else if (next.error) {
        notify(`拉取壁纸失败：${next.error}`, 'error');
      }
    } catch (error) {
      const reason = errorText(error);
      if (reason.includes('已取消')) {
        setLiveMessage('已取消拉取官方壁纸包');
        notify('已取消拉取官方壁纸包', 'success');
      } else {
        notify(`拉取壁纸失败：${reason}`, 'error');
      }
    } finally {
      setWallpaperBusy(false);
    }
  };

  const handleWallpaperRemove = async () => {
    if (wallpaperBusy) return;
    setWallpaperBusy(true);
    try {
      const next = await api.wallpaperRemove();
      applyWallpaperPack(next);
      notify('已删除已下载的壁纸包', 'success');
    } catch (error) {
      notify(`删除壁纸失败：${errorText(error)}`, 'error');
    } finally {
      setWallpaperBusy(false);
    }
  };

  const handleCancelJob = async () => {
    try {
      const ok = await api.cancelJob();
      if (!ok) notify('当前没有正在运行的任务', 'error');
      else setLiveMessage('正在取消任务…');
    } catch (error) {
      notify(`取消失败：${errorText(error)}`, 'error');
    }
  };

  const handleTierSelect = async (tier: string) => {
    if (packJobActive || operationActiveRef.current) return;
    setPackJob('tier');
    setLiveMessage(`正在切换画质档位：${tier.toUpperCase()}…`);
    try {
      const result = await api.runTierSwitch({ tier });
      if (result.status) applyStatus(result.status);
      if (result.ok) {
        notify(result.message || '画质档位已切换', 'success');
        setTierDialogOpen(false);
      } else {
        const cancelled = (result.message ?? '').startsWith('已取消');
        setLiveMessage(result.message || '切换画质档位失败');
        notify(result.message || '切换画质档位失败', cancelled ? 'success' : 'error');
      }
    } catch (error) {
      notify(`切换画质档位失败：${errorText(error)}`, 'error');
    } finally {
      setPackJob(null);
      clearDownloadIfOwned();
      void api.getPendingDownload().then(setPendingDownload).catch(() => {});
      void refreshUpdateReminder();
      void refreshUpdatePlan();
    }
  };

  const handleGameDownload = async (server: ServerId, tier: string) => {
    if (packJobActive || operationActiveRef.current) return;
    setPackJob('game-download');
    setLiveMessage(`正在下载游戏本体：${server} · ${tier.toUpperCase()}…`);
    try {
      const result = await api.runGameDownload({ server, tier });
      if (result.status) applyStatus(result.status);
      if (result.ok) {
        notify(result.message || '游戏本体下载完成', 'success');
        setGameDownloadOpen(false);
      } else {
        const cancelled = (result.message ?? '').startsWith('已取消');
        setLiveMessage(result.message || '下载游戏失败');
        notify(result.message || '下载游戏失败', cancelled ? 'success' : 'error');
      }
      void refreshBackendInfo();
      void refreshLatestVersions();
    } catch (error) {
      notify(`下载游戏失败：${errorText(error)}`, 'error');
    } finally {
      setPackJob(null);
      clearDownloadIfOwned();
    }
  };

  const handleBackendCheck = async () => {
    if (backendChecking || backendBusyRef.current) return;
    setBackendChecking(true);
    setBackendError(null);
    try {
      const next = await api.backendInfo();
      setBackendInfo(next);
      if (next.updateAvailable && next.latestVersion) {
        notify(`ww-manager 有新版本 ${next.latestVersion}`, 'success');
      } else {
        notify(next.version ? `ww-manager ${next.version} 已是最新` : '未检测到 ww-manager', 'success');
      }
    } catch (error) {
      const reason = errorText(error);
      setBackendError(reason);
      notify(`检查更新失败：${reason}`, 'error');
    } finally {
      setBackendChecking(false);
    }
  };

  const handleOpenGithub = async () => {
    try {
      const result = await api.systemAction('github');
      if (!result.ok) notify(result.message, 'error');
    } catch (error) {
      notify(`打开 GitHub 失败：${errorText(error)}`, 'error');
    }
  };

  const handleRefresh = async () => {
    if (refreshing || operationActiveRef.current) return;
    setRefreshing(true);
    void refreshLatestVersions();
    setLiveMessage('正在刷新当前状态');
    try {
      const next = await api.getStatus();
      applyStatus(next);
      if (next.ok) {
        setLiveMessage('当前状态已刷新');
        notify('状态已刷新', 'success');
      } else {
        const detail = next.error ?? '未能读取状态';
        setLiveMessage(`状态读取失败：${detail}`);
        notify(`状态读取失败：${detail}`, 'error');
      }
    } catch (error) {
      const detail = errorText(error);
      setLiveMessage(`状态读取失败：${detail}`);
      notify(`状态读取失败：${detail}`, 'error');
    } finally {
      setRefreshing(false);
      void refreshUpdateReminder();
      void refreshUpdatePlan();
    }
  };

  const handleCacheChange = async (mode: CacheMode) => {
    if (cacheSaving || operationActiveRef.current || mode === cacheMode) return;
    setCacheSaving(true);
    setLiveMessage('正在保存国际服缓存策略…');
    try {
      const result = await api.setCacheMode(mode);
      if (isCacheMode(result.mode)) setCacheMode(result.mode);
      if (result.warning) {
        setLiveMessage(result.warning);
        notify(result.warning, 'error');
      } else {
        setLiveMessage(`国际服缓存策略已保存为「${CACHE_LABEL[result.mode]}」`);
      }
    } catch (error) {
      const reason = errorText(error);
      setLiveMessage(`保存缓存策略失败：${reason}`);
      notify(`保存缓存策略失败：${reason}`, 'error');
    } finally {
      setCacheSaving(false);
    }
  };

  const handleCacheModeFromSettings = (mode: CacheMode) => {
    setCacheMode(mode);
    setLiveMessage(`国际服缓存策略已同步为「${CACHE_LABEL[mode]}」`);
  };

  const handleSystemAction = async (
    action: 'open-dir' | 'config' | 'force-kill' | 'pick-game-dir',
  ) => {
    if (action === 'pick-game-dir') {
      if (operationActiveRef.current) {
        notify('任务正在进行中，请等待完成后再修改游戏目录。', 'error');
        return;
      }
      try {
        const picked = await api.pickGameDir();
        if (!picked) return;
        const next = await api.setGameDir(picked.path);
        setBackendInfo(next);
        setLiveMessage(`游戏目录已更新：${next.gameDir ?? picked.path}`);
        notify('游戏目录已更新', 'success');
        try {
          applyStatus(await api.getStatus());
        } catch {
          // Keep the newly saved directory even when the status probe fails.
        }
      } catch (error) {
        notify(`修改游戏目录失败：${errorText(error)}`, 'error');
      }
      return;
    }
    if (action === 'force-kill') {
      if (operationActiveRef.current) {
        notify('任务正在进行中，请等待完成后再结束游戏。', 'error');
        return;
      }
      setKillConfirmOpen(true);
      return;
    }
    try {
      const result = await api.systemAction(action);
      if (result.ok) {
        setLiveMessage(result.message);
        if (api.mode === 'preview') notify(result.message, 'success');
      } else {
        setLiveMessage(result.message);
        notify(result.message, 'error');
      }
    } catch (error) {
      notify(`操作失败：${errorText(error)}`, 'error');
    }
  };

  const handleForceKill = async () => {
    if (killBusy) return;
    setKillBusy(true);
    try {
      const result = await api.forceKill();
      setKillConfirmOpen(false);
      setLiveMessage(result.message);
      notify(result.message, result.ok ? 'success' : 'error');
    } catch (error) {
      setKillConfirmOpen(false);
      notify(`强制结束失败：${errorText(error)}`, 'error');
    } finally {
      setKillBusy(false);
    }
  };

  const handleWindowAction = async (action: WindowAction) => {
    if (!isTauriRuntime()) {
      notify(
        action === 'minimize'
          ? '浏览器预览中，最小化按钮仅作展示；打开桌面成品后可用。'
          : '浏览器预览中，关闭按钮仅作展示；打开桌面成品后可用。',
        'success',
      );
      return;
    }
    try {
      const appWindow = getCurrentWindow();
      if (action === 'minimize') await appWindow.minimize();
      else await appWindow.close();
    } catch {
      notify('窗口操作未完成，请再试一次。', 'error');
    }
  };

  /** Let handleLaunch await whichever long task owns the download. */
  const trackToolTask = (task: Promise<void>) => {
    toolPromiseRef.current = task;
    void task.finally(() => {
      if (toolPromiseRef.current === task) toolPromiseRef.current = null;
    });
  };

  const handleUpdateReminderStart = () => {
    setUpdateReminderDismissed(true);
    trackToolTask(startToolJob('download'));
  };

  const handleUpdateReminderLater = () => {
    setUpdateReminderDismissed(true);
    setLiveMessage('已稍后提醒本次更新，可从启动按钮上方恢复，也可在工具里手动处理更新');
  };

  const handlePlanLater = () => {
    setUpdatePlanDismissed(true);
    setLiveMessage('已收起安装提醒，更新内容仍保存在本机，可从启动按钮上方恢复');
    notify('已稍后安装，更新内容仍保留在本机', 'success');
  };

  const handlePlanInstallRequest = () => {
    if (runLock.current || operationActiveRef.current || !updatePlan?.ready) return;
    setApplyConfirmOpen(true);
  };

  const handleApplyConfirm = () => {
    if (
      !updatePlan?.ready ||
      runLock.current ||
      toolJobRef.current !== null ||
      busyRef.current !== null ||
      cacheSaving ||
      killBusy ||
      killConfirmOpen ||
      resumeBusy
    ) {
      setApplyConfirmOpen(false);
      return;
    }
    setApplyConfirmOpen(false);
    setUpdatePlanDismissed(false);
    trackToolTask(startToolJob('apply', true));
  };

  const handleApplyCancel = () => {
    if (toolJobRef.current === null) setApplyConfirmOpen(false);
  };

  const handleToolOpen = (tool: ToolId) => {
    setToolMenuOpen(false);
    setOpenTool(tool);
  };

  const handleToolClose = () => {
    setOpenTool(null);
    window.requestAnimationFrame(() => utilityToggleRef.current?.focus());
  };

  const handleOpenSetup = () => {
    setOpenTool(null);
    setSetupRequested(true);
    setSetupDismissed(false);
  };

  const handleSelectServer = (server: ServerId) => {
    if (
      launchLock.current ||
      busy !== null ||
      cacheSaving ||
      hardToolJob ||
      killBusy ||
      killConfirmOpen ||
      applyConfirmOpen
    ) {
      return;
    }
    setSelectedServer(server);
  };

  const handleLaunchSelected = () => {
    if (!selectedServer) return;
    void handleLaunch(selectedServer);
  };

  const showActivity = logs.length > 0 && activityPhase !== 'closed';
  const activityStatus: ActivityStatus = runError ? 'error' : running ? 'running' : 'done';
  // Cache-only downloads never disable the launch buttons. The native close
  // path is handled by Rust's CloseRequested hook, which stops the child and
  // saves the checkpoint immediately instead of refusing to close.
  const deckLocked =
    busy !== null ||
    hardToolJob ||
    cacheSaving ||
    killBusy ||
    killConfirmOpen ||
    applyConfirmOpen ||
    backendUpdating ||
    packJobActive;
  const auxLocked = deckLocked || downloadActive || resumeBusy;
  const resumePromptVisible = pendingDownload !== null && resumePromptOpen && !download;
  const flowBlocked =
    busy !== null ||
    toolJob !== null ||
    openTool !== null ||
    launchAlert !== null ||
    killConfirmOpen ||
    applyConfirmOpen;
  const updatePlanVisible = Boolean(
    updatePlan?.available &&
      updatePlan.ready &&
      !updatePlanDismissed &&
      download === null &&
      !resumePromptVisible &&
      !showActivity &&
      !flowBlocked,
  );
  const utilityDisabled = auxLocked || cacheSaving;
  const utilityOpen = toolMenuOpen && !utilityDisabled;

  const selectedName = serverById(selectedServer)?.name ?? '未选择服务器';
  const chips: TideChip[] = [];
  if (pendingDownload && !resumePromptOpen && busy === null && toolJob === null && download === null) {
    const savedPercent = progressPercent(pendingDownload.progress).toFixed(1);
    const updating = pendingDownload.action === 'incremental-download';
    chips.push({
      key: 'resume',
      label: `${updating ? '继续更新' : '继续下载'} · ${savedPercent}%`,
      title: '打开已保存的下载断点',
      icon: 'resume',
      onClick: () => setResumePromptOpen(true),
    });
  }
  if (
    updatePlan?.available &&
    updatePlan.ready &&
    updatePlanDismissed &&
    busy === null &&
    toolJob === null &&
    download === null
  ) {
    chips.push({
      key: 'ready',
      label: `安装更新 ${updatePlan.targetVersion || '新版本'}`,
      title: '打开已下载的更新',
      icon: 'ready',
      onClick: () => setUpdatePlanDismissed(false),
    });
  }

  let launchMeta: string;
  if (busy) {
    launchMeta = '正在准备游戏环境 · 若辅助工具无响应会弹出保护提示';
  } else if (onlySwitch) {
    launchMeta = '只切换，不启动游戏 · 已下载的更新与进度仍会保留';
  } else if (download) {
    const currentName = serverById(status.server)?.name ?? '当前服务器';
    launchMeta =
      status.ok && selectedServer !== status.server
        ? `更新进行中 · 可先启动${currentName}；切换其他服请等下载完成`
        : '更新进行中 · 进入游戏会先暂停更新并保留进度';
  } else if (pendingDownload) {
    launchMeta = `更新已暂停 · 已保存 ${progressPercent(pendingDownload.progress).toFixed(1)}% · 可先进入游戏或稍后继续`;
  } else if (updateReminder && updateReminderDismissed) {
    launchMeta = `${updateReminder.isPredownload ? '预下载已开放' : `有可用更新 ${updateReminder.targetVersion}`} · 可从启动按钮左侧菜单处理，仍可直接进入游戏`;
  } else if (updateReminder && !updateReminderDismissed) {
    launchMeta = `${updateReminder.isPredownload ? '预下载已开放' : `有可用更新 ${updateReminder.targetVersion}`} · 可直接进入游戏，无需等待下载`;
  } else if (updatePlan?.available && updatePlan.ready) {
    launchMeta = `更新 ${updatePlan.targetVersion} 已就绪 · 可先进入游戏，稍后安装`;
  } else if (status.ok && selectedServer && selectedServer !== status.server) {
    launchMeta = `将${onlySwitch ? '只切换' : '切换并启动'}${selectedName} · 原当前服不受影响`;
  } else if (forceVerify) {
    launchMeta = '启动前会强制全量校验 · 已下载的更新仍会保留';
  } else {
    launchMeta = '启动后自动记录运行状态 · 更新永远不会锁住进入游戏';
  }

  const gameMissing =
    api.mode === 'native' && backendInfo !== null && backendInfo.installed && !backendInfo.gameExe;

  return (
    <div
      className="tide-root"
      style={wallpaperStyle(displayWallpaper.theme)}
      data-wallpaper-id={wallpaper.current.id}
      data-wallpaper-position={wallpaper.position}
      data-wallpaper-paused={wallpaper.paused ? 'true' : 'false'}
      data-cache-mode={cacheMode}
    >
      <div className="tide-stage">
        <FullBleedBackdrop
          current={displayWallpaper}
          previous={wallpaper.previous}
          transitionKey={wallpaper.transitionKey}
        />
        <TitleBar
          onWindowAction={handleWindowAction}
          mode={api.mode}
          connection={statusPhase}
          toolVersion={status.ok ? status.toolVersion : undefined}
          connectionDetail={status.error}
          hasBackendUpdate={Boolean(backendInfo?.updateAvailable)}
          backendBusy={backendUpdating}
          onOpenBackend={() => {
            setBackendError(null);
            setBackendDialogOpen(true);
            void refreshBackendInfo();
          }}
        />
        <main className="tide-main" aria-busy={running}>
          <TideWallpaperControls
            current={displayWallpaper}
            position={wallpaper.position}
            total={wallpaper.total}
            paused={wallpaper.paused}
            mode={bgSettings?.rotationMode ?? 'interval'}
            onPrevious={wallpaper.goPrevious}
            onNext={wallpaper.goNext}
            onTogglePause={wallpaper.togglePaused}
            onOpenPack={() => setWallpaperDialogOpen(true)}
          />
          <TideRail
            logs={logs}
            activityStatus={activityStatus}
            showActivity={showActivity}
            activityLeaving={activityPhase === 'leaving'}
            download={download}
            pendingDownload={pendingDownload}
            resumeOpen={resumePromptOpen}
            resumeBusy={resumeBusy}
            plan={updatePlan}
            planVisible={updatePlanVisible}
            status={status}
            statusPhase={statusPhase}
            gameMissing={gameMissing}
            reminder={updateReminder}
            latestVersions={latestVersions}
            versionsChecking={versionsChecking}
            refreshing={refreshing}
            busy={busy}
            selectedName={selectedName}
            onlySwitch={onlySwitch}
            disabledForAux={utilityDisabled}
            cacheSaving={cacheSaving}
            onRefresh={() => void handleRefresh()}
            onClearActivity={handleClearActivity}
            onResumeContinue={() => trackToolTask(handleResumeDownload())}
            onResumeLater={() => setResumePromptOpen(false)}
            onResumeDiscard={() => void handleDiscardPendingDownload()}
            onPlanInstall={handlePlanInstallRequest}
            onPlanLater={handlePlanLater}
            onTierClick={() => setTierDialogOpen(true)}
            onCancelDownload={() => void handleCancelJob()}
          />

          <TideHelm
            currentServer={status.ok ? status.server : ''}
            selectedServer={selectedServer || 'cn'}
            busy={busy}
            onlySwitch={onlySwitch}
            status={status}
            latestVersions={latestVersions}
            versionsChecking={versionsChecking}
            locked={deckLocked}
            utilityDisabled={utilityDisabled}
            utilityOpen={utilityOpen}
            utilityToggleRef={utilityToggleRef}
            chips={utilityOpen ? [] : chips}
            launchMeta={launchMeta}
            reminder={updateReminder?.available ? updateReminder : null}
            reminderDismissed={updateReminderDismissed}
            predownloadDisabled={auxLocked || backendUpdating}
            gameMissing={gameMissing}
            onReminderStart={handleUpdateReminderStart}
            onReminderLater={handleUpdateReminderLater}
            onGameDownload={() => setGameDownloadOpen(true)}
            onSelectServer={handleSelectServer}
            onLaunch={handleLaunchSelected}
            onToggleUtility={() => setToolMenuOpen((open) => !open)}
          />

          <TideUtilityPanel
            open={utilityOpen}
            disabled={utilityDisabled}
            panelRef={utilityPanelRef}
            utilityToggleRef={utilityToggleRef}
            cacheMode={cacheMode}
            cacheSaving={cacheSaving}
            onlySwitch={onlySwitch}
            forceVerify={forceVerify}
            runtimeSupported={runtimeSupported}
            gameMissing={gameMissing}
            onClose={() => setToolMenuOpen(false)}
            onToolOpen={handleToolOpen}
            onCacheChange={(mode) => void handleCacheChange(mode)}
            onOnlySwitchChange={setOnlySwitch}
            onForceVerifyChange={setForceVerify}
            onSystemAction={(action) => void handleSystemAction(action)}
          />
        </main>
      </div>

      {openTool && (
        <ToolDialog
          key={openTool}
          tool={openTool}
          api={api}
          onClose={handleToolClose}
          onCacheModeChange={handleCacheModeFromSettings}
          onStartToolJob={(kind) => trackToolTask(startToolJob(kind))}
          onOpenSetup={handleOpenSetup}
        />
      )}

      {launchAlert && (
        <LaunchAlertDialog
          alert={launchAlert}
          busy={launchAlertBusy}
          onDirectLaunch={() => void handleDirectLaunchFromAlert()}
          onClose={() => {
            if (!launchAlertBusy) {
              setLaunchAlert(null);
              setLaunchAlertTarget(null);
            }
          }}
        />
      )}

      {killConfirmOpen && (
        <ConfirmDialog
          title="强制结束游戏？"
          description="将强制结束 Wuthering Waves 与 Client-Win64-Shipping 进程。未保存的游戏进度可能丢失，请确认游戏已妥善退出。"
          confirmLabel="强制结束"
          busyLabel="正在结束…"
          busy={killBusy}
          onConfirm={() => void handleForceKill()}
          onCancel={() => {
            if (!killBusy) setKillConfirmOpen(false);
          }}
        />
      )}

      {applyConfirmOpen && updatePlan?.ready && (
        <ConfirmDialog
          title={`安装 ${updatePlan.targetVersion} 增量更新？`}
          description={
            updatePlan.predownload
              ? '这是已下载的预下载计划。正式版本开放前通常不应安装；请在维护/正式上线后、并确认游戏完全关闭时再继续。安装会修改现有游戏文件，过程中请保持网络与电源可用。'
              : '将把已下载的增量更新写入游戏文件。请确认游戏已经完全关闭；安装完成后建议再运行一次「校验修复」。'
          }
          confirmLabel="确认安装更新"
          busyLabel="正在安装…"
          busy={false}
          onConfirm={handleApplyConfirm}
          onCancel={handleApplyCancel}
        />
      )}

      {backendDialogOpen && (
        <BackendDialog
          info={backendInfo}
          busy={backendUpdating}
          checking={backendChecking}
          error={backendError}
          onCheck={() => void handleBackendCheck()}
          onUpdate={() => void handleBackendUpdate()}
          onCancel={() => void handleCancelJob()}
          onGithub={() => void handleOpenGithub()}
          onClose={() => setBackendDialogOpen(false)}
        />
      )}

      {tierDialogOpen && (
        <TierDialog
          api={api}
          activeTier={status.tier}
          busy={packJob === 'tier'}
          disabled={auxLocked}
          progress={download?.action === 'resource-tier' ? download : null}
          onClose={() => setTierDialogOpen(false)}
          onSelect={(tier) => void handleTierSelect(tier)}
          onCancel={() => void handleCancelJob()}
        />
      )}

      {gameDownloadOpen && (
        <GameDownloadDialog
          api={api}
          defaultServer={selectedServer || (status.ok ? status.server : '')}
          defaultTier={status.tier || 'sd'}
          busy={packJob === 'game-download'}
          progress={download?.action === 'game-download' ? download : null}
          onClose={() => setGameDownloadOpen(false)}
          onConfirm={(server, tier) => void handleGameDownload(server, tier)}
          onCancel={() => void handleCancelJob()}
        />
      )}

      {wallpaperDialogOpen && (
        <WallpaperPackDialog
          pack={wallpaperPack}
          progress={wallpaperProgress}
          busy={wallpaperBusy}
          onClose={() => setWallpaperDialogOpen(false)}
          onFetch={() => void handleWallpaperFetch()}
          onCancel={() => void handleCancelJob()}
          onRemove={() => void handleWallpaperRemove()}
          background={bgStatus}
          backgroundBusy={backgroundBusy}
          onBackgroundSource={(source) => void handleBackgroundSource(source)}
          onPickBackgroundDir={() => void handlePickBackgroundDir()}
          onPickBackgroundFile={() => void handlePickBackgroundFile()}
          onClearCustomBackground={() => void handleClearCustomBackground()}
          onBackgroundRotation={(mode, seconds) => void handleBackgroundRotation(mode, seconds)}
        />
      )}

      {api.mode === 'native' &&
        backendInfo !== null &&
        (setupRequested ||
          (!setupDismissed && (!backendInfo.installed || !backendInfo.gameDir))) && (
          <SetupDialog
            api={api}
            info={backendInfo}
            onInfoChange={setBackendInfo}
            onBackgroundChange={applyBackgroundStatus}
            onWallpaperPackChange={applyWallpaperPack}
            onFinished={handleSetupFinished}
            onClose={() => {
              setSetupRequested(false);
              setSetupDismissed(true);
            }}
          />
        )}

      <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {liveMessage}
      </p>

      <TideToast toast={toast} />
    </div>
  );
}

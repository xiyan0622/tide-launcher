import { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  CircleAlert,
  Download,
  FolderOpen,
  LoaderCircle,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import type {
  BackgroundStatus,
  BackendInfo,
  GameDirPick,
  LaunchSettings,
  LauncherApi,
  RuntimeStatus,
  WallpaperPackStatus,
  WallpaperProgress,
} from '../api/types';
import { WALLPAPERS } from '../data/wallpapers';
import { customWallpapers, packWallpapers } from '../lib/wallpaperPack';
import { formatBytes } from './ToolDialog';

interface SetupDialogProps {
  api: LauncherApi;
  info: BackendInfo;
  onInfoChange: (info: BackendInfo) => void;
  onBackgroundChange: (status: BackgroundStatus) => void;
  onWallpaperPackChange: (status: WallpaperPackStatus) => void;
  onFinished: () => void;
  onClose: () => void;
}

type SetupBusy = 'install' | 'pick' | 'save' | null;
type GameBranch = 'existing' | 'new';
type SetupStep = 0 | 1 | 2 | 3;

const DEFAULT_LAUNCH_SETTINGS: LaunchSettings = {
  launchCommand: '',
  protonVersion: 'latest',
  protonDir: '',
  prefixPath: '',
  resolution: '',
  fullscreen: false,
  extraArgs: '',
  gamescope: false,
  gamemode: true,
  fpsOverlay: false,
  envVars: '',
};

function errorText(error: unknown): string {
  if (typeof error === 'string') return error;
  if (error instanceof Error) return error.message;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

function RuntimeCheckRow({
  ok,
  title,
  detail,
  status,
}: {
  ok: boolean;
  title: string;
  detail: string;
  status: string;
}) {
  return (
    <div className={`setup-runtime-check${ok ? ' is-ok' : ''}`}>
      <span className="setup-runtime-check__icon" aria-hidden="true">
        {ok ? <CheckCircle2 size={16} /> : <CircleAlert size={16} />}
      </span>
      <div className="setup-runtime-check__copy">
        <strong>{title}</strong>
        <span>{detail}</span>
      </div>
      <span className="setup-runtime-check__status">{status}</span>
    </div>
  );
}

/**
 * First-run wizard: ww-manager backend, game directory branch, Linux runtime,
 * and wallpaper/theme selection. Shown in the native app until completed.
 */
export function SetupDialog({
  api,
  info,
  onInfoChange,
  onBackgroundChange,
  onWallpaperPackChange,
  onFinished,
  onClose,
}: SetupDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const openerRef = useRef<Element | null>(null);
  const [busy, setBusy] = useState<SetupBusy>(null);
  const [step, setStep] = useState<SetupStep>(0);
  const [stepNote, setStepNote] = useState<string>('');
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<GameDirPick | null>(null);
  const [gameBranch, setGameBranch] = useState<GameBranch | null>(() =>
    info.gameExe ? 'existing' : null,
  );
  const [runtime, setRuntime] = useState<RuntimeStatus | null>(null);
  const [runtimeBusy, setRuntimeBusy] = useState(false);
  const [runtimeChecking, setRuntimeChecking] = useState(false);
  const [runtimeLine, setRuntimeLine] = useState('');
  const [launchSettings, setLaunchSettings] = useState<LaunchSettings>(DEFAULT_LAUNCH_SETTINGS);
  const [background, setBackground] = useState<BackgroundStatus | null>(null);
  const [wallpaperPack, setWallpaperPack] = useState<WallpaperPackStatus | null>(null);
  const [wallpaperProgress, setWallpaperProgress] = useState<WallpaperProgress | null>(null);
  const [wallpaperNote, setWallpaperNote] = useState('');
  const [wallpaperBusy, setWallpaperBusy] = useState(false);
  const [customBusy, setCustomBusy] = useState(false);

  useEffect(() => {
    openerRef.current = document.activeElement;
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    const frame = window.requestAnimationFrame(() => headingRef.current?.focus());
    const opener = openerRef.current as HTMLElement | null;
    return () => {
      window.cancelAnimationFrame(frame);
      if (dialog.open) dialog.close();
      if (opener && document.contains(opener)) opener.focus();
    };
  }, []);

  useEffect(() => {
    let alive = true;
    void api
      .runtimeStatus()
      .then((next) => {
        if (alive) setRuntime(next);
      })
      .catch(() => {});
    void api
      .launchSettings()
      .then((next) => {
        if (alive) setLaunchSettings(next);
      })
      .catch(() => {});
    void api
      .backgroundStatus()
      .then((next) => {
        if (alive) setBackground(next);
      })
      .catch(() => {});
    void api
      .wallpaperStatus()
      .then((next) => {
        if (alive) setWallpaperPack(next);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [api]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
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
  }, [api]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    void api
      .listenRunEvents((event) => {
        if (cancelled || event.kind !== 'log' || !event.text) return;
        if (event.action === 'runtime-install') {
          setRuntimeLine(event.text);
          return;
        }
        if (event.action !== 'backend-install' && event.action !== 'backend-update') return;
        setStepNote(event.text);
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
  }, [api]);

  const locked = busy !== null || runtimeBusy || runtimeChecking || wallpaperBusy || customBusy;
  const backendReady = info.installed;
  const gameReady = Boolean(info.gameDir) || picked !== null;
  const existingGame = Boolean(info.gameExe);
  const runtimeSupported = Boolean(runtime?.supported);
  const showRuntimeStep = runtimeSupported && gameBranch === 'existing' && Boolean(info.gameDir && info.gameExe);
  const officialPackAssets = packWallpapers(wallpaperPack?.items ?? []);
  const officialPool = officialPackAssets.length > 0 ? officialPackAssets : WALLPAPERS;
  const customAssets = customWallpapers(background?.images ?? [], WALLPAPERS[0].theme);
  const bgSettings = background?.settings;
  const bgSource = bgSettings?.source ?? 'official';
  const bgMode = bgSettings?.rotationMode ?? 'interval';
  const bgFixedKey = bgSettings?.fixedKey ?? null;
  const fetchingWallpapers = wallpaperBusy || Boolean(wallpaperPack?.busy);
  const wallpaperPercent = wallpaperProgress
    ? Math.max(0, Math.min(100, wallpaperProgress.percent))
    : 0;
  const defaultRotationSelected = bgSource === 'official' && bgMode === 'interval';
  const customRotationSelected = bgSource === 'custom' && bgMode === 'interval';
  const gameDirOk = Boolean(info.gameDir && !info.gameDirMissing);

  const requestClose = () => {
    if (!locked) onClose();
  };

  const handleInstall = async () => {
    if (locked) return;
    setBusy('install');
    setError(null);
    setStepNote('正在准备下载…');
    try {
      const next = await api.backendInstall();
      onInfoChange(next);
      setStepNote('');
    } catch (reason) {
      const text = errorText(reason);
      if (text.startsWith('已取消')) {
        setStepNote('');
        setError(null);
      } else {
        setError(text);
      }
    } finally {
      setBusy(null);
    }
  };

  const handleCancelInstall = async () => {
    try {
      await api.cancelJob();
    } catch {
      // Best-effort cancellation; the install promise reports the outcome.
    }
  };

  const handlePick = async () => {
    if (locked) return;
    setBusy('pick');
    setError(null);
    try {
      const result = await api.pickGameDir();
      if (!result) return;
      setPicked(result);
      if (!result.detected) {
        setError(null);
      }
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(null);
    }
  };

  const updateLaunch = (patch: Partial<LaunchSettings>) => {
    setLaunchSettings((previous) => ({ ...previous, ...patch }));
  };

  const handleInstallRuntime = async () => {
    if (locked) return;
    setRuntimeBusy(true);
    setError(null);
    setRuntimeLine('正在准备安装 Linux 运行环境…');
    try {
      const saved = await api.saveLaunchSettings(launchSettings);
      setLaunchSettings(saved);
      const next = await api.runtimeInstall();
      setRuntime(next);
      setRuntimeLine('');
    } catch (reason) {
      const text = errorText(reason);
      if (text.startsWith('已取消')) {
        setRuntimeLine('');
        setError(null);
      } else {
        setError(text);
      }
    } finally {
      setRuntimeBusy(false);
    }
  };

  const handleCancelRuntime = async () => {
    try {
      await api.cancelJob();
    } catch {
      // Best-effort cancellation; the install promise reports the outcome.
    }
  };

  const handleRecheckRuntime = async () => {
    if (locked) return;
    setRuntimeChecking(true);
    setError(null);
    try {
      setRuntime(await api.runtimeStatus());
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setRuntimeChecking(false);
    }
  };

  const handleChangeGameDir = async () => {
    if (locked) return;
    setBusy('pick');
    setError(null);
    try {
      const result = await api.pickGameDir();
      if (!result) return;
      if (!result.detected) {
        setError('这个目录里没有找到游戏主程序，请重新选择包含 Wuthering Waves.exe 的目录。');
        return;
      }
      const next = await api.setGameDir(result.path);
      onInfoChange(next);
      setPicked(null);
      setRuntime(await api.runtimeStatus());
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(null);
    }
  };

  const applyBackground = (next: BackgroundStatus) => {
    setBackground(next);
    onBackgroundChange(next);
  };

  const handleSelectWallpaper = async (id: string) => {
    if (locked) return;
    setWallpaperBusy(true);
    setError(null);
    setWallpaperNote('');
    try {
      await api.setBackgroundSource('official');
      await api.setBackgroundRotation('fixed', 15);
      await api.setFixedBackground(id);
      applyBackground(await api.backgroundStatus());
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setWallpaperBusy(false);
    }
  };

  const handlePickCustom = async (kind: 'directory' | 'file') => {
    if (locked) return;
    setCustomBusy(true);
    setError(null);
    setWallpaperNote('');
    try {
      const next =
        kind === 'directory' ? await api.pickBackgroundDir() : await api.pickBackgroundFile();
      if (!next) return;
      const first = next.images[0];
      if (first) {
        await api.setBackgroundSource('custom');
        await api.setBackgroundRotation('fixed', 15);
        await api.setFixedBackground(first.path);
        applyBackground(await api.backgroundStatus());
        setWallpaperNote(`已使用自定义壁纸：${first.name}`);
      } else {
        applyBackground(next);
        setWallpaperNote('已选择自定义背景');
      }
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setCustomBusy(false);
    }
  };

  const handleSelectCustomImage = async (path: string) => {
    if (locked) return;
    setWallpaperBusy(true);
    setError(null);
    setWallpaperNote('');
    try {
      await api.setBackgroundSource('custom');
      await api.setBackgroundRotation('fixed', 15);
      await api.setFixedBackground(path);
      applyBackground(await api.backgroundStatus());
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setWallpaperBusy(false);
    }
  };

  const handleCustomRotation = async () => {
    if (locked) return;
    setWallpaperBusy(true);
    setError(null);
    setWallpaperNote('');
    try {
      await api.setBackgroundSource('custom');
      await api.setBackgroundRotation('interval', 15);
      await api.setFixedBackground('');
      applyBackground(await api.backgroundStatus());
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setWallpaperBusy(false);
    }
  };

  const handleKeepRotation = async () => {
    if (locked) return;
    setWallpaperBusy(true);
    setError(null);
    setWallpaperNote('');
    try {
      await api.setBackgroundSource('official');
      await api.setBackgroundRotation('interval', 15);
      await api.setFixedBackground('');
      applyBackground(await api.backgroundStatus());
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setWallpaperBusy(false);
    }
  };

  const handleFetchWallpapers = async () => {
    if (locked || wallpaperPack?.busy) return;
    setWallpaperBusy(true);
    setWallpaperProgress(null);
    setWallpaperNote('');
    setError(null);
    try {
      const next = await api.wallpaperFetch();
      setWallpaperPack(next);
      onWallpaperPackChange(next);
      if (next.ok) {
        setWallpaperNote(
          next.installedCount > 0
            ? `壁纸包已就绪（${next.installedCount}/${next.totalCount}）`
            : '壁纸包没有新增内容',
        );
      } else {
        setError(next.error ?? '拉取壁纸包失败');
      }
    } catch (reason) {
      const text = errorText(reason);
      if (!text.startsWith('已取消')) setError(text);
    } finally {
      setWallpaperBusy(false);
    }
  };

  const handleCancelWallpapers = async () => {
    try {
      await api.cancelJob();
    } catch {
      // Best-effort cancellation; the fetch promise reports the outcome.
    }
  };

  const canNext = (() => {
    if (step === 0) return backendReady;
    if (step === 1) {
      if (!gameBranch) return false;
      if (gameBranch === 'existing') {
        return Boolean((picked?.detected ?? info.gameExe) && (picked || info.gameDir));
      }
      return Boolean(picked || info.gameDir);
    }
    return true;
  })();

  const handleNext = async () => {
    if (locked || !canNext) return;
    setError(null);
    if (step === 0) {
      setStep(1);
      return;
    }
    if (step === 1) {
      setBusy('save');
      try {
        let next = info;
        if (picked) {
          next = await api.setGameDir(picked.path);
          onInfoChange(next);
          if (!next.gameDir) {
            setError('未能保存游戏目录，请重新选择目录。');
            return;
          }
          setPicked(null);
        }
        if (gameBranch === 'existing' && !next.gameExe) {
          setError('这个目录里没有找到游戏主程序，请重新选择包含 Wuthering Waves.exe 的目录。');
          return;
        }
        let currentRuntime = runtime;
        if (!currentRuntime) {
          try {
            currentRuntime = await api.runtimeStatus();
            setRuntime(currentRuntime);
          } catch {
            currentRuntime = null;
          }
        }
        if (currentRuntime?.supported && gameBranch === 'existing' && next.gameExe) {
          setStep(2);
        } else {
          setStep(3);
        }
      } catch (reason) {
        setError(errorText(reason));
      } finally {
        setBusy(null);
      }
      return;
    }
    if (step === 2) {
      setBusy('save');
      try {
        const saved = await api.saveLaunchSettings(launchSettings);
        setLaunchSettings(saved);
        setStep(3);
      } catch (reason) {
        setError(errorText(reason));
      } finally {
        setBusy(null);
      }
      return;
    }
    onFinished();
  };

  const handleBack = () => {
    if (locked || step === 0) return;
    setError(null);
    if (step === 3) {
      setStep(showRuntimeStep ? 2 : 1);
      return;
    }
    setStep((step - 1) as SetupStep);
  };

  const stepTitle =
    step === 0
      ? '后端 ww-manager'
      : step === 1
        ? '游戏目录'
        : step === 2
          ? '安装引导'
          : '壁纸与主题';

  return (
    <dialog
      ref={dialogRef}
      className="tool-dialog setup-dialog"
      aria-labelledby="setup-dialog-title"
      onCancel={(event) => {
        event.preventDefault();
        requestClose();
      }}
      onClick={(event) => {
        if (event.target === dialogRef.current) requestClose();
      }}
    >
      <div className="tool-dialog__surface setup-dialog__surface">
        <header className="tool-dialog__header">
          <span className="tool-dialog__icon" aria-hidden="true">
            <Sparkles size={20} strokeWidth={1.7} />
          </span>
          <div className="tool-dialog__heading-wrap">
            <h2 ref={headingRef} tabIndex={-1} id="setup-dialog-title" className="tool-dialog__heading">
              {step === 2 ? '安装引导' : `初始化启动台 · ${stepTitle}`}
            </h2>
            <p className="tool-dialog__subtitle">
              {step === 2
                ? '逐步完成 Linux 运行环境检查与安装。所有内容都装在本机，不会改动游戏存档。'
                : '按步骤准备 ww-manager 后端、游戏目录、Linux 运行环境和壁纸主题。所有内容都装在本机，不会改动游戏存档。'}
            </p>
          </div>
        </header>

        <div className="tool-dialog__body setup-dialog__body">
          {step === 0 && (
            <section className={`setup-step${backendReady ? ' is-done' : ''}`}>
              <div className="setup-step__head">
                <span className="setup-step__index">{backendReady ? <CheckCircle2 size={16} /> : '1'}</span>
                <h3 className="setup-step__title">后端 ww-manager</h3>
              </div>
              {backendReady ? (
                <p className="setup-step__copy">
                  {info.version ? `已连接 ww-manager ${info.version}` : '已找到 ww-manager'}
                  {info.managed ? '，安装在启动器自己的目录。' : '（使用本机已有安装）。'}
                </p>
              ) : (
                <p className="setup-step__copy">
                  尚未安装。启动器会下载官方 uv，再由它把 ww-manager 和 Python 3.13
                  装进启动器自己的目录，不影响系统里的其他工具。
                </p>
              )}
              {!backendReady && (
                <div className="setup-step__actions">
                  <button
                    type="button"
                    className="button button--primary setup-step__action"
                    disabled={locked}
                    onClick={() => void handleInstall()}
                  >
                    {busy === 'install' ? (
                      <LoaderCircle size={14} className="spin" aria-hidden="true" />
                    ) : (
                      <Download size={14} aria-hidden="true" />
                    )}
                    {busy === 'install' ? '正在安装 ww-manager…' : '一键安装 ww-manager'}
                  </button>
                  {busy === 'install' && (
                    <button
                      type="button"
                      className="button button--outline setup-step__action"
                      onClick={() => void handleCancelInstall()}
                    >
                      取消安装
                    </button>
                  )}
                </div>
              )}
              {stepNote && busy === 'install' && (
                <p className="setup-step__hint setup-step__hint--live" role="status" aria-live="polite">
                  {stepNote}
                </p>
              )}
            </section>
          )}

          {step === 1 && (
            <section className={`setup-step${gameReady ? ' is-done' : ''}`}>
              <div className="setup-step__head">
                <span className="setup-step__index">{gameReady ? <CheckCircle2 size={16} /> : '2'}</span>
                <h3 className="setup-step__title">游戏目录</h3>
              </div>
              <div className="setup-branch" role="group" aria-label="游戏文件情况">
                <button
                  type="button"
                  className={`setup-branch__option${gameBranch === 'existing' ? ' is-selected' : ''}`}
                  disabled={locked}
                  onClick={() => setGameBranch('existing')}
                >
                  我已有游戏文件
                </button>
                <button
                  type="button"
                  className={`setup-branch__option${gameBranch === 'new' ? ' is-selected' : ''}`}
                  disabled={locked}
                  onClick={() => setGameBranch('new')}
                >
                  我未下载过游戏
                </button>
              </div>
              {gameBranch === null && (
                <p className="setup-step__hint">先选择一种情况，启动台会按对应流程继续。</p>
              )}
              {gameBranch === 'existing' && (
                <p className="setup-step__copy">
                  选择包含 <code>Wuthering Waves.exe</code> 的文件夹；如果选的是外层目录，
                  启动台会自动找到 <code>Wuthering Waves Game</code>。
                </p>
              )}
              {gameBranch === 'new' && (
                <p className="setup-step__copy">
                  选择一个空目录作为下载目标；进入启动台后再下载游戏。Linux 运行环境会在游戏本体就绪后安装。
                </p>
              )}
              {info.gameDir && <p className="setup-step__copy setup-step__path">{info.gameDir}</p>}
              {info.gameDirMissing && (
                <p className="setup-step__hint">之前记录的目录不存在：{info.gameDirMissing}</p>
              )}
              {picked && (
                <>
                  <p className="setup-step__copy setup-step__path">{picked.path}</p>
                  <p className="setup-step__hint">点击「下一步」时会保存这个目录。</p>
                </>
              )}
              {gameBranch === 'existing' && picked && !picked.detected && (
                <p className="setup-step__hint">
                  这个目录里没有找到 <code>Wuthering Waves.exe</code>，请重新选择游戏目录。
                </p>
              )}
              {gameBranch === 'existing' && info.gameDir && !info.gameExe && !picked && (
                <p className="setup-step__hint">
                  当前目录里没有找到游戏主程序，请重新选择包含 <code>Wuthering Waves.exe</code> 的目录。
                </p>
              )}
              {gameBranch === 'existing' && info.gameDetected && (
                <p className="setup-step__copy">
                  已从游戏目录识别：版本 {info.gameVersion ?? '未知'} · 服务器 {info.gameServer ?? '未知'} · 画质{' '}
                  {(info.gameTier ?? '未知').toUpperCase()}。无需校验即可继续。
                </p>
              )}
              {gameBranch && (
                <div className="setup-step__actions">
                  <button
                    type="button"
                    className="button button--outline setup-step__action"
                    disabled={locked}
                    onClick={() => void handlePick()}
                  >
                    {busy === 'pick' ? (
                      <LoaderCircle size={14} className="spin" aria-hidden="true" />
                    ) : (
                      <FolderOpen size={14} aria-hidden="true" />
                    )}
                    {info.gameDir ? '重新选择目录…' : '选择游戏目录…'}
                  </button>
                </div>
              )}
            </section>
          )}

          {step === 2 && runtime && (
            <section className="setup-runtime">
              <div className="setup-runtime__main">
                <div className="setup-runtime__head">
                  <h3>运行环境检查</h3>
                  <p>由启动器直接管理 dwproton 与 prefix，不依赖外部脚本</p>
                </div>
                <div className="setup-runtime__checks">
                  <RuntimeCheckRow
                    ok={Boolean(runtime.protonDir && runtime.protonVersion)}
                    title="dwproton 运行时"
                    detail={runtime.protonDir ?? '未安装'}
                    status={runtime.protonDir && runtime.protonVersion ? '就绪' : '未安装'}
                  />
                  <RuntimeCheckRow
                    ok={runtime.prefixReady}
                    title="Wine prefix 与 DLL"
                    detail={runtime.prefixDir}
                    status={runtime.prefixReady ? '就绪' : '未初始化'}
                  />
                  <RuntimeCheckRow
                    ok={gameDirOk}
                    title="游戏目录"
                    detail={info.gameDirMissing ?? info.gameDir ?? '未选择'}
                    status={gameDirOk ? '就绪' : info.gameDirMissing ? '目录不存在' : '未选择'}
                  />
                  <RuntimeCheckRow
                    ok={runtime.gameExeExists}
                    title="游戏主程序"
                    detail={
                      runtime.gameExeExists
                        ? 'Client/Binaries/Win64/Client-Win64-Shipping.exe'
                        : '未找到游戏主程序'
                    }
                    status={runtime.gameExeExists ? '就绪' : '未找到'}
                  />
                </div>
                <div className="setup-runtime__actions">
                  <button
                    type="button"
                    className="button button--outline setup-step__action"
                    disabled={locked}
                    onClick={() => void handleRecheckRuntime()}
                  >
                    {runtimeChecking ? (
                      <LoaderCircle size={14} className="spin" aria-hidden="true" />
                    ) : (
                      <RefreshCw size={14} aria-hidden="true" />
                    )}
                    重新检查
                  </button>
                  <button
                    type="button"
                    className="button button--outline setup-step__action"
                    disabled={locked}
                    onClick={() => void handleChangeGameDir()}
                  >
                    {busy === 'pick' ? (
                      <LoaderCircle size={14} className="spin" aria-hidden="true" />
                    ) : (
                      <FolderOpen size={14} aria-hidden="true" />
                    )}
                    修改游戏目录
                  </button>
                </div>
              </div>

              <aside className="setup-runtime__install">
                <h3>一键安装</h3>
                <p>由启动器下载 dwproton、初始化 prefix 并配置图形组件</p>
                <p className="setup-runtime__desc">
                  下载并校验 dwproton，初始化 Wine prefix，配置 DXVK、VKD3D、字体与 NGX。不会自动调用 sudo 或系统包管理器。
                </p>
                <button
                  type="button"
                  className="button button--primary setup-step__action"
                  disabled={locked}
                  onClick={() => void handleInstallRuntime()}
                >
                  {runtimeBusy ? (
                    <LoaderCircle size={14} className="spin" aria-hidden="true" />
                  ) : (
                    <Download size={14} aria-hidden="true" />
                  )}
                  {runtimeBusy
                    ? '正在安装运行环境…'
                    : runtime.ready
                      ? '检查 / 修复运行环境'
                      : '安装运行环境'}
                </button>
                {runtimeBusy && (
                  <button
                    type="button"
                    className="button button--outline setup-step__action"
                    onClick={() => void handleCancelRuntime()}
                  >
                    取消安装
                  </button>
                )}
                {runtimeBusy && runtimeLine && (
                  <p className="setup-runtime__hint setup-runtime__hint--live" role="status" aria-live="polite">
                    {runtimeLine}
                  </p>
                )}
                {runtime.missingTools.length > 0 && (
                  <p className="setup-runtime__warn">
                    缺少系统命令：{runtime.missingTools.join('、')}，安装运行环境前需要先安装它们。
                  </p>
                )}
                <p className="setup-runtime__hint">
                  {runtime.ready && runtime.gameExeExists
                    ? '环境已就绪，可以直接启动游戏。'
                    : runtime.ready
                      ? '运行环境已就绪，但还需要有效的游戏目录与主程序。'
                      : '安装完成后即可启动游戏。'}
                </p>
                <details className="setup-runtime__advanced">
                  <summary>高级选项</summary>
                  <div className="setup-fields">
                    <label className="setup-field">
                      <span>dwproton 版本</span>
                      <input
                        value={launchSettings.protonVersion}
                        placeholder="latest"
                        disabled={locked}
                        onChange={(event) => updateLaunch({ protonVersion: event.target.value })}
                      />
                    </label>
                    <label className="setup-field">
                      <span>已有 dwproton 目录（可选）</span>
                      <input
                        value={launchSettings.protonDir}
                        placeholder="留空自动下载或查找"
                        disabled={locked}
                        onChange={(event) => updateLaunch({ protonDir: event.target.value })}
                      />
                    </label>
                    <label className="setup-field">
                      <span>已有 Wine prefix 路径（可选）</span>
                      <input
                        value={launchSettings.prefixPath}
                        placeholder="留空使用默认 prefix"
                        disabled={locked}
                        onChange={(event) => updateLaunch({ prefixPath: event.target.value })}
                      />
                    </label>
                  </div>
                  <div className="setup-checks">
                    <label className="setup-check">
                      <input
                        type="checkbox"
                        checked={launchSettings.fpsOverlay}
                        disabled={locked}
                        onChange={(event) => updateLaunch({ fpsOverlay: event.target.checked })}
                      />
                      <span>开启帧率显示（MangoHud）</span>
                    </label>
                    <label className="setup-check">
                      <input
                        type="checkbox"
                        checked={launchSettings.gamemode}
                        disabled={locked}
                        onChange={(event) => updateLaunch({ gamemode: event.target.checked })}
                      />
                      <span>开启 GameMode</span>
                    </label>
                    <label className="setup-check">
                      <input
                        type="checkbox"
                        checked={launchSettings.gamescope}
                        disabled={locked}
                        onChange={(event) => updateLaunch({ gamescope: event.target.checked })}
                      />
                      <span>开启 Gamescope</span>
                    </label>
                  </div>
                </details>
              </aside>
            </section>
          )}

          {step === 3 && (
            <section className="setup-step">
              <div className="setup-step__head">
                <span className="setup-step__index">4</span>
                <h3 className="setup-step__title">壁纸与主题</h3>
              </div>
              <p className="setup-step__copy">
                选择官方壁纸、下载官方壁纸包，或使用本地图片作为启动台背景；之后可在「壁纸与背景设置」中继续调整轮播。
              </p>

              <div className="setup-wallpaper-section">
                <div className="setup-wallpaper-section__head">
                  <h4>官方壁纸包</h4>
                  <span>
                    {wallpaperPack
                      ? `${wallpaperPack.installedCount} / ${wallpaperPack.totalCount || '—'} 张`
                      : '读取中…'}
                    {wallpaperPack && wallpaperPack.totalBytes > 0
                      ? ` · ${formatBytes(wallpaperPack.totalBytes)}`
                      : ''}
                  </span>
                </div>
                <p className="setup-step__hint">
                  下载完成后，下面的官方壁纸会替换为壁纸包内容；也可以先使用内置壁纸。
                </p>
                <div className="setup-step__actions">
                  <button
                    type="button"
                    className="button button--primary setup-step__action"
                    disabled={
                      locked ||
                      fetchingWallpapers ||
                      (Boolean(wallpaperPack) &&
                        wallpaperPack!.totalCount > 0 &&
                        wallpaperPack!.installedCount >= wallpaperPack!.totalCount)
                    }
                    onClick={() => void handleFetchWallpapers()}
                  >
                    {fetchingWallpapers ? (
                      <LoaderCircle size={14} className="spin" aria-hidden="true" />
                    ) : (
                      <Download size={14} aria-hidden="true" />
                    )}
                    {fetchingWallpapers
                      ? '正在拉取壁纸包…'
                      : wallpaperPack &&
                          wallpaperPack.totalCount > 0 &&
                          wallpaperPack.installedCount >= wallpaperPack.totalCount
                        ? '壁纸包已完整'
                        : wallpaperPack && wallpaperPack.installedCount > 0
                          ? `继续拉取（${wallpaperPack.installedCount}/${wallpaperPack.totalCount}）`
                          : `下载官方壁纸包${wallpaperPack?.totalBytes ? ` · ${formatBytes(wallpaperPack.totalBytes)}` : ''}`}
                  </button>
                  {fetchingWallpapers && (
                    <button
                      type="button"
                      className="button button--outline setup-step__action"
                      onClick={() => void handleCancelWallpapers()}
                    >
                      取消下载
                    </button>
                  )}
                </div>
                {fetchingWallpapers && (
                  <div className="tide-pack-progress" role="status" aria-live="polite">
                    <div
                      className="tide-pack-progress__bar"
                      role="progressbar"
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={Math.round(wallpaperPercent)}
                    >
                      <span style={{ width: `${wallpaperPercent}%` }} />
                    </div>
                    <p className="tide-pack-progress__text">
                      {wallpaperProgress
                        ? `${wallpaperProgress.file} · ${wallpaperProgress.index}/${wallpaperProgress.count} · ${wallpaperPercent.toFixed(1)}%`
                        : '正在准备下载…'}
                    </p>
                  </div>
                )}
                {wallpaperPack?.error && (
                  <p className="tide-pack-error" role="alert">
                    <CircleAlert size={14} aria-hidden="true" />
                    <span>{wallpaperPack.error}</span>
                  </p>
                )}
              </div>

              <div className="setup-wallpaper-section">
                <div className="setup-wallpaper-section__head">
                  <h4>官方壁纸</h4>
                  <span>点击即设为固定背景</span>
                </div>
                <div className="setup-wallpapers" role="group" aria-label="选择官方壁纸">
                  {officialPool.map((wallpaper) => (
                    <button
                      key={wallpaper.id}
                      type="button"
                      className={`setup-wallpaper${
                        bgSource === 'official' &&
                        bgMode === 'fixed' &&
                        bgFixedKey === wallpaper.id
                          ? ' is-selected'
                          : ''
                      }`}
                      disabled={locked}
                      onClick={() => void handleSelectWallpaper(wallpaper.id)}
                    >
                      <img src={wallpaper.src} alt="" />
                      <span>{wallpaper.title}</span>
                      <small>{wallpaper.tab}</small>
                    </button>
                  ))}
                </div>
                <div className="setup-step__actions">
                  <button
                    type="button"
                    className={`button setup-step__action ${
                      defaultRotationSelected ? 'button--primary' : 'button--outline'
                    }`}
                    aria-pressed={defaultRotationSelected}
                    disabled={locked}
                    onClick={() => void handleKeepRotation()}
                  >
                    保持默认轮播
                  </button>
                </div>
              </div>

              <div className="setup-wallpaper-section">
                <div className="setup-wallpaper-section__head">
                  <h4>自定义壁纸</h4>
                  <span>{customAssets.length > 0 ? `${customAssets.length} 张` : '本地图片'}</span>
                </div>
                <p className="setup-step__hint">
                  选择本地目录或单张图片；图片原地读取，不复制、不改动原文件。
                </p>
                <div className="setup-step__actions">
                  <button
                    type="button"
                    className="button button--outline setup-step__action"
                    disabled={locked}
                    onClick={() => void handlePickCustom('directory')}
                  >
                    {customBusy ? (
                      <LoaderCircle size={14} className="spin" aria-hidden="true" />
                    ) : (
                      <FolderOpen size={14} aria-hidden="true" />
                    )}
                    选择本地目录…
                  </button>
                  <button
                    type="button"
                    className="button button--outline setup-step__action"
                    disabled={locked}
                    onClick={() => void handlePickCustom('file')}
                  >
                    选择单张图片…
                  </button>
                  {customAssets.length > 0 && (
                    <button
                      type="button"
                      className={`button setup-step__action ${
                        customRotationSelected ? 'button--primary' : 'button--outline'
                      }`}
                      aria-pressed={customRotationSelected}
                      disabled={locked}
                      onClick={() => void handleCustomRotation()}
                    >
                      使用自定义轮播
                    </button>
                  )}
                </div>
                {bgSettings?.customPath && (
                  <p className="setup-step__copy setup-step__path">{bgSettings.customPath}</p>
                )}
                {customAssets.length > 0 && (
                  <div className="setup-wallpapers" role="group" aria-label="选择自定义壁纸">
                    {customAssets.map((wallpaper) => (
                      <button
                        key={wallpaper.id}
                        type="button"
                        className={`setup-wallpaper${
                          bgSource === 'custom' &&
                          bgMode === 'fixed' &&
                          bgFixedKey === wallpaper.id
                            ? ' is-selected'
                            : ''
                        }`}
                        disabled={locked}
                        onClick={() => void handleSelectCustomImage(wallpaper.id)}
                      >
                        <img src={wallpaper.src} alt="" />
                        <span>{wallpaper.title}</span>
                        <small>{wallpaper.tab}</small>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {wallpaperNote && (
                <p className="setup-step__hint setup-step__hint--live" role="status" aria-live="polite">
                  {wallpaperNote}
                </p>
              )}
            </section>
          )}

          {error && (
            <p className="setup-step__error" role="alert">
              <CircleAlert size={14} aria-hidden="true" />
              <span>{error}</span>
            </p>
          )}
        </div>

        <footer className="tool-dialog__footer setup-dialog__footer">
          <span className="dialog-footnote">
            {step === 0
              ? '先安装或连接 ww-manager 后端。'
              : step === 1
                ? gameBranch === 'new'
                  ? '选择下载目标目录后继续。'
                  : '确认游戏目录后继续。'
                : step === 2
                  ? runtime?.ready
                    ? 'Linux 运行环境已就绪。'
                    : '可以现在安装，也可以稍后在启动设置中安装。'
                  : '选择壁纸后进入启动台。'}
          </span>
          <div className="dialog-actions">
            <button type="button" className="button button--outline" disabled={locked} onClick={requestClose}>
              稍后再说
            </button>
            {step > 0 && (
              <button type="button" className="button button--outline" disabled={locked} onClick={handleBack}>
                上一步
              </button>
            )}
            <button
              type="button"
              className="button button--primary"
              disabled={locked || !canNext}
              onClick={() => void handleNext()}
            >
              {busy === 'save'
                ? '正在保存…'
                : step === 3
                  ? '进入启动台'
                  : step === 2 && !runtime?.ready
                    ? '稍后安装，下一步'
                    : '下一步'}
            </button>
          </div>
        </footer>
      </div>
    </dialog>
  );
}

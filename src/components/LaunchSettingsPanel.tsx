import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  Check,
  CircleAlert,
  Download,
  LoaderCircle,
  RefreshCw,
  Save,
  Sparkles,
  TriangleAlert,
} from 'lucide-react';
import type { LaunchSettings, LauncherApi, RuntimeStatus } from '../api/types';

interface LaunchSettingsPanelProps {
  api: LauncherApi;
  onNotice: (notice: { tone: 'success' | 'error' | 'info'; text: string } | null) => void;
  onLockChange: (locked: boolean) => void;
  onOpenSetup: () => void;
}

const EMPTY_SETTINGS: LaunchSettings = {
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

export function LaunchSettingsPanel({
  api,
  onNotice,
  onLockChange,
  onOpenSetup,
}: LaunchSettingsPanelProps) {
  const [runtime, setRuntime] = useState<RuntimeStatus | null>(null);
  const [settings, setSettings] = useState<LaunchSettings>(EMPTY_SETTINGS);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'save' | 'install' | null>(null);
  const [liveLine, setLiveLine] = useState('');
  const cancelledRef = useRef(false);

  const loadAll = async () => {
    setLoading(true);
    setLoadError(null);
    onNotice(null);
    try {
      const [nextRuntime, nextSettings] = await Promise.all([
        api.runtimeStatus(),
        api.launchSettings(),
      ]);
      setRuntime(nextRuntime);
      setSettings(nextSettings);
    } catch (error) {
      setLoadError(errorText(error));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadAll();
    // Load once when the dialog opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    cancelledRef.current = false;
    let unlisten: (() => void) | undefined;
    void api
      .listenRunEvents((event) => {
        if (cancelledRef.current) return;
        if (event.kind !== 'log' || !event.text) return;
        if (event.action !== 'runtime-install') return;
        setLiveLine(event.text);
      })
      .then((dispose) => {
        if (cancelledRef.current) dispose();
        else unlisten = dispose;
      })
      .catch(() => {});
    return () => {
      cancelledRef.current = true;
      unlisten?.();
    };
  }, [api]);

  const update = <K extends keyof LaunchSettings>(key: K, value: LaunchSettings[K]) => {
    setSettings((previous) => ({ ...previous, [key]: value }));
  };

  const handleSave = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    setBusy('save');
    onLockChange(true);
    onNotice(null);
    try {
      const saved = await api.saveLaunchSettings(settings);
      setSettings(saved);
      onNotice({ tone: 'success', text: '启动设置已保存到 config.ini。' });
    } catch (error) {
      onNotice({ tone: 'error', text: errorText(error) });
    } finally {
      setBusy(null);
      onLockChange(false);
    }
  };

  const handleInstall = async () => {
    if (busy) return;
    setBusy('install');
    onLockChange(true);
    onNotice(null);
    setLiveLine('正在准备安装 Linux 运行环境…');
    try {
      const next = await api.runtimeInstall();
      setRuntime(next);
      setLiveLine('');
      onNotice({ tone: 'success', text: 'Linux 运行环境已就绪。' });
    } catch (error) {
      const text = errorText(error);
      setLiveLine('');
      if (text.startsWith('已取消')) {
        onNotice({ tone: 'info', text });
      } else {
        onNotice({ tone: 'error', text });
      }
    } finally {
      setBusy(null);
      onLockChange(false);
    }
  };

  const handleCancelInstall = async () => {
    try {
      await api.cancelJob();
    } catch {
      // Best-effort cancellation; the install promise reports the outcome.
    }
  };

  if (loading) {
    return (
      <div className="tool-state" role="status">
        <LoaderCircle className="spin" size={20} strokeWidth={1.8} aria-hidden="true" />
        <div>
          <strong>正在读取启动设置…</strong>
          <p>正在获取 Linux 运行环境状态与启动参数。</p>
        </div>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="tool-state tool-state--error" role="alert">
        <TriangleAlert size={20} strokeWidth={1.8} aria-hidden="true" />
        <div>
          <strong>读取启动设置失败</strong>
          <p>{loadError}</p>
        </div>
        <button
          type="button"
          className="button button--outline button--small"
          onClick={() => void loadAll()}
        >
          <RefreshCw size={13} strokeWidth={1.8} aria-hidden="true" />
          重试
        </button>
      </div>
    );
  }

  const setupButton = (
    <button
      type="button"
      className="button button--outline button--small"
      disabled={busy !== null}
      onClick={onOpenSetup}
    >
      <Sparkles size={14} strokeWidth={1.9} aria-hidden="true" />
      重新打开初始化引导
    </button>
  );

  if (!runtime?.supported) {
    return (
      <div className="tool-state" role="status">
        <div>
          <strong>当前平台使用原生启动方式</strong>
          <p>Linux 启动设置只在 Linux 上可用；Windows 继续使用原有启动流程。</p>
          <div className="launch-panel__setup">{setupButton}</div>
        </div>
      </div>
    );
  }

  const installing = busy === 'install';

  return (
    <div className="launch-panel">
      <div className="launch-panel__setup">{setupButton}</div>
      <section className="launch-runtime" aria-label="Linux 运行环境">
        <div className="launch-runtime__head">
          <div>
            <h3>Linux 运行环境</h3>
            <p>dwproton 与 Wine prefix 用于在 Linux 上运行 Windows 版游戏客户端。</p>
          </div>
          <button
            type="button"
            className="tool-refresh"
            disabled={busy !== null}
            onClick={() => void loadAll()}
          >
            <RefreshCw size={14} strokeWidth={1.9} aria-hidden="true" />
            <span>刷新</span>
          </button>
        </div>

        <dl className="launch-runtime__facts">
          <div>
            <dt>dwproton</dt>
            <dd>
              {runtime.protonVersion
                ? `${runtime.protonVersion}（${runtime.protonDir ?? '已找到'}）`
                : '未安装'}
            </dd>
          </div>
          <div>
            <dt>Wine prefix</dt>
            <dd>
              {runtime.prefixReady ? '已就绪' : '未初始化'} · {runtime.prefixDir}
            </dd>
          </div>
          <div>
            <dt>运行环境目录</dt>
            <dd>{runtime.linuxHome}</dd>
          </div>
          <div>
            <dt>游戏主程序</dt>
            <dd>{runtime.gameExeExists ? '已找到' : '未找到 Client-Win64-Shipping.exe'}</dd>
          </div>
        </dl>

        {runtime.missingTools.length > 0 && (
          <p className="launch-runtime__warn" role="alert">
            <CircleAlert size={14} strokeWidth={1.9} aria-hidden="true" />
            <span>缺少系统命令：{runtime.missingTools.join('、')}，安装运行环境前需要先安装它们。</span>
          </p>
        )}

        <div className="launch-runtime__actions">
          <button
            type="button"
            className="button button--primary button--small"
            disabled={busy !== null}
            onClick={() => void handleInstall()}
          >
            {installing ? (
              <LoaderCircle className="spin" size={14} strokeWidth={1.9} aria-hidden="true" />
            ) : (
              <Download size={14} strokeWidth={1.9} aria-hidden="true" />
            )}
            {installing
              ? '正在安装…'
              : runtime.ready
                ? '检查 / 修复运行环境'
                : '安装运行环境'}
          </button>
          {installing && (
            <button
              type="button"
              className="button button--outline button--small"
              onClick={() => void handleCancelInstall()}
            >
              取消安装
            </button>
          )}
          <span className="launch-runtime__state">
            {runtime.ready ? '状态：就绪' : '状态：未就绪'}
          </span>
        </div>

        {installing && liveLine && (
          <p className="launch-runtime__live" role="status" aria-live="polite">
            {liveLine}
          </p>
        )}
      </section>

      <form className="launch-form" onSubmit={(event) => void handleSave(event)}>
        <div className="launch-form__grid">
          <label className="launch-field">
            <span>dwproton 版本</span>
            <input
              type="text"
              value={settings.protonVersion}
              placeholder="latest"
              disabled={busy !== null}
              onChange={(event) => update('protonVersion', event.target.value)}
            />
            <small>填 latest 自动获取最新版本，或写具体版本号如 11.0-20。</small>
          </label>
          <label className="launch-field">
            <span>dwproton 目录</span>
            <input
              type="text"
              value={settings.protonDir}
              placeholder="留空使用默认目录"
              disabled={busy !== null}
              onChange={(event) => update('protonDir', event.target.value)}
            />
          </label>
          <label className="launch-field">
            <span>prefix 路径</span>
            <input
              type="text"
              value={settings.prefixPath}
              placeholder="留空使用 ~/.local/share/ww-linux/prefix"
              disabled={busy !== null}
              onChange={(event) => update('prefixPath', event.target.value)}
            />
          </label>
          <label className="launch-field">
            <span>分辨率</span>
            <input
              type="text"
              value={settings.resolution}
              placeholder="留空使用游戏默认，如 1920x1080"
              disabled={busy !== null}
              onChange={(event) => update('resolution', event.target.value)}
            />
          </label>
          <label className="launch-field launch-field--wide">
            <span>额外启动参数</span>
            <input
              type="text"
              value={settings.extraArgs}
              placeholder="例如 -windowed；支持引号与反斜杠转义"
              disabled={busy !== null}
              onChange={(event) => update('extraArgs', event.target.value)}
            />
          </label>
          <label className="launch-field launch-field--wide">
            <span>自定义启动命令</span>
            <input
              type="text"
              value={settings.launchCommand}
              placeholder="留空使用内置 dwproton 启动；填写后替代默认命令"
              disabled={busy !== null}
              onChange={(event) => update('launchCommand', event.target.value)}
            />
          </label>
        </div>

        <div className="launch-checks" role="group" aria-label="启动选项">
          <label className="check">
            <input
              type="checkbox"
              checked={settings.fullscreen}
              disabled={busy !== null}
              onChange={(event) => update('fullscreen', event.target.checked)}
            />
            <span className="check__box">
              <Check size={11} strokeWidth={2.4} aria-hidden="true" />
            </span>
            <span>全屏</span>
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={settings.gamescope}
              disabled={busy !== null}
              onChange={(event) => update('gamescope', event.target.checked)}
            />
            <span className="check__box">
              <Check size={11} strokeWidth={2.4} aria-hidden="true" />
            </span>
            <span>Gamescope 封装</span>
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={settings.gamemode}
              disabled={busy !== null}
              onChange={(event) => update('gamemode', event.target.checked)}
            />
            <span className="check__box">
              <Check size={11} strokeWidth={2.4} aria-hidden="true" />
            </span>
            <span>GameMode</span>
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={settings.fpsOverlay}
              disabled={busy !== null}
              onChange={(event) => update('fpsOverlay', event.target.checked)}
            />
            <span className="check__box">
              <Check size={11} strokeWidth={2.4} aria-hidden="true" />
            </span>
            <span>MangoHud / FPS 叠层</span>
          </label>
        </div>

        <label className="launch-field launch-field--wide">
          <span>环境变量</span>
          <textarea
            rows={3}
            value={settings.envVars}
            placeholder="每行 KEY=VALUE，例如 WINEDLLOVERRIDES=n,b"
            disabled={busy !== null}
            onChange={(event) => update('envVars', event.target.value)}
          />
        </label>

        <div className="launch-form__actions">
          <button type="submit" className="button button--primary button--small" disabled={busy !== null}>
            {busy === 'save' ? (
              <LoaderCircle className="spin" size={14} strokeWidth={1.9} aria-hidden="true" />
            ) : (
              <Save size={14} strokeWidth={1.9} aria-hidden="true" />
            )}
            {busy === 'save' ? '正在保存…' : '保存启动设置'}
          </button>
        </div>
      </form>
    </div>
  );
}

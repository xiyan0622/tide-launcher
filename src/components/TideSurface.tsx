import {
  ArrowDownToLine,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  HardDrive,
  History,
  Images,
  LoaderCircle,
  Menu,
  Pause,
  Play,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Wrench,
  X,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useRef, useState, type RefObject } from 'react';
import type {
  CacheMode,
  DownloadProgress,
  LatestVersions,
  PendingDownload,
  ServerId,
  StatusInfo,
  ToolId,
  UpdatePlan,
  UpdateReminder,
} from '../api/types';
import {
  CACHE_HELP,
  CACHE_OPTIONS,
  SERVERS,
  SERVER_NAMES,
  serverById,
  toolById,
} from '../data/mock';
import type { WallpaperAsset } from '../data/wallpapers';
import type { ActivityStatus, BusyState, LogEntry, ToastState } from '../types';
import { ActivityPanel } from './StagePanel';
import { TideDownloadPanel, TideReadyPanel, TideResumePanel } from './TideTransfer';
import type { ConnectionState } from './TitleBar';

export interface TideChip {
  key: string;
  label: string;
  title: string;
  icon: 'download' | 'resume' | 'ready';
  onClick: () => void;
}

function isNewerVersion(candidate: string, installed: string): boolean {
  if (!/^\d+(?:\.\d+)*$/.test(candidate.trim()) || !/^\d+(?:\.\d+)*$/.test(installed.trim())) {
    return false;
  }
  const left = candidate.trim().split('.').map(Number);
  const right = installed.trim().split('.').map(Number);
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const a = left[index] ?? 0;
    const b = right[index] ?? 0;
    if (a !== b) return a > b;
  }
  return false;
}

/* -------------------------------------------------------------------------- */
/* Artwork reel controls                                                      */
/* -------------------------------------------------------------------------- */

interface WallpaperControlsProps {
  current: WallpaperAsset;
  position: number;
  total: number;
  paused: boolean;
  mode?: 'interval' | 'random' | 'fixed';
  onPrevious: () => void;
  onNext: () => void;
  onTogglePause: () => void;
  onOpenPack: () => void;
}

export function TideWallpaperControls({
  current,
  position,
  total,
  paused,
  mode = 'interval',
  onPrevious,
  onNext,
  onTogglePause,
  onOpenPack,
}: WallpaperControlsProps) {
  return (
    <div className="tide-wallpaper-bar" role="group" aria-label="壁纸轮播">
      <button
        type="button"
        className="tide-wallpaper-button"
        data-wallpaper-action="previous"
        aria-label="上一张壁纸"
        title="上一张壁纸"
        onClick={onPrevious}
      >
        <ChevronLeft size={15} strokeWidth={2} aria-hidden="true" />
      </button>
      <span className="tide-wallpaper-bar__art" aria-hidden="true">
        <Images size={14} strokeWidth={1.8} />
      </span>
      <span className="tide-wallpaper-bar__copy" title={`${current.title} · ${current.tab}`}>
        <span className="tide-wallpaper-bar__name">{current.title}</span>
        <span className="tide-wallpaper-bar__tab">{current.tab}</span>
      </span>
      <span className="tide-wallpaper-bar__count" aria-label={`第 ${position} 张，共 ${total} 张`}>
        {String(position).padStart(2, '0')} / {total}
      </span>
      {mode === 'interval' && (
        <button
          type="button"
          className="tide-wallpaper-button"
          data-wallpaper-action="toggle"
          aria-label={paused ? '继续壁纸轮播' : '暂停壁纸轮播'}
          aria-pressed={paused}
          title={paused ? '继续壁纸轮播' : '暂停壁纸轮播'}
          onClick={onTogglePause}
        >
          {paused ? (
            <Play size={14} strokeWidth={2} aria-hidden="true" />
          ) : (
            <Pause size={14} strokeWidth={2} aria-hidden="true" />
          )}
        </button>
      )}
      <button
        type="button"
        className="tide-wallpaper-button"
        data-wallpaper-action="pack"
        aria-label="壁纸与背景设置"
        title="壁纸与背景设置"
        onClick={onOpenPack}
      >
        <Download size={14} strokeWidth={1.9} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="tide-wallpaper-button"
        data-wallpaper-action="next"
        aria-label="下一张壁纸"
        title="下一张壁纸"
        onClick={onNext}
      >
        <ChevronRight size={15} strokeWidth={2} aria-hidden="true" />
      </button>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Left rail                                                                  */
/* -------------------------------------------------------------------------- */

interface StatusPanelProps {
  status: StatusInfo;
  statusPhase: ConnectionState;
  gameMissing: boolean;
  reminder: UpdateReminder | null;
  hasPlan: boolean;
  latestVersions: LatestVersions | null;
  versionsChecking: boolean;
  refreshing: boolean;
  busy: BusyState | null;
  selectedName: string;
  onlySwitch: boolean;
  disabledForAux: boolean;
  cacheSaving: boolean;
  onRefresh: () => void;
  onTierClick: () => void;
}

function StatusPanel({
  status,
  statusPhase,
  gameMissing,
  reminder,
  hasPlan,
  latestVersions,
  versionsChecking,
  refreshing,
  busy,
  selectedName,
  onlySwitch,
  disabledForAux,
  cacheSaving,
  onRefresh,
  onTierClick,
}: StatusPanelProps) {
  const loading = statusPhase === 'loading';
  const currentLatest = status.ok ? latestVersions?.[status.server as ServerId] : undefined;
  const latestReady = Boolean(currentLatest?.ok && currentLatest.version);
  const gameUpdateAvailable = latestReady && isNewerVersion(currentLatest?.version ?? '', status.version);
  const versionText = status.ok
    ? gameUpdateAvailable
      ? `${status.version}→${currentLatest?.version}`
      : status.version
    : loading
      ? '读取中…'
      : '—';
  const tierText = status.ok ? status.tierLabel : loading ? '读取中…' : '—';
  const toolText = status.ok
    ? status.latestVersion
      ? `${status.toolVersion}→${status.latestVersion}`
      : status.toolVersion
    : loading
      ? '读取中…'
      : '—';
  const serverName = status.ok
    ? SERVER_NAMES[status.server] ?? serverById(status.server as ServerId)?.name ?? status.server
    : '—';
  const latestText = latestReady
    ? currentLatest?.version ?? '—'
    : versionsChecking
      ? '检查中…'
      : '版本未知';

  let note: string;
  if (loading) {
    note = '正在读取当前游戏、档位与工具状态…';
  } else if (gameMissing) {
    note = '未检测到游戏本体：选择服务器与画质档位后点击「下载游戏」；Linux 上还需在「启动设置 → Linux 运行环境」安装 dwproton 与 Wine prefix。';
  } else if (!status.ok) {
    note = status.error ? `状态读取失败：${status.error}` : '状态读取失败，请检查启动配置。';
  } else if (gameUpdateAvailable && reminder !== null && !reminder.available && !hasPlan) {
    note = `当前版本 ${status.version} 与最新 ${currentLatest?.version} 之间没有可用增量包，请重新下载游戏本体。`;
  } else if (busy) {
    const stage =
      busy.stage === 'checking'
        ? '检查游戏环境'
        : busy.stage === 'switching'
          ? `切换到${SERVER_NAMES[busy.server] ?? busy.server}`
          : busy.stage === 'launching'
            ? '启动游戏'
            : onlySwitch
              ? '确认切换完成'
              : '确认游戏已启动';
    note = `${stage}中… 若辅助工具长时间没有进展，会弹出启动保护提示。`;
  } else if (selectedName && selectedName !== serverName) {
    note = `已选择${selectedName}。按右下按钮${onlySwitch ? '只切换' : '切换后进入游戏'}；当前在航${serverName}。`;
  } else if (status.tierUnfinished) {
    note = '当前档位的更新尚未完成，可在工具里运行「校验修复」。';
  } else if (!latestReady && !versionsChecking) {
    note = `一切就绪。三服官方最新版本暂不可用，不影响当前${serverName}启动。`;
  } else {
    note = `一切就绪。当前${serverName}可直接进入游戏；也可先选择其他服务器。`;
  }

  return (
    <section className="rail-panel status-panel tide-status-panel" id="statusPanel" aria-labelledby="status-title">
      <div className="panel-heading">
        <span className="panel-heading__title" id="status-title">
          <span className="tide-status-dot" aria-hidden="true" />
          当前在航
        </span>
        <button
          type="button"
          className="refresh-button tide-refresh"
          id="refreshButton"
          onClick={onRefresh}
          disabled={refreshing || disabledForAux || cacheSaving}
          title="重新读取真实状态、官方版本与更新提醒"
        >
          <RefreshCw
            size={13}
            strokeWidth={1.9}
            className={refreshing ? 'spin' : undefined}
            aria-hidden="true"
          />
          <span>{refreshing ? '刷新中…' : '刷新'}</span>
        </button>
      </div>

      <div className="status-main">
        <strong className={`status-version${gameUpdateAvailable ? ' is-update' : ''}`}>{versionText}</strong>
        {status.ok ? (
          <button
            type="button"
            className="status-tier status-tier--button"
            title="切换画质档位（ww resource）"
            aria-haspopup="dialog"
            disabled={disabledForAux || cacheSaving || busy !== null}
            onClick={onTierClick}
          >
            {tierText}
            <ChevronDown size={12} strokeWidth={2} aria-hidden="true" />
          </button>
        ) : (
          <span className="status-tier">{tierText}</span>
        )}
      </div>

      <dl className="tide-status-facts" aria-label="当前状态">
        <div>
          <dt>当前</dt>
          <dd>{serverName}</dd>
        </div>
        <div>
          <dt>工具</dt>
          <dd className={status.ok && status.latestVersion ? 'is-update' : undefined} title={status.latestVersion ? `ww-manager 有新版本 ${status.latestVersion} 可用；不会自动升级。` : undefined}>
            {toolText}
          </dd>
        </div>
        <div>
          <dt>最新</dt>
          <dd className={gameUpdateAvailable ? 'is-update' : latestReady ? 'is-tide' : undefined}>{latestText}</dd>
        </div>
      </dl>

      <p className="panel-note" id="statusNote">
        {note}
      </p>
    </section>
  );
}

interface TideRailProps {
  logs: LogEntry[];
  activityStatus: ActivityStatus;
  showActivity: boolean;
  activityLeaving: boolean;
  download: DownloadProgress | null;
  pendingDownload: PendingDownload | null;
  resumeOpen: boolean;
  resumeBusy: boolean;
  plan: UpdatePlan | null;
  planVisible: boolean;
  status: StatusInfo;
  statusPhase: ConnectionState;
  gameMissing: boolean;
  reminder: UpdateReminder | null;
  latestVersions: LatestVersions | null;
  versionsChecking: boolean;
  refreshing: boolean;
  busy: BusyState | null;
  selectedName: string;
  onlySwitch: boolean;
  disabledForAux: boolean;
  cacheSaving: boolean;
  onRefresh: () => void;
  onClearActivity: () => void;
  onResumeContinue: () => void;
  onResumeLater: () => void;
  onResumeDiscard: () => void;
  onPlanInstall: () => void;
  onPlanLater: () => void;
  onTierClick: () => void;
  onCancelDownload: () => void;
}

export function TideRail({
  logs,
  activityStatus,
  showActivity,
  activityLeaving,
  download,
  pendingDownload,
  resumeOpen,
  resumeBusy,
  plan,
  planVisible,
  status,
  statusPhase,
  gameMissing,
  reminder,
  latestVersions,
  versionsChecking,
  refreshing,
  busy,
  selectedName,
  onlySwitch,
  disabledForAux,
  cacheSaving,
  onRefresh,
  onClearActivity,
  onResumeContinue,
  onResumeLater,
  onResumeDiscard,
  onPlanInstall,
  onPlanLater,
  onTierClick,
  onCancelDownload,
}: TideRailProps) {
  const showResume = pendingDownload !== null && resumeOpen;
  const showReady = plan !== null && plan.available && plan.ready && planVisible;
  return (
    <section className="tide-rail" aria-label="当前航行信息">
      {download ? (
        <TideDownloadPanel progress={download} onCancel={onCancelDownload} />
      ) : showResume && pendingDownload ? (
        <TideResumePanel
          pending={pendingDownload}
          busy={resumeBusy}
          onContinue={onResumeContinue}
          onLater={onResumeLater}
          onDiscard={onResumeDiscard}
        />
      ) : showReady && plan ? (
        <TideReadyPanel plan={plan} onInstall={onPlanInstall} onLater={onPlanLater} />
      ) : (
        <>
          <StatusPanel
            status={status}
            statusPhase={statusPhase}
            gameMissing={gameMissing}
            reminder={reminder}
            hasPlan={Boolean(plan?.available && plan.ready)}
            latestVersions={latestVersions}
            versionsChecking={versionsChecking}
            refreshing={refreshing}
            busy={busy}
            selectedName={selectedName}
            onlySwitch={onlySwitch}
            disabledForAux={disabledForAux}
            cacheSaving={cacheSaving}
            onRefresh={onRefresh}
            onTierClick={onTierClick}
          />
          {showActivity && (
            <div className={`tide-activity${activityLeaving ? ' is-leaving' : ''}`}>
              <ActivityPanel logs={logs} status={activityStatus} onClear={onClearActivity} />
            </div>
          )}
        </>
      )}
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/* Right helm                                                                 */
/* -------------------------------------------------------------------------- */

interface TideHelmProps {
  currentServer: ServerId | '';
  selectedServer: ServerId;
  busy: BusyState | null;
  onlySwitch: boolean;
  status: StatusInfo;
  latestVersions: LatestVersions | null;
  versionsChecking: boolean;
  locked: boolean;
  utilityDisabled: boolean;
  utilityOpen: boolean;
  utilityToggleRef: RefObject<HTMLButtonElement | null>;
  chips: TideChip[];
  launchMeta: string;
  reminder: UpdateReminder | null;
  reminderDismissed: boolean;
  predownloadDisabled: boolean;
  gameMissing: boolean;
  onReminderStart: () => void;
  onReminderLater: () => void;
  onGameDownload: () => void;
  onSelectServer: (server: ServerId) => void;
  onLaunch: () => void;
  onToggleUtility: () => void;
}

/**
 * The pre-download / update entry that sits left of the launch button on the
 * main surface. Opens a small menu so downloading never touches game files.
 */
function TidePredownloadMenu({
  reminder,
  dismissed,
  disabled,
  onStart,
  onLater,
}: {
  reminder: UpdateReminder;
  dismissed: boolean;
  disabled: boolean;
  onStart: () => void;
  onLater: () => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onPointer = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const target = reminder.targetVersion || '新版本';
  const kind = reminder.isPredownload ? '预下载' : '更新';
  return (
    <div className={`predownload-menu${open ? ' is-open' : ''}`} ref={rootRef}>
      <button
        type="button"
        className="predownload-toggle"
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        title={`${kind} ${target}：只写入更新缓存，不改动游戏文件`}
        onClick={() => setOpen((value) => !value)}
      >
        <Download size={18} strokeWidth={1.9} aria-hidden="true" />
        <span className="predownload-toggle__text">
          <span className="predownload-toggle__sub">{reminder.isPredownload ? '可预下载' : '可更新'}</span>
          <span className="predownload-toggle__label">
            {kind} {target}
          </span>
        </span>
        <ChevronDown size={15} strokeWidth={2} aria-hidden="true" />
      </button>
      {open && (
        <div className="predownload-popover" role="menu" aria-label={`${kind}菜单`}>
          <p className="predownload-popover__head">
            {reminder.isPredownload ? '大版本预下载' : '版本更新'} · {target}
          </p>
          <p className="predownload-popover__note">只写入更新缓存，不改动当前游戏文件，可先继续游戏。</p>
          <button
            type="button"
            role="menuitem"
            className="predownload-item predownload-item--primary"
            disabled={disabled}
            onClick={() => {
              setOpen(false);
              onStart();
            }}
          >
            {reminder.isPredownload ? '后台预下载' : '立即下载'}
          </button>
          {!dismissed && (
            <button
              type="button"
              role="menuitem"
              className="predownload-item"
              disabled={disabled}
              onClick={() => {
                setOpen(false);
                onLater();
              }}
            >
              稍后提醒
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function TideHelm({
  currentServer,
  selectedServer,
  busy,
  onlySwitch,
  status,
  latestVersions,
  versionsChecking,
  locked,
  utilityDisabled,
  utilityOpen,
  utilityToggleRef,
  chips,
  launchMeta,
  reminder,
  reminderDismissed,
  predownloadDisabled,
  gameMissing,
  onReminderStart,
  onReminderLater,
  onGameDownload,
  onSelectServer,
  onLaunch,
  onToggleUtility,
}: TideHelmProps) {
  const selected = serverById(selectedServer);
  const selectedName = selected?.name ?? selectedServer;
  const busyLabel = busy ? (onlySwitch ? '正在切换…' : '正在启动…') : '';
  const launchLabel = busy ? busyLabel : onlySwitch ? '只切换服务器' : '进入游戏';
  const launchDisabled = locked || !status.ok || !selected;
  const statusVersion = status.ok ? status.version : '版本未知';
  const launchSub = busy
    ? `${selectedName} · ${statusVersion}`
    : onlySwitch
      ? `${selectedName} · 不启动游戏`
      : `${selectedName} · ${statusVersion}`;

  return (
    <section className="helm tide-helm" aria-label="启动台控制">
      {chips.length > 0 && (
        <div className="tide-chips">
          {chips.map((chip) => (
            <button
              type="button"
              className="update-chip tide-update-chip"
              key={chip.key}
              title={chip.title}
              aria-label={`${chip.label}，打开对应面板`}
              onClick={chip.onClick}
            >
              {chip.icon === 'ready' ? (
                <Check size={15} strokeWidth={2} aria-hidden="true" />
              ) : chip.icon === 'resume' ? (
                <History size={15} strokeWidth={1.9} aria-hidden="true" />
              ) : (
                <Download size={15} strokeWidth={1.9} aria-hidden="true" />
              )}
              <span>{chip.label}</span>
              <ArrowUpRight className="update-chip__arrow" size={14} strokeWidth={1.9} aria-hidden="true" />
            </button>
          ))}
        </div>
      )}

      <div className="route-block tide-routes">
        <h1 className="field-label" id="routeLabel">
          选择服务器
        </h1>
        <div className="routes" role="group" aria-labelledby="routeLabel">
          {SERVERS.map((server) => {
            const isCurrent = server.id === currentServer;
            const isSelected = server.id === selectedServer;
            const isBusyHere = busy?.server === server.id;
            const channelVersion = latestVersions?.[server.id];
            const versionReady = Boolean(channelVersion?.ok && channelVersion.version);
            const versionPending = versionsChecking && !versionReady;
            const versionText = versionReady
              ? `最新 ${channelVersion?.version}`
              : versionPending
                ? '检查版本…'
                : '版本未知';
            const versionTitle = versionReady
              ? `${server.name}官方最新版本 ${channelVersion?.version}，打开与刷新时自动检查。`
              : versionPending
                ? `正在查询${server.name}官方最新版本…`
                : `${server.name}官方版本暂不可用：${channelVersion?.error ?? latestVersions?.error ?? '网络不可达'}`;
            let stageText = '';
            if (isBusyHere && busy) {
              stageText =
                busy.stage === 'checking'
                  ? '检查环境…'
                  : busy.stage === 'switching'
                    ? '正在切换…'
                    : busy.stage === 'launching'
                      ? '正在启动…'
                      : onlySwitch
                        ? '切换完成'
                        : '启动完成';
            } else if (isCurrent) {
              stageText = '当前 · 直接启动';
            }
            return (
              <button
                key={server.id}
                type="button"
                className={`route tide-route${isCurrent ? ' is-current' : ''}${isSelected ? ' is-selected' : ''}${isBusyHere ? ' is-busy' : ''}`}
                data-server={server.id}
                aria-pressed={isSelected}
                disabled={locked}
                title={versionTitle}
                aria-label={`${isCurrent ? '当前服务器' : '选择服务器'}${server.name}${versionReady ? `，官方最新版本 ${channelVersion?.version}` : ''}`}
                onClick={() => onSelectServer(server.id)}
              >
                <span className="tide-route__name route__name">
                  {server.name}
                </span>
                <span className={`tide-route__latest route__latest${versionPending ? ' is-checking' : ''}${!versionReady && !versionPending ? ' is-unavailable' : ''}`}>
                  {versionText}
                </span>
                {stageText && (
                  <span className={`tide-route__stage dock-server__tag${isBusyHere ? ' is-busy' : ''}`}>
                    {isBusyHere && <LoaderCircle className="spin" size={10} strokeWidth={2} aria-hidden="true" />}
                    {stageText}
                  </span>
                )}
                {isBusyHere && busy && (
                  <span
                    className="tide-route__progress"
                    role="progressbar"
                    aria-label={`${server.name}启动进度`}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={busy.progress}
                  >
                    <span style={{ width: `${busy.progress}%` }} />
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      <div className="launch-row">
        <button
          ref={utilityToggleRef}
          type="button"
          className="utility-toggle"
          id="utilityToggle"
          aria-label="打开启动工具与选项"
          aria-haspopup="dialog"
          aria-expanded={utilityOpen}
          aria-controls="utilityPanel"
          disabled={utilityDisabled}
          onClick={onToggleUtility}
        >
          <Menu size={20} strokeWidth={1.9} aria-hidden="true" />
          <span>工具</span>
        </button>
        {reminder && (
          <TidePredownloadMenu
            reminder={reminder}
            dismissed={reminderDismissed}
            disabled={predownloadDisabled}
            onStart={onReminderStart}
            onLater={onReminderLater}
          />
        )}
        {gameMissing ? (
          <button
            type="button"
            className="launch-button launch-button--download"
            disabled={locked || !selected}
            title="未检测到游戏本体：选择服务器与画质档位后下载（ww download）"
            onClick={onGameDownload}
          >
            <span className="launch-button__text">
              <span className="launch-button__sub">{selectedName} · 未检测到游戏本体</span>
              <span className="launch-button__label">下载游戏</span>
            </span>
            <span className="launch-button__icon" aria-hidden="true">
              <Download size={19} strokeWidth={1.9} />
            </span>
          </button>
        ) : (
        <button
          type="button"
          className="launch-button"
          id="launchButton"
          aria-busy={busy !== null}
          disabled={launchDisabled}
          onClick={onLaunch}
        >
          <span className="launch-button__text">
            <span className="launch-button__sub">{launchSub}</span>
            <span className="launch-button__label">{launchLabel}</span>
          </span>
          <span className="launch-button__icon" aria-hidden="true">
            {busy ? (
              <LoaderCircle className="spin" size={19} strokeWidth={1.9} />
            ) : (
              <ArrowUpRight size={19} strokeWidth={1.9} />
            )}
          </span>
          {busy && (
            <span
              className="tide-launch-progress"
              role="progressbar"
              aria-label="启动进度"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={busy.progress}
            >
              <span style={{ width: `${busy.progress}%` }} />
            </span>
          )}
        </button>
        )}
      </div>
      <p className="launch-meta" id="launchMeta">
        {launchMeta}
      </p>
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/* Upward utility popover                                                     */
/* -------------------------------------------------------------------------- */

const TOOL_ICONS: Record<'verify' | 'cleanup' | 'settings' | 'launch', LucideIcon> = {
  verify: ShieldCheck,
  cleanup: HardDrive,
  settings: SlidersHorizontal,
  launch: Wrench,
};
const UTILITY_TOOLS: Array<'verify' | 'cleanup' | 'settings'> = ['verify', 'cleanup', 'settings'];

interface TideUtilityPanelProps {
  open: boolean;
  disabled: boolean;
  panelRef: RefObject<HTMLDivElement | null>;
  utilityToggleRef: RefObject<HTMLButtonElement | null>;
  cacheMode: CacheMode;
  cacheSaving: boolean;
  onlySwitch: boolean;
  forceVerify: boolean;
  runtimeSupported: boolean;
  gameMissing: boolean;
  onClose: () => void;
  onToolOpen: (tool: ToolId) => void;
  onCacheChange: (mode: CacheMode) => void;
  onOnlySwitchChange: (checked: boolean) => void;
  onForceVerifyChange: (checked: boolean) => void;
  onSystemAction: (action: 'open-dir' | 'config' | 'force-kill' | 'pick-game-dir') => void;
}

export function TideUtilityPanel({
  open,
  disabled,
  panelRef,
  utilityToggleRef,
  cacheMode,
  cacheSaving,
  onlySwitch,
  forceVerify,
  runtimeSupported,
  gameMissing,
  onClose,
  onToolOpen,
  onCacheChange,
  onOnlySwitchChange,
  onForceVerifyChange,
  onSystemAction,
}: TideUtilityPanelProps) {
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (panelRef.current?.contains(target) || utilityToggleRef.current?.contains(target)) return;
      onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      onClose();
      utilityToggleRef.current?.focus();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onClose, panelRef, utilityToggleRef]);

  if (!open) return null;
  const controlsDisabled = disabled || cacheSaving;
  return (
    <div
      ref={panelRef}
      className="utility-panel tide-utility-panel"
      id="utilityPanel"
      role="dialog"
      aria-modal="false"
      aria-label="启动工具与选项"
    >
      <div className="utility-heading">
        <div>
          <h2>出航前</h2>
          <p>校验、清理与工具设置收在这里；版本更新会自动在左下角提醒。</p>
        </div>
        <button type="button" className="tide-utility-close icon-button" aria-label="关闭工具面板" onClick={onClose}>
          <X size={16} strokeWidth={1.8} aria-hidden="true" />
        </button>
      </div>

      {gameMissing && (
        <div className="tide-init-prompt" role="status">
          <p>
            未检测到游戏本体：选择服务器与画质档位后点击「下载游戏」；Linux 上还需在「启动设置 → Linux 运行环境」安装
            dwproton 与 Wine prefix。
          </p>
        </div>
      )}
      {runtimeSupported && !gameMissing && (
        <p className="setup-step__hint">
          Linux 上首次运行前，请在「启动设置 → Linux 运行环境」安装 dwproton 与 Wine prefix。
        </p>
      )}

      <div className="utility-grid">
        {(runtimeSupported ? [...UTILITY_TOOLS, 'launch' as const] : UTILITY_TOOLS).map((id) => {
          const tool = toolById(id);
          const Icon = TOOL_ICONS[id];
          return (
            <button
              key={id}
              type="button"
              className="tool-item"
              data-tool={id}
              disabled={disabled || cacheSaving}
              onClick={() => onToolOpen(id)}
            >
              <span className="tool-item__icon" aria-hidden="true">
                <Icon size={17} strokeWidth={1.75} />
              </span>
              <span>
                <strong>{tool.title}</strong>
                <small>{tool.subtitle}</small>
              </span>
            </button>
          );
        })}
      </div>

      <div className="tide-manual-update">
        <button
          type="button"
          className="manual-update-entry"
          data-manual-update
          disabled={disabled || cacheSaving}
          onClick={() => onToolOpen('incremental')}
        >
          <span className="manual-update-entry__icon" aria-hidden="true">
            <ArrowDownToLine size={16} strokeWidth={1.8} />
          </span>
          <span className="manual-update-entry__copy">
            <strong>手动处理更新</strong>
            <small>下载增量包 / 应用已下载的增量包</small>
          </span>
          <ChevronRight size={15} strokeWidth={1.9} aria-hidden="true" />
        </button>
      </div>

      <fieldset className="tide-cache utility-section" disabled={controlsDisabled}>
        <legend>国际服缓存</legend>
        <div className="tide-cache__options" role="radiogroup" aria-label="国际服缓存策略">
          {CACHE_OPTIONS.map((option) => (
            <label key={option.id} className="tide-cache__option">
              <input
                type="radio"
                name="cache-mode"
                value={option.id}
                checked={cacheMode === option.id}
                onChange={() => onCacheChange(option.id)}
                aria-describedby="cache-help"
              />
              <span>{option.label}</span>
            </label>
          ))}
        </div>
        <p id="cache-help" className="tide-cache__help" aria-live="polite">
          {cacheSaving ? '正在保存缓存策略…' : CACHE_HELP[cacheMode]}
        </p>
      </fieldset>

      <div className="utility-section tide-utility-options" role="group" aria-label="启动选项">
        <label className={`tide-check${controlsDisabled ? ' is-disabled' : ''}`}>
          <input
            type="checkbox"
            checked={onlySwitch}
            disabled={controlsDisabled}
            onChange={(event) => onOnlySwitchChange(event.target.checked)}
          />
          <span className="tide-check__box" aria-hidden="true">
            <Check size={12} strokeWidth={2.8} />
          </span>
          <span>只切换，不启动游戏</span>
        </label>
        <label className={`tide-check${controlsDisabled ? ' is-disabled' : ''}`}>
          <input
            type="checkbox"
            checked={forceVerify}
            disabled={controlsDisabled}
            onChange={(event) => onForceVerifyChange(event.target.checked)}
          />
          <span className="tide-check__box" aria-hidden="true">
            <Check size={12} strokeWidth={2.8} />
          </span>
          <span>强制全量校验</span>
        </label>
      </div>

      <div className="utility-quick tide-quick">
        <button type="button" disabled={controlsDisabled} onClick={() => onSystemAction('pick-game-dir')}>
          修改游戏目录
        </button>
        <button type="button" disabled={controlsDisabled} onClick={() => onSystemAction('open-dir')}>
          打开游戏目录
        </button>
        <button type="button" disabled={controlsDisabled} onClick={() => onSystemAction('config')}>
          配置文件
        </button>
        <button
          type="button"
          className="is-danger"
          disabled={controlsDisabled}
          onClick={() => onSystemAction('force-kill')}
        >
          强制结束游戏
        </button>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Toast (fixed in the top-centre gap, never over either instrument)          */
/* -------------------------------------------------------------------------- */

export function TideToast({ toast }: { toast: ToastState | null }) {
  return (
    <div className="toast-region tide-toast-region" role="status" aria-live="polite" aria-atomic="true">
      {toast && (
        <div className={`toast tide-toast${toast.tone === 'error' ? ' is-error toast--error' : ' toast--success'}`} key={toast.id}>
          {toast.tone === 'error' ? (
            <ShieldAlertIcon />
          ) : (
            <Check size={15} strokeWidth={2.1} aria-hidden="true" />
          )}
          <span>{toast.message}</span>
        </div>
      )}
    </div>
  );
}

function ShieldAlertIcon() {
  // A small coral shield rhyme for errors; keeps the toast stack minimal.
  return (
    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" aria-hidden="true">
      <path
        d="M12 3 4.5 6v5.6c0 4.5 2.9 7.7 7.5 9.4 4.6-1.7 7.5-4.9 7.5-9.4V6L12 3Z"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
      <path d="M12 8.2v5M12 16.3h.01" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
    </svg>
  );
}

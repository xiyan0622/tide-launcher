import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import {
  ArrowDownToLine,
  ArrowRight,
  CheckCircle2,
  CircleAlert,
  Download,
  HardDrive,
  Info,
  LoaderCircle,
  Lock,
  Pencil,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  TriangleAlert,
  Wrench,
  X,
  type LucideIcon,
} from 'lucide-react';
import type {
  CacheMode,
  CleanupCategory,
  CleanupSummary,
  CleanupTarget,
  IncrementalMode,
  LauncherApi,
  SettingItem,
  SettingMutation,
  SettingsPayload,
  SettingValue,
  ToolId,
  ToolJobKind,
} from '../api/types';
import { SERVER_NAMES, toolById } from '../data/mock';
import { LaunchSettingsPanel } from './LaunchSettingsPanel';

const TOOL_ICONS: Record<ToolId, LucideIcon> = {
  cleanup: HardDrive,
  settings: SlidersHorizontal,
  launch: Wrench,
  incremental: ArrowDownToLine,
  verify: ShieldCheck,
};

const FOOTNOTES: Record<ToolId, string> = {
  cleanup: '仅清理 ww-manager 托管的缓存与档位；每次删除前都会再次确认。',
  settings: '修改会交给 ww-manager 校验并写入用户配置；不会改动游戏存档。',
  launch: '启动设置保存在启动器自己的 config.ini，仅影响 Linux 下的游戏启动；不会改动游戏文件。',
  incremental: '下载只写入增量缓存；应用会修改游戏文件，必须先关闭游戏。',
  verify: '校验针对公共资源与当前档位；发现缺失或损坏时会联网补齐。',
};

interface ToolDialogProps {
  tool: ToolId;
  api: LauncherApi;
  onClose: () => void;
  onCacheModeChange: (mode: CacheMode) => void;
  onStartToolJob: (kind: ToolJobKind) => void;
  onOpenSetup: () => void;
}

interface DialogNotice {
  tone: 'info' | 'success' | 'error';
  text: string;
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

export function ToolDialog({
  tool,
  api,
  onClose,
  onCacheModeChange,
  onStartToolJob,
  onOpenSetup,
}: ToolDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const openerRef = useRef<Element | null>(null);
  const [notice, setNotice] = useState<DialogNotice | null>(null);
  const [locked, setLocked] = useState(false);
  const meta = toolById(tool);
  const Icon = TOOL_ICONS[tool];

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

  const requestClose = () => {
    if (!locked) onClose();
  };

  const noticeIcon =
    notice?.tone === 'error' ? (
      <CircleAlert size={14} strokeWidth={1.9} aria-hidden="true" />
    ) : notice?.tone === 'success' ? (
      <CheckCircle2 size={14} strokeWidth={1.9} aria-hidden="true" />
    ) : (
      <Info size={14} strokeWidth={1.9} aria-hidden="true" />
    );

  return (
    <dialog
      ref={dialogRef}
      className="tool-dialog"
      aria-labelledby="tool-dialog-title"
      aria-describedby="tool-dialog-desc"
      onCancel={(event) => {
        event.preventDefault();
        requestClose();
      }}
      onClick={(event) => {
        if (event.target === dialogRef.current) requestClose();
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Tab') return;
        const dialog = dialogRef.current;
        if (!dialog) return;
        const focusable = Array.from(
          dialog.querySelectorAll<HTMLElement>(
            'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
          ),
        ).filter((element) => element.tabIndex >= 0 && element.getClientRects().length > 0);
        if (focusable.length === 0) return;
        const activeIndex = focusable.indexOf(document.activeElement as HTMLElement);
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey) {
          if (activeIndex <= 0) {
            event.preventDefault();
            last.focus();
          }
        } else if (activeIndex === -1 || activeIndex === focusable.length - 1) {
          event.preventDefault();
          first.focus();
        }
      }}
    >
      <div className="tool-dialog__surface">
        <header className="tool-dialog__header">
          <span className="tool-dialog__icon" aria-hidden="true">
            <Icon size={22} strokeWidth={1.65} />
          </span>
          <div className="tool-dialog__heading-wrap">
            <h2
              id="tool-dialog-title"
              ref={headingRef}
              tabIndex={-1}
              className="tool-dialog__heading"
            >
              {meta.title}
            </h2>
            <p id="tool-dialog-desc" className="tool-dialog__subtitle">
              {meta.dialogSubtitle}
            </p>
          </div>
          <button
            type="button"
            className="dialog-close"
            aria-label={`关闭${meta.title}`}
            title={locked ? '正在处理，请稍候' : '关闭'}
            disabled={locked}
            onClick={requestClose}
          >
            <X size={18} strokeWidth={1.8} aria-hidden="true" />
          </button>
        </header>

        <div className="tool-dialog__body">
          {tool === 'cleanup' && (
            <CleanupPanel
              api={api}
              onNotice={setNotice}
              onLockChange={setLocked}
            />
          )}
          {tool === 'settings' && (
            <SettingsPanel
              api={api}
              onNotice={setNotice}
              onLockChange={setLocked}
              onCacheModeChange={onCacheModeChange}
              onOpenSetup={onOpenSetup}
            />
          )}
          {tool === 'launch' && (
            <LaunchSettingsPanel
              api={api}
              onNotice={setNotice}
              onLockChange={setLocked}
              onOpenSetup={onOpenSetup}
            />
          )}
          {tool === 'incremental' && (
            <IncrementalPanel onStart={(mode) => onStartToolJob(mode)} />
          )}
          {tool === 'verify' && <VerifyPanel onStart={() => onStartToolJob('verify')} />}
        </div>

        {notice && (
          <p className={`dialog-notice dialog-notice--${notice.tone}`} role={notice.tone === 'error' ? 'alert' : 'status'}>
            {noticeIcon}
            <span>{notice.text}</span>
          </p>
        )}

        <footer className="tool-dialog__footer">
          <p className="dialog-footnote">{FOOTNOTES[tool]}</p>
          <div className="dialog-actions">
            <button type="button" className="button button--outline" onClick={requestClose} disabled={locked}>
              {locked ? '正在处理…' : '关闭'}
            </button>
          </div>
        </footer>
      </div>
    </dialog>
  );
}

/* -------------------------------------------------------------------------- */
/*  Disk cleanup                                                              */
/* -------------------------------------------------------------------------- */

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GiB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(2)} MiB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${Math.round(bytes)} B`;
}

function targetDetail(target: CleanupTarget, category: CleanupCategory): string {
  if (target.active) return '当前服务器正在使用，请先切换到其他服务器后再清理。';
  if (target.cleanup === 'uninstall') {
    return '将删除游戏本体文件，只保留 .ww_manager 中的安装数据；之后需要重新下载游戏。';
  }
  if (target.cleanup === 'tier') {
    return target.defaultTier
      ? '这是当前默认档位；删除后需要重新安装该档位才能进入游戏。'
      : '已安装的档位内容、各服缓存副本与安装登记。';
  }
  if (target.empty) return '当前没有可清理的内容。';
  if (target.cleanup === 'delta') return '该服的差异缓存文件，以及相关的切换补丁。';
  if (target.cleanup === 'digest') return 'md5 校验摘要；删除后下次校验会重新计算，不影响存档。';
  switch (target.key) {
    case 'download:pending':
      return '尚未应用的增量计划与分包传输缓存。';
    case 'download:history':
      return '已应用更新的历史包，可安全清理。';
    case 'temp:staging':
      return '中断遗留的切换暂存目录。';
    default:
      return category.description;
  }
}

function targetMetric(target: CleanupTarget): { value: string; detail: string } {
  if (target.empty) return { value: '—', detail: '0 个文件' };
  const { usage } = target;
  if (target.cleanup === 'tier') {
    return { value: formatBytes(usage.logical), detail: `${usage.files} 个文件 · 含各服副本` };
  }
  const primary = usage.exclusive > 0 ? usage.exclusive : usage.logical > 0 ? usage.logical : usage.shared;
  const detail =
    usage.exclusive === 0 && usage.shared > 0
      ? `${usage.files} 个文件 · 与其他项共用`
      : `${usage.files} 个文件`;
  return { value: formatBytes(primary), detail };
}

function actionLabel(target: CleanupTarget): string {
  if (target.cleanup === 'uninstall') return '卸载…';
  if (target.cleanup === 'tier') return '删除档位';
  return '清理';
}

interface CleanupPanelProps {
  api: LauncherApi;
  onNotice: (notice: DialogNotice | null) => void;
  onLockChange: (locked: boolean) => void;
}

function CleanupPanel({ api, onNotice, onLockChange }: CleanupPanelProps) {
  const [summary, setSummary] = useState<CleanupSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedCategory, setSelectedCategory] = useState('servers');
  const [pending, setPending] = useState<CleanupTarget | null>(null);
  const [typedServer, setTypedServer] = useState('');
  const [deleting, setDeleting] = useState(false);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const loadSummary = async (preserveNotice = false) => {
    setLoading(true);
    setLoadError(null);
    if (!preserveNotice) onNotice(null);
    try {
      const data = await api.cleanupSummary();
      if (!data.ok) {
        setSummary(null);
        setLoadError(data.error || '读取清理摘要失败。');
        return;
      }
      setSummary(data);
      setSelectedCategory((previous) =>
        data.categories.some((category) => category.key === previous)
          ? previous
          : (data.categories[0]?.key ?? 'servers'),
      );
    } catch (error) {
      setSummary(null);
      setLoadError(errorText(error));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadSummary();
    // Only once when the dialog opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!pending) return;
    const frame = window.requestAnimationFrame(() => cancelRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [pending]);

  const category =
    summary?.categories.find((item) => item.key === selectedCategory) ??
    summary?.categories[0] ??
    null;

  const selectTabByKeyboard = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (!summary) return;
    const keys = summary.categories.map((item) => item.key);
    if (keys.length === 0) return;
    let next = index;
    if (event.key === 'ArrowRight') next = (index + 1) % keys.length;
    else if (event.key === 'ArrowLeft') next = (index - 1 + keys.length) % keys.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = keys.length - 1;
    else return;
    event.preventDefault();
    setSelectedCategory(keys[next]);
    document.getElementById(`cleanup-tab-${keys[next]}`)?.focus();
  };

  const openConfirm = (target: CleanupTarget) => {
    onNotice(null);
    setTypedServer('');
    setPending(target);
  };

  const cancelConfirm = () => {
    if (deleting) return;
    setPending(null);
    setTypedServer('');
  };

  const confirmDelete = async () => {
    if (!pending || !category || deleting) return;
    if (pending.cleanup === 'uninstall' && typedServer.trim() !== pending.server) return;
    setDeleting(true);
    onLockChange(true);
    onNotice(null);
    try {
      const result = await api.cleanupDelete({
        category: category.key,
        key: pending.key,
        confirmed: true,
        confirmServer: pending.cleanup === 'uninstall' ? typedServer.trim() : null,
      });
      if (result.ok) {
        const bytes =
          result.freed.exclusive > 0
            ? result.freed.exclusive
            : result.freed.logical > 0
              ? result.freed.logical
              : result.usageBefore.exclusive > 0
                ? result.usageBefore.exclusive
                : result.usageBefore.logical;
        let text =
          result.cleanup === 'uninstall'
            ? `已卸载「${result.label}」。`
            : `已清理「${result.label}」，释放约 ${formatBytes(bytes)}。`;
        if (result.freeDelta && result.freeDelta > 0) {
          text += ` 磁盘可用空间增加 ${formatBytes(result.freeDelta)}。`;
        }
        onNotice({ tone: 'success', text });
      } else {
        onNotice({ tone: 'error', text: result.error || '清理未完成，请稍后重试。' });
      }
    } catch (error) {
      onNotice({ tone: 'error', text: `清理未完成：${errorText(error)}` });
    } finally {
      setDeleting(false);
      onLockChange(false);
      setPending(null);
      setTypedServer('');
      await loadSummary(true);
    }
  };

  if (loading && !summary) {
    return (
      <div className="tool-state" role="status">
        <LoaderCircle className="spin" size={20} strokeWidth={1.8} aria-hidden="true" />
        <div>
          <strong>正在读取清理摘要…</strong>
          <p>正在统计服务器缓存、画质档位、摘要与临时文件。</p>
        </div>
      </div>
    );
  }

  if (loadError || !summary) {
    return (
      <div className="tool-state tool-state--error" role="alert">
        <TriangleAlert size={20} strokeWidth={1.8} aria-hidden="true" />
        <div>
          <strong>读取清理摘要失败</strong>
          <p>{loadError || '清理服务没有返回摘要。'}</p>
        </div>
        <button type="button" className="button button--outline button--small" onClick={() => void loadSummary()}>
          <RefreshCw size={13} strokeWidth={1.8} aria-hidden="true" />
          重试
        </button>
      </div>
    );
  }

  const activeServerName = SERVER_NAMES[summary.activeServer] ?? summary.activeServer ?? '未知';
  const formLocked = loading || deleting || pending !== null;
  const canConfirmUninstall = pending?.cleanup !== 'uninstall' || typedServer.trim() === pending.server;

  return (
    <div className="cleanup-panel">
      <div className="cleanup-toolbar">
        <p className="cleanup-environment">
          <span className="cleanup-environment__dot" aria-hidden="true" />
          当前 {activeServerName}
          <span aria-hidden="true">·</span>
          默认档位 {(summary.activeTier || '—').toUpperCase()}
        </p>
        <button
          type="button"
          className="tool-refresh"
          onClick={() => void loadSummary()}
          disabled={formLocked}
          title="重新统计可清理内容"
        >
          <RefreshCw className={loading ? 'spin' : undefined} size={14} strokeWidth={1.9} aria-hidden="true" />
          <span>{loading ? '刷新中…' : '刷新'}</span>
        </button>
      </div>

      {summary.gameRunning && (
        <div className="cleanup-lock" role="status">
          <Lock size={15} strokeWidth={1.9} aria-hidden="true" />
          <span>
            <strong>游戏正在运行</strong>
            {summary.gameProcesses.length > 0 ? `（${summary.gameProcesses.join('、')}）` : ''}
            ，当前仅只读预览，关闭游戏后才能清理。
          </span>
        </div>
      )}

      <div className="cleanup-tabs" role="tablist" aria-label="清理类别">
        {summary.categories.map((item, index) => {
          const isSelected = item.key === category?.key;
          const nonEmpty = item.targets.filter((target) => !target.empty).length;
          return (
            <button
              key={item.key}
              id={`cleanup-tab-${item.key}`}
              type="button"
              role="tab"
              aria-selected={isSelected}
              aria-controls={`cleanup-panel-${item.key}`}
              tabIndex={isSelected ? 0 : -1}
              className={`cleanup-tab${isSelected ? ' is-selected' : ''}`}
              disabled={formLocked && !isSelected}
              onClick={() => {
                setSelectedCategory(item.key);
                onNotice(null);
              }}
              onKeyDown={(event) => selectTabByKeyboard(event, index)}
            >
              <span>{item.label}</span>
              {nonEmpty > 0 && <span className="cleanup-tab__count" aria-label={`${nonEmpty} 项有内容`}>{nonEmpty}</span>}
            </button>
          );
        })}
      </div>

      {category && (
        <div
          className="cleanup-category"
          id={`cleanup-panel-${category.key}`}
          role="tabpanel"
          aria-labelledby={`cleanup-tab-${category.key}`}
        >
          <p className="cleanup-category__desc">{category.description}</p>
          {category.targets.length === 0 ? (
            <div className="cleanup-empty">
              <CheckCircle2 size={18} strokeWidth={1.7} aria-hidden="true" />
              <span>这一类别没有可清理的内容。</span>
            </div>
          ) : (
            <ul className="cleanup-targets" role="list" aria-label={`${category.label}清理项`}>
              {category.targets.map((target) => {
                const metric = targetMetric(target);
                const canDelete = !target.active && !target.empty;
                const tone = target.active ? 'active' : target.empty ? 'quiet' : 'ready';
                return (
                  <li
                    key={target.key}
                    className={`cleanup-target${target.active ? ' is-active' : ''}${target.defaultTier ? ' is-warning' : ''}`}
                  >
                    <span className={`cleanup-pip cleanup-pip--${tone}`} aria-hidden="true" />
                    <div className="cleanup-target__copy">
                      <div className="cleanup-target__heading">
                        <span className="cleanup-target__title">{target.label}</span>
                        {target.active && <span className="cleanup-state cleanup-state--active">使用中</span>}
                        {target.defaultTier && !target.empty && (
                          <span className="cleanup-state cleanup-state--danger">当前默认</span>
                        )}
                      </div>
                      <p className="cleanup-target__detail">{targetDetail(target, category)}</p>
                    </div>
                    <div className="cleanup-target__metric">
                      <span className="cleanup-target__value">{metric.value}</span>
                      <span className="cleanup-target__files">{metric.detail}</span>
                    </div>
                    <div className="cleanup-target__action">
                      {canDelete ? (
                        <button
                          type="button"
                          className={`target-button${target.cleanup === 'uninstall' || target.defaultTier ? ' target-button--warn' : ''}`}
                          disabled={summary.gameRunning || deleting || pending !== null}
                          title={summary.gameRunning ? '请先关闭游戏' : undefined}
                          onClick={() => openConfirm(target)}
                        >
                          {target.cleanup !== 'uninstall' && (
                            <Trash2 size={13} strokeWidth={1.8} aria-hidden="true" />
                          )}
                          {actionLabel(target)}
                        </button>
                      ) : target.active ? null : (
                        <span className="cleanup-state cleanup-state--quiet">无内容</span>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}

      {pending && category && (
        <section className="confirm-card" aria-labelledby="cleanup-confirm-title" role="group">
          <div className="confirm-card__head">
            <span className="confirm-card__icon" aria-hidden="true">
              {pending.cleanup === 'uninstall' || pending.defaultTier ? (
                <TriangleAlert size={17} strokeWidth={1.8} />
              ) : (
                <Trash2 size={16} strokeWidth={1.8} />
              )}
            </span>
            <div>
              <h3 id="cleanup-confirm-title">
                {pending.cleanup === 'uninstall'
                  ? `卸载「${pending.label}」？`
                  : pending.cleanup === 'tier'
                    ? `删除「${pending.label}」档位？`
                    : `清理「${pending.label}」？`}
              </h3>
              <p>
                {pending.cleanup === 'uninstall'
                  ? '这会删除游戏本体文件，只保留 .ww_manager 安装数据；操作不可撤销。'
                  : pending.cleanup === 'tier'
                    ? pending.defaultTier
                      ? '这是当前默认档位。删除后需要重新下载并安装该档位，否则无法正常进入游戏。'
                      : '将删除该档位的内容、同档位缓存副本与安装登记；之后需要重新下载。'
                    : `将删除${targetMetric(pending).value}的缓存；需要时 ww-manager 会重新获取。`}
              </p>
              {pending.cleanup === 'uninstall' && (
                <label className="confirm-card__input">
                  <span>
                    输入服务器名 <code>{pending.server}</code> 以确认卸载
                  </span>
                  <input
                    ref={inputRef}
                    type="text"
                    value={typedServer}
                    onChange={(event) => setTypedServer(event.target.value)}
                    placeholder={pending.server}
                    disabled={deleting}
                    autoComplete="off"
                    spellCheck={false}
                    aria-label={`输入服务器名 ${pending.server} 以确认卸载`}
                  />
                </label>
              )}
            </div>
          </div>
          <div className="confirm-card__actions">
            <button
              ref={cancelRef}
              type="button"
              className="button button--outline"
              disabled={deleting}
              onClick={cancelConfirm}
            >
              取消
            </button>
            <button
              type="button"
              className="button button--danger"
              disabled={deleting || !canConfirmUninstall}
              onClick={() => void confirmDelete()}
            >
              {deleting
                ? '正在处理…'
                : pending.cleanup === 'uninstall'
                  ? '确认卸载游戏'
                  : pending.cleanup === 'tier'
                    ? '确认删除档位'
                    : '确认清理'}
            </button>
          </div>
        </section>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*  Tool settings                                                             */
/* -------------------------------------------------------------------------- */

const SETTING_HELP: Record<string, string> = {
  lang: 'ww 命令行界面语言：zh 中文 / en 英文。',
  proxy: 'HTTP/HTTPS 代理地址，例如 http://127.0.0.1:7890；留空时回退到环境变量。',
  default_path: 'ww 不带 --path 时使用的游戏目录；换服命令会沿用此默认路径。',
  'http.timeout': 'HTTP 请求超时（秒），范围 1–300。',
  'http.retries': 'HTTP 请求重试次数，范围 0–10。',
  'download.workers': '同时下载的文件数，范围 1–32。',
  'download.segments': '单个大文件的分段下载数，范围 1–64。',
  'download.connections': '下载连接数上限，范围 1–64。',
  'download.segment_threshold': '超过该大小的文件才分段下载，可写 32M；范围 1M–4G。',
  'download.stall_seconds': '单段多久没有进展判定为卡住（秒），范围 5–600。',
  'download.stall_rate': '判定卡住的速度阈值（字节/秒），低于它视为没有进展。',
  'download.global_stall_seconds': '所有连接都没有进展多久判定为卡住（秒），范围 10–1800。',
  'verify.workers': '校验文件的并行度，范围 1–32。',
  'apply.workers': '应用增量包的并行度，范围 1–16。',
  'incremental.pipeline_apply': '预下载时边下载边预合并补丁（true / false，默认 false，上游标注为实验性）：补丁生成在下载暂存区，不改游戏目录；预合并失败只告警，不会中断下载，之后应用仍会重试。开启后会额外占用磁盘空间和 CPU。',
  'checkout.cache_mode': '国际服切换的缓存策略：full 完整缓存、patch 补丁缓存、auto 按文件系统选择；官服 ↔ B 服不受影响。',
  'remind.incremental': '更新提醒总开关（true / false）：开启后，交互终端里的 ww 命令结束时显示增量包或工具新版提醒。',
  'remind.desktop': '桌面通知开关（true / false）：发现可下载的增量包或工具新版时发送系统通知；上游目前仅在 Linux 上支持，Windows 上不会弹通知。',
};

function sourceLabel(source: string): string {
  if (source === 'config') return '配置文件';
  if (source === 'env') return '环境变量';
  if (source === 'default') return '默认值';
  return source || '未知';
}

export function formatSettingValue(key: string, value: SettingValue): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  const text = String(value);
  if (text === '') return '（空）';
  if (key === 'lang') {
    if (text === 'zh') return 'zh（中文）';
    if (text === 'en') return 'en（English）';
  }
  if (key === 'checkout.cache_mode') {
    if (text === 'full') return 'full（完整缓存）';
    if (text === 'patch') return 'patch（补丁缓存）';
    if (text === 'auto') return 'auto（按文件系统自动）';
  }
  if (typeof value === 'number') {
    if (key === 'download.segment_threshold') return `${text}（${formatBytes(value)}）`;
    if (key === 'download.stall_rate') return `${text} B/s（约 ${formatBytes(value)}/s）`;
    return String(value);
  }
  return text;
}

function editHint(key: string): string {
  if (key === 'lang') return '可填 zh（中文）或 en（English）。';
  if (key === 'checkout.cache_mode') return '可填 full（完整缓存）、patch（补丁缓存）或 auto（按文件系统选择）。';
  if (key === 'remind.incremental' || key === 'remind.desktop' || key === 'incremental.pipeline_apply') return '可填 true（开启）或 false（关闭）。';
  if (key === 'proxy') return '例如 http://127.0.0.1:7890。';
  if (key === 'default_path') return '填写包含 Wuthering Waves.exe 的游戏目录。';
  return '输入新的取值；留空不会保存，恢复默认请用「清除自定义值」。';
}

interface SettingsPanelProps {
  api: LauncherApi;
  onNotice: (notice: DialogNotice | null) => void;
  onLockChange: (locked: boolean) => void;
  onCacheModeChange: (mode: CacheMode) => void;
  onOpenSetup: () => void;
}

function SettingsPanel({
  api,
  onNotice,
  onLockChange,
  onCacheModeChange,
  onOpenSetup,
}: SettingsPanelProps) {
  const [settings, setSettings] = useState<SettingsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [clearPending, setClearPending] = useState(false);
  const [busy, setBusy] = useState(false);
  const editInputRef = useRef<HTMLInputElement>(null);
  const clearCancelRef = useRef<HTMLButtonElement>(null);

  const loadSettings = async (selectKey?: string | null, preserveNotice = false) => {
    setLoading(true);
    setLoadError(null);
    if (!preserveNotice) onNotice(null);
    try {
      const data = await api.getSettings();
      setSettings(data);
      setSelectedKey((previous) => {
        const wanted = selectKey ?? previous;
        return wanted && data.items.some((item) => item.key === wanted)
          ? wanted
          : (data.items[0]?.key ?? null);
      });
    } catch (error) {
      setSettings(null);
      setLoadError(errorText(error));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadSettings();
    // Only once when the dialog opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!editing) return;
    const frame = window.requestAnimationFrame(() => {
      editInputRef.current?.focus();
      editInputRef.current?.select();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [editing]);

  useEffect(() => {
    if (!clearPending) return;
    const frame = window.requestAnimationFrame(() => clearCancelRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [clearPending]);

  const selected: SettingItem | undefined = settings?.items.find((item) => item.key === selectedKey);

  const applyMutation = (result: SettingMutation) => {
    setSettings(result.settings);
    setSelectedKey((previous) =>
      previous && result.settings.items.some((item) => item.key === previous)
        ? previous
        : (result.settings.items[0]?.key ?? null),
    );
    if (result.cacheMode) onCacheModeChange(result.cacheMode);
  };

  const selectItem = (key: string) => {
    if (busy) return;
    setSelectedKey(key);
    setEditing(false);
    setClearPending(false);
    onNotice(null);
  };

  const beginEdit = () => {
    if (!selected || busy) return;
    setDraft(selected.value === null || selected.value === undefined ? '' : String(selected.value));
    setClearPending(false);
    setEditing(true);
    onNotice(null);
  };

  const beginClear = () => {
    if (!selected || busy) return;
    setEditing(false);
    setClearPending(true);
    onNotice(null);
  };

  const cancelForms = () => {
    if (busy) return;
    setEditing(false);
    setClearPending(false);
  };

  const submitEdit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!selected || busy) return;
    const value = draft.trim();
    if (!value) {
      onNotice({ tone: 'error', text: '取值不能为空；要恢复默认值或环境变量，请使用「清除自定义值」。' });
      return;
    }
    setBusy(true);
    onLockChange(true);
    onNotice(null);
    try {
      const result = await api.setSetting(selected.key, value);
      applyMutation(result);
      setEditing(false);
      onNotice({ tone: 'success', text: result.notice || `已保存 ${selected.key}。` });
    } catch (error) {
      onNotice({ tone: 'error', text: errorText(error) });
    } finally {
      setBusy(false);
      onLockChange(false);
    }
  };

  const confirmClear = async () => {
    if (!selected || busy) return;
    setBusy(true);
    onLockChange(true);
    onNotice(null);
    try {
      const result = await api.unsetSetting(selected.key);
      applyMutation(result);
      setClearPending(false);
      onNotice({ tone: 'success', text: result.notice || `已清除 ${selected.key} 的自定义值。` });
    } catch (error) {
      onNotice({ tone: 'error', text: errorText(error) });
    } finally {
      setBusy(false);
      onLockChange(false);
    }
  };

  if (loading && !settings) {
    return (
      <div className="tool-state" role="status">
        <LoaderCircle className="spin" size={20} strokeWidth={1.8} aria-hidden="true" />
        <div>
          <strong>正在读取 ww config…</strong>
          <p>正在获取用户级设置、当前取值与来源。</p>
        </div>
      </div>
    );
  }

  if (loadError || !settings) {
    return (
      <div className="tool-state tool-state--error" role="alert">
        <TriangleAlert size={20} strokeWidth={1.8} aria-hidden="true" />
        <div>
          <strong>读取工具设置失败</strong>
          <p>{loadError || 'ww config 没有返回设置项。'}</p>
        </div>
        <button type="button" className="button button--outline button--small" onClick={() => void loadSettings(selectedKey)}>
          <RefreshCw size={13} strokeWidth={1.8} aria-hidden="true" />
          重试
        </button>
      </div>
    );
  }

  return (
    <div className="settings-panel">
      <div className="settings-summary">
        <p title={settings.configFile ? `配置文件：${settings.configFile}` : undefined}>
          ww-manager 的用户级设置。修改会由 ww config 校验并写入配置文件；当前取值来自环境变量、配置文件或默认值。
        </p>
        <div className="settings-summary__tools">
          <span className="count-chip">{settings.items.length} 项</span>
          <button
            type="button"
            className="button button--outline button--small"
            disabled={busy}
            onClick={onOpenSetup}
          >
            <Sparkles size={13} strokeWidth={1.9} aria-hidden="true" />
            重新打开初始化引导
          </button>
          <button
            type="button"
            className="tool-refresh"
            onClick={() => {
              setEditing(false);
              setClearPending(false);
              void loadSettings(selectedKey);
            }}
            disabled={loading || busy}
          >
            <RefreshCw className={loading ? 'spin' : undefined} size={14} strokeWidth={1.9} aria-hidden="true" />
            <span>{loading ? '刷新中…' : '刷新'}</span>
          </button>
        </div>
      </div>

      <ul className="settings-list settings-list--interactive" role="list" aria-label="ww-manager 配置项">
        {settings.items.map((item) => {
          const isSelected = item.key === selectedKey;
          return (
            <li key={item.key}>
              <button
                type="button"
                className={`settings-item${isSelected ? ' is-selected' : ''}`}
                aria-pressed={isSelected}
                onClick={() => selectItem(item.key)}
              >
                <span className="settings-item__key">{item.key}</span>
                <span className="settings-item__value">{formatSettingValue(item.key, item.value)}</span>
                <span className={`settings-item__source settings-item__source--${item.source}`}>
                  {sourceLabel(item.source)}
                </span>
              </button>
            </li>
          );
        })}
      </ul>

      {selected && (
        <section className="setting-detail" aria-label={`${selected.key} 详情`}>
          <div className="setting-detail__head">
            <code className="setting-detail__key">{selected.key}</code>
            <span className="setting-detail__value">{formatSettingValue(selected.key, selected.value)}</span>
            <span className="setting-detail__source">{sourceLabel(selected.source)}</span>
          </div>
          <p id="setting-desc" className="setting-detail__desc">
            {SETTING_HELP[selected.key] || selected.description || '该配置项暂无说明。'}
          </p>
          {selected.source === 'env' && (
            <p className="setting-detail__env">
              当前由环境变量覆盖；即使写入配置文件，生效值仍可能来自环境变量。
            </p>
          )}

          {editing ? (
            <form className="setting-editor" onSubmit={(event) => void submitEdit(event)}>
              <label htmlFor="setting-edit-input">修改 {selected.key}</label>
              <div className="setting-editor__row">
                <input
                  ref={editInputRef}
                  id="setting-edit-input"
                  type="text"
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  disabled={busy}
                  autoComplete="off"
                  spellCheck={false}
                  aria-describedby="setting-edit-hint"
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') {
                      event.preventDefault();
                      event.stopPropagation();
                      cancelForms();
                    }
                  }}
                />
                <button type="submit" className="button button--primary button--small" disabled={busy}>
                  {busy ? '正在保存…' : '保存修改'}
                </button>
                <button type="button" className="button button--quiet button--small" disabled={busy} onClick={cancelForms}>
                  取消
                </button>
              </div>
              <p className="setting-editor__hint" id="setting-edit-hint">
                {editHint(selected.key)}
              </p>
            </form>
          ) : clearPending ? (
            <div className="setting-clear" role="group" aria-label={`清除 ${selected.key} 的自定义值确认`}>
              <p>
                清除「{selected.key}」在配置文件里的自定义值？
                {selected.source === 'env'
                  ? ' 当前仍有环境变量覆盖，清除后生效值可能不变。'
                  : ' 清除后会回到默认值。'}
              </p>
              <div className="setting-clear__actions">
                <button
                  ref={clearCancelRef}
                  type="button"
                  className="button button--outline button--small"
                  disabled={busy}
                  onClick={cancelForms}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="button button--danger button--small"
                  disabled={busy}
                  onClick={() => void confirmClear()}
                >
                  {busy ? '正在清除…' : '确认清除'}
                </button>
              </div>
            </div>
          ) : (
            <div className="setting-detail__actions">
              <button type="button" className="button button--outline button--small" disabled={busy} onClick={beginEdit}>
                <Pencil size={13} strokeWidth={1.8} aria-hidden="true" />
                修改…
              </button>
              <button
                type="button"
                className="button button--quiet button--small"
                disabled={busy || selected.source === 'default'}
                title={selected.source === 'default' ? '当前已是默认值，没有自定义值可清除' : undefined}
                onClick={beginClear}
              >
                清除自定义值
              </button>
              <span className="setting-detail__hint">
                修改由 ww-manager 校验；清除后回到默认值或环境变量。
              </span>
            </div>
          )}
        </section>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*  Incremental update                                                        */
/* -------------------------------------------------------------------------- */

function IncrementalPanel({ onStart }: { onStart: (mode: IncrementalMode) => void }) {
  const [confirmApply, setConfirmApply] = useState(false);
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!confirmApply) return;
    const frame = window.requestAnimationFrame(() => cancelRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [confirmApply]);

  if (confirmApply) {
    return (
      <div className="choice-content">
        <div className="tool-confirm-card" role="group" aria-labelledby="apply-confirm-title">
          <div className="tool-confirm-card__head">
            <span className="tool-confirm-card__icon" aria-hidden="true">
              <TriangleAlert size={18} strokeWidth={1.8} />
            </span>
            <div>
              <h3 id="apply-confirm-title">确认应用已下载的增量包？</h3>
              <p>这一步会修改现有游戏文件，请确认游戏已经关闭并已完成维护。</p>
            </div>
          </div>
          <ul className="tool-confirm-card__points">
            <li>Windows x64 会优先调用 ww-manager 的原生补丁器；不可用时会自动回退。</li>
            <li>如果某个分组失败，ww 可能回退为完整下载；建议应用后再做一次校验修复。</li>
          </ul>
          <div className="tool-confirm-card__actions">
            <button
              ref={cancelRef}
              type="button"
              className="button button--outline"
              onClick={() => setConfirmApply(false)}
            >
              取消
            </button>
            <button type="button" className="button button--gold" onClick={() => onStart('apply')}>
              <CheckCircle2 size={15} strokeWidth={1.9} aria-hidden="true" />
              确认应用增量包
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="choice-content">
      <p className="dialog-lead">你此刻想做什么？</p>
      <button type="button" className="choice-button" onClick={() => onStart('download')}>
        <span className="choice-button__icon" aria-hidden="true">
          <Download size={19} strokeWidth={1.7} />
        </span>
        <span className="choice-button__copy">
          <span className="choice-button__title">下载增量包</span>
          <span className="choice-button__desc">
            只写入下载缓存，不改动游戏文件；游戏运行时也可以下载。
          </span>
        </span>
        <span className="choice-button__trail" aria-hidden="true">
          仅下载
          <ArrowRight size={15} strokeWidth={1.8} />
        </span>
      </button>
      <button type="button" className="choice-button" onClick={() => setConfirmApply(true)}>
        <span className="choice-button__icon" aria-hidden="true">
          <CheckCircle2 size={19} strokeWidth={1.7} />
        </span>
        <span className="choice-button__copy">
          <span className="choice-button__title">应用增量包</span>
          <span className="choice-button__desc">
            把已下载的补丁写入游戏；需要先关闭游戏，应用后建议校验修复一次。
          </span>
        </span>
        <span className="choice-button__trail" aria-hidden="true">
          关闭游戏后
          <ArrowRight size={15} strokeWidth={1.8} />
        </span>
      </button>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*  Verify and repair                                                         */
/* -------------------------------------------------------------------------- */

function VerifyPanel({ onStart }: { onStart: () => void }) {
  const [confirming, setConfirming] = useState(false);
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!confirming) return;
    const frame = window.requestAnimationFrame(() => cancelRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [confirming]);

  return (
    <div className="verify-content">
      <div className="verify-symbol" aria-hidden="true">
        <ShieldCheck size={30} strokeWidth={1.5} />
      </div>
      <p className="verify-lead">将重新校验公共文件与当前画质档位，并补齐缺失或损坏的部分。</p>
      <ul className="verify-points" role="list">
        <li>游戏运行时无法执行，请先关闭游戏。</li>
        <li>若勾选了「强制全量校验」，切换服务器时也会强制同步并可能下载更多文件。</li>
        <li>校验不等同于清理缓存，不会删除已下载的游戏内容。</li>
      </ul>
      {!confirming ? (
        <button type="button" className="button button--outline verify-start" onClick={() => setConfirming(true)}>
          <ShieldCheck size={15} strokeWidth={1.85} aria-hidden="true" />
          开始校验
        </button>
      ) : (
        <div className="inline-confirm" role="group" aria-labelledby="verify-confirm-title">
          <div className="inline-confirm__head">
            <TriangleAlert size={16} strokeWidth={1.8} aria-hidden="true" />
            <div>
              <h3 id="verify-confirm-title">开始全量校验并修复？</h3>
              <p>
                将执行 <code>ww sync --recheck</code>：全量哈希校验公共资源与当前档位资源包，发现缺失或损坏时会从官方源下载补齐，可能下载数百 MB 到数 GB。请保持网络可用并关闭游戏。
              </p>
            </div>
          </div>
          <div className="inline-confirm__actions">
            <button
              ref={cancelRef}
              type="button"
              className="button button--outline button--small"
              onClick={() => setConfirming(false)}
            >
              取消
            </button>
            <button type="button" className="button button--gold button--small" onClick={onStart}>
              <CheckCircle2 size={14} strokeWidth={1.9} aria-hidden="true" />
              确认并开始校验
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

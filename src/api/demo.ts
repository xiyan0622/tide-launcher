import { CACHE_OPTIONS, SERVERS, serverById } from '../data/mock';
import type { WallpaperTheme } from '../data/wallpaperTypes';
import wallpaperCatalog from '../../scripts/wallpaper-pack.catalog.json';
import nightTide from '../assets/default/night-tide.svg';
import jadeTide from '../assets/default/jade-tide.svg';
import amberAfterglow from '../assets/default/amber-afterglow.svg';
import type {
  ActionResult,
  BackgroundImage,
  BackgroundSettings,
  BackgroundStatus,
  BackendInfo,
  CacheMode,
  CacheModeResult,
  CleanupCategory,
  CleanupDeleteRequest,
  CleanupDeleteResult,
  CleanupSummary,
  DownloadEventListener,
  DownloadProgress,
  CleanupTarget,
  GameDirPick,
  GameDownloadRequest,
  IncrementalRequest,
  KillResult,
  LatestVersions,
  LauncherApi,
  LaunchRequest,
  LaunchSettings,
  OperationResult,
  PendingDownload,
  RunEvent,
  RunEventListener,
  RuntimeStatus,
  SettingItem,
  SettingMutation,
  SettingsPayload,
  SettingValue,
  StatusInfo,
  TierRow,
  TierStatus,
  TierSwitchRequest,
  UpdateReminder,
  UpdatePlan,
  WallpaperEventListener,
  WallpaperPackItem,
  WallpaperPackStatus,
  WallpaperProgress,
} from './types';

const wait = (milliseconds: number) =>
  new Promise<void>((resolve) => window.setTimeout(resolve, milliseconds));

const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const DEFAULT_STATUS: StatusInfo = {
  ok: true,
  server: 'cn',
  version: '3.8.0',
  tier: 'sd',
  tierLabel: 'SD · 流畅',
  tierUnfinished: false,
  toolVersion: '2.5.4',
  latestVersion: null,
  gameDir: 'H:\\Wuthering Waves\\Wuthering Waves Game',
  error: null,
};

function defaultSettings(): SettingItem[] {
  return [
    { key: 'lang', value: 'zh', source: 'default', description: '界面语言：zh 中文，en 英文' },
    { key: 'proxy', value: '', source: 'default', description: 'HTTP/HTTPS 代理地址，留空时回退到 http_proxy 等环境变量' },
    { key: 'default_path', value: DEFAULT_STATUS.gameDir, source: 'config', description: '不带 --path 时使用的游戏目录' },
    { key: 'http.timeout', value: 30, source: 'default', description: 'HTTP 请求超时（秒）' },
    { key: 'http.retries', value: 3, source: 'default', description: 'HTTP 请求重试次数' },
    { key: 'download.workers', value: 8, source: 'default', description: '同时下载的文件数' },
    { key: 'download.segments', value: 16, source: 'default', description: '单个大文件的分段数' },
    { key: 'download.connections', value: 16, source: 'default', description: '下载连接数上限' },
    { key: 'download.segment_threshold', value: 33554432, source: 'default', description: '超过该大小的文件才分段下载，可写 32M' },
    { key: 'download.stall_seconds', value: 20, source: 'default', description: '单段多久没有进展判定为卡住（秒）' },
    { key: 'download.stall_rate', value: 8192, source: 'default', description: '判定卡住的速度阈值（字节/秒）' },
    { key: 'download.global_stall_seconds', value: 60, source: 'default', description: '所有连接都没有进展多久判定为卡住（秒）' },
    { key: 'verify.workers', value: 8, source: 'default', description: '校验文件的并行度' },
    { key: 'apply.workers', value: 4, source: 'default', description: '应用增量包的并行度' },
    { key: 'incremental.pipeline_apply', value: false, source: 'default', description: '预下载时在下载期间并发预合并补丁并生成更新文件，不改游戏目录' },
    { key: 'checkout.cache_mode', value: 'full', source: 'default', description: '国际服切换的缓存策略：full 完整缓存，patch 补丁缓存，auto 按文件系统选择' },
    { key: 'remind.incremental', value: true, source: 'default', description: '更新提醒' },
    { key: 'remind.desktop', value: false, source: 'default', description: '更新通知提醒' },
  ];
}

function demoCategories(): CleanupCategory[] {
  return [
    {
      key: 'servers',
      label: '服务器差异缓存',
      description: '各服在本地的完整文件，以及涉及它的切换补丁',
      targets: [
        { key: 'server:bilibili', label: '哔哩哔哩服', cleanup: 'delta', active: false, tier: '', server: 'bilibili', empty: false, usage: { files: 92, logical: 487653959, exclusive: 487858176, shared: 0 }, pathCount: 1, defaultTier: false },
        { key: 'server:cn', label: '官服', cleanup: 'delta', active: true, tier: '', server: 'cn', empty: false, usage: { files: 21, logical: 292259740, exclusive: 292315136, shared: 0 }, pathCount: 1, defaultTier: false },
      ],
    },
    {
      key: 'downloads',
      label: '下载与计划缓存',
      description: '未应用的计划与分包传输缓存、已应用的更新历史',
      targets: [
        { key: 'download:pending', label: '未应用的计划与分包', cleanup: 'none', active: false, tier: '', server: '', empty: true, usage: { files: 0, logical: 0, exclusive: 0, shared: 0 }, pathCount: 1, defaultTier: false },
        { key: 'download:history', label: '已应用的更新历史', cleanup: 'none', active: false, tier: '', server: '', empty: true, usage: { files: 0, logical: 0, exclusive: 0, shared: 0 }, pathCount: 1, defaultTier: false },
      ],
    },
    {
      key: 'tiers',
      label: '画质档位',
      description: '已安装档位的内容目录、摘要与安装登记',
      targets: [
        { key: 'tier:sd', label: 'SD · 流畅', cleanup: 'tier', active: false, tier: 'sd', server: '', empty: false, usage: { files: 138, logical: 21486072357, exclusive: 0, shared: 0 }, pathCount: 17, defaultTier: true },
      ],
    },
    {
      key: 'digest',
      label: '摘要缓存',
      description: '文件 md5 记录，删除后下次校验重新计算',
      targets: [
        { key: 'digest:md5', label: 'md5 摘要缓存', cleanup: 'digest', active: false, tier: '', server: '', empty: false, usage: { files: 2, logical: 269054, exclusive: 274432, shared: 0 }, pathCount: 2, defaultTier: false },
      ],
    },
    { key: 'temps', label: '临时文件', description: '中断遗留的暂存文件', targets: [] },
  ];
}

function classify(text: string) {
  if (text.startsWith('> ')) return 'command';
  if (text.startsWith('[完成]')) return 'success';
  if (text.startsWith('[错误]') || text.includes('失败')) return 'error';
  if (text.startsWith('[提示]')) return 'warn';
  return 'default';
}

function isCacheMode(value: string): value is CacheMode {
  return CACHE_OPTIONS.some((option) => option.id === value);
}

function serverName(id: string) {
  return SERVERS.find((server) => server.id === id)?.name ?? id;
}

const DEMO_SCHEDULE_LINES = [
  '下一版本：3.9',
  '预下载：2026-12-24 11:00（UTC+8）',
  '维护时间：2026-12-25 06:00~11:00（UTC+8）',
];

function demoUpdateReminder(): UpdateReminder {
  const mode = new URLSearchParams(window.location.search).get('simulateUpdateReminder');
  const checkedAt = Date.now() / 1000;
  const base: UpdateReminder = {
    available: false,
    isPredownload: false,
    targetVersion: '',
    title: '',
    body: '',
    scheduleLines: [],
    signature: '',
    checkedAt: null,
    server: 'cn',
    tier: 'sd',
    commonVersion: '3.8.0',
    tierVersion: '3.8.0',
    suppressedReason: 'unavailable',
  };
  if (mode === 'predownload') {
    return {
      ...base,
      available: true,
      isPredownload: true,
      targetVersion: '3.9.0',
      title: '[鸣潮] 3.9.0 可下载增量包！',
      body: `使用 ww predownload 下载\n${DEMO_SCHEDULE_LINES.join('\n')}`,
      scheduleLines: [...DEMO_SCHEDULE_LINES],
      signature: 'cn|sd|3.8.0->3.9.0|3.8.0->3.9.0|predownload',
      checkedAt,
      suppressedReason: null,
    };
  }
  if (mode === 'formal' || mode === 'smallupdate') {
    return {
      ...base,
      available: true,
      isPredownload: false,
      targetVersion: '3.8.1',
      title: '[鸣潮] 3.8.1 可下载增量包！',
      body: '使用 ww predownload 下载',
      scheduleLines: [],
      signature: 'cn|sd|3.8.0->3.8.1|3.8.0->3.8.1|formal',
      checkedAt,
      suppressedReason: null,
    };
  }
  return base;
}

function demoUpdatePlan(): UpdatePlan {
  const mode = new URLSearchParams(window.location.search).get('simulateUpdatePlan');
  const base: UpdatePlan = {
    available: false,
    ready: false,
    predownload: false,
    server: 'cn',
    tier: 'sd',
    targetVersion: '',
    fromVersion: '',
    toVersion: '',
    packs: [],
    error: null,
  };
  if (mode === 'ready' || mode === 'formal' || mode === 'unready') {
    return {
      ...base,
      available: true,
      ready: mode !== 'unready',
      predownload: mode !== 'formal',
      targetVersion: mode === 'formal' ? '3.8.1' : '4.0.0',
      fromVersion: '3.8.0',
      toVersion: mode === 'formal' ? '3.8.1' : '4.0.0',
      packs: [
        { name: 'common', fromVersion: '3.8.0', toVersion: mode === 'formal' ? '3.8.1' : '4.0.0' },
        { name: 'sd', fromVersion: '3.8.0', toVersion: mode === 'formal' ? '3.8.1' : '4.0.0' },
      ],
    };
  }
  return base;
}

/**
 * Browser-only demonstration adapter. It never touches ww, configuration,
 * files or processes; the title bar always labels it as simulated preview.
 */
export function createDemoApi(): LauncherApi {
  let status: StatusInfo = clone(DEFAULT_STATUS);
  let cacheMode: CacheMode = 'auto';
  let settings = defaultSettings();
  const defaults = defaultSettings();
  let categories = demoCategories();
  const listeners = new Set<RunEventListener>();
  const downloadListeners = new Set<DownloadEventListener>();
  let pauseRequested = false;
  let downloadRunning = false;
  let demoPlanApplied = false;
  let pendingDownload: PendingDownload | null = (() => {
    if (new URLSearchParams(window.location.search).get('simulatePendingDownload') !== '1') return null;
    const total = 3221225472;
    const completed = 1207959552;
    return {
      schema: 1,
      action: 'incremental-download',
      label: '增量更新包下载',
      target: null,
      cacheMode: null,
      forceVerify: false,
      paused: true,
      savedAtMs: Date.now() - 60000,
      progress: {
        action: 'incremental-download',
        label: '增量更新包下载',
        completedBytes: completed,
        totalBytes: total,
        speedBps: 0,
        percent: (completed / total) * 100,
        etaSeconds: null,
        file: 'Client/Content/Paks/pakchunk0-WindowsNoEditor.pak',
        downloading: false,
        indeterminate: false,
        updatedAtMs: Date.now() - 60000,
      },
    };
  })();

  const emit = (event: RunEvent) => {
    listeners.forEach((listener) => listener(event));
  };
  const emitDownload = (progress: DownloadProgress) => {
    downloadListeners.forEach((listener) => listener(progress));
  };
  const demoProgress = (
    action: string,
    label: string,
    completed: number,
    total: number,
    speed: number,
  ): DownloadProgress => ({
    action,
    label,
    completedBytes: completed,
    totalBytes: total,
    speedBps: speed,
    percent: total > 0 ? Math.min(100, (completed / total) * 100) : 0,
    etaSeconds: speed > 0 && total > completed ? (total - completed) / speed : null,
    file: 'Client/Content/Paks/pakchunk0-WindowsNoEditor.pak',
    downloading: true,
    indeterminate: total <= 0,
    updatedAtMs: Date.now(),
  });
  const log = (action: string, text: string, tone?: string) => {
    emit({
      action,
      kind: 'log',
      text,
      tone: tone ?? classify(text),
      stage: null,
      progress: null,
    });
  };
  const stage = (action: string, name: string, progress: number) => {
    emit({ action, kind: 'stage', text: null, tone: null, stage: name as RunEvent['stage'], progress });
  };
  const failure = (action: string, message: string): OperationResult => ({
    ok: false,
    action,
    message,
    exitCode: 1,
    status: clone(status),
  });
  const success = (action: string, message: string): OperationResult => ({
    ok: true,
    action,
    message,
    exitCode: 0,
    status: clone(status),
  });
  const pausedResult = (action: string, message = '更新已暂停，进度已保留（演示）'): OperationResult => ({
    ...success(action, message),
    paused: true,
  });
  /** Demo-only: mirror Rust's paused checkpoint saved under the launcher config dir. */
  const savePausedDownload = (action: string, label: string, progress: DownloadProgress) => {
    const pausedProgress: DownloadProgress = {
      ...progress,
      speedBps: 0,
      etaSeconds: null,
      downloading: false,
      updatedAtMs: Date.now(),
    };
    pendingDownload = {
      schema: 1,
      action,
      label,
      target: null,
      cacheMode: null,
      forceVerify: false,
      paused: true,
      progress: pausedProgress,
      savedAtMs: Date.now(),
    };
  };

  const demoBackendInfo = (): BackendInfo => ({
    installed: true,
    managed: false,
    version: status.toolVersion === '—' ? null : status.toolVersion,
    latestVersion: status.toolVersion === '—' ? null : status.toolVersion,
    updateAvailable: false,
    wwExe: 'C:\\Users\\preview\\AppData\\Roaming\\uv\\tools\\ww-manager\\Scripts\\ww.exe',
    python: 'C:\\Users\\preview\\AppData\\Roaming\\uv\\tools\\ww-manager\\Scripts\\python.exe',
    uvReady: true,
    gameDir: status.gameDir,
    gameExe: `${status.gameDir}\\Wuthering Waves.exe`,
    gameInitialized: true,
    gameVersion: status.version,
    gameServer: status.server,
    gameTier: status.tier,
    gameDetected: true,
    gameDirMissing: null,
    error: null,
  });

  let wallpaperFetched = 0;
  let wallpaperFetching = false;

  const demoCustomImages: BackgroundImage[] = [
    { path: nightTide, name: '夜潮.jpg', size: 6778 },
    { path: jadeTide, name: '翠潮.jpg', size: 6246 },
    { path: amberAfterglow, name: '琥珀.jpg', size: 7300 },
  ];
  let demoBackground: BackgroundSettings = {
    source: 'official',
    customKind: null,
    customPath: null,
    rotationMode: 'interval',
    intervalSeconds: 15,
    fixedKey: null,
  };
  let demoBackgroundImages: BackgroundImage[] = [];
  const demoBackgroundStatus = (): BackgroundStatus => ({
    settings: clone(demoBackground),
    images: clone(demoBackgroundImages),
  });
  const wallpaperListeners = new Set<WallpaperEventListener>();
  const wallpaperCatalogItems = wallpaperCatalog as unknown as Array<
    Omit<WallpaperPackItem, 'path' | 'installed'>
  >;
  const emitWallpaper = (progress: WallpaperProgress) => {
    wallpaperListeners.forEach((listener) => listener(progress));
  };
  const demoWallpaperStatus = (): WallpaperPackStatus => {
    const items: WallpaperPackItem[] = wallpaperCatalogItems.map((entry, index) => ({
      ...entry,
      theme: entry.theme as WallpaperTheme,
      path: `C:\\Users\\preview\\AppData\\Local\\WwLauncher\\wallpapers\\${entry.file}`,
      installed: index < wallpaperFetched,
    }));
    const totalBytes = items.reduce((sum, item) => sum + item.bytes, 0);
    const installedBytes = items
      .filter((item) => item.installed)
      .reduce((sum, item) => sum + item.bytes, 0);
    return {
      ok: true,
      dir: 'C:\\Users\\preview\\AppData\\Local\\WwLauncher\\wallpapers',
      items,
      installedCount: items.filter((item) => item.installed).length,
      totalCount: items.length,
      complete: items.length > 0 && items.every((item) => item.installed),
      totalBytes,
      installedBytes,
      busy: wallpaperFetching,
      error: null,
    };
  };

  const demoTierStatus = (): TierStatus => {
    const current = status.tier || 'sd';
    const specs: Array<[string, string, number]> = [
      ['sd', 'SD · 流畅', 21486072357],
      ['hd', 'HD · 高清', 38654705664],
      ['uhd', 'UHD · 极致', 63350767616],
    ];
    const rows: TierRow[] = specs.map(([tier, , totalSize]) => {
      const installed = tier === 'sd';
      const active = tier === current;
      return {
        tier,
        state: installed ? 'installed' : 'missing',
        version: installed ? status.version : '',
        active,
        present: installed,
        installed,
        totalSize,
        downloadSize: installed ? 0 : totalSize,
        error: null,
      };
    });
    return { ok: true, error: null, gameDir: status.gameDir, activeTier: current, rows };
  };

  return {
    mode: 'preview',
    async listenRunEvents(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async listenDownloadEvents(listener) {
      downloadListeners.add(listener);
      return () => downloadListeners.delete(listener);
    },
    async listenWallpaperEvents(listener) {
      wallpaperListeners.add(listener);
      return () => wallpaperListeners.delete(listener);
    },
    async tierStatus(): Promise<TierStatus> {
      await wait(200);
      return demoTierStatus();
    },
    async runTierSwitch(request: TierSwitchRequest): Promise<OperationResult> {
      const tier = request.tier.toLowerCase();
      const labels: Record<string, string> = { sd: 'SD · 流畅', hd: 'HD · 高清', uhd: 'UHD · 极致' };
      const label = labels[tier] ?? tier.toUpperCase();
      log('resource-tier', `> ww resource ${tier}`, 'command');
      log('resource-tier', `正在准备画质档位 ${label}…`);
      await wait(520);
      status = { ...status, tier, tierLabel: label };
      log('resource-tier', `[完成] 画质档位已切到 ${label}。`, 'success');
      return success('resource-tier', `画质档位已切到 ${label}`);
    },
    async runGameDownload(request: GameDownloadRequest): Promise<OperationResult> {
      log('game-download', `> ww download ${request.server} ${request.tier}`, 'command');
      log('game-download', '开始下载游戏本体（界面预览 · 模拟数据）…');
      for (let step = 1; step <= 6; step += 1) {
        await wait(140);
        emitDownload(
          demoProgress('game-download', '下载游戏本体', step * 40 * 1024 * 1024, 240 * 1024 * 1024, 24 * 1024 * 1024),
        );
      }
      log('game-download', '[完成] 游戏本体下载完成。', 'success');
      return success('game-download', '游戏本体已下载完成（演示）');
    },
    async cancelJob(): Promise<boolean> {
      return false;
    },
    async wallpaperStatus(): Promise<WallpaperPackStatus> {
      await wait(60);
      return demoWallpaperStatus();
    },
    async wallpaperFetch(): Promise<WallpaperPackStatus> {
      wallpaperFetching = true;
      try {
        const items = wallpaperCatalogItems;
        const totalBytes = items.reduce((sum, item) => sum + item.bytes, 0);
        let completedBytes = items
          .slice(0, wallpaperFetched)
          .reduce((sum, item) => sum + item.bytes, 0);
        for (let index = wallpaperFetched; index < items.length; index += 1) {
          await wait(70);
          const item = items[index];
          wallpaperFetched = index + 1;
          completedBytes += item.bytes;
          emitWallpaper({
            action: 'wallpaper',
            phase: 'download',
            file: item.file,
            index: index + 1,
            count: items.length,
            completedBytes,
            totalBytes,
            percent: totalBytes > 0 ? Math.min(100, (completedBytes / totalBytes) * 100) : 0,
          });
        }
      } finally {
        wallpaperFetching = false;
      }
      return demoWallpaperStatus();
    },
    async wallpaperRemove(): Promise<WallpaperPackStatus> {
      await wait(120);
      wallpaperFetched = 0;
      return demoWallpaperStatus();
    },
    async backgroundStatus(): Promise<BackgroundStatus> {
      await wait(50);
      return demoBackgroundStatus();
    },
    async pickBackgroundDir(): Promise<BackgroundStatus | null> {
      await wait(120);
      demoBackgroundImages = clone(demoCustomImages);
      demoBackground = {
        ...demoBackground,
        source: 'custom',
        customKind: 'directory',
        customPath: 'C:\\Users\\preview\\Pictures\\Wallpapers',
        fixedKey: null,
      };
      return demoBackgroundStatus();
    },
    async pickBackgroundFile(): Promise<BackgroundStatus | null> {
      await wait(120);
      demoBackgroundImages = [clone(demoCustomImages[0])];
      demoBackground = {
        ...demoBackground,
        source: 'custom',
        customKind: 'file',
        customPath: demoCustomImages[0].path,
        fixedKey: null,
      };
      return demoBackgroundStatus();
    },
    async clearCustomBackground(): Promise<BackgroundStatus> {
      await wait(80);
      demoBackgroundImages = [];
      demoBackground = {
        ...demoBackground,
        source: 'official',
        customKind: null,
        customPath: null,
        fixedKey: null,
      };
      return demoBackgroundStatus();
    },
    async setBackgroundSource(source): Promise<BackgroundStatus> {
      await wait(60);
      demoBackground = { ...demoBackground, source };
      return demoBackgroundStatus();
    },
    async setBackgroundRotation(mode, intervalSeconds): Promise<BackgroundStatus> {
      await wait(60);
      const clamped = Math.min(86400, Math.max(1, Math.round(intervalSeconds)));
      demoBackground = { ...demoBackground, rotationMode: mode, intervalSeconds: clamped };
      return demoBackgroundStatus();
    },
    async setFixedBackground(key: string): Promise<void> {
      await wait(40);
      demoBackground = { ...demoBackground, fixedKey: key };
    },
    async customBackgroundTheme(): Promise<WallpaperTheme> {
      await wait(30);
      return clone(wallpaperCatalogItems[0].theme);
    },
    async getStatus() {
      await wait(160);
      return clone(status);
    },
    async getLatestVersions(): Promise<LatestVersions> {
      await wait(120);
      return {
        ok: true,
        error: null,
        cn: { ok: true, version: '3.8.0', error: null },
        bilibili: { ok: true, version: '3.8.0', error: null },
        global: { ok: true, version: '3.8.0', error: null },
      };
    },
    async getCacheMode() {
      await wait(80);
      return cacheMode;
    },
    async setCacheMode(mode: CacheMode): Promise<CacheModeResult> {
      await wait(220);
      if (!isCacheMode(mode)) throw new Error('无效的缓存策略。');
      cacheMode = mode;
      const item = settings.find((entry) => entry.key === 'checkout.cache_mode');
      if (item) {
        item.value = mode;
        item.source = 'config';
      }
      return { mode, upstreamSynced: true, warning: null };
    },
    async launch(request: LaunchRequest) {
      const action = 'launch';
      const target = request.target;
      const name = serverName(target);
      const failAt = new URLSearchParams(window.location.search).get('simulateError');
      stage(action, 'checking', 8);
      log(action, '检查游戏环境与 ww-manager…');
      await wait(420);

      const simulateToolAlert = new URLSearchParams(window.location.search).get('simulateToolAlert');
      if (simulateToolAlert && !request.forceDirect) {
        log(action, '[失败] ww-manager 长时间没有响应，可能被其他工具卡住；游戏未启动。', 'error');
        return {
          ...failure(action, 'ww-manager 长时间没有响应，游戏未启动'),
          alert: {
            title: '辅助工具影响了游戏启动',
            message: 'ww-manager 长时间没有响应，可能被其他工具卡住，游戏尚未启动。',
            tool: 'ww-manager',
            canDirectLaunch: target === status.server,
          },
        };
      }

      const same = target === status.server;
      if (!same) {
        stage(action, 'switching', 26);
        const applies = target === 'global' || status.server === 'global';
        log(
          action,
          `> ww checkout ${target}${applies ? ` --cache-mode ${request.cacheMode}` : ''}${request.forceVerify ? ' --force-sync' : ''}`,
          'command',
        );
        await wait(1380);
        if (failAt === 'switch') {
          log(action, '切换失败：无法写入服务器切换记录（模拟错误）', 'error');
          return failure(action, `切换到${name}失败（模拟）`);
        }
        status.server = target;
        log(action, `[完成] 已切换到${name}。`, 'success');
        stage(action, 'checking', 58);
        await wait(260);
      } else {
        log(action, `当前已在${name}，无需切换差异文件。`);
        stage(action, 'checking', 58);
        await wait(460);
      }

      if (request.onlySwitch) {
        stage(action, 'done', 100);
        log(action, '[完成] 已按要求只切换，未启动游戏。', 'success');
        return success(action, `${name} · 切换完成，游戏未启动`);
      }
      if (request.forceVerify) {
        log(action, '[提示] 已开启强制全量校验；ww 会在切换时强制同步（演示）。', 'warn');
      }
      stage(action, 'launching', 74);
      log(action, '正在启动游戏（-krqlv=sd）…');
      await wait(760);
      if (failAt === 'launch') {
        log(action, '[错误] 游戏启动失败：未能拉起游戏进程（模拟错误）', 'error');
        return failure(action, '游戏启动失败：未能拉起游戏进程（模拟错误）');
      }
      stage(action, 'done', 100);
      log(action, `[完成] ${name} · 游戏已启动，可以开始游玩了。`, 'success');
      return success(action, `${name} · 游戏已启动`);
    },
    async runSync() {
      const action = 'sync';
      log(action, '检查游戏环境与 ww-manager…');
      await wait(320);
      log(action, '> ww sync --recheck', 'command');
      log(action, '开始全量哈希校验；缺失或损坏的文件会按官方清单修复（演示）…');
      await wait(1500);
      log(action, '[完成] 全量校验与修复完成（演示）。', 'success');
      return success(action, '全量校验与修复完成（演示）');
    },
    async runIncremental(request: IncrementalRequest) {
      const isApply = request.mode === 'apply';
      const action = isApply ? 'incremental-apply' : 'incremental-download';
      if (isApply && !request.confirmed) return failure(action, '应用增量更新需要先在界面确认。');
      log(action, '检查游戏环境与 ww-manager…');
      await wait(300);
      log(action, isApply ? '> ww predownload --apply' : '> ww predownload', 'command');
      if (isApply) {
        log(action, '已在界面确认，正在应用已下载的增量包（演示）…');
        await wait(1500);
        demoPlanApplied = true;
        log(action, '[完成] 增量更新已应用。建议接着运行一次「校验修复」核对文件（演示）。', 'success');
        return success(action, '增量更新已应用，建议随后做一次校验修复（演示）');
      }
      log(action, '正在下载增量包；只写入下载缓存，不改动游戏文件（演示）…');
      const total = 268435456;
      const label = '增量更新包下载';
      let completed = 0;
      downloadRunning = true;
      pauseRequested = false;
      try {
        for (let step = 1; step <= 16; step += 1) {
          if (pauseRequested) {
            savePausedDownload(action, label, demoProgress(action, label, completed, total, 0));
            pauseRequested = false;
            log(action, '[提示] 更新已暂停，进度已保留（演示）。', 'warn');
            return pausedResult(action);
          }
          await wait(120);
          completed = Math.round((total * step) / 16);
          emitDownload(demoProgress(action, label, completed, total, 22 * 1024 * 1024));
        }
      } finally {
        downloadRunning = false;
        pauseRequested = false;
      }
      pendingDownload = null;
      log(action, '[完成] 增量更新包下载完成，可稍后在「增量更新」里选择应用（演示）。', 'success');
      return success(action, '增量更新包下载完成，可稍后应用（演示）');
    },
    async getPendingDownload() {
      await wait(60);
      return pendingDownload ? clone(pendingDownload) : null;
    },
    async discardPendingDownload() {
      await wait(80);
      pendingDownload = null;
    },
    async pauseDownload() {
      if (!downloadRunning) return false;
      pauseRequested = true;
      return true;
    },
    async getUpdateReminder() {
      await wait(80);
      return demoUpdateReminder();
    },
    async getUpdatePlan() {
      await wait(70);
      return demoPlanApplied ? {
        available: false,
        ready: false,
        predownload: false,
        server: 'cn',
        tier: 'sd',
        targetVersion: '',
        fromVersion: '',
        toVersion: '',
        packs: [],
        error: null,
      } : demoUpdatePlan();
    },
    async resumeDownload() {
      const action = pendingDownload?.action ?? 'incremental-download';
      if (!pendingDownload) return failure(action, '没有已保存的下载进度可以继续。');
      const saved = pendingDownload.progress;
      const total = saved.totalBytes || 268435456;
      const start = saved.completedBytes;
      pendingDownload = null;
      if (action === 'incremental-download') {
        const label = saved.label || '增量更新包下载';
        let completed = start;
        downloadRunning = true;
        pauseRequested = false;
        try {
          for (let step = 1; step <= 8; step += 1) {
            if (pauseRequested) {
              savePausedDownload(action, label, demoProgress(action, label, completed, total, 0));
              pauseRequested = false;
              log(action, '[提示] 更新已暂停，进度已保留（演示）。', 'warn');
              return pausedResult(action);
            }
            await wait(130);
            completed = Math.min(total, Math.round(start + ((total - start) * step) / 8));
            emitDownload(demoProgress(action, label, completed, total, 24 * 1024 * 1024));
          }
        } finally {
          downloadRunning = false;
          pauseRequested = false;
        }
        return success(action, '上次的增量更新包下载已继续并完成，可稍后应用（演示）');
      }
      for (let step = 1; step <= 8; step += 1) {
        await wait(130);
        emitDownload(
          demoProgress(
            action,
            saved.label,
            Math.min(total, Math.round(start + ((total - start) * step) / 8)),
            total,
            24 * 1024 * 1024,
          ),
        );
      }
      return success(action, '上次的增量更新包下载已继续并完成，可稍后应用（演示）');
    },
    async getSettings(): Promise<SettingsPayload> {
      await wait(140);
      return { configFile: 'C:\\Users\\preview\\AppData\\Roaming\\ww_manager\\config.json', items: clone(settings) };
    },
    async setSetting(key: string, rawValue: string): Promise<SettingMutation> {
      await wait(180);
      const value = rawValue.trim();
      const item = settings.find((entry) => entry.key === key);
      if (!item) throw new Error(`未知的配置项：${key}`);
      if (!value) throw new Error('取值不能为空；要恢复默认值或环境变量，请使用「清除自定义值」。');
      if (key === 'lang' && !['zh', 'en'].includes(value)) throw new Error('界面语言只能填 zh 或 en。');
      if (key === 'checkout.cache_mode' && !isCacheMode(value)) throw new Error('国际服缓存策略只能填 full、patch 或 auto。');
      let next: SettingValue = value;
      if (typeof item.value === 'number' && value !== '' && Number.isFinite(Number(value))) next = Number(value);
      if (typeof item.value === 'boolean') next = value === 'true';
      if (key === 'checkout.cache_mode' && isCacheMode(value)) {
        next = value;
        cacheMode = value;
      }
      item.value = next;
      item.source = 'config';
      return {
        settings: { configFile: 'C:\\Users\\preview\\AppData\\Roaming\\ww_manager\\config.json', items: clone(settings) },
        notice: `已保存 ${key}（演示）`,
        cacheMode: key === 'checkout.cache_mode' && isCacheMode(value) ? value : null,
      };
    },
    async unsetSetting(key: string): Promise<SettingMutation> {
      await wait(180);
      const item = settings.find((entry) => entry.key === key);
      const fallback = defaults.find((entry) => entry.key === key);
      if (!item || !fallback) throw new Error(`未知的配置项：${key}`);
      if (item.source === 'default') throw new Error(`「${key}」当前不是自定义值。`);
      item.value = fallback.value;
      item.source = fallback.source;
      const fallbackMode = String(fallback.value);
      if (key === 'checkout.cache_mode' && isCacheMode(fallbackMode)) cacheMode = fallbackMode;
      return {
        settings: { configFile: 'C:\\Users\\preview\\AppData\\Roaming\\ww_manager\\config.json', items: clone(settings) },
        notice: `已清除 ${key} 的自定义值（演示）`,
        cacheMode: key === 'checkout.cache_mode' && isCacheMode(fallbackMode) ? fallbackMode : null,
      };
    },
    async runtimeStatus(): Promise<RuntimeStatus> {
      await wait(40);
      return {
        supported: false,
        ready: false,
        protonVersion: null,
        protonDir: null,
        prefixReady: false,
        prefixDir: '',
        linuxHome: '',
        gameExeExists: false,
        missingTools: [],
      };
    },
    async runtimeInstall(): Promise<RuntimeStatus> {
      throw new Error('浏览器预览无法安装 Linux 运行环境。');
    },
    async launchSettings(): Promise<LaunchSettings> {
      await wait(40);
      return {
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
    },
    async saveLaunchSettings(next: LaunchSettings): Promise<LaunchSettings> {
      await wait(120);
      return clone(next);
    },
    async cleanupSummary(): Promise<CleanupSummary> {
      await wait(180);
      const running = new URLSearchParams(window.location.search).has('simulateGameRunning');
      return {
        ok: true,
        error: null,
        action: 'summary',
        gameDir: DEFAULT_STATUS.gameDir,
        activeServer: 'cn',
        activeTier: 'sd',
        tiers: ['sd'],
        categories: clone(categories),
        gameRunning: running,
        gameProcesses: running ? ['Client-Win64-Shipping.exe (PID 1234)'] : [],
      };
    },
    async cleanupDelete(request: CleanupDeleteRequest): Promise<CleanupDeleteResult> {
      await wait(520);
      const fail = (error: string): CleanupDeleteResult => ({
        ok: false, error, action: 'delete', key: request.key, label: '', cleanup: '', tier: '', server: '',
        usageBefore: { files: 0, logical: 0, exclusive: 0, shared: 0 }, freed: { files: 0, logical: 0, exclusive: 0, shared: 0 }, freeDelta: null,
      });
      if (!request.confirmed) return fail('缺少确认标记，未执行清理。');
      if (new URLSearchParams(window.location.search).has('simulateGameRunning')) return fail('游戏正在运行，磁盘清理已锁定。请先关闭游戏再清理。');
      const category = categories.find((entry) => entry.key === request.category);
      const target = category?.targets.find((entry) => entry.key === request.key);
      if (!target) return fail('清理项不存在或已变化。');
      if (target.active) return fail(`${target.label} 正在使用中，不能清理。`);
      if (target.empty) return fail(`${target.label} 没有可删除内容。`);
      if (target.cleanup === 'uninstall' && request.confirmServer !== target.server) return fail('卸载游戏本体需要输入正确的服务器名确认。');
      const freed = { ...target.usage };
      target.empty = true;
      target.usage = { files: 0, logical: 0, exclusive: 0, shared: 0 };
      return {
        ok: true,
        error: null,
        action: 'delete',
        key: target.key,
        label: target.label,
        cleanup: target.cleanup,
        tier: target.tier,
        server: target.server,
        usageBefore: freed,
        freed,
        freeDelta: freed.exclusive || freed.logical,
      };
    },
    async systemAction(action: 'open-dir' | 'config' | 'github'): Promise<ActionResult> {
      await wait(60);
      if (action === 'github') {
        return { ok: true, message: '界面预览：正式桌面版会打开 ww-manager 的 GitHub 项目。' };
      }
      return {
        ok: true,
        message: action === 'open-dir' ? '界面预览：正式桌面版会打开游戏目录。' : '界面预览：正式桌面版会用记事本打开启动器配置。',
      };
    },
    async forceKill(): Promise<KillResult> {
      await wait(120);
      return { ok: true, killed: 0, remaining: 0, message: '界面预览：没有正在运行的游戏进程。' };
    },
    async backendInfo(): Promise<BackendInfo> {
      await wait(80);
      return demoBackendInfo();
    },
    async backendInstall(): Promise<BackendInfo> {
      await wait(600);
      return demoBackendInfo();
    },
    async backendUpdate(): Promise<BackendInfo> {
      await wait(600);
      return demoBackendInfo();
    },
    async pickGameDir(): Promise<GameDirPick | null> {
      await wait(120);
      return {
        path: status.gameDir,
        gameExe: `${status.gameDir}\\Wuthering Waves.exe`,
        detected: true,
      };
    },
    async setGameDir(path: string): Promise<BackendInfo> {
      await wait(200);
      status = { ...status, gameDir: path };
      return demoBackendInfo();
    },
  };
}

export function isTauriRuntime() {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

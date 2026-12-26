import type { WallpaperTheme } from '../data/wallpaperTypes';

export type ServerId = 'cn' | 'bilibili' | 'global';
export type CacheMode = 'auto' | 'full' | 'patch';
export type ToolId = 'cleanup' | 'settings' | 'launch' | 'incremental' | 'verify';
export type LaunchStage = 'checking' | 'switching' | 'launching' | 'done';
export type IncrementalMode = 'download' | 'apply';
export type ToolJobKind = 'verify' | IncrementalMode;

export interface StatusInfo {
  ok: boolean;
  server: ServerId | '';
  version: string;
  tier: string;
  tierLabel: string;
  tierUnfinished: boolean;
  toolVersion: string;
  latestVersion: string | null;
  gameDir: string;
  error: string | null;
}

export interface GameDirPick {
  path: string;
  gameExe: string;
  detected: boolean;
}

/** Launcher-managed ww-manager backend and first-run setup state. */
export interface BackendInfo {
  installed: boolean;
  managed: boolean;
  version: string | null;
  latestVersion: string | null;
  updateAvailable: boolean;
  wwExe: string | null;
  python: string | null;
  uvReady: boolean;
  gameDir: string | null;
  gameExe: string | null;
  gameInitialized: boolean;
  gameVersion: string | null;
  gameServer: string | null;
  gameTier: string | null;
  gameDetected: boolean;
  gameDirMissing: string | null;
  error: string | null;
}

export interface VersionCheckEntry {
  ok: boolean;
  version: string;
  error: string | null;
}

/** Read-only official channel metadata, checked when the launcher opens. */
export interface LatestVersions extends Record<ServerId, VersionCheckEntry> {
  ok: boolean;
  error: string | null;
}

export interface RunEvent {
  action: string;
  kind: 'log' | 'stage';
  text: string | null;
  tone: string | null;
  stage: LaunchStage | null;
  progress: number | null;
}

export interface OperationResult {
  ok: boolean;
  action: string;
  message: string;
  exitCode: number | null;
  status: StatusInfo | null;
  alert?: LaunchAlert | null;
  /** True when entering the game froze a resumable update download and kept its progress. */
  paused?: boolean | null;
}

export interface LaunchAlert {
  title: string;
  message: string;
  tool: string | null;
  canDirectLaunch: boolean;
}

export interface LaunchRequest {
  target: ServerId;
  onlySwitch: boolean;
  forceVerify: boolean;
  cacheMode: CacheMode;
  forceDirect?: boolean;
}

export interface IncrementalRequest {
  mode: IncrementalMode;
  confirmed: boolean;
}

export interface CacheModeResult {
  mode: CacheMode;
  upstreamSynced: boolean;
  warning: string | null;
}

export type SettingValue = string | number | boolean | null;

export interface SettingItem {
  key: string;
  value: SettingValue;
  source: string;
  description: string;
}

export interface SettingsPayload {
  configFile: string;
  items: SettingItem[];
}

export interface SettingMutation {
  settings: SettingsPayload;
  notice: string;
  cacheMode: CacheMode | null;
}

/** Linux game runtime state (dwproton + Wine prefix). Windows reports supported: false. */
export interface RuntimeStatus {
  supported: boolean;
  ready: boolean;
  protonVersion: string | null;
  protonDir: string | null;
  prefixReady: boolean;
  prefixDir: string;
  linuxHome: string;
  gameExeExists: boolean;
  missingTools: string[];
}

/** Launcher-local launch settings stored in config.ini. */
export interface LaunchSettings {
  launchCommand: string;
  protonVersion: string;
  protonDir: string;
  prefixPath: string;
  resolution: string;
  fullscreen: boolean;
  extraArgs: string;
  gamescope: boolean;
  gamemode: boolean;
  fpsOverlay: boolean;
  envVars: string;
}

export interface CleanupUsage {
  files: number;
  logical: number;
  exclusive: number;
  shared: number;
}

export interface CleanupTarget {
  key: string;
  label: string;
  cleanup: string;
  active: boolean;
  tier: string;
  server: string;
  empty: boolean;
  usage: CleanupUsage;
  pathCount: number;
  defaultTier: boolean;
}

export interface CleanupCategory {
  key: string;
  label: string;
  description: string;
  targets: CleanupTarget[];
}

export interface CleanupSummary {
  ok: boolean;
  error: string | null;
  action: string;
  gameDir: string;
  activeServer: string;
  activeTier: string;
  tiers: string[];
  categories: CleanupCategory[];
  gameRunning: boolean;
  gameProcesses: string[];
}

export interface CleanupDeleteRequest {
  category: string;
  key: string;
  confirmed: boolean;
  confirmServer: string | null;
}

export interface CleanupDeleteResult {
  ok: boolean;
  error: string | null;
  action: string;
  key: string;
  label: string;
  cleanup: string;
  tier: string;
  server: string;
  usageBefore: CleanupUsage;
  freed: CleanupUsage;
  freeDelta: number | null;
}

export interface ActionResult {
  ok: boolean;
  message: string;
}

export interface KillResult {
  ok: boolean;
  killed: number;
  remaining: number;
  message: string;
}

export type RunEventListener = (event: RunEvent) => void;

export interface DownloadProgress {
  action: string;
  label: string;
  completedBytes: number;
  totalBytes: number;
  speedBps: number;
  percent: number;
  etaSeconds: number | null;
  file: string | null;
  downloading: boolean;
  indeterminate: boolean;
  updatedAtMs: number;
}

export interface PendingDownload {
  schema: number;
  action: string;
  label: string;
  target: string | null;
  cacheMode: CacheMode | null;
  forceVerify: boolean;
  paused: boolean;
  progress: DownloadProgress;
  savedAtMs: number;
}

/** Detection result produced by upstream ww-manager's own reminder helpers. */
export interface UpdateReminder {
  available: boolean;
  isPredownload: boolean;
  targetVersion: string;
  title: string;
  body: string;
  scheduleLines: string[];
  signature: string;
  checkedAt: number | null;
  server: string;
  tier: string;
  commonVersion: string;
  tierVersion?: string;
  suppressedReason: string | null;
}

export interface UpdatePlanPack {
  name: string;
  fromVersion: string;
  toVersion: string;
}

/** Read-only snapshot of ww-manager's downloaded incremental plan. */
export interface UpdatePlan {
  available: boolean;
  ready: boolean;
  predownload: boolean;
  server: string;
  tier: string;
  targetVersion: string;
  fromVersion: string;
  toVersion: string;
  packs: UpdatePlanPack[];
  error: string | null;
}

export type DownloadEventListener = (progress: DownloadProgress) => void;

export interface LauncherApi {
  /** `native` talks to the Rust host through Tauri IPC; `preview` is browser-only demo data. */
  readonly mode: 'native' | 'preview';
  listenRunEvents(listener: RunEventListener): Promise<() => void>;
  listenDownloadEvents(listener: DownloadEventListener): Promise<() => void>;
  getStatus(): Promise<StatusInfo>;
  getLatestVersions(): Promise<LatestVersions>;
  getCacheMode(): Promise<CacheMode>;
  setCacheMode(mode: CacheMode): Promise<CacheModeResult>;
  launch(request: LaunchRequest): Promise<OperationResult>;
  runSync(): Promise<OperationResult>;
  runIncremental(request: IncrementalRequest): Promise<OperationResult>;
  getPendingDownload(): Promise<PendingDownload | null>;
  discardPendingDownload(): Promise<void>;
  resumeDownload(): Promise<OperationResult>;
  /** Freeze a running resumable incremental download; resolves true when one was active. */
  pauseDownload(): Promise<boolean>;
  /** Read-only upstream-backed update check; failures resolve to available:false. */
  getUpdateReminder(): Promise<UpdateReminder>;
  /** Read-only snapshot of an already-downloaded plan; never writes caches. */
  getUpdatePlan(): Promise<UpdatePlan>;
  getSettings(): Promise<SettingsPayload>;
  setSetting(key: string, value: string): Promise<SettingMutation>;
  unsetSetting(key: string): Promise<SettingMutation>;
  runtimeStatus(): Promise<RuntimeStatus>;
  runtimeInstall(): Promise<RuntimeStatus>;
  launchSettings(): Promise<LaunchSettings>;
  saveLaunchSettings(settings: LaunchSettings): Promise<LaunchSettings>;
  cleanupSummary(): Promise<CleanupSummary>;
  cleanupDelete(request: CleanupDeleteRequest): Promise<CleanupDeleteResult>;
  systemAction(action: 'open-dir' | 'config' | 'github'): Promise<ActionResult>;
  forceKill(): Promise<KillResult>;
  backendInfo(): Promise<BackendInfo>;
  backendInstall(): Promise<BackendInfo>;
  backendUpdate(): Promise<BackendInfo>;
  pickGameDir(): Promise<GameDirPick | null>;
  setGameDir(path: string): Promise<BackendInfo>;
  /** Read-only tier overview built from ww-manager's own resource menu data. */
  tierStatus(): Promise<TierStatus>;
  /** `ww resource <tier>`: switch to an installed tier or download it. */
  runTierSwitch(request: TierSwitchRequest): Promise<OperationResult>;
  /** `ww download <server> <tier>`: first-time full client download. */
  runGameDownload(request: GameDownloadRequest): Promise<OperationResult>;
  /** Cancel the active download/update job (kills its child process tree). */
  cancelJob(): Promise<boolean>;
  wallpaperStatus(): Promise<WallpaperPackStatus>;
  wallpaperFetch(): Promise<WallpaperPackStatus>;
  wallpaperRemove(): Promise<WallpaperPackStatus>;
  listenWallpaperEvents(listener: WallpaperEventListener): Promise<() => void>;
  backgroundStatus(): Promise<BackgroundStatus>;
  pickBackgroundDir(): Promise<BackgroundStatus | null>;
  pickBackgroundFile(): Promise<BackgroundStatus | null>;
  clearCustomBackground(): Promise<BackgroundStatus>;
  setBackgroundSource(source: BackgroundSource): Promise<BackgroundStatus>;
  setBackgroundRotation(
    mode: BackgroundRotationMode,
    intervalSeconds: number,
  ): Promise<BackgroundStatus>;
  setFixedBackground(key: string): Promise<void>;
  customBackgroundTheme(path: string): Promise<WallpaperTheme>;
}

/** One quality tier as reported by ww-manager's `ww resource` menu data. */
export interface TierRow {
  tier: string;
  /** installed / unfinished / unverified / missing */
  state: string;
  version: string;
  active: boolean;
  present: boolean;
  installed: boolean;
  totalSize: number | null;
  downloadSize: number | null;
  error: string | null;
}

export interface TierStatus {
  ok: boolean;
  error: string | null;
  gameDir: string;
  activeTier: string;
  rows: TierRow[];
}

export interface TierSwitchRequest {
  tier: string;
}

export interface GameDownloadRequest {
  server: ServerId;
  tier: string;
}

/** Optional official wallpaper pack fetched into the launcher's profile dir. */
export interface WallpaperPackItem {
  order: number;
  id: string;
  title: string;
  tab: string;
  file: string;
  sourceUrl: string;
  width: number;
  height: number;
  bytes: number;
  sha256: string;
  position: string;
  theme: WallpaperTheme;
  path: string;
  installed: boolean;
}

export interface WallpaperPackStatus {
  ok: boolean;
  dir: string;
  items: WallpaperPackItem[];
  installedCount: number;
  totalCount: number;
  complete: boolean;
  totalBytes: number;
  installedBytes: number;
  busy: boolean;
  error: string | null;
}

export interface WallpaperProgress {
  action: string;
  phase: string;
  file: string;
  index: number;
  count: number;
  completedBytes: number;
  totalBytes: number;
  percent: number;
}

export type BackgroundSource = 'official' | 'custom';
export type BackgroundCustomKind = 'directory' | 'file';
export type BackgroundRotationMode = 'interval' | 'random' | 'fixed';

/** Launcher-side custom background settings (persisted as background.json). */
export interface BackgroundSettings {
  source: BackgroundSource;
  customKind: BackgroundCustomKind | null;
  customPath: string | null;
  rotationMode: BackgroundRotationMode;
  intervalSeconds: number;
  fixedKey: string | null;
}

export interface BackgroundImage {
  path: string;
  name: string;
  size: number;
}

export interface BackgroundStatus {
  settings: BackgroundSettings;
  images: BackgroundImage[];
}

export type WallpaperEventListener = (progress: WallpaperProgress) => void;

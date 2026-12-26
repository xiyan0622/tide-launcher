import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { WallpaperTheme } from '../data/wallpaperTypes';
import type {
  ActionResult,
  BackgroundRotationMode,
  BackgroundSource,
  BackgroundStatus,
  BackendInfo,
  CacheMode,
  CacheModeResult,
  CleanupDeleteRequest,
  CleanupDeleteResult,
  CleanupSummary,
  DownloadEventListener,
  GameDirPick,
  DownloadProgress,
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
  SettingMutation,
  SettingsPayload,
  StatusInfo,
  TierStatus,
  TierSwitchRequest,
  UpdateReminder,
  UpdatePlan,
  WallpaperEventListener,
  WallpaperPackStatus,
  WallpaperProgress,
} from './types';

/**
 * Real desktop bridge. Only the narrow commands registered in `lib.rs` are
 * reachable; no shell or filesystem plugin is installed.
 */
export function createTauriApi(): LauncherApi {
  return {
    mode: 'native',
    async listenRunEvents(listener: RunEventListener) {
      const unlisten = await listen<RunEvent>('launcher://run-event', (event) => {
        listener(event.payload);
      });
      return unlisten;
    },
    async listenDownloadEvents(listener: DownloadEventListener) {
      const unlisten = await listen<DownloadProgress>('launcher://download-event', (event) => {
        listener(event.payload);
      });
      return unlisten;
    },
    async listenWallpaperEvents(listener: WallpaperEventListener) {
      const unlisten = await listen<WallpaperProgress>('launcher://wallpaper-event', (event) => {
        listener(event.payload);
      });
      return unlisten;
    },
    getStatus() {
      return invoke<StatusInfo>('get_status');
    },
    getLatestVersions() {
      return invoke<LatestVersions>('get_latest_versions');
    },
    async getCacheMode() {
      return invoke<CacheMode>('get_cache_mode');
    },
    setCacheMode(mode: CacheMode) {
      return invoke<CacheModeResult>('set_cache_mode', { mode });
    },
    launch(request: LaunchRequest) {
      return invoke<OperationResult>('launch', { request });
    },
    runSync() {
      return invoke<OperationResult>('run_sync');
    },
    runIncremental(request: IncrementalRequest) {
      return invoke<OperationResult>('run_incremental', { request });
    },
    getPendingDownload() {
      return invoke<PendingDownload | null>('get_pending_download');
    },
    discardPendingDownload() {
      return invoke<void>('discard_pending_download');
    },
    resumeDownload() {
      return invoke<OperationResult>('resume_download');
    },
    pauseDownload() {
      return invoke<boolean>('pause_download');
    },
    getUpdateReminder() {
      return invoke<UpdateReminder>('get_update_reminder');
    },
    getUpdatePlan() {
      return invoke<UpdatePlan>('get_update_plan');
    },
    getSettings() {
      return invoke<SettingsPayload>('get_settings');
    },
    setSetting(key: string, value: string) {
      return invoke<SettingMutation>('set_setting', { key, value });
    },
    unsetSetting(key: string) {
      return invoke<SettingMutation>('unset_setting', { key });
    },
    runtimeStatus() {
      return invoke<RuntimeStatus>('runtime_status');
    },
    runtimeInstall() {
      return invoke<RuntimeStatus>('runtime_install');
    },
    launchSettings() {
      return invoke<LaunchSettings>('launch_settings');
    },
    saveLaunchSettings(settings: LaunchSettings) {
      return invoke<LaunchSettings>('save_launch_settings', { settings });
    },
    cleanupSummary() {
      return invoke<CleanupSummary>('cleanup_summary');
    },
    cleanupDelete(request: CleanupDeleteRequest) {
      return invoke<CleanupDeleteResult>('cleanup_delete', { request });
    },
    systemAction(action: 'open-dir' | 'config' | 'github') {
      return invoke<ActionResult>('system_action', { action });
    },
    forceKill() {
      return invoke<KillResult>('force_kill');
    },
    backendInfo() {
      return invoke<BackendInfo>('backend_info');
    },
    backendInstall() {
      return invoke<BackendInfo>('backend_install');
    },
    backendUpdate() {
      return invoke<BackendInfo>('backend_update');
    },
    pickGameDir() {
      return invoke<GameDirPick | null>('pick_game_dir');
    },
    setGameDir(path: string) {
      return invoke<BackendInfo>('set_game_dir', { path });
    },
    tierStatus() {
      return invoke<TierStatus>('tier_status');
    },
    runTierSwitch(request: TierSwitchRequest) {
      return invoke<OperationResult>('run_tier_switch', { request });
    },
    runGameDownload(request: GameDownloadRequest) {
      return invoke<OperationResult>('run_game_download', { request });
    },
    cancelJob() {
      return invoke<boolean>('cancel_job');
    },
    wallpaperStatus() {
      return invoke<WallpaperPackStatus>('wallpaper_status');
    },
    wallpaperFetch() {
      return invoke<WallpaperPackStatus>('wallpaper_fetch');
    },
    wallpaperRemove() {
      return invoke<WallpaperPackStatus>('wallpaper_remove');
    },
    backgroundStatus() {
      return invoke<BackgroundStatus>('background_status');
    },
    pickBackgroundDir() {
      return invoke<BackgroundStatus | null>('pick_background_dir');
    },
    pickBackgroundFile() {
      return invoke<BackgroundStatus | null>('pick_background_file');
    },
    clearCustomBackground() {
      return invoke<BackgroundStatus>('clear_custom_background');
    },
    setBackgroundSource(source: BackgroundSource) {
      return invoke<BackgroundStatus>('set_background_source', { source });
    },
    setBackgroundRotation(mode: BackgroundRotationMode, intervalSeconds: number) {
      return invoke<BackgroundStatus>('set_background_rotation', {
        mode,
        intervalSeconds,
      });
    },
    setFixedBackground(key: string) {
      return invoke<void>('set_fixed_background', { key });
    },
    customBackgroundTheme(path: string) {
      return invoke<WallpaperTheme>('custom_background_theme', { path });
    },
  };
}

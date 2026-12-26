//! Tauri host for the integrated 鸣潮 launch deck.
//!
//! The frontend never receives shell or filesystem access. It can only call
//! the narrow commands below; every process invocation uses fixed programs
//! and separate arguments (no shell string is ever built from user input).

mod backend;
mod background;
mod cleanup;
mod config;
mod dialog;
mod download;
mod process;
mod reminder;
mod runtime;
mod state;
mod transfer;
mod update_plan;
mod versions;
mod wallpaper;
mod ww;

use tauri::{AppHandle, Manager, State};

use state::AppState;

async fn blocking<T, F>(work: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> T + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|error| format!("后台任务异常：{error}"))
}

#[tauri::command]
async fn get_status(state: State<'_, AppState>) -> Result<ww::StatusInfo, String> {
    let state = state.inner().clone();
    blocking(move || {
        let status = ww::get_status();
        state.remember_status(&status);
        status
    })
    .await
}

#[tauri::command]
async fn get_cache_mode() -> Result<String, String> {
    blocking(ww::get_cache_mode).await
}

#[tauri::command]
async fn set_cache_mode(
    state: State<'_, AppState>,
    mode: String,
) -> Result<ww::CacheModeResult, String> {
    let state = state.inner().clone();
    blocking(move || ww::set_cache_mode(&state, &mode)).await?
}

#[tauri::command]
async fn launch(
    app: AppHandle,
    state: State<'_, AppState>,
    request: ww::LaunchRequest,
) -> Result<ww::OperationResult, String> {
    let state = state.inner().clone();
    blocking(move || ww::launch(&app, &state, request)).await
}

#[tauri::command]
async fn run_sync(app: AppHandle, state: State<'_, AppState>) -> Result<ww::OperationResult, String> {
    let state = state.inner().clone();
    blocking(move || ww::run_sync(&app, &state)).await
}

#[tauri::command]
async fn run_incremental(
    app: AppHandle,
    state: State<'_, AppState>,
    request: ww::IncrementalRequest,
) -> Result<ww::OperationResult, String> {
    let state = state.inner().clone();
    blocking(move || ww::run_incremental(&app, &state, request)).await
}

#[tauri::command]
async fn get_pending_download() -> Result<Option<download::DownloadCheckpoint>, String> {
    blocking(|| download::pending_download()).await
}

#[tauri::command]
async fn discard_pending_download() -> Result<(), String> {
    blocking(download::discard_pending).await?
}

#[tauri::command]
async fn resume_download(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<ww::OperationResult, String> {
    let state = state.inner().clone();
    blocking(move || ww::resume_download(&app, &state)).await
}

#[tauri::command]
async fn pause_download(state: State<'_, AppState>) -> Result<bool, String> {
    let state = state.inner().clone();
    blocking(move || download::pause_active(&state)).await
}

/// Cancel whatever long-running job is active (download, update, predownload,
/// resource download, backend update, wallpaper fetch).
#[tauri::command]
async fn cancel_job(state: State<'_, AppState>) -> Result<bool, String> {
    let state = state.inner().clone();
    blocking(move || {
        let ww_job = download::cancel_active(&state);
        // Do not short-circuit: both helpers share the cancel flag, and a
        // wallpaper fetch must still be stopped if a ww job was the first hit.
        let wallpaper_fetch = wallpaper::cancel_fetch(&state);
        ww_job || wallpaper_fetch
    })
    .await
}

#[tauri::command]
async fn get_update_reminder() -> Result<reminder::UpdateReminder, String> {
    blocking(reminder::latest).await
}

/// Read-only snapshot of an upstream downloaded incremental plan.
#[tauri::command]
async fn get_update_plan() -> Result<update_plan::UpdatePlan, String> {
    blocking(update_plan::latest).await
}

#[tauri::command]
async fn get_settings() -> Result<ww::SettingsPayload, String> {
    blocking(ww::get_settings).await?
}

#[tauri::command]
async fn set_setting(
    state: State<'_, AppState>,
    key: String,
    value: String,
) -> Result<ww::SettingMutation, String> {
    let state = state.inner().clone();
    blocking(move || ww::set_setting(&state, &key, &value)).await?
}

#[tauri::command]
async fn unset_setting(
    state: State<'_, AppState>,
    key: String,
) -> Result<ww::SettingMutation, String> {
    let state = state.inner().clone();
    blocking(move || ww::unset_setting(&state, &key)).await?
}

#[tauri::command]
async fn launch_settings() -> Result<config::LaunchSettings, String> {
    blocking(|| {
        let cfg = config::load();
        Ok(config::LaunchSettings::from_config(&cfg))
    })
    .await?
}

#[tauri::command]
async fn save_launch_settings(
    settings: config::LaunchSettings,
) -> Result<config::LaunchSettings, String> {
    blocking(move || {
        config::save_launch_settings(&settings)?;
        Ok(config::LaunchSettings::from_config(&config::load()))
    })
    .await?
}

#[tauri::command]
async fn runtime_status() -> Result<runtime::RuntimeStatus, String> {
    blocking(|| {
        let cfg = config::load();
        let settings = config::LaunchSettings::from_config(&cfg);
        Ok(runtime::status(&settings, cfg.game_dir.as_deref()))
    })
    .await?
}

#[tauri::command]
async fn runtime_install(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<runtime::RuntimeStatus, String> {
    let state = state.inner().clone();
    blocking(move || {
        let _guard = state.try_acquire_kind(runtime::RUNTIME_ACTION)?;
        state.clear_cancel();
        let cfg = config::load();
        let Some(game_dir) = cfg.game_dir.clone().filter(|path| path.is_dir()) else {
            return Err("找不到游戏目录，请先选择安装游戏本体的目录。".to_string());
        };
        let settings = config::LaunchSettings::from_config(&cfg);
        process::emit_log(
            &app,
            runtime::RUNTIME_ACTION,
            "[开始] 准备安装 Linux 运行环境（dwproton + Wine prefix）…",
            None,
        );
        let mut log = |line: String| {
            process::emit_log(&app, runtime::RUNTIME_ACTION, line, None);
        };
        let result = runtime::setup(&settings, &game_dir, Some(&state), &mut log);
        let cancelled = state.is_cancelled();
        state.clear_cancel();
        match result {
            Ok(status) => {
                process::emit_log(
                    &app,
                    runtime::RUNTIME_ACTION,
                    "[完成] Linux 运行环境已就绪。",
                    Some("success"),
                );
                Ok(status)
            }
            Err(message) if cancelled || message == "已取消" => {
                process::emit_log(
                    &app,
                    runtime::RUNTIME_ACTION,
                    "[提示] 已取消安装 Linux 运行环境。",
                    Some("warn"),
                );
                Err("已取消安装 Linux 运行环境".to_string())
            }
            Err(message) => {
                process::emit_log(
                    &app,
                    runtime::RUNTIME_ACTION,
                    format!("[错误] 安装 Linux 运行环境失败：{message}"),
                    Some("error"),
                );
                Err(message)
            }
        }
    })
    .await?
}

#[tauri::command]
async fn cleanup_summary() -> Result<cleanup::CleanupSummary, String> {
    blocking(cleanup::summary).await
}

#[tauri::command]
async fn cleanup_delete(
    state: State<'_, AppState>,
    request: cleanup::CleanupDeleteRequest,
) -> Result<cleanup::CleanupDeleteResult, String> {
    let state = state.inner().clone();
    blocking(move || cleanup::delete(&state, request)).await
}

#[tauri::command]
async fn system_action(action: String) -> Result<ww::ActionResult, String> {
    blocking(move || ww::system_action(&action)).await
}

#[tauri::command]
async fn force_kill() -> Result<process::KillResult, String> {
    blocking(process::force_kill_game_processes).await
}

#[tauri::command]
async fn backend_info() -> Result<backend::BackendInfo, String> {
    blocking(backend::info).await
}

#[tauri::command]
async fn backend_install(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<backend::BackendInfo, String> {
    let state = state.inner().clone();
    blocking(move || backend::install(&app, &state)).await?
}

#[tauri::command]
async fn backend_update(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<backend::BackendInfo, String> {
    let state = state.inner().clone();
    blocking(move || backend::update(&app, &state)).await?
}

#[tauri::command]
async fn pick_game_dir() -> Result<Option<backend::GameDirPick>, String> {
    blocking(backend::pick_game_dir).await?
}

#[tauri::command]
async fn set_game_dir(path: String) -> Result<backend::BackendInfo, String> {
    blocking(move || backend::set_game_dir(&path)).await?
}

#[tauri::command]
async fn get_latest_versions() -> Result<versions::LatestVersions, String> {
    blocking(versions::latest).await
}

#[tauri::command]
async fn tier_status() -> Result<ww::TierStatus, String> {
    blocking(ww::tier_status).await
}

#[tauri::command]
async fn run_tier_switch(
    app: AppHandle,
    state: State<'_, AppState>,
    request: ww::TierSwitchRequest,
) -> Result<ww::OperationResult, String> {
    let state = state.inner().clone();
    blocking(move || ww::run_tier_switch(&app, &state, request)).await
}

#[tauri::command]
async fn run_game_download(
    app: AppHandle,
    state: State<'_, AppState>,
    request: ww::GameDownloadRequest,
) -> Result<ww::OperationResult, String> {
    let state = state.inner().clone();
    blocking(move || ww::run_game_download(&app, &state, request)).await
}

#[tauri::command]
async fn wallpaper_status() -> Result<wallpaper::WallpaperStatus, String> {
    blocking(wallpaper::status).await
}

#[tauri::command]
async fn wallpaper_fetch(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<wallpaper::WallpaperStatus, String> {
    let state = state.inner().clone();
    blocking(move || wallpaper::fetch(&app, &state)).await?
}

#[tauri::command]
async fn wallpaper_remove() -> Result<wallpaper::WallpaperStatus, String> {
    blocking(wallpaper::remove).await?
}

#[tauri::command]
async fn background_status() -> Result<background::BackgroundStatus, String> {
    blocking(background::status).await
}

#[tauri::command]
async fn pick_background_dir(
    app: AppHandle,
) -> Result<Option<background::BackgroundStatus>, String> {
    blocking(move || background::pick_dir_and_apply(&app)).await?
}

#[tauri::command]
async fn pick_background_file(
    app: AppHandle,
) -> Result<Option<background::BackgroundStatus>, String> {
    blocking(move || background::pick_file_and_apply(&app)).await?
}

#[tauri::command]
async fn clear_custom_background() -> Result<background::BackgroundStatus, String> {
    blocking(background::clear_custom).await?
}

#[tauri::command]
async fn set_background_source(source: String) -> Result<background::BackgroundStatus, String> {
    blocking(move || background::set_source(&source)).await?
}

#[tauri::command]
async fn set_background_rotation(
    mode: String,
    interval_seconds: u64,
) -> Result<background::BackgroundStatus, String> {
    blocking(move || background::set_rotation(&mode, interval_seconds)).await?
}

#[tauri::command]
async fn set_fixed_background(key: String) -> Result<(), String> {
    blocking(move || background::set_fixed_key(&key)).await?
}

#[tauri::command]
async fn custom_background_theme(path: String) -> Result<background::WallpaperTheme, String> {
    blocking(move || background::theme_for(&path)).await?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[allow(unused_mut)]
    let mut context = tauri::generate_context!();

    // Only a separate `--features e2e-remote-debug` test build can expose
    // WebView2 to the automated UI test runner on a loopback-only port.
    // The production build compiled for release does not include this branch.
    #[cfg(feature = "e2e-remote-debug")]
    {
        // Keep automated test instances out of the real app's WebView2 user
        // data directory, so they can run even while the user has the
        // installed launcher open.
        if let Ok(data_dir) = std::env::var("WW_LAUNCHER_E2E_DATA_DIR") {
            if !data_dir.trim().is_empty() {
                context.config_mut().app.app_directories_override = Some(
                    tauri::utils::config::AppDirectoriesOverride::Root(data_dir.into()),
                );
            }
        }
        if let Ok(port) = std::env::var("WW_LAUNCHER_E2E_DEBUG_PORT") {
            let port = port.trim();
            if !port.is_empty() && port.chars().all(|c| c.is_ascii_digit()) {
                for window in &mut context.config_mut().app.windows {
                    window.additional_browser_args = Some(format!(
                        "--remote-debugging-port={port} --remote-debugging-address=127.0.0.1 --disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection"
                    ));
                }
            }
        }
    }

    tauri::Builder::default()
        .manage(AppState::new())
        .setup(|app| {
            // Runtime-fetched official wallpapers live under the launcher's
            // own profile dir; let the webview read only that folder.
            let _ = app
                .asset_protocol_scope()
                .allow_directory(crate::wallpaper::pack_dir(), true);
            crate::background::allow_saved_scope(app.handle());
            Ok(())
        })
        .on_window_event(|window, event| {
            if matches!(
                event,
                tauri::WindowEvent::CloseRequested { .. } | tauri::WindowEvent::Destroyed
            ) {
                let state = window.app_handle().state::<AppState>().inner().clone();
                download::interrupt_for_close(&state);
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_status,
            get_cache_mode,
            set_cache_mode,
            launch,
            run_sync,
            run_incremental,
            get_pending_download,
            discard_pending_download,
            resume_download,
            pause_download,
            cancel_job,
            get_update_reminder,
            get_update_plan,
            get_settings,
            set_setting,
            unset_setting,
            launch_settings,
            save_launch_settings,
            runtime_status,
            runtime_install,
            cleanup_summary,
            cleanup_delete,
            system_action,
            force_kill,
            get_latest_versions,
            backend_info,
            backend_install,
            backend_update,
            pick_game_dir,
            set_game_dir,
            tier_status,
            run_tier_switch,
            run_game_download,
            wallpaper_status,
            wallpaper_fetch,
            wallpaper_remove,
            background_status,
            pick_background_dir,
            pick_background_file,
            clear_custom_background,
            set_background_source,
            set_background_rotation,
            set_fixed_background,
            custom_background_theme,
        ])
        .run(context)
        .expect("error while running 鸣潮启动台");
}

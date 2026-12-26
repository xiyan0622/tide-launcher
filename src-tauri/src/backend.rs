//! Launcher-managed ww-manager backend.
//!
//! Everything installed here lives under `%LOCALAPPDATA%\WwLauncher\backend`
//! so it never mixes with a user's own uv tool installation::
//!
//!   uv\uv.exe            official uv release (downloaded on demand)
//!   tools\ww-manager\    UV_TOOL_DIR
//!   bin\ww.exe           UV_TOOL_BIN_DIR
//!   python\              UV_PYTHON_INSTALL_DIR (uv-managed Python 3.13)
//!   cache\               UV_CACHE_DIR
//!
//! Network helpers stay minimal: the official uv GitHub release zip is fetched
//! with a fixed PowerShell script, and the PyPI version check runs through the
//! installed ww-manager's own Python (its proxy helpers stay authoritative).

use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use crate::config;
use crate::process::{self, emit_log};
use crate::state::AppState;

#[cfg(windows)]
const UV_FETCH_SCRIPT: &str = include_str!("../resources/uv_fetch.ps1");
const PYPI_PROBE_SOURCE: &str = include_str!("../resources/ww_pypi_probe.py");
const UV_RELEASE_BASE: &str = "https://github.com/astral-sh/uv/releases/latest/download/";
const ACTION_INSTALL: &str = "backend-install";
const ACTION_UPDATE: &str = "backend-update";
const FETCH_TIMEOUT: Duration = Duration::from_secs(300);
const UV_COMMAND_TIMEOUT: Duration = Duration::from_secs(120);
const INSTALL_TIMEOUT: Duration = Duration::from_secs(900);
const VERSION_TIMEOUT: Duration = Duration::from_secs(20);
const PROBE_TIMEOUT: Duration = Duration::from_secs(12);

#[derive(Clone, Debug, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct BackendInfo {
    /// A usable `ww.exe` was found and answered `--version`.
    pub installed: bool,
    /// The found `ww.exe` lives in the launcher-managed backend directory.
    pub managed: bool,
    pub version: Option<String>,
    pub latest_version: Option<String>,
    pub update_available: bool,
    pub ww_exe: Option<String>,
    pub python: Option<String>,
    pub uv_ready: bool,
    /// Configured game directory that actually exists on disk.
    pub game_dir: Option<String>,
    pub game_exe: Option<String>,
    /// Game directory has recognizable state from ww-manager or native game files.
    pub game_initialized: bool,
    /// Version read from the game directory without ww-manager state.
    pub game_version: Option<String>,
    /// Server read from the game directory without ww-manager state.
    pub game_server: Option<String>,
    /// Active quality tier read from the game directory without ww-manager state.
    pub game_tier: Option<String>,
    /// Native game files identify version, server and quality tier.
    pub game_detected: bool,
    /// Game directory is configured but missing on disk.
    pub game_dir_missing: Option<String>,
    pub error: Option<String>,
}

#[derive(Clone, Debug, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct GameStateInfo {
    pub version: Option<String>,
    pub server: Option<String>,
    pub active_tier: Option<String>,
    pub installed_tiers: Vec<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameDirPick {
    /// Resolved game directory (the folder that holds Wuthering Waves.exe).
    pub path: String,
    /// Detected `Wuthering Waves.exe` path; empty when nothing was found.
    pub game_exe: String,
    pub detected: bool,
}

#[derive(Deserialize, Default)]
struct PypiProbe {
    #[serde(default)]
    ok: bool,
    #[serde(default)]
    version: String,
    #[serde(default)]
    error: Option<String>,
}

fn nonempty_env(name: &str) -> Option<String> {
    env::var(name)
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

fn home_dir() -> Option<PathBuf> {
    let key = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    env::var_os(key)
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
}

fn ww_exe_name() -> &'static str {
    if cfg!(windows) { "ww.exe" } else { "ww" }
}

pub fn backend_dir() -> PathBuf {
    config::config_dir().join("backend")
}

fn uv_dir() -> PathBuf {
    backend_dir().join("uv")
}

fn uv_exe() -> PathBuf {
    uv_dir().join(if cfg!(windows) { "uv.exe" } else { "uv" })
}

fn tools_dir() -> PathBuf {
    backend_dir().join("tools")
}

fn bin_dir() -> PathBuf {
    backend_dir().join("bin")
}

fn python_dir() -> PathBuf {
    backend_dir().join("python")
}

fn cache_dir() -> PathBuf {
    backend_dir().join("cache")
}

fn tmp_dir() -> PathBuf {
    backend_dir().join("tmp")
}

pub fn managed_ww_exe() -> PathBuf {
    bin_dir().join(if cfg!(windows) { "ww.exe" } else { "ww" })
}

pub fn managed_python() -> PathBuf {
    if cfg!(windows) {
        tools_dir().join("ww-manager").join("Scripts").join("python.exe")
    } else {
        tools_dir().join("ww-manager").join("bin").join("python")
    }
}

/// Every uv invocation for the managed install gets these directories so the
/// tool, its Python and its cache stay inside the launcher's backend folder.
fn apply_managed_env(cmd: &mut std::process::Command) {
    cmd.env("UV_TOOL_DIR", tools_dir())
        .env("UV_TOOL_BIN_DIR", bin_dir())
        .env("UV_PYTHON_INSTALL_DIR", python_dir())
        .env("UV_CACHE_DIR", cache_dir())
        .env("UV_PYTHON_DOWNLOADS", "automatic")
        .env("UV_NO_PROGRESS", "1");
}

fn detail_of(captured: &process::Captured) -> String {
    let text = if captured.stderr.trim().is_empty() {
        captured.stdout.trim()
    } else if captured.stdout.trim().is_empty() {
        captured.stderr.trim()
    } else {
        &captured.stderr
    };
    let cleaned = process::strip_ansi(text);
    let joined: String = cleaned
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    if joined.chars().count() > 300 {
        let mut cut: String = joined.chars().take(300).collect();
        cut.push('…');
        cut
    } else if joined.is_empty() {
        format!("退出码 {}", captured.exit_code)
    } else {
        joined
    }
}

fn version_token(line: &str) -> Option<String> {
    let token = line.split_whitespace().last()?;
    let cleaned: String = token
        .trim_matches(|c: char| !(c.is_ascii_digit() || c == '.'))
        .chars()
        .take_while(|c| c.is_ascii_digit() || *c == '.')
        .collect();
    (!cleaned.is_empty() && cleaned.chars().any(|c| c.is_ascii_digit())).then_some(cleaned)
}

/// `ww --version` prints `ww-manager version: 2.5.6`; keep the last token.
fn parse_ww_version(text: &str) -> Option<String> {
    let cleaned = process::strip_ansi(text);
    cleaned
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .and_then(version_token)
}

fn ww_version(ww: &Path) -> Option<String> {
    let mut cmd = process::hidden_command(ww);
    cmd.arg("--version");
    let captured = process::capture(cmd, VERSION_TIMEOUT).ok()?;
    if captured.exit_code != 0 {
        return None;
    }
    parse_ww_version(&captured.stdout).or_else(|| parse_ww_version(&captured.stderr))
}

fn version_parts(text: &str) -> Vec<u64> {
    let trimmed = text.trim();
    let core: String = trimmed
        .chars()
        .take_while(|c| c.is_ascii_digit() || *c == '.')
        .collect();
    core.split('.')
        .filter(|part| !part.is_empty())
        .filter_map(|part| part.parse::<u64>().ok())
        .collect()
}

fn is_newer(latest: &str, current: &str) -> bool {
    let left = version_parts(latest);
    let right = version_parts(current);
    if left.is_empty() || right.is_empty() || left == right {
        return false;
    }
    for index in 0..left.len().max(right.len()) {
        let a = left.get(index).copied().unwrap_or(0);
        let b = right.get(index).copied().unwrap_or(0);
        if a != b {
            return a > b;
        }
    }
    false
}

fn probe_path() -> Result<PathBuf, String> {
    let dir = env::temp_dir().join("ww-launcher-tauri");
    fs::create_dir_all(&dir).map_err(|e| format!("无法创建临时目录：{e}"))?;
    let path = dir.join("ww_pypi_probe.py");
    let needs_write = fs::read_to_string(&path)
        .map(|existing| existing != PYPI_PROBE_SOURCE)
        .unwrap_or(true);
    if needs_write {
        fs::write(&path, PYPI_PROBE_SOURCE).map_err(|e| format!("无法释放版本探测脚本：{e}"))?;
    }
    Ok(path)
}

/// Latest ww-manager version on PyPI, read through the installed backend's
/// Python so proxy settings match what `ww` itself would use.
fn fetch_latest_version(python: &Path) -> Option<String> {
    if !python.is_file() {
        return None;
    }
    let script = probe_path().ok()?;
    let mut cmd = process::hidden_command(python);
    cmd.arg("-X")
        .arg("utf8")
        .arg(&script)
        .current_dir(env::temp_dir());
    let captured = process::capture(cmd, PROBE_TIMEOUT).ok()?;
    if captured.exit_code != 0 {
        return None;
    }
    let probe: PypiProbe = serde_json::from_str(captured.stdout.trim()).ok()?;
    if probe.ok && !probe.version.trim().is_empty() {
        Some(probe.version.trim().to_string())
    } else {
        let _ = probe.error;
        None
    }
}

fn is_managed_path(path: &Path) -> bool {
    path.starts_with(backend_dir())
}


fn game_state_initialized(game_dir: &Path) -> bool {
    let path = game_dir.join(".ww_manager").join("state.json");
    let Ok(text) = fs::read_to_string(&path) else {
        return false;
    };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) else {
        return false;
    };
    let Some(state) = value.as_object() else {
        return false;
    };
    let tier_ok = matches!(
        state.get("active_tier").and_then(|value| value.as_str()),
        Some("sd" | "hd" | "uhd")
    );
    let versions_ok = state
        .get("versions")
        .and_then(|value| value.as_object())
        .is_some_and(|versions| {
            !versions.is_empty()
                && versions
                    .values()
                    .all(|value| value.as_str().is_some_and(|text| !text.is_empty()))
        });
    tier_ok && versions_ok
}

fn read_json_object(path: &Path) -> Option<serde_json::Value> {
    let text = fs::read_to_string(path).ok()?;
    let value: serde_json::Value = serde_json::from_str(text.trim_start_matches('\u{feff}')).ok()?;
    value.is_object().then_some(value)
}

fn json_text(value: &serde_json::Value, key: &str) -> Option<String> {
    value
        .get(key)
        .and_then(serde_json::Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(ToString::to_string)
}

fn server_from_text(text: &str) -> Option<&'static str> {
    let lowered = text.to_ascii_lowercase();
    if lowered.contains("bilibili") {
        Some("bilibili")
    } else if lowered.contains("global") || lowered.contains("oversea") {
        Some("global")
    } else if lowered.contains("official") || lowered.contains("mainland") {
        Some("cn")
    } else {
        None
    }
}

fn server_from_app_id(app_id: &str) -> Option<&'static str> {
    match app_id.trim() {
        "10003" => Some("cn"),
        "10004" => Some("bilibili"),
        "50004" => Some("global"),
        _ => None,
    }
}

fn read_sdk_state(game_dir: &Path) -> (Option<String>, Option<String>) {
    let paths = [
        (
            "cn",
            "Client/Binaries/Win64/ThirdParty/KrPcSdk_Mainland/KRSDKRes/KRSDKConfig.json",
        ),
        (
            "global",
            "Client/Binaries/Win64/ThirdParty/KrPcSdk_Global/KRSDKRes/KRSDKConfig.json",
        ),
    ];
    let mut version = None;
    let mut server = None;
    for (fallback_server, relative) in paths {
        let Some(data) = read_json_object(&game_dir.join(relative)) else {
            continue;
        };
        if version.is_none() {
            version = json_text(&data, "KR_GameVersion");
        }
        if server.is_none() {
            let channel = ["KR_ChannelName", "KR_PackageName", "KR_ChannelId"]
                .iter()
                .filter_map(|key| json_text(&data, key))
                .collect::<Vec<_>>()
                .join(" ");
            server = server_from_text(&channel).map(ToString::to_string);
            if server.is_none() {
                server = Some(fallback_server.to_string());
            }
        }
    }
    (version, server)
}

fn is_version_dir(name: &str) -> bool {
    name.contains('.') && name.chars().all(|c| c.is_ascii_digit() || c == '.')
}

fn version_key(version: &str) -> Vec<u64> {
    version
        .split('.')
        .filter_map(|part| part.parse::<u64>().ok())
        .collect()
}

fn latest_version(mut versions: Vec<String>) -> Option<String> {
    versions.sort_by(|a, b| version_key(a).cmp(&version_key(b)));
    versions.pop()
}

fn version_dirs(game_dir: &Path) -> Vec<String> {
    let mut versions = Vec::new();
    let resources = game_dir.join("Client/Saved/Resources");
    if let Ok(entries) = fs::read_dir(&resources) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if entry.path().is_dir() && name.to_ascii_lowercase() != "video" && is_version_dir(&name) {
                versions.push(name);
            }
        }
    }
    let video = resources.join("Video");
    if let Ok(tiers) = fs::read_dir(&video) {
        for tier in tiers.flatten() {
            if let Ok(entries) = fs::read_dir(tier.path()) {
                for entry in entries.flatten() {
                    let name = entry.file_name().to_string_lossy().into_owned();
                    if entry.path().is_dir() && is_version_dir(&name) {
                        versions.push(name);
                    }
                }
            }
        }
    }
    versions
}

fn content_present(game_dir: &Path, tier: &str) -> bool {
    let directory = game_dir.join("Client/Content").join(tier.to_ascii_uppercase());
    fs::read_dir(directory)
        .map(|mut entries| entries.any(|entry| entry.map(|item| item.path().is_file()).unwrap_or(false)))
        .unwrap_or(false)
}

fn marker_version(game_dir: &Path, pack: &str) -> Option<String> {
    let data = read_json_object(&game_dir.join("launcherDownloadConfig").join(format!("{pack}.json")))?;
    (json_text(&data, "packName").as_deref() == Some(pack))
        .then(|| json_text(&data, "version"))
        .flatten()
}

fn bundle_version(config: &serde_json::Value, tier: &str) -> Option<String> {
    let record = config.get("bundles")?.get(tier.to_ascii_uppercase())?;
    json_text(record, "version")
}

pub fn detect_game_state(game_dir: &Path) -> GameStateInfo {
    let (sdk_version, sdk_server) = read_sdk_state(game_dir);
    let config = read_json_object(&game_dir.join("launcherDownloadConfig.json"));
    let config_version = config.as_ref().and_then(|value| json_text(value, "version"));
    let config_server = config
        .as_ref()
        .and_then(|value| json_text(value, "appId"))
        .and_then(|app_id| server_from_app_id(&app_id).map(ToString::to_string));
    let version = sdk_version
        .or(config_version)
        .or_else(|| latest_version(version_dirs(game_dir)));
    let server = sdk_server.or(config_server).or_else(|| {
        if game_dir.join("Client/Binaries/Win64/ThirdParty/KrPcSdk_Global").is_dir() {
            Some("global".to_string())
        } else if game_dir.join("Client/Binaries/Win64/ThirdParty/KrPcSdk_Mainland").is_dir() {
            Some("cn".to_string())
        } else {
            None
        }
    });

    let tiers = ["hd", "sd", "uhd"];
    let mut installed = Vec::new();
    for tier in tiers {
        let present = content_present(game_dir, tier);
        let bundle = config.as_ref().and_then(|value| bundle_version(value, tier));
        let marker = marker_version(game_dir, tier);
        if !present && !(bundle.is_some() && marker.is_some()) {
            continue;
        }
        if bundle.or(marker).or_else(|| version.clone()).is_some() {
            installed.push(tier.to_string());
        }
    }
    let bundle_tiers = config
        .as_ref()
        .and_then(|value| value.get("bundles"))
        .and_then(serde_json::Value::as_object)
        .map(|bundles| {
            tiers
                .iter()
                .filter(|tier| bundles.contains_key(&tier.to_ascii_uppercase()))
                .map(|tier| tier.to_string())
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let active_tier = if bundle_tiers.len() == 1 {
        bundle_tiers.first().cloned()
    } else if installed.iter().any(|tier| tier == "hd") {
        Some("hd".to_string())
    } else if installed.iter().any(|tier| tier == "uhd") {
        Some("uhd".to_string())
    } else if installed.iter().any(|tier| tier == "sd") {
        Some("sd".to_string())
    } else if let Some(first) = bundle_tiers.first() {
        Some(first.clone())
    } else {
        Some("hd".to_string())
    };
    GameStateInfo {
        version,
        server,
        active_tier,
        installed_tiers: installed,
    }
}

fn state_active_tier(game_dir: &Path) -> Option<String> {
    let data = read_json_object(&game_dir.join(".ww_manager").join("state.json"))?;
    json_text(&data, "active_tier").filter(|tier| matches!(tier.as_str(), "sd" | "hd" | "uhd"))
}

pub fn info() -> BackendInfo {
    let cfg = config::load();
    let ww = cfg.ww_exe.clone().filter(|path| path.is_file());
    let version = ww.as_deref().and_then(ww_version);
    let installed = ww.is_some() && version.is_some();
    let python = config::find_ww_python();
    let latest_version = if installed {
        python.as_deref().and_then(fetch_latest_version)
    } else {
        None
    };
    let update_available = match (version.as_deref(), latest_version.as_deref()) {
        (Some(current), Some(latest)) => is_newer(latest, current),
        _ => false,
    };
    let configured_dir = cfg.game_dir.clone();
    let existing_dir = configured_dir
        .as_ref()
        .filter(|path| path.is_dir())
        .cloned();
    let game_dir_missing = configured_dir
        .as_ref()
        .filter(|path| !path.is_dir())
        .map(|path| path.to_string_lossy().into_owned());
    let game_exe = cfg
        .game_exe
        .clone()
        .filter(|path| path.is_file())
        .map(|path| path.to_string_lossy().into_owned());
    let state_valid = existing_dir
        .as_deref()
        .is_some_and(game_state_initialized);
    let detected = existing_dir
        .as_deref()
        .map(detect_game_state)
        .unwrap_or_default();
    let game_detected = detected.version.is_some()
        && detected.server.is_some()
        && detected.active_tier.is_some();
    let game_initialized = state_valid || game_detected;
    let game_tier = existing_dir
        .as_deref()
        .and_then(state_active_tier)
        .or(detected.active_tier);
    let managed = ww.as_deref().map(is_managed_path).unwrap_or(false);
    let exe = ww_exe_name();
    let error = match (&cfg.ww_exe, &ww, &version) {
        (Some(path), Some(_), None) => Some(format!(
            "找到 {exe}（{}）但无法读取版本，可能在安装过程中损坏。",
            path.display()
        )),
        (Some(path), None, _) => Some(format!("配置的 {exe} 不存在：{}", path.display())),
        (None, _, _) => Some("未找到 ww-manager 后端。".to_string()),
        _ => None,
    };
    BackendInfo {
        installed,
        managed,
        version,
        latest_version,
        update_available,
        ww_exe: ww.map(|path| path.to_string_lossy().into_owned()),
        python: python.map(|path| path.to_string_lossy().into_owned()),
        uv_ready: uv_exe().is_file(),
        game_dir: existing_dir.map(|path| path.to_string_lossy().into_owned()),
        game_exe,
        game_initialized,
        game_version: detected.version,
        game_server: detected.server,
        game_tier,
        game_detected,
        game_dir_missing,
        error,
    }
}

#[cfg(windows)]
fn powershell_exe() -> PathBuf {
    let root = env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".to_string());
    PathBuf::from(root)
        .join("System32")
        .join("WindowsPowerShell")
        .join("v1.0")
        .join("powershell.exe")
}

fn uv_asset_name() -> &'static str {
    if cfg!(windows) {
        if cfg!(target_arch = "aarch64") {
            "uv-aarch64-pc-windows-msvc.zip"
        } else {
            "uv-x86_64-pc-windows-msvc.zip"
        }
    } else if cfg!(target_arch = "aarch64") {
        "uv-aarch64-unknown-linux-gnu.tar.gz"
    } else {
        "uv-x86_64-unknown-linux-gnu.tar.gz"
    }
}

fn uv_works() -> bool {
    let uv = uv_exe();
    if !uv.is_file() {
        return false;
    }
    let mut cmd = process::hidden_command(&uv);
    cmd.arg("--version");
    process::capture(cmd, UV_COMMAND_TIMEOUT)
        .map(|captured| captured.exit_code == 0)
        .unwrap_or(false)
}

#[cfg(windows)]
fn download_uv(app: &AppHandle, state: &AppState, action: &str) -> Result<(), String> {
    fs::create_dir_all(tmp_dir()).map_err(|e| format!("无法创建后端目录：{e}"))?;
    fs::create_dir_all(uv_dir()).map_err(|e| format!("无法创建 uv 目录：{e}"))?;
    let script_dir = env::temp_dir().join("ww-launcher-tauri");
    fs::create_dir_all(&script_dir).map_err(|e| format!("无法创建临时目录：{e}"))?;
    let script = script_dir.join("uv_fetch.ps1");
    let needs_write = fs::read_to_string(&script)
        .map(|existing| existing != UV_FETCH_SCRIPT)
        .unwrap_or(true);
    if needs_write {
        fs::write(&script, UV_FETCH_SCRIPT).map_err(|e| format!("无法释放下载脚本：{e}"))?;
    }
    let url = format!("{UV_RELEASE_BASE}{}", uv_asset_name());
    let zip = tmp_dir().join("uv.zip");
    emit_log(app, action, "[提示] 正在从 GitHub 下载 uv…".to_string(), None);
    let mut cmd = process::hidden_command(powershell_exe());
    cmd.args([
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
    ])
    .arg(&script)
    .arg("-Url")
    .arg(&url)
    .arg("-Zip")
    .arg(&zip)
    .arg("-Dest")
    .arg(uv_dir());
    let captured = match process::capture_cancellable(cmd, FETCH_TIMEOUT, state) {
        Ok(captured) => captured,
        Err(error) => {
            let _ = fs::remove_file(&zip);
            if state.is_cancelled() {
                return Err("已取消".to_string());
            }
            return Err(format!("下载 uv 失败：{error}"));
        }
    };
    let _ = fs::remove_file(&zip);
    if captured.exit_code != 0 {
        return Err(format!("下载 uv 失败：{}", detail_of(&captured)));
    }
    if !uv_exe().is_file() {
        return Err("uv 压缩包已下载，但没有找到 uv.exe。".to_string());
    }
    Ok(())
}

#[cfg(not(windows))]
fn download_uv(app: &AppHandle, state: &AppState, action: &str) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    fs::create_dir_all(tmp_dir()).map_err(|e| format!("无法创建后端目录：{e}"))?;
    fs::create_dir_all(uv_dir()).map_err(|e| format!("无法创建 uv 目录：{e}"))?;
    let url = format!("{UV_RELEASE_BASE}{}", uv_asset_name());
    let archive = tmp_dir().join("uv.tar.gz");
    let _ = fs::remove_file(&archive);
    emit_log(app, action, "[提示] 正在从 GitHub 下载 uv…".to_string(), None);
    let mut curl = process::hidden_command("curl");
    curl.args(["-fL", "--retry", "5", "--retry-delay", "3", "--retry-all-errors", "-o"])
        .arg(&archive)
        .arg(&url);
    let captured = match process::capture_cancellable(curl, FETCH_TIMEOUT, state) {
        Ok(captured) => captured,
        Err(error) => {
            let _ = fs::remove_file(&archive);
            if state.is_cancelled() {
                return Err("已取消".to_string());
            }
            return Err(format!("下载 uv 失败：{error}"));
        }
    };
    if captured.exit_code != 0 {
        let _ = fs::remove_file(&archive);
        return Err(format!("下载 uv 失败：{}", detail_of(&captured)));
    }
    let unpack = tmp_dir().join("uv-unpack");
    let _ = fs::remove_dir_all(&unpack);
    fs::create_dir_all(&unpack).map_err(|e| format!("无法创建解压目录：{e}"))?;
    let mut tar = process::hidden_command("tar");
    tar.arg("-xzf").arg(&archive).arg("-C").arg(&unpack);
    let unpacked = match process::capture_cancellable(tar, FETCH_TIMEOUT, state) {
        Ok(captured) => captured,
        Err(error) => {
            let _ = fs::remove_file(&archive);
            let _ = fs::remove_dir_all(&unpack);
            if state.is_cancelled() {
                return Err("已取消".to_string());
            }
            return Err(format!("解压 uv 失败：{error}"));
        }
    };
    let _ = fs::remove_file(&archive);
    if unpacked.exit_code != 0 {
        let _ = fs::remove_dir_all(&unpack);
        return Err(format!("解压 uv 失败：{}", detail_of(&unpacked)));
    }
    let binary = fs::read_dir(&unpack)
        .ok()
        .and_then(|entries| {
            entries
                .filter_map(Result::ok)
                .map(|entry| entry.path().join("uv"))
                .find(|candidate| candidate.is_file())
        })
        .or_else(|| {
            fs::read_dir(&unpack)
                .ok()
                .and_then(|entries| {
                    entries
                        .filter_map(Result::ok)
                        .map(|entry| entry.path())
                        .find(|candidate| candidate.is_file())
                })
        });
    let Some(binary) = binary else {
        let _ = fs::remove_dir_all(&unpack);
        return Err("uv 压缩包里没有找到 uv 可执行文件。".to_string());
    };
    let target = uv_exe();
    let _ = fs::remove_file(&target);
    let copied = fs::copy(&binary, &target)
        .map_err(|e| format!("无法写入 {}：{e}", target.display()));
    let _ = fs::remove_dir_all(&unpack);
    copied?;
    fs::set_permissions(&target, fs::Permissions::from_mode(0o755))
        .map_err(|e| format!("无法设置 uv 可执行权限：{e}"))?;
    Ok(())
}

fn ensure_uv(app: &AppHandle, state: &AppState, action: &str) -> Result<PathBuf, String> {
    if uv_works() {
        return Ok(uv_exe());
    }
    download_uv(app, state, action)?;
    if !uv_works() {
        return Err(format!("uv 已下载，但无法运行 {} --version。", uv_exe().display()));
    }
    emit_log(
        app,
        action,
        format!("[完成] uv 已就绪：{}", uv_exe().display()),
        Some("success"),
    );
    Ok(uv_exe())
}

/// First-run install: download uv and let it install ww-manager (uv also
/// fetches its own managed Python 3.13) into the launcher's backend folder.
pub fn install(app: &AppHandle, state: &AppState) -> Result<BackendInfo, String> {
    let _guard = state.try_acquire_kind(ACTION_INSTALL)?;
    state.clear_cancel();
    let result = install_inner(app, state);
    let cancelled = state.is_cancelled();
    state.clear_cancel();
    match result {
        Err(message) if cancelled && message == "已取消" => {
            emit_log(
                app,
                ACTION_INSTALL,
                "[提示] 已取消安装 ww-manager。",
                Some("warn"),
            );
            Err("已取消安装 ww-manager".to_string())
        }
        other => other,
    }
}

fn install_inner(app: &AppHandle, state: &AppState) -> Result<BackendInfo, String> {
    emit_log(app, ACTION_INSTALL, "[开始] 准备安装 ww-manager 后端…", None);
    let uv = ensure_uv(app, state, ACTION_INSTALL)?;
    emit_log(
        app,
        ACTION_INSTALL,
        "[提示] 正在安装 ww-manager（uv 会自动下载 Python 3.13）…",
        None,
    );
    let mut cmd = process::hidden_command(&uv);
    apply_managed_env(&mut cmd);
    cmd.args(["tool", "install", "ww-manager", "--python", "3.13"]);
    let captured = match process::capture_cancellable(cmd, INSTALL_TIMEOUT, state) {
        Ok(captured) => captured,
        Err(error) => {
            if state.is_cancelled() {
                return Err("已取消".to_string());
            }
            return Err(format!("运行 uv tool install 失败：{error}"));
        }
    };
    if captured.exit_code != 0 {
        let detail = detail_of(&captured);
        emit_log(
            app,
            ACTION_INSTALL,
            format!("[错误] 安装 ww-manager 失败：{detail}"),
            Some("error"),
        );
        return Err(format!("安装 ww-manager 失败：{detail}"));
    }
    let ww = managed_ww_exe();
    if !ww.is_file() {
        return Err(format!(
            "uv 已完成安装，但没有找到启动器目录下的 {}。",
            ww_exe_name()
        ));
    }
    let ww_text = ww.to_string_lossy().into_owned();
    config::save_launcher_values(&[("WwExe", ww_text.as_str())])?;
    match ww_version(&ww) {
        Some(version) => emit_log(
            app,
            ACTION_INSTALL,
            format!("[完成] ww-manager {version} 已安装。"),
            Some("success"),
        ),
        None => emit_log(
            app,
            ACTION_INSTALL,
            "[提示] ww-manager 已安装，但读取版本失败，请查看下方日志。",
            Some("warn"),
        ),
    }
    Ok(info())
}

/// Upgrade an existing uv-installed ww-manager. The launcher-managed copy
/// (or a missing one) uses the managed uv and directories; a user's own uv
/// tool install is upgraded with their uv and default directories.
pub fn update(app: &AppHandle, state: &AppState) -> Result<BackendInfo, String> {
    let _guard = state.try_acquire_kind(ACTION_UPDATE)?;
    state.clear_cancel();
    let result = update_inner(app, state);
    let cancelled = state.is_cancelled();
    state.clear_cancel();
    match result {
        Err(message) if cancelled && message == "已取消" => {
            emit_log(
                app,
                ACTION_UPDATE,
                "[提示] 已取消更新 ww-manager。",
                Some("warn"),
            );
            Err("已取消更新 ww-manager".to_string())
        }
        other => other,
    }
}

fn update_inner(app: &AppHandle, state: &AppState) -> Result<BackendInfo, String> {
    let cfg = config::load();
    let found = cfg.ww_exe.clone().filter(|path| path.is_file());
    let managed_target = found.as_deref().map(is_managed_path).unwrap_or(true);
    emit_log(app, ACTION_UPDATE, "[开始] 正在更新 ww-manager…", None);

    let mut cmd = if managed_target {
        let uv = ensure_uv(app, state, ACTION_UPDATE)?;
        let mut cmd = process::hidden_command(&uv);
        apply_managed_env(&mut cmd);
        cmd
    } else {
        let uv = find_external_uv().ok_or_else(|| {
            "找不到可用的 uv（ww-manager 不是由启动器安装的），请手动运行 ww update 更新。".to_string()
        })?;
        process::hidden_command(&uv)
    };
    cmd.args(["tool", "upgrade", "ww-manager"]);
    let captured = match process::capture_cancellable(cmd, INSTALL_TIMEOUT, state) {
        Ok(captured) => captured,
        Err(error) => {
            if state.is_cancelled() {
                return Err("已取消".to_string());
            }
            return Err(format!("运行 uv tool upgrade 失败：{error}"));
        }
    };
    if captured.exit_code != 0 {
        let detail = detail_of(&captured);
        emit_log(
            app,
            ACTION_UPDATE,
            format!("[错误] 更新 ww-manager 失败：{detail}"),
            Some("error"),
        );
        return Err(format!("更新 ww-manager 失败：{detail}"));
    }
    if managed_target && managed_ww_exe().is_file() {
        let ww_text = managed_ww_exe().to_string_lossy().into_owned();
        config::save_launcher_values(&[("WwExe", ww_text.as_str())])?;
    }
    let refresh = config::load();
    match refresh.ww_exe.as_deref().and_then(ww_version) {
        Some(version) => emit_log(
            app,
            ACTION_UPDATE,
            format!("[完成] ww-manager 已更新到 {version}。"),
            Some("success"),
        ),
        None => emit_log(
            app,
            ACTION_UPDATE,
            "[提示] 更新命令已执行，但无法读取更新后的版本。",
            Some("warn"),
        ),
    }
    Ok(info())
}

/// Only used for a user's own uv-tool installation (not ours).
fn find_external_uv() -> Option<PathBuf> {
    if let Some(path) = nonempty_env("WW_LAUNCHER_UV").map(PathBuf::from) {
        if path.is_file() {
            return Some(path);
        }
    }
    let mut candidates = Vec::new();
    let uv_name = if cfg!(windows) { "uv.exe" } else { "uv" };
    if let Some(home) = home_dir() {
        candidates.push(home.join(".local").join("bin").join(uv_name));
        candidates.push(home.join(".cargo").join("bin").join(uv_name));
    }
    if cfg!(windows) {
        if let Some(local) = env::var_os("LOCALAPPDATA").filter(|v| !v.is_empty()) {
            candidates.push(PathBuf::from(&local).join("Programs").join("uv").join("uv.exe"));
            candidates.push(PathBuf::from(local).join("uv").join("uv.exe"));
        }
    }
    if let Some(found) = candidates.into_iter().find(|path| path.is_file()) {
        return Some(found);
    }
    // PATH lookup through a bare command name.
    let mut probe = process::hidden_command("uv");
    probe.arg("--version");
    process::capture(probe, UV_COMMAND_TIMEOUT)
        .ok()
        .filter(|captured| captured.exit_code == 0)
        .map(|_| PathBuf::from("uv"))
}

fn resolve_game_dir(path: &Path) -> Result<(PathBuf, PathBuf), String> {
    let direct = path.join("Wuthering Waves.exe");
    if direct.is_file() {
        return Ok((path.to_path_buf(), direct));
    }
    let nested = path.join("Wuthering Waves Game");
    let nested_exe = nested.join("Wuthering Waves.exe");
    if nested_exe.is_file() {
        return Ok((nested, nested_exe));
    }
    let client_relative = Path::new("Client")
        .join("Binaries")
        .join("Win64")
        .join("Client-Win64-Shipping.exe");
    let direct_client = path.join(&client_relative);
    if direct_client.is_file() {
        return Ok((path.to_path_buf(), direct_client));
    }
    let nested_client = nested.join(&client_relative);
    if nested_client.is_file() {
        return Ok((nested, nested_client));
    }
    Err(format!(
        "没有在「{}」里找到 Wuthering Waves.exe 或 Client-Win64-Shipping.exe，请选择包含游戏本体的目录。",
        path.display()
    ))
}

/// Open the native Windows folder picker and report what was found there.
/// Returns `Ok(None)` when the user cancelled the dialog.
#[cfg(windows)]
pub fn pick_game_dir() -> Result<Option<GameDirPick>, String> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::UI::Shell::{
        ILFree, SHBrowseForFolderW, SHGetPathFromIDListW, BIF_NEWDIALOGSTYLE, BIF_RETURNONLYFSDIRS,
        BROWSEINFOW,
    };

    let title: Vec<u16> = std::ffi::OsStr::new(
        "选择《鸣潮》游戏目录（包含 Wuthering Waves.exe 的文件夹）",
    )
    .encode_wide()
    .chain(std::iter::once(0))
    .collect();
    let mut display = [0u16; 260];
    let browse = BROWSEINFOW {
        hwndOwner: std::ptr::null_mut(),
        pidlRoot: std::ptr::null_mut(),
        pszDisplayName: display.as_mut_ptr(),
        lpszTitle: title.as_ptr(),
        ulFlags: BIF_RETURNONLYFSDIRS | BIF_NEWDIALOGSTYLE,
        lpfn: None,
        lParam: 0,
        iImage: 0,
    };
    let pidl = unsafe { SHBrowseForFolderW(&browse) };
    if pidl.is_null() {
        return Ok(None);
    }
    let mut buffer = [0u16; 260];
    let ok = unsafe { SHGetPathFromIDListW(pidl, buffer.as_mut_ptr()) } != 0;
    unsafe { ILFree(pidl) };
    if !ok {
        return Err("无法读取所选目录的路径。".to_string());
    }
    let length = buffer
        .iter()
        .position(|&value| value == 0)
        .unwrap_or(buffer.len());
    let picked = PathBuf::from(String::from_utf16_lossy(&buffer[..length]));
    match resolve_game_dir(&picked) {
        Ok((dir, exe)) => Ok(Some(GameDirPick {
            path: dir.to_string_lossy().into_owned(),
            game_exe: exe.to_string_lossy().into_owned(),
            detected: true,
        })),
        Err(_) => Ok(Some(GameDirPick {
            path: picked.to_string_lossy().into_owned(),
            game_exe: String::new(),
            detected: false,
        })),
    }
}

#[cfg(not(windows))]
pub fn pick_game_dir() -> Result<Option<GameDirPick>, String> {
    let Some(picked) = crate::dialog::pick_folder(
        "选择《鸣潮》游戏目录（包含 Client-Win64-Shipping.exe 或 Wuthering Waves.exe 的文件夹）",
    )?
    else {
        return Ok(None);
    };
    match resolve_game_dir(&picked) {
        Ok((dir, exe)) => Ok(Some(GameDirPick {
            path: dir.to_string_lossy().into_owned(),
            game_exe: exe.to_string_lossy().into_owned(),
            detected: true,
        })),
        Err(_) => Ok(Some(GameDirPick {
            path: picked.to_string_lossy().into_owned(),
            game_exe: String::new(),
            detected: false,
        })),
    }
}

/// Validate the chosen directory and persist GameDir/GameExe into config.ini.
/// An existing directory without the exe is accepted as a download target.
pub fn set_game_dir(path: &str) -> Result<BackendInfo, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("游戏目录不能为空。".to_string());
    }
    let picked = PathBuf::from(trimmed);
    let (dir_text, exe_text) = match resolve_game_dir(&picked) {
        Ok((dir, exe)) => (
            dir.to_string_lossy().into_owned(),
            exe.to_string_lossy().into_owned(),
        ),
        Err(_) if picked.is_dir() => (picked.to_string_lossy().into_owned(), String::new()),
        Err(message) => return Err(message),
    };
    config::save_launcher_values(&[("GameDir", dir_text.as_str()), ("GameExe", exe_text.as_str())])?;
    Ok(info())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ww_version_output() {
        assert_eq!(
            parse_ww_version("ww-manager version: 2.5.6\n"),
            Some("2.5.6".to_string())
        );
        assert_eq!(parse_ww_version("\x1b[32m2.5.4\x1b[0m"), Some("2.5.4".to_string()));
        assert_eq!(parse_ww_version(""), None);
    }

    #[test]
    fn compares_dotted_versions_numerically() {
        assert!(is_newer("2.5.6", "2.5.4"));
        assert!(is_newer("2.6.0", "2.5.9"));
        assert!(is_newer("2.5.10", "2.5.9"));
        assert!(!is_newer("2.5.6", "2.5.6"));
        assert!(!is_newer("2.5.4", "2.5.6"));
        assert!(!is_newer("", "2.5.6"));
    }

    #[test]
    fn resolves_direct_and_nested_game_dirs() {
        let root = std::env::temp_dir().join(format!("ww-backend-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("Wuthering Waves Game")).unwrap();
        fs::write(root.join("Wuthering Waves.exe"), b"").unwrap();
        let (dir, exe) = resolve_game_dir(&root).unwrap();
        assert_eq!(dir, root);
        assert_eq!(exe, root.join("Wuthering Waves.exe"));

        let nested = root.join("Wuthering Waves Game");
        fs::remove_file(root.join("Wuthering Waves.exe")).unwrap();
        fs::write(nested.join("Wuthering Waves.exe"), b"").unwrap();
        let (dir, exe) = resolve_game_dir(&root).unwrap();
        assert_eq!(dir, nested);
        assert_eq!(exe, nested.join("Wuthering Waves.exe"));
        assert!(resolve_game_dir(&root.join("missing")).is_err());
        let _ = fs::remove_dir_all(&root);
    }

    fn write_test_file(root: &Path, relative: &str, content: &str) {
        let path = root.join(relative);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(path, content).unwrap();
    }

    #[test]
    fn detects_official_sd_bilibili_state() {
        let root = std::env::temp_dir().join(format!("ww-backend-detect-sd-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        write_test_file(
            &root,
            "Client/Binaries/Win64/ThirdParty/KrPcSdk_Mainland/KRSDKRes/KRSDKConfig.json",
            r#"{"KR_GameVersion":"4.0.0","KR_ChannelName":"bilibili_PC","KR_PackageName":"com.kurogame.mingchao.bilibili"}"#,
        );
        write_test_file(
            &root,
            "launcherDownloadConfig.json",
            r#"{"version":"4.0.0","appId":"10004","bundles":{"SD":{"version":"4.0.0","resourcePacks":["common","sd"]}}}"#,
        );
        write_test_file(&root, "launcherDownloadConfig/sd.json", r#"{"packName":"sd","version":"4.0.0"}"#);
        write_test_file(&root, "Client/Content/SD/pakchunk1-SD-WindowsNoEditor.pak", "x");

        let state = detect_game_state(&root);

        assert_eq!(state.version.as_deref(), Some("4.0.0"));
        assert_eq!(state.server.as_deref(), Some("bilibili"));
        assert_eq!(state.active_tier.as_deref(), Some("sd"));
        assert_eq!(state.installed_tiers, vec!["sd".to_string()]);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn detects_hd_default_and_empty_directory() {
        let root = std::env::temp_dir().join(format!("ww-backend-detect-hd-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        write_test_file(
            &root,
            "Client/Binaries/Win64/ThirdParty/KrPcSdk_Mainland/KRSDKRes/KRSDKConfig.json",
            r#"{"KR_GameVersion":"3.9.0","KR_ChannelName":"official_PC"}"#,
        );
        write_test_file(&root, "Client/Content/HD/pakchunk1-HD-WindowsNoEditor.pak", "x");
        let state = detect_game_state(&root);
        assert_eq!(state.version.as_deref(), Some("3.9.0"));
        assert_eq!(state.server.as_deref(), Some("cn"));
        assert_eq!(state.active_tier.as_deref(), Some("hd"));
        assert_eq!(state.installed_tiers, vec!["hd".to_string()]);

        let empty = std::env::temp_dir().join(format!("ww-backend-detect-empty-{}", std::process::id()));
        let _ = fs::remove_dir_all(&empty);
        fs::create_dir_all(&empty).unwrap();
        let state = detect_game_state(&empty);
        assert!(state.version.is_none());
        assert!(state.server.is_none());
        assert_eq!(state.active_tier.as_deref(), Some("hd"));
        assert!(state.installed_tiers.is_empty());
        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&empty);
    }

    #[test]
    fn detects_version_from_resource_directories() {
        let root = std::env::temp_dir().join(format!("ww-backend-detect-res-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        write_test_file(&root, "Client/Saved/Resources/Video/sd/4.0.0/VideoManifest.json", "{}");
        write_test_file(&root, "Client/Content/SD/pakchunk1-SD-WindowsNoEditor.pak", "x");
        let state = detect_game_state(&root);
        assert_eq!(state.version.as_deref(), Some("4.0.0"));
        assert_eq!(state.active_tier.as_deref(), Some("sd"));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn detects_valid_game_state_only() {
        let root = std::env::temp_dir().join(format!("ww-backend-state-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join(".ww_manager")).unwrap();
        assert!(!game_state_initialized(&root));
        let state = root.join(".ww_manager/state.json");
        fs::write(&state, r#"{"active_tier":"hd","versions":{"hd":"4.0.0"}}"#).unwrap();
        assert!(game_state_initialized(&root));
        fs::write(&state, r#"{"active_tier":"hd","versions":{}}"#).unwrap();
        assert!(!game_state_initialized(&root));
        fs::write(&state, "not json").unwrap();
        assert!(!game_state_initialized(&root));
        let _ = fs::remove_dir_all(&root);
    }
}

use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
#[cfg(windows)]
use std::process::Stdio;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::AppHandle;

#[cfg(windows)]
use std::os::windows::process::CommandExt;
#[cfg(windows)]
use std::os::windows::ffi::OsStrExt;
#[cfg(windows)]
use windows_sys::Win32::Foundation::{CloseHandle, GetLastError};
#[cfg(windows)]
use windows_sys::Win32::UI::Shell::{ShellExecuteExW, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW};
#[cfg(windows)]
use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

use crate::config::{self, LauncherConfig, CACHE_MODES, SERVER_IDS};
use crate::download::ResumeSpec;
use crate::process::{self, emit_log, emit_stage};
use crate::state::AppState;
use crate::transfer::{self, RunOutcome};

const STATUS_TIMEOUT: Duration = Duration::from_secs(20);
const CONFIG_TIMEOUT: Duration = Duration::from_secs(30);
const CACHE_INFO_TIMEOUT: Duration = Duration::from_secs(12);

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct StatusInfo {
    pub ok: bool,
    pub server: String,
    pub version: String,
    pub tier: String,
    pub tier_label: String,
    pub tier_unfinished: bool,
    pub tool_version: String,
    pub latest_version: Option<String>,
    pub game_dir: String,
    pub error: Option<String>,
}

impl StatusInfo {
    fn error(message: impl Into<String>) -> Self {
        Self {
            ok: false,
            error: Some(message.into()),
            ..Self::default()
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OperationResult {
    pub ok: bool,
    pub action: String,
    pub message: String,
    pub exit_code: Option<i32>,
    pub status: Option<StatusInfo>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alert: Option<LaunchAlert>,
    /// Set when the user entered the game and a resumable update download was
    /// frozen with its progress kept, or when the person cancelled a resumable
    /// transfer (progress kept). This is a normal outcome, not an error.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub paused: Option<bool>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchAlert {
    pub title: String,
    pub message: String,
    pub tool: Option<String>,
    pub can_direct_launch: bool,
}

impl OperationResult {
    fn success(action: &str, message: impl Into<String>, status: Option<StatusInfo>) -> Self {
        Self {
            ok: true,
            action: action.to_string(),
            message: message.into(),
            exit_code: Some(0),
            status,
            alert: None,
            paused: None,
        }
    }

    fn failure(
        action: &str,
        message: impl Into<String>,
        exit_code: Option<i32>,
        status: Option<StatusInfo>,
    ) -> Self {
        Self {
            ok: false,
            action: action.to_string(),
            message: message.into(),
            exit_code,
            status,
            alert: None,
            paused: None,
        }
    }

    fn failure_with_alert(
        action: &str,
        message: impl Into<String>,
        exit_code: Option<i32>,
        status: Option<StatusInfo>,
        alert: LaunchAlert,
    ) -> Self {
        let mut result = Self::failure(action, message, exit_code, status);
        result.alert = Some(alert);
        result
    }

    fn paused(action: &str, message: impl Into<String>, status: Option<StatusInfo>) -> Self {
        Self {
            ok: true,
            action: action.to_string(),
            message: message.into(),
            exit_code: None,
            status,
            alert: None,
            paused: Some(true),
        }
    }
}

fn compact_detail(text: &str) -> String {
    let joined = text
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    let joined = process::strip_ansi(&joined);
    if joined.chars().count() > 420 {
        let mut cut: String = joined.chars().take(420).collect();
        cut.push('…');
        cut
    } else {
        joined
    }
}

fn combined_error(captured: &process::Captured) -> String {
    let err = captured.stderr.trim();
    let out = captured.stdout.trim();
    let text = match (err.is_empty(), out.is_empty()) {
        (false, false) => format!("{err}\n{out}"),
        (false, true) => err.to_string(),
        (true, false) => out.to_string(),
        (true, true) => String::new(),
    };
    compact_detail(&text)
}

fn label_value(line: &str, labels: &[&str]) -> Option<String> {
    for label in labels {
        if let Some(rest) = line.strip_prefix(label) {
            if rest.chars().next().map(|c| c.is_whitespace()).unwrap_or(false) {
                let value = rest.trim();
                if !value.is_empty() {
                    return Some(value.to_string());
                }
            }
        }
    }
    None
}

fn is_version_token(token: &str) -> bool {
    !token.is_empty()
        && token.chars().all(|c| c.is_ascii_digit() || c == '.')
        && token.chars().any(|c| c.is_ascii_digit())
}

/// Parse the human-readable `ww status` table in either Chinese or English.
/// The labels are the same ones the legacy launcher recognized.
pub fn parse_status_output(raw: &str) -> Result<StatusInfo, String> {
    let clean = process::strip_ansi(raw);
    let mut directory = String::new();
    let mut server = String::new();
    let mut version = String::new();
    let mut tier_raw = String::new();
    let mut tool_raw = String::new();

    for raw_line in clean.lines() {
        let line = raw_line.trim_start();
        if let Some(v) = label_value(line, &["目录", "Directory"]) {
            directory = v;
        } else if let Some(v) = label_value(line, &["服务器", "Server"]) {
            server = v.split_whitespace().next().unwrap_or("").to_ascii_lowercase();
        } else if let Some(v) = label_value(line, &["游戏版本", "Game version"]) {
            version = v;
        } else if let Some(v) = label_value(line, &["当前默认档位", "Default tier"]) {
            tier_raw = v;
        } else if let Some(v) = label_value(line, &["工具版本", "Tool version"]) {
            tool_raw = v;
        }
    }

    if server.is_empty() {
        return Err("ww status 输出中没有可识别的服务器信息。".to_string());
    }
    if !SERVER_IDS.contains(&server.as_str()) {
        return Err(format!("ww status 返回了未知服务器：{server}"));
    }

    let tool_version = tool_raw
        .split_whitespace()
        .next()
        .unwrap_or("")
        .trim()
        .to_string();
    let mut latest_version = None;
    if let Some(index) = tool_raw
        .find('→')
        .or_else(|| tool_raw.find("->"))
    {
        let tail = &tool_raw[index..];
        let mut pieces = tail.split_whitespace();
        let _arrow = pieces.next();
        if let Some(candidate) = pieces.next() {
            let cleaned = candidate
                .trim_matches(|c: char| !c.is_ascii_digit() && c != '.');
            if is_version_token(cleaned) && cleaned != tool_version {
                latest_version = Some(cleaned.to_string());
            }
        }
    }

    let unfinished = tier_raw.contains("更新未完成") || tier_raw.contains("update unfinished");
    let display_tier = tier_raw
        .split('（')
        .next()
        .unwrap_or(&tier_raw)
        .split(" (update unfinished")
        .next()
        .unwrap_or(&tier_raw)
        .trim()
        .to_string();
    let tier_token = display_tier
        .split_whitespace()
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    let tier = if !tier_token.is_empty()
        && tier_token
            .chars()
            .all(|c| c.is_ascii_alphanumeric())
        && tier_token.chars().any(|c| c.is_ascii_alphabetic())
    {
        tier_token
    } else {
        String::new()
    };
    let tier_label = if display_tier.is_empty() || display_tier == "未选择" || display_tier == "not selected" {
        "—".to_string()
    } else {
        display_tier
    };

    Ok(StatusInfo {
        ok: true,
        server,
        version: if version.is_empty() { "—".to_string() } else { version },
        tier,
        tier_label,
        tier_unfinished: unfinished,
        tool_version: if tool_version.is_empty() { "—".to_string() } else { tool_version },
        latest_version,
        game_dir: directory,
        error: None,
    })
}

fn ww_status_command(ww: &Path, game_dir: &Path) -> Command {
    let mut cmd = process::hidden_command(ww);
    cmd.arg("--path").arg(game_dir).arg("status");
    if game_dir.is_dir() {
        cmd.current_dir(game_dir);
    }
    cmd
}

fn status_from_detected(game_dir: &Path) -> Option<StatusInfo> {
    let detected = crate::backend::detect_game_state(game_dir);
    let version = detected.version?;
    let server = detected.server?;
    let tier = detected.active_tier.unwrap_or_else(|| "hd".to_string());
    Some(StatusInfo {
        ok: true,
        server,
        version,
        tier_label: tier_display(&tier),
        tier,
        tier_unfinished: false,
        tool_version: "—".to_string(),
        latest_version: None,
        game_dir: game_dir.to_string_lossy().into_owned(),
        error: None,
    })
}

pub fn get_status() -> StatusInfo {
    let cfg = config::load();
    let Some(game_dir) = cfg.game_dir.as_ref().filter(|p| p.is_dir()) else {
        return StatusInfo::error(match cfg.game_dir.as_ref() {
            Some(path) => format!("找不到游戏目录：{}", path.display()),
            None => "找不到游戏目录，请检查 config.ini 的 GameDir。".to_string(),
        });
    };
    let Some(ww) = cfg.ww_exe.as_ref().filter(|p| p.is_file()) else {
        return status_from_detected(game_dir).unwrap_or_else(|| {
            StatusInfo::error("找不到 ww.exe，请检查 config.ini 的 WwExe 或安装 ww-manager。")
        });
    };
    let captured = match process::capture(ww_status_command(ww, game_dir), STATUS_TIMEOUT) {
        Ok(value) => value,
        Err(error) => {
            return status_from_detected(game_dir)
                .unwrap_or_else(|| StatusInfo::error(format!("读取 ww status 失败：{error}")));
        }
    };
    if captured.exit_code != 0 {
        let detail = combined_error(&captured);
        return status_from_detected(game_dir).unwrap_or_else(|| {
            StatusInfo::error(if detail.is_empty() {
                format!("读取 ww status 失败（退出码 {}）。", captured.exit_code)
            } else {
                format!("读取 ww status 失败：{detail}")
            })
        });
    }
    match parse_status_output(&captured.stdout) {
        Ok(mut status) => {
            let detected = crate::backend::detect_game_state(game_dir);
            if !detected.installed_tiers.is_empty() {
                if let Some(tier) = detected.active_tier {
                    if status.tier != tier {
                        status.tier_unfinished = false;
                    }
                    status.tier_label = tier_display(&tier);
                    status.tier = tier;
                }
            }
            if let Some(version) = detected.version {
                status.version = version;
            }
            if let Some(server) = detected.server {
                status.server = server;
            }
            if status.game_dir.is_empty() {
                status.game_dir = game_dir.to_string_lossy().into_owned();
            }
            status
        }
        Err(error) => status_from_detected(game_dir)
            .unwrap_or_else(|| StatusInfo::error(format!("无法解析 ww status 输出：{error}"))),
    }
}

#[derive(Default, Debug)]
struct UpstreamCacheInfo {
    supported: bool,
    value: Option<String>,
    source: Option<String>,
}

fn upstream_cache_info(ww: &Path) -> UpstreamCacheInfo {
    let mut cmd = process::hidden_command(ww);
    cmd.args(["config", "checkout.cache_mode", "--json"]);
    let Ok(captured) = process::capture(cmd, CACHE_INFO_TIMEOUT) else {
        return UpstreamCacheInfo::default();
    };
    if captured.exit_code != 0 {
        return UpstreamCacheInfo::default();
    }
    let Ok(data) = serde_json::from_str::<Value>(&captured.stdout) else {
        return UpstreamCacheInfo::default();
    };
    let Some(items) = data.get("items").and_then(Value::as_array) else {
        return UpstreamCacheInfo::default();
    };
    for item in items {
        if item.get("key").and_then(Value::as_str) == Some("checkout.cache_mode") {
            let value = item.get("value").and_then(Value::as_str).unwrap_or("").to_ascii_lowercase();
            if CACHE_MODES.contains(&value.as_str()) {
                return UpstreamCacheInfo {
                    supported: true,
                    value: Some(value),
                    source: item
                        .get("source")
                        .and_then(Value::as_str)
                        .map(ToString::to_string),
                };
            }
        }
    }
    UpstreamCacheInfo::default()
}

fn legacy_cache_mode(game_dir: Option<&PathBuf>) -> Option<String> {
    let dir = game_dir?;
    let bytes = fs::read(dir.join(".ww_manager").join("checkout_cache_mode.json")).ok()?;
    let data: Value = serde_json::from_slice(&bytes).ok()?;
    let mode = data.get("mode")?.as_str()?.to_ascii_lowercase();
    CACHE_MODES.contains(&mode.as_str()).then_some(mode)
}

pub fn get_cache_mode() -> String {
    let cfg = config::load();
    if let Some(ww) = cfg.ww_exe.as_ref().filter(|p| p.is_file()) {
        let up = upstream_cache_info(ww);
        if up.supported && up.source.as_deref() != Some("default") {
            if let Some(value) = up.value {
                if CACHE_MODES.contains(&value.as_str()) {
                    return value;
                }
            }
        }
    }
    if let Some(value) = cfg.cache_mode.clone() {
        return value;
    }
    if let Some(value) = legacy_cache_mode(cfg.game_dir.as_ref()) {
        return value;
    }
    "auto".to_string()
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheModeResult {
    pub mode: String,
    pub upstream_synced: bool,
    pub warning: Option<String>,
}

pub fn set_cache_mode(state: &AppState, mode: &str) -> Result<CacheModeResult, String> {
    let mode = mode.trim().to_ascii_lowercase();
    if !CACHE_MODES.contains(&mode.as_str()) {
        return Err("缓存策略只能是自动、完整或补丁。".to_string());
    }
    let _guard = state.try_acquire()?;
    let cfg = config::load();
    let mut upstream_synced = false;
    let mut warning = None;
    if let Some(ww) = cfg.ww_exe.as_ref().filter(|p| p.is_file()) {
        let up = upstream_cache_info(ww);
        if up.supported {
            let mut cmd = process::hidden_command(ww);
            cmd.args(["config", "checkout.cache_mode", &mode]);
            let captured = process::capture(cmd, CONFIG_TIMEOUT)
                .map_err(|e| format!("同步 ww 缓存策略失败：{e}"))?;
            if captured.exit_code != 0 {
                let detail = combined_error(&captured);
                return Err(if detail.is_empty() {
                    "同步 ww 缓存策略失败。".to_string()
                } else {
                    format!("同步 ww 缓存策略失败：{detail}")
                });
            }
            upstream_synced = true;
        }
    } else {
        warning = Some("未找到 ww.exe，策略只保存到了启动器配置。".to_string());
    }
    if let Err(save_error) = config::save_cache_preference(&mode) {
        if upstream_synced {
            return Err(format!(
                "已同步到 ww 配置，但写入启动器配置失败：{save_error}"
            ));
        }
        return Err(save_error);
    }
    Ok(CacheModeResult {
        mode,
        upstream_synced,
        warning,
    })
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingItem {
    pub key: String,
    pub value: Value,
    pub source: String,
    #[serde(default)]
    pub description: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SettingsPayload {
    #[serde(default, alias = "config_file")]
    pub config_file: String,
    #[serde(default)]
    pub items: Vec<SettingItem>,
}

fn config_command(cfg: &LauncherConfig, ww: &Path, args: &[&str]) -> Command {
    let mut cmd = process::hidden_command(ww);
    cmd.args(args);
    if cfg.config_dir.is_dir() {
        cmd.current_dir(&cfg.config_dir);
    }
    cmd
}

fn require_ww<'a>(cfg: &'a LauncherConfig) -> Result<&'a Path, String> {
    cfg.ww_exe
        .as_deref()
        .filter(|p| p.is_file())
        .ok_or_else(|| "找不到 ww.exe，请检查 config.ini 的 WwExe 或安装 ww-manager。".to_string())
}

pub fn get_settings() -> Result<SettingsPayload, String> {
    let cfg = config::load();
    let ww = require_ww(&cfg)?;
    let captured = process::capture(config_command(&cfg, ww, &["config", "--json"]), CONFIG_TIMEOUT)?;
    if captured.exit_code != 0 {
        let detail = combined_error(&captured);
        return Err(if detail.is_empty() {
            format!("读取 ww config 失败（退出码 {}）。", captured.exit_code)
        } else {
            format!("读取 ww config 失败：{detail}")
        });
    }
    let text = captured.stdout.trim_start_matches('\u{feff}').trim();
    serde_json::from_str::<SettingsPayload>(text)
        .map_err(|e| format!("ww config --json 的输出无法解析：{e}"))
}

fn valid_key(key: &str) -> bool {
    !key.is_empty()
        && !key.starts_with('-')
        && key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'_' || b == b'-')
}

fn sync_cache_mode_from_settings(cfg: &LauncherConfig) -> String {
    let chosen = if let Some(ww) = cfg.ww_exe.as_ref().filter(|p| p.is_file()) {
        let up = upstream_cache_info(ww);
        if up.supported && up.source.as_deref() != Some("default") {
            up.value
                .filter(|v| CACHE_MODES.contains(&v.as_str()))
                .unwrap_or_else(|| "auto".to_string())
        } else {
            "auto".to_string()
        }
    } else {
        "auto".to_string()
    };
    let _ = config::save_cache_preference(&chosen);
    chosen
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingMutation {
    pub settings: SettingsPayload,
    pub notice: String,
    pub cache_mode: Option<String>,
}

fn mutation_notice(raw: &str, fallback: &str) -> String {
    let clean = compact_detail(raw);
    if clean.is_empty() {
        fallback.to_string()
    } else if clean.chars().count() > 140 {
        let mut cut: String = clean.chars().take(140).collect();
        cut.push('…');
        cut
    } else {
        clean
    }
}

pub fn set_setting(state: &AppState, key: &str, value: &str) -> Result<SettingMutation, String> {
    let key = key.trim();
    if !valid_key(key) {
        return Err("配置项名称不合法。".to_string());
    }
    let value = value.trim();
    if value.is_empty() {
        return Err("取值不能为空；要恢复默认值或环境变量，请使用「清除自定义值」。".to_string());
    }
    if value.starts_with('-') {
        return Err("取值不能以短横线开头。".to_string());
    }
    if key == "lang" && !matches!(value, "zh" | "en") {
        return Err("界面语言只能填 zh 或 en。".to_string());
    }
    if key == "checkout.cache_mode" && !CACHE_MODES.contains(&value) {
        return Err("国际服缓存策略只能填 full、patch 或 auto。".to_string());
    }
    let _guard = state.try_acquire()?;
    let cfg = config::load();
    let ww = require_ww(&cfg)?;
    let captured = process::capture(
        config_command(&cfg, ww, &["config", key, value]),
        CONFIG_TIMEOUT,
    )?;
    if captured.exit_code != 0 {
        let detail = combined_error(&captured);
        return Err(if detail.is_empty() {
            format!("修改「{key}」失败（退出码 {}）。", captured.exit_code)
        } else {
            format!("修改「{key}」失败：{detail}")
        });
    }
    let notice = mutation_notice(&captured.stdout, &format!("已保存 {key}"));
    let settings = get_settings()?;
    let cache_mode = if key == "checkout.cache_mode" {
        Some(sync_cache_mode_from_settings(&cfg))
    } else {
        None
    };
    Ok(SettingMutation {
        settings,
        notice,
        cache_mode,
    })
}

pub fn unset_setting(state: &AppState, key: &str) -> Result<SettingMutation, String> {
    let key = key.trim();
    if !valid_key(key) {
        return Err("配置项名称不合法。".to_string());
    }
    let _guard = state.try_acquire()?;
    let cfg = config::load();
    let ww = require_ww(&cfg)?;
    let captured = process::capture(
        config_command(&cfg, ww, &["config", "--unset", key]),
        CONFIG_TIMEOUT,
    )?;
    if captured.exit_code != 0 {
        let detail = combined_error(&captured);
        return Err(if detail.is_empty() {
            format!("清除「{key}」失败（退出码 {}）。", captured.exit_code)
        } else {
            format!("清除「{key}」失败：{detail}")
        });
    }
    let notice = mutation_notice(&captured.stdout, &format!("已清除 {key} 的自定义值"));
    let settings = get_settings()?;
    let cache_mode = if key == "checkout.cache_mode" {
        Some(sync_cache_mode_from_settings(&cfg))
    } else {
        None
    };
    Ok(SettingMutation {
        settings,
        notice,
        cache_mode,
    })
}

fn server_name(id: &str) -> &'static str {
    match id {
        "cn" => "官服",
        "bilibili" => "B 服",
        "global" => "国际服",
        _ => "未知服务器",
    }
}

fn fail_logged(
    app: &AppHandle,
    action: &str,
    message: impl Into<String>,
    exit_code: Option<i32>,
    status: Option<StatusInfo>,
) -> OperationResult {
    let message = message.into();
    emit_log(app, action, format!("[错误] {message}"), Some("error"));
    OperationResult::failure(action, message, exit_code, status)
}

fn finish_status() -> Option<StatusInfo> {
    let status = get_status();
    Some(status)
}

fn launcher_config_json(game_dir: &Path) -> Option<Value> {
    let bytes = fs::read(game_dir.join("launcherDownloadConfig.json")).ok()?;
    serde_json::from_slice(&bytes).ok()
}

fn server_from_app_id(app_id: &str) -> Option<&'static str> {
    match app_id {
        "10003" => Some("cn"),
        "10004" => Some("bilibili"),
        "50004" => Some("global"),
        _ => None,
    }
}

fn tier_display(tier: &str) -> String {
    match tier {
        "sd" => "SD · 流畅".to_string(),
        "hd" => "HD · 高清".to_string(),
        "uhd" => "UHD · 极致".to_string(),
        "" => "—".to_string(),
        other => other.to_ascii_uppercase(),
    }
}

/// Cheap, ww-free snapshot used on the launch path. This keeps spawning the
/// game independent of ww-manager, which may itself be blocked by another
/// program or network condition. The normal status command still performs the
/// full ww status read and tool-version check.
fn fast_status(state: &AppState, server_hint: Option<&str>) -> StatusInfo {
    let cfg = config::load();
    let Some(game_dir) = cfg.game_dir.as_ref().filter(|p| p.is_dir()) else {
        return StatusInfo::error("找不到游戏目录，请检查 config.ini 的 GameDir。");
    };
    let launcher = launcher_config_json(game_dir);
    let detected = crate::backend::detect_game_state(game_dir);
    let server = server_hint
        .filter(|value| SERVER_IDS.contains(value))
        .map(ToOwned::to_owned)
        .or_else(|| {
            launcher
                .as_ref()
                .and_then(|data| data.get("appId"))
                .map(|value| match value {
                    Value::String(text) => text.clone(),
                    other => other.to_string(),
                })
                .and_then(|app_id| server_from_app_id(app_id.trim()).map(ToOwned::to_owned))
        })
        .or_else(|| detected.server.clone())
        .unwrap_or_else(|| state.last_server());
    let version = launcher
        .as_ref()
        .and_then(|data| data.get("version"))
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .map(ToOwned::to_owned)
        .or_else(|| detected.version.clone())
        .unwrap_or_else(|| "—".to_string());
    let state_path = game_dir.join(".ww_manager").join("state.json");
    let resource_state: Option<Value> = fs::read(&state_path)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok());
    let configured_tier = cfg.game_tier.trim().to_ascii_lowercase();
    let tier = if configured_tier != "auto" && valid_tier(&configured_tier) {
        configured_tier
    } else {
        resource_state
            .as_ref()
            .and_then(|data| data.get("active_tier"))
            .and_then(Value::as_str)
            .map(str::to_ascii_lowercase)
            .filter(|value| valid_tier(value))
            .or_else(|| detected.active_tier.clone())
            .unwrap_or_else(|| "sd".to_string())
    };
    let tier_unfinished = resource_state
        .as_ref()
        .and_then(|data| data.get("incomplete"))
        .and_then(Value::as_array)
        .map(|items| !items.is_empty())
        .unwrap_or(false);
    let tool_version = {
        let cached = state.cached_tool_version();
        if cached.is_empty() {
            "—".to_string()
        } else {
            cached
        }
    };
    StatusInfo {
        ok: true,
        server,
        version,
        tier_label: tier_display(&tier),
        tier,
        tier_unfinished,
        tool_version,
        latest_version: None,
        game_dir: game_dir.to_string_lossy().into_owned(),
        error: None,
    }
}

fn current_server_fast(state: &AppState, game_dir: &Path) -> String {
    launcher_config_json(game_dir)
        .as_ref()
        .and_then(|data| data.get("appId"))
        .map(|value| match value {
            Value::String(text) => text.clone(),
            other => other.to_string(),
        })
        .and_then(|app_id| server_from_app_id(app_id.trim()).map(ToOwned::to_owned))
        .or_else(|| crate::backend::detect_game_state(game_dir).server)
        .unwrap_or_else(|| state.last_server())
}

fn ww_args(game_dir: &Path, tail: &[&str]) -> Vec<String> {
    let mut args = vec![
        "--path".to_string(),
        game_dir.to_string_lossy().into_owned(),
    ];
    args.extend(tail.iter().map(|value| value.to_string()));
    args
}

fn launch_alert(
    title: impl Into<String>,
    message: impl Into<String>,
    tool: Option<&str>,
    can_direct_launch: bool,
) -> LaunchAlert {
    LaunchAlert {
        title: title.into(),
        message: message.into(),
        tool: tool.map(ToString::to_string),
        can_direct_launch,
    }
}

fn outcome_cancel_message(outcome: &RunOutcome, stall_limit: Duration) -> Option<String> {
    if outcome.cancelled {
        Some("任务已取消。".to_string())
    } else if outcome.interrupted {
        Some("任务已随窗口关闭而停止。".to_string())
    } else if outcome.stalled {
        Some(format!(
            "ww-manager 在 {} 秒内没有任何进展，已停止等待；它可能被其他工具或网络卡住。",
            stall_limit.as_secs().max(1)
        ))
    } else {
        None
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchRequest {
    pub target: String,
    #[serde(default)]
    pub only_switch: bool,
    #[serde(default)]
    pub force_verify: bool,
    #[serde(default = "default_cache_mode")]
    pub cache_mode: String,
    #[serde(default)]
    pub force_direct: bool,
}

fn default_cache_mode() -> String {
    "auto".to_string()
}

fn valid_tier(value: &str) -> bool {
    let value = value.to_ascii_lowercase();
    !value.is_empty()
        && value.len() <= 16
        && value.chars().all(|c| c.is_ascii_alphanumeric())
}

fn resolve_launch_tier(cfg: &LauncherConfig, status: Option<&StatusInfo>) -> String {
    let configured = cfg.game_tier.trim().to_ascii_lowercase();
    if configured != "auto" && valid_tier(&configured) {
        return configured;
    }
    status
        .map(|s| s.tier.as_str())
        .filter(|t| valid_tier(t))
        .map(ToOwned::to_owned)
        .unwrap_or_else(|| "sd".to_string())
}

#[cfg(windows)]
fn wide_nul(value: &std::ffi::OsStr) -> Vec<u16> {
    value.encode_wide().chain(std::iter::once(0)).collect()
}

#[cfg(windows)]
fn elevation_error(code: u32) -> String {
    match code {
        1223 => "管理员权限请求已取消。游戏需要管理员权限，再次启动并在 Windows 提示中选择「是」即可。".to_string(),
        740 => "Windows 要求提升权限后才能启动游戏（请确认 UAC 提示）。".to_string(),
        5 => "Windows 拒绝了启动权限（错误 5）。请确认当前账户可以批准管理员权限提示。".to_string(),
        other => format!(
            "无法通过 Windows 提权启动游戏（错误 {other}）：{}",
            std::io::Error::from_raw_os_error(other as i32)
        ),
    }
}

/// Launch the game through ShellExecuteExW with the `runas` verb. This is the
/// fallback for games whose embedded manifest requires administrator rights:
/// std::process::Command cannot elevate and returns ERROR_ELEVATION_REQUIRED
/// (740) from a normal, non-admin Explorer launch. Windows shows its standard
/// UAC consent prompt; the game then receives the same working directory and
/// raw parameter string as the direct launch.
#[cfg(windows)]
fn spawn_game_elevated(exe: &Path, game_dir: &Path, parameters: &str) -> Result<(), String> {
    let verb = wide_nul(std::ffi::OsStr::new("runas"));
    let file = wide_nul(exe.as_os_str());
    let params = wide_nul(std::ffi::OsStr::new(parameters));
    let directory = wide_nul(game_dir.as_os_str());
    let mut info: SHELLEXECUTEINFOW = unsafe { std::mem::zeroed() };
    info.cbSize = std::mem::size_of::<SHELLEXECUTEINFOW>() as u32;
    info.fMask = SEE_MASK_NOCLOSEPROCESS;
    info.hwnd = std::ptr::null_mut();
    info.lpVerb = verb.as_ptr();
    info.lpFile = file.as_ptr();
    info.lpParameters = params.as_ptr();
    info.lpDirectory = directory.as_ptr();
    info.nShow = SW_SHOWNORMAL;
    let launched = unsafe { ShellExecuteExW(&mut info) };
    if launched == 0 {
        let code = unsafe { GetLastError() };
        return Err(elevation_error(code));
    }
    if !info.hProcess.is_null() {
        unsafe {
            CloseHandle(info.hProcess);
        }
    }
    Ok(())
}

struct SpawnedGame {
    _exe: PathBuf,
    elevated: bool,
    child: Option<std::process::Child>,
}

#[cfg(not(windows))]
fn spawn_game(cfg: &LauncherConfig, tier: &str) -> Result<SpawnedGame, String> {
    let game_dir = cfg
        .game_dir
        .as_ref()
        .filter(|p| p.is_dir())
        .ok_or_else(|| "找不到游戏目录。".to_string())?;
    let settings = config::LaunchSettings::from_config(cfg);
    let mut log = |_line: String| {};
    let spawned = crate::runtime::launch(&settings, game_dir, Some(tier), &mut log)?;
    Ok(SpawnedGame {
        _exe: crate::runtime::game_exe(&game_dir),
        elevated: false,
        child: Some(spawned.child),
    })
}

#[cfg(windows)]
fn spawn_game(cfg: &LauncherConfig, tier: &str) -> Result<SpawnedGame, String> {
    let exe = cfg
        .game_exe
        .clone()
        .ok_or_else(|| "没有配置游戏可执行文件。".to_string())?;
    if !exe.is_file() {
        return Err(format!("找不到游戏程序：{}", exe.display()));
    }
    let game_dir = cfg
        .game_dir
        .as_ref()
        .filter(|p| p.is_dir())
        .ok_or_else(|| "找不到游戏目录。".to_string())?;
    let mut cmd = Command::new(&exe);
    cmd.current_dir(game_dir)
        .arg(format!("-krqlv={tier}"))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    let extra = cfg.game_args.trim();
    if !extra.is_empty() {
        cmd.raw_arg(format!(" {extra}"));
    }
    match cmd.spawn() {
        Ok(child) => Ok(SpawnedGame {
            _exe: exe,
            elevated: false,
            child: Some(child),
        }),
        Err(error) if error.raw_os_error() == Some(740) => {
            let mut parameters = format!("-krqlv={tier}");
            if !extra.is_empty() {
                parameters.push(' ');
                parameters.push_str(extra);
            }
            spawn_game_elevated(&exe, game_dir, &parameters)?;
            Ok(SpawnedGame {
                _exe: exe,
                elevated: true,
                child: None,
            })
        }
        Err(error) => Err(format!("{error}")),
    }
}

/// A game process that exits within the grace window is almost always being
/// blocked or terminated by another tool. This check is skipped for elevated
/// launches (no child handle is retained after UAC handoff) and can be
/// disabled for test fixtures through `WW_LAUNCHER_EARLY_EXIT_GRACE_MS=0`.
fn verify_game_stayed_running(game: &mut SpawnedGame) -> Result<(), String> {
    let grace_ms = env::var("WW_LAUNCHER_EARLY_EXIT_GRACE_MS")
        .ok()
        .and_then(|value| value.trim().parse::<u64>().ok())
        .unwrap_or(900);
    if grace_ms == 0 {
        return Ok(());
    }
    let Some(child) = game.child.as_mut() else {
        return Ok(());
    };
    let deadline = std::time::Instant::now() + Duration::from_millis(grace_ms);
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                return Err(format!(
                    "游戏进程启动后立即退出（退出码 {}）。可能有其他工具拦截或结束了游戏，请检查后重试。",
                    status.code().unwrap_or(-1)
                ));
            }
            Ok(None) => {
                if std::time::Instant::now() >= deadline {
                    return Ok(());
                }
                std::thread::sleep(Duration::from_millis(40));
            }
            Err(error) => return Err(format!("检查游戏进程状态失败：{error}")),
        }
    }
}

fn launch_game_after_prepare(
    app: &AppHandle,
    state: &AppState,
    cfg: &LauncherConfig,
    target: &str,
    label: &str,
    action: &str,
) -> OperationResult {
    let before_spawn = fast_status(state, Some(target));
    let tier = resolve_launch_tier(cfg, Some(&before_spawn));
    emit_stage(app, action, "launching", 74);
    emit_log(
        app,
        action,
        format!("正在启动游戏（-krqlv={tier}）…"),
        None,
    );
    let mut game = match spawn_game(cfg, &tier) {
        Ok(game) => game,
        Err(error) => {
            let message = format!("游戏启动失败：{error}");
            emit_log(app, action, format!("[错误] {message}"), Some("error"));
            let alert = launch_alert(
                "游戏启动被拦截或失败",
                format!(
                    "{message}。如果有加速器、安全软件或其他工具正在拦截游戏进程，请检查后重试。"
                ),
                None,
                false,
            );
            return OperationResult::failure_with_alert(
                action,
                message,
                None,
                Some(fast_status(state, Some(target))),
                alert,
            );
        }
    };
    if let Err(reason) = verify_game_stayed_running(&mut game) {
        emit_log(app, action, format!("[错误] {reason}"), Some("error"));
        let alert = launch_alert(
            "游戏启动被其他工具打断",
            reason.clone(),
            None,
            false,
        );
        return OperationResult::failure_with_alert(
            action,
            reason,
            None,
            Some(fast_status(state, Some(target))),
            alert,
        );
    }
    if game.elevated {
        emit_log(
            app,
            action,
            "[提示] 游戏需要管理员权限，已通过 Windows 提权提示（UAC）启动。",
            Some("warn"),
        );
    }
    if let Some(mut child) = game.child.take() {
        let _ = std::thread::Builder::new()
            .name("ww-game-wait".into())
            .spawn(move || {
                let _ = child.wait();
            });
    }
    emit_stage(app, action, "done", 100);
    emit_log(
        app,
        action,
        format!("[完成] {label} · 游戏已启动，可以开始游玩了。"),
        Some("success"),
    );
    OperationResult::success(
        action,
        format!("{label} · 游戏已启动"),
        Some(fast_status(state, Some(target))),
    )
}

pub fn launch(app: &AppHandle, state: &AppState, request: LaunchRequest) -> OperationResult {
    const ACTION: &str = "launch";
    let target = request.target.trim().to_ascii_lowercase();
    if !SERVER_IDS.contains(&target.as_str()) {
        return fail_logged(app, ACTION, format!("未知的目标服务器：{target}"), None, None);
    }
    let label = server_name(&target);
    let cfg = config::load();
    let Some(game_dir) = cfg.game_dir.as_ref().filter(|p| p.is_dir()) else {
        let message = match cfg.game_dir.as_ref() {
            Some(path) => format!("找不到游戏目录：{}", path.display()),
            None => "找不到游戏目录，请检查 config.ini 的 GameDir。".to_string(),
        };
        return fail_logged(app, ACTION, message, None, None);
    };

    let current_fast = current_server_fast(state, game_dir);
    let active_kind = state.active_kind();
    let direct_during_download = active_kind == "incremental-download" && current_fast == target;
    if request.force_direct || direct_during_download {
        if current_fast != target {
            let message = "无法跳过工具直接启动：当前服务器与目标服务器不一致，需要先由 ww-manager 完成切换。".to_string();
            emit_log(app, ACTION, format!("[错误] {message}"), Some("error"));
            return OperationResult::failure_with_alert(
                ACTION,
                message,
                None,
                Some(fast_status(state, None)),
                launch_alert(
                    "无法跳过辅助工具",
                    "当前服务器与要启动的服务器不一致。请关闭占用 ww-manager 的其他程序后重试，或先完成切换。",
                    Some("ww-manager"),
                    false,
                ),
            );
        }
        if !active_kind.is_empty() && active_kind != "incremental-download" {
            return fail_logged(
                app,
                ACTION,
                "另一个任务正在进行，请等它结束后再启动游戏。",
                None,
                None,
            );
        }
        emit_stage(app, ACTION, "checking", 58);
        if !process::running_game_processes().is_empty() {
            return fail_logged(
                app,
                ACTION,
                "游戏正在运行，请先关闭游戏再切换或启动。",
                None,
                Some(fast_status(state, None)),
            );
        }
        if direct_during_download {
            emit_log(
                app,
                ACTION,
                "增量下载进行中：直接启动当前服务器，不等待 ww-manager。",
                None,
            );
        } else {
            emit_log(
                app,
                ACTION,
                "已跳过可能卡住启动的辅助工具，直接启动当前服务器。",
                Some("warn"),
            );
        }
        if request.only_switch {
            emit_stage(app, ACTION, "done", 100);
            emit_log(app, ACTION, "[完成] 已按要求只切换，未启动游戏。", Some("success"));
            return OperationResult::success(
                ACTION,
                format!("{label} · 切换完成，游戏未启动"),
                Some(fast_status(state, Some(&target))),
            );
        }
        return launch_game_after_prepare(app, state, &cfg, &target, &label, ACTION);
    }

    let _guard = match state.try_acquire_kind("launch") {
        Ok(guard) => guard,
        Err(message) => return fail_logged(app, ACTION, message, None, None),
    };
    state.clear_cancel();
    emit_stage(app, ACTION, "checking", 8);
    emit_log(app, ACTION, "检查游戏环境与 ww-manager…", None);

    let Some(ww) = cfg.ww_exe.as_ref().filter(|p| p.is_file()) else {
        let message = "找不到 ww.exe，请检查 config.ini 的 WwExe 或安装 ww-manager。";
        emit_log(app, ACTION, format!("[错误] {message}"), Some("error"));
        return OperationResult::failure_with_alert(
            ACTION,
            message,
            None,
            Some(fast_status(state, None)),
            launch_alert(
                "找不到辅助工具，游戏未启动",
                format!("{message} 可以重新安装或修复 ww-manager 后重试。"),
                Some("ww-manager"),
                false,
            ),
        );
    };
    let running = process::running_game_processes();
    if !running.is_empty() {
        return fail_logged(
            app,
            ACTION,
            "游戏正在运行，请先关闭游戏再切换或启动。",
            None,
            Some(fast_status(state, None)),
        );
    }

    let before = fast_status(state, if current_fast.is_empty() { None } else { Some(&current_fast) });
    let current = before.server.clone();
    let mode = request.cache_mode.trim().to_ascii_lowercase();
    let mode = if CACHE_MODES.contains(&mode.as_str()) {
        mode
    } else {
        "auto".to_string()
    };
    let same_server = !current.is_empty() && current == target;
    let unresolved_status = || fast_status(state, if same_server { Some(&target) } else { None });
    if same_server {
        emit_stage(app, ACTION, "checking", 58);
        emit_log(app, ACTION, format!("当前已在{label}，无需切换差异文件。"), None);
    } else {
        emit_stage(app, ACTION, "switching", 26);
    }

    // main345: --cache-mode only applies to switches involving global. The
    // legacy launcher omits it for cn <-> bilibili to avoid a meaningless
    // warning; when the current server is unknown it is safer to pass it.
    let mode_applies = target == "global"
        || current == "global"
        || !(current == "cn" || current == "bilibili");
    let mut args = ww_args(game_dir, &["checkout", &target]);
    let mut echo = format!("> ww checkout {target}");
    if mode_applies {
        args.push("--cache-mode".to_string());
        args.push(mode.clone());
        echo.push_str(&format!(" --cache-mode {mode}"));
    }
    if request.force_verify {
        args.push("--force-sync".to_string());
        echo.push_str(" --force-sync");
    }
    emit_log(app, ACTION, echo, Some("command"));
    let spec = ResumeSpec {
        resumable: true,
        action: "checkout".to_string(),
        label: format!("切换到{label}"),
        target: Some(target.clone()),
        cache_mode: mode_applies.then(|| mode.clone()),
        force_verify: request.force_verify,
    };
    let launch_stall = transfer::stall_timeout(30);
    let outcome = match transfer::run_ww(
        app,
        state,
        ACTION,
        ww,
        game_dir,
        &args,
        None,
        spec,
        Some(launch_stall),
    ) {
        Ok(outcome) => outcome,
        Err(error) => {
            let message = format!("无法执行 ww checkout：{error}");
            emit_log(app, ACTION, format!("[错误] {message}"), Some("error"));
            return OperationResult::failure_with_alert(
                ACTION,
                message.clone(),
                None,
                Some(unresolved_status()),
                launch_alert(
                    "辅助工具影响了游戏启动",
                    format!("{message}。ww-manager 未能完成启动前的准备，游戏未启动；请检查是否有其他工具占用了它。"),
                    Some("ww-manager"),
                    same_server,
                ),
            );
        }
    };

    if let Some(message) = outcome_cancel_message(&outcome, launch_stall) {
        emit_log(app, ACTION, format!("[失败] {message}"), Some("error"));
        if outcome.stalled {
            emit_log(
                app,
                ACTION,
                "[提示] 可以重试；如果当前服务器不变，也可以在弹窗中选择跳过工具直接启动。",
                Some("warn"),
            );
        }
        let alert = launch_alert(
            "辅助工具影响了游戏启动",
            if outcome.stalled {
                format!("{message} 游戏尚未启动。")
            } else {
                "启动准备已中断，游戏未启动。".to_string()
            },
            Some("ww-manager"),
            outcome.stalled && same_server,
        );
        return OperationResult::failure_with_alert(
            ACTION,
            message,
            if outcome.interrupted { None } else { Some(-1) },
            Some(unresolved_status()),
            alert,
        );
    }
    let exit_code = outcome.exit_code.unwrap_or(-1);
    if exit_code != 0 {
        let message = format!("切换服务器失败（退出码 {exit_code}）。");
        emit_log(app, ACTION, format!("[失败] {message}"), Some("error"));
        emit_log(
            app,
            ACTION,
            "[提示] 可勾选「强制全量校验」后重试；涉及国际服时也可以换一种缓存策略。",
            Some("warn"),
        );
        let alert = launch_alert(
            "辅助工具影响了游戏启动",
            format!(
                "{message} ww-manager 未能完成启动前的准备，游戏未启动；它可能被其他工具、权限或网络问题卡住。"
            ),
            Some("ww-manager"),
            same_server,
        );
        return OperationResult::failure_with_alert(
            ACTION,
            message,
            Some(exit_code),
            Some(unresolved_status()),
            alert,
        );
    }

    if same_server {
        emit_log(app, ACTION, format!("[完成] 当前已在{label}。"), Some("success"));
    } else {
        emit_log(app, ACTION, format!("[完成] 已切换到{label}。"), Some("success"));
    }

    if request.only_switch {
        emit_stage(app, ACTION, "done", 100);
        emit_log(app, ACTION, "[完成] 已按要求只切换，未启动游戏。", Some("success"));
        return OperationResult::success(
            ACTION,
            format!("{label} · 切换完成，游戏未启动"),
            Some(fast_status(state, Some(&target))),
        );
    }

    launch_game_after_prepare(app, state, &cfg, &target, &label, ACTION)
}

fn require_game_dir<'a>(cfg: &'a LauncherConfig) -> Result<&'a Path, String> {
    cfg.game_dir
        .as_deref()
        .filter(|p| p.is_dir())
        .ok_or_else(|| match cfg.game_dir.as_ref() {
            Some(path) => format!("找不到游戏目录：{}", path.display()),
            None => "找不到游戏目录，请检查 config.ini 的 GameDir。".to_string(),
        })
}

pub fn run_sync(app: &AppHandle, state: &AppState) -> OperationResult {
    const ACTION: &str = "sync";
    let _guard = match state.try_acquire_kind("sync") {
        Ok(guard) => guard,
        Err(message) => return fail_logged(app, ACTION, message, None, None),
    };
    state.clear_cancel();
    let cfg = config::load();
    emit_log(app, ACTION, "检查游戏环境与 ww-manager…", None);
    let ww = match require_ww(&cfg) {
        Ok(path) => path.to_path_buf(),
        Err(message) => return fail_logged(app, ACTION, message, None, finish_status()),
    };
    let game_dir = match require_game_dir(&cfg) {
        Ok(path) => path.to_path_buf(),
        Err(message) => return fail_logged(app, ACTION, message, None, finish_status()),
    };
    if !process::running_game_processes().is_empty() {
        return fail_logged(
            app,
            ACTION,
            "游戏正在运行。校验修复可能补齐或改写文件，请先关闭游戏再操作。",
            None,
            finish_status(),
        );
    }
    let args = ww_args(&game_dir, &["sync", "--recheck"]);
    emit_log(app, ACTION, "> ww sync --recheck", Some("command"));
    emit_log(
        app,
        ACTION,
        "开始全量哈希校验；缺失或损坏的文件会按官方清单修复，可能需要一些时间…",
        None,
    );
    let stall = transfer::stall_timeout(90);
    let spec = ResumeSpec::resumable("sync", "校验修复与文件下载");
    let outcome = match transfer::run_ww(
        app,
        state,
        ACTION,
        &ww,
        &game_dir,
        &args,
        None,
        spec,
        Some(stall),
    ) {
        Ok(outcome) => outcome,
        Err(error) => {
            return fail_logged(
                app,
                ACTION,
                format!("无法执行 ww sync：{error}"),
                None,
                finish_status(),
            );
        }
    };
    if outcome.cancelled {
        let saved = crate::download::pending_download().is_some();
        let message = if saved {
            "已取消校验修复，进度已保留"
        } else {
            "已取消校验修复"
        };
        emit_log(
            app,
            ACTION,
            if saved {
                "[提示] 已取消校验修复，进度已保留；稍后可以继续上次的下载。"
            } else {
                "[提示] 已取消校验修复；尚未产生可保存的进度。"
            },
            Some("warn"),
        );
        return OperationResult::paused(ACTION, message, finish_status());
    }
    if let Some(message) = outcome_cancel_message(&outcome, stall) {
        emit_log(app, ACTION, format!("[失败] {message}"), Some("error"));
        return OperationResult::failure(ACTION, message, Some(-1), finish_status());
    }
    let exit_code = outcome.exit_code.unwrap_or(-1);
    if exit_code != 0 {
        let message = format!("校验修复未完成（退出码 {exit_code}）。");
        emit_log(app, ACTION, format!("[失败] {message}"), Some("error"));
        emit_log(
            app,
            ACTION,
            "[提示] 请查看上方 ww 输出；若提示空间不足或网络失败，处理后可以重试。",
            Some("warn"),
        );
        return OperationResult::failure(ACTION, message, Some(exit_code), finish_status());
    }
    emit_log(app, ACTION, "[完成] 全量校验与修复完成。", Some("success"));
    OperationResult::success(ACTION, "全量校验与修复完成", finish_status())
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IncrementalRequest {
    pub mode: String,
    #[serde(default)]
    pub confirmed: bool,
}

pub fn run_incremental(
    app: &AppHandle,
    state: &AppState,
    request: IncrementalRequest,
) -> OperationResult {
    let mode = request.mode.trim().to_ascii_lowercase();
    let (action, is_apply) = match mode.as_str() {
        "download" | "predownload" => ("incremental-download", false),
        "apply" => ("incremental-apply", true),
        other => {
            return fail_logged(
                app,
                "incremental",
                format!("未知的增量更新操作：{other}"),
                None,
                None,
            );
        }
    };
    if is_apply && !request.confirmed {
        return fail_logged(
            app,
            action,
            "应用增量更新会修改游戏文件，需要先在界面确认。",
            None,
            finish_status(),
        );
    }
    let _guard = match state.try_acquire_kind(action) {
        Ok(guard) => guard,
        Err(message) => return fail_logged(app, action, message, None, None),
    };
    state.clear_cancel();
    let cfg = config::load();
    emit_log(app, action, "检查游戏环境与 ww-manager…", None);
    let ww = match require_ww(&cfg) {
        Ok(path) => path.to_path_buf(),
        Err(message) => return fail_logged(app, action, message, None, finish_status()),
    };
    let game_dir = match require_game_dir(&cfg) {
        Ok(path) => path.to_path_buf(),
        Err(message) => return fail_logged(app, action, message, None, finish_status()),
    };
    if is_apply && !process::running_game_processes().is_empty() {
        return fail_logged(
            app,
            action,
            "游戏正在运行。应用增量更新会修改游戏文件，请先关闭游戏。（只下载增量包不需要关闭游戏。）",
            None,
            finish_status(),
        );
    }

    let (args, spec, stall, payload) = if is_apply {
        emit_log(app, action, "> ww predownload --apply", Some("command"));
        emit_log(app, action, "已在界面确认，正在应用已下载的增量包…", None);
        (
            ww_args(&game_dir, &["predownload", "--apply"]),
            ResumeSpec::non_resumable(action, "应用增量更新"),
            None,
            Some("y\r\n"),
        )
    } else {
        emit_log(app, action, "> ww predownload", Some("command"));
        emit_log(
            app,
            action,
            "正在下载增量包；只写入下载缓存，不改动游戏文件…",
            None,
        );
        (
            ww_args(&game_dir, &["predownload"]),
            ResumeSpec::resumable("incremental-download", "增量更新包下载"),
            Some(transfer::stall_timeout(90)),
            None,
        )
    };
    let outcome = match transfer::run_ww(
        app,
        state,
        action,
        &ww,
        &game_dir,
        &args,
        payload,
        spec,
        stall,
    ) {
        Ok(outcome) => outcome,
        Err(error) => {
            return fail_logged(
                app,
                action,
                format!("无法执行 ww predownload：{error}"),
                None,
                finish_status(),
            );
        }
    };
    if outcome.paused || (outcome.cancelled && !is_apply) {
        let saved = crate::download::pending_download().is_some();
        let (message, log) = if outcome.cancelled {
            if saved {
                (
                    "已取消预下载，进度已保留",
                    "[提示] 已取消预下载，进度已保留；稍后可从「增量更新」继续，下次打开也会询问是否续传。",
                )
            } else {
                (
                    "已取消预下载",
                    "[提示] 已取消预下载；尚未产生可保存的下载进度。",
                )
            }
        } else if saved {
            (
                "更新已暂停，进度已保留",
                "[提示] 更新已暂停，进度已保留；进入游戏不受影响，稍后可从「增量更新」继续，下次打开也会询问是否续传。",
            )
        } else {
            (
                "更新已暂停",
                "[提示] 更新已暂停；尚未产生可保存的下载进度。",
            )
        };
        emit_log(app, action, log, Some("warn"));
        return OperationResult::paused(action, message, Some(fast_status(state, None)));
    }
    if outcome.cancelled {
        emit_log(
            app,
            action,
            "[提示] 已取消应用增量更新；部分文件可能已改写，稍后可重新应用或运行一次校验修复。",
            Some("warn"),
        );
        return OperationResult::failure(action, "已取消应用增量更新", Some(-1), finish_status());
    }
    if let Some(message) = outcome_cancel_message(&outcome, stall.unwrap_or_default()) {
        emit_log(app, action, format!("[失败] {message}"), Some("error"));
        return OperationResult::failure(action, message, Some(-1), finish_status());
    }
    let exit_code = outcome.exit_code.unwrap_or(-1);
    if exit_code != 0 {
        let (label, hint) = if is_apply {
            (
                "应用增量更新未完成",
                "[提示] 请确认游戏已关闭且增量包已下载完整。若补丁应用失败，ww 可能回退为整套下载；也可以再做一次校验修复。",
            )
        } else {
            (
                "下载增量包未完成",
                "[提示] 请检查网络或代理设置（工具设置 / ww config），然后重试。",
            )
        };
        let message = format!("{label}（退出码 {exit_code}）。");
        emit_log(app, action, format!("[失败] {message}"), Some("error"));
        emit_log(app, action, hint, Some("warn"));
        return OperationResult::failure(action, message, Some(exit_code), finish_status());
    }
    if is_apply {
        emit_log(
            app,
            action,
            "[完成] 增量更新已应用。建议接着运行一次「校验修复」核对文件。",
            Some("success"),
        );
        OperationResult::success(
            action,
            "增量更新已应用，建议随后做一次校验修复",
            finish_status(),
        )
    } else {
        emit_log(
            app,
            action,
            "[完成] 增量更新包下载完成，可稍后在「增量更新」里选择应用。应用前请先关闭游戏。",
            Some("success"),
        );
        OperationResult::success(action, "增量更新包下载完成，可稍后应用", finish_status())
    }
}

/// Resume the saved transfer using the same ww operation that was interrupted
/// at close. Only the whitelisted transfer kind is read from the checkpoint;
/// executable paths are re-resolved from the current launcher configuration.
pub fn resume_download(app: &AppHandle, state: &AppState) -> OperationResult {
    const ACTION: &str = "resume-download";
    let Some(checkpoint) = crate::download::pending_download() else {
        return fail_logged(app, ACTION, "没有已保存的下载进度可以继续。", None, None);
    };
    let resume_kind = checkpoint.action.clone();
    let _guard = match state.try_acquire_kind(&resume_kind) {
        Ok(guard) => guard,
        Err(message) => return fail_logged(app, ACTION, message, None, None),
    };
    state.clear_cancel();
    let cfg = config::load();
    emit_log(app, ACTION, "正在继续上次未完成的下载…", None);
    let ww = match require_ww(&cfg) {
        Ok(path) => path.to_path_buf(),
        Err(message) => return fail_logged(app, ACTION, message, None, None),
    };
    let game_dir = match require_game_dir(&cfg) {
        Ok(path) => path.to_path_buf(),
        Err(message) => return fail_logged(app, ACTION, message, None, None),
    };
    let running_game = !process::running_game_processes().is_empty();
    let log_action = resume_kind.as_str();
    let (args, spec, hint_target) = match resume_kind.as_str() {
        "incremental-download" => {
            emit_log(app, log_action, "> ww predownload（继续上次下载）", Some("command"));
            (
                ww_args(&game_dir, &["predownload"]),
                ResumeSpec::resumable("incremental-download", "增量更新包下载"),
                None,
            )
        }
        "checkout" => {
            if running_game {
                return fail_logged(
                    app,
                    log_action,
                    "游戏正在运行，请先关闭游戏再继续上次的切换下载。",
                    None,
                    None,
                );
            }
            let Some(target) = checkpoint.target.clone() else {
                return fail_logged(app, log_action, "已保存的下载进度缺少目标服务器。", None, None);
            };
            if !SERVER_IDS.contains(&target.as_str()) {
                return fail_logged(app, log_action, "已保存的下载目标服务器不合法。", None, None);
            }
            let mut args = ww_args(&game_dir, &["checkout", &target]);
            let mut echo = format!("> ww checkout {target}（继续上次下载）");
            if let Some(mode) = checkpoint.cache_mode.as_deref() {
                if CACHE_MODES.contains(&mode) {
                    args.push("--cache-mode".to_string());
                    args.push(mode.to_string());
                    echo.push_str(&format!(" --cache-mode {mode}"));
                }
            }
            if checkpoint.force_verify {
                args.push("--force-sync".to_string());
                echo.push_str(" --force-sync");
            }
            emit_log(app, log_action, echo, Some("command"));
            let label = if checkpoint.label.trim().is_empty() {
                format!("切换到{}", server_name(&target))
            } else {
                checkpoint.label.clone()
            };
            (
                args,
                ResumeSpec {
                    resumable: true,
                    action: "checkout".to_string(),
                    label,
                    target: Some(target.clone()),
                    cache_mode: checkpoint.cache_mode.clone(),
                    force_verify: checkpoint.force_verify,
                },
                Some(target),
            )
        }
        "sync" => {
            if running_game {
                return fail_logged(
                    app,
                    log_action,
                    "游戏正在运行，请先关闭游戏再继续上次的校验修复下载。",
                    None,
                    None,
                );
            }
            emit_log(app, log_action, "> ww sync --recheck（继续上次下载）", Some("command"));
            (
                ww_args(&game_dir, &["sync", "--recheck"]),
                ResumeSpec::resumable("sync", "校验修复与文件下载"),
                None,
            )
        }
        _ => {
            return fail_logged(app, ACTION, "已保存的下载类型不受支持，无法继续。", None, None);
        }
    };

    let stall = transfer::stall_timeout(90);
    let outcome = match transfer::run_ww(
        app,
        state,
        log_action,
        &ww,
        &game_dir,
        &args,
        None,
        spec,
        Some(stall),
    ) {
        Ok(outcome) => outcome,
        Err(error) => {
            let message = format!("继续上次下载失败：{error}");
            emit_log(app, log_action, format!("[错误] {message}"), Some("error"));
            return OperationResult::failure(
                log_action,
                message,
                None,
                Some(fast_status(state, hint_target.as_deref())),
            );
        }
    };
    if outcome.cancelled {
        let saved = crate::download::pending_download().is_some();
        let message = if saved {
            "已取消继续下载，进度已保留"
        } else {
            "已取消继续下载"
        };
        emit_log(
            app,
            log_action,
            format!("[提示] {message}；稍后可以再次继续。"),
            Some("warn"),
        );
        return OperationResult::paused(
            log_action,
            message,
            Some(fast_status(state, hint_target.as_deref())),
        );
    }
    if outcome.paused && resume_kind == "incremental-download" {
        let saved = crate::download::pending_download().is_some();
        let message = if saved { "更新已暂停，进度已保留" } else { "更新已暂停" };
        let log = if saved {
            "[提示] 更新已暂停，进度已保留；进入游戏不受影响，稍后可从「增量更新」继续，下次打开也会询问是否续传。"
        } else {
            "[提示] 更新已暂停；尚未产生可保存的下载进度。"
        };
        emit_log(app, log_action, log, Some("warn"));
        return OperationResult::paused(
            log_action,
            message,
            Some(fast_status(state, hint_target.as_deref())),
        );
    }
    if let Some(message) = outcome_cancel_message(&outcome, stall) {
        emit_log(app, log_action, format!("[失败] {message}"), Some("error"));
        return OperationResult::failure(
            log_action,
            message,
            Some(-1),
            Some(fast_status(state, hint_target.as_deref())),
        );
    }
    let exit_code = outcome.exit_code.unwrap_or(-1);
    if exit_code != 0 {
        let message = format!("继续上次下载未完成（退出码 {exit_code}）。");
        emit_log(app, log_action, format!("[失败] {message}"), Some("error"));
        emit_log(
            app,
            log_action,
            "[提示] 下载进度已尽量保留；请检查网络或代理设置，稍后可以再次继续。",
            Some("warn"),
        );
        return OperationResult::failure(
            log_action,
            message,
            Some(exit_code),
            Some(fast_status(state, hint_target.as_deref())),
        );
    }
    let message = match resume_kind.as_str() {
        "incremental-download" => "上次的增量更新包下载已继续并完成，可稍后应用",
        "checkout" => "上次的切换下载已继续并完成，可以正常启动游戏",
        _ => "上次的校验修复下载已继续并完成",
    };
    emit_log(app, log_action, format!("[完成] {message}。"), Some("success"));
    OperationResult::success(
        log_action,
        message,
        Some(fast_status(state, hint_target.as_deref())),
    )
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActionResult {
    pub ok: bool,
    pub message: String,
}

pub fn system_action(action: &str) -> ActionResult {
    let cfg = config::load();
    match action {
        "open-dir" => {
            let Some(dir) = cfg.game_dir.as_ref().filter(|p| p.is_dir()) else {
                return ActionResult {
                    ok: false,
                    message: "找不到游戏目录，无法打开。请检查 config.ini 的 GameDir。"
                        .to_string(),
                };
            };
            #[cfg(windows)]
            {
                spawn_opener("explorer.exe", dir, "已打开游戏目录。")
            }
            #[cfg(not(windows))]
            {
                spawn_opener("xdg-open", dir, "已打开游戏目录。")
            }
        }
        "config" => {
            if !cfg.config_file.is_file() {
                return ActionResult {
                    ok: false,
                    message: format!("找不到启动器配置文件：{}", cfg.config_file.display()),
                };
            }
            #[cfg(windows)]
            {
                spawn_opener("notepad.exe", &cfg.config_file, "已用记事本打开启动器配置。")
            }
            #[cfg(not(windows))]
            {
                spawn_opener("xdg-open", &cfg.config_file, "已打开启动器配置。")
            }
        }
        "github" => open_external(GITHUB_REPO_URL, "已在浏览器打开 ww-manager 的 GitHub 项目。"),
        other => ActionResult {
            ok: false,
            message: format!("未知的系统操作：{other}"),
        },
    }
}

fn open_external(url: &str, success: &str) -> ActionResult {
    #[cfg(windows)]
    let result = Command::new("explorer.exe").arg(url).spawn();
    #[cfg(not(windows))]
    let result = Command::new("xdg-open").arg(url).spawn();
    match result {
        Ok(_) => ActionResult {
            ok: true,
            message: success.to_string(),
        },
        Err(error) => ActionResult {
            ok: false,
            message: format!("无法打开浏览器：{error}"),
        },
    }
}

fn spawn_opener(default_program: &str, target: &Path, success: &str) -> ActionResult {
    let override_program = env::var("WW_LAUNCHER_TEST_OPENER")
        .ok()
        .filter(|v| !v.trim().is_empty());
    let result = if let Some(program) = override_program {
        process::hidden_command(program).arg(target).spawn()
    } else {
        Command::new(default_program).arg(target).spawn()
    };
    match result {
        Ok(_) => ActionResult {
            ok: true,
            message: success.to_string(),
        },
        Err(error) => ActionResult {
            ok: false,
            message: format!("无法启动打开程序：{error}"),
        },
    }
}

/* -------------------------------------------------------------------------- */
/* Quality tiers (ww resource) and first-time game download (ww download)      */
/* -------------------------------------------------------------------------- */

const TIERS_PROBE_SOURCE: &str = include_str!("../resources/ww_tiers_probe.py");
const TIER_PROBE_TIMEOUT: Duration = Duration::from_secs(90);
pub const GITHUB_REPO_URL: &str = "https://github.com/timetetng/wutheringwaves-cli-manager";
const TIER_IDS: [&str; 3] = ["sd", "hd", "uhd"];

/// One quality tier as reported by ww-manager's own resource menu data.
#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct TierRow {
    pub tier: String,
    /// installed / unfinished / unverified / missing
    pub state: String,
    #[serde(default)]
    pub version: String,
    /// Currently selected default tier.
    #[serde(default)]
    pub active: bool,
    #[serde(default)]
    pub present: bool,
    /// True when this tier is installed and matches the current official version.
    #[serde(default)]
    pub installed: bool,
    /// Full size of the tier pack in bytes.
    #[serde(default)]
    pub total_size: Option<u64>,
    /// Bytes still to download for this tier (0 when already installed).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub download_size: Option<u64>,
    #[serde(default)]
    pub error: Option<String>,
}

#[derive(Clone, Debug, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct TierStatus {
    pub ok: bool,
    pub error: Option<String>,
    pub game_dir: String,
    pub active_tier: String,
    pub rows: Vec<TierRow>,
}

#[derive(Deserialize, Default)]
struct TierProbe {
    #[serde(default)]
    ok: bool,
    #[serde(default)]
    rows: Vec<TierRow>,
    #[serde(default)]
    error: Option<String>,
}

fn tiers_probe_path() -> Result<PathBuf, String> {
    let dir = env::temp_dir().join("ww-launcher-tauri");
    fs::create_dir_all(&dir).map_err(|e| format!("无法创建临时目录：{e}"))?;
    let path = dir.join("ww_tiers_probe.py");
    let needs_write = fs::read_to_string(&path)
        .map(|existing| existing != TIERS_PROBE_SOURCE)
        .unwrap_or(true);
    if needs_write {
        fs::write(&path, TIERS_PROBE_SOURCE).map_err(|e| format!("无法释放档位探测脚本：{e}"))?;
    }
    Ok(path)
}

/// Read the official per-tier manifest + local installation state through
/// ww-manager's own Python (read-only: no files or records are changed).
pub fn tier_status() -> TierStatus {
    let cfg = config::load();
    let game_dir = match require_game_dir(&cfg) {
        Ok(path) => path.to_path_buf(),
        Err(message) => {
            return TierStatus {
                error: Some(message),
                ..TierStatus::default()
            }
        }
    };
    let game_dir_text = game_dir.to_string_lossy().into_owned();
    let Some(python) = config::find_ww_python() else {
        return TierStatus {
            game_dir: game_dir_text,
            error: Some("找不到 ww-manager 的 Python 环境，无法读取画质档位。".to_string()),
            ..TierStatus::default()
        };
    };
    let script = match tiers_probe_path() {
        Ok(path) => path,
        Err(message) => {
            return TierStatus {
                game_dir: game_dir_text,
                error: Some(message),
                ..TierStatus::default()
            }
        }
    };
    let mut cmd = process::hidden_command(&python);
    cmd.arg("-X").arg("utf8").arg(&script).arg(&game_dir);
    cmd.current_dir(&game_dir);
    let captured = match process::capture(cmd, TIER_PROBE_TIMEOUT) {
        Ok(captured) => captured,
        Err(error) => {
            return TierStatus {
                game_dir: game_dir_text,
                error: Some(format!("读取画质档位失败：{error}")),
                ..TierStatus::default()
            }
        }
    };
    if captured.exit_code != 0 {
        let detail = combined_error(&captured);
        return TierStatus {
            game_dir: game_dir_text,
            error: Some(if detail.is_empty() {
                format!("读取画质档位失败（退出码 {}）。", captured.exit_code)
            } else {
                format!("读取画质档位失败：{detail}")
            }),
            ..TierStatus::default()
        };
    }
    let probe: TierProbe = match serde_json::from_str(captured.stdout.trim()) {
        Ok(probe) => probe,
        Err(error) => {
            return TierStatus {
                game_dir: game_dir_text,
                error: Some(format!("无法解析画质档位数据：{error}")),
                ..TierStatus::default()
            }
        }
    };
    if !probe.ok {
        return TierStatus {
            game_dir: game_dir_text,
            error: Some(probe.error.unwrap_or_else(|| "读取画质档位失败。".to_string())),
            ..TierStatus::default()
        };
    }
    let mut rows = probe.rows;
    rows.sort_by_key(|row| TIER_IDS.iter().position(|id| *id == row.tier).unwrap_or(usize::MAX));
    let active_tier = rows
        .iter()
        .find(|row| row.active)
        .map(|row| row.tier.clone())
        .unwrap_or_default();
    TierStatus {
        ok: true,
        error: None,
        game_dir: game_dir_text,
        active_tier,
        rows,
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TierSwitchRequest {
    pub tier: String,
}

/// `ww resource <tier>`: switch to an installed tier or download/verify one.
pub fn run_tier_switch(
    app: &AppHandle,
    state: &AppState,
    request: TierSwitchRequest,
) -> OperationResult {
    const ACTION: &str = "resource-tier";
    let tier = request.tier.trim().to_ascii_lowercase();
    if !TIER_IDS.contains(&tier.as_str()) {
        return fail_logged(app, ACTION, format!("未知的画质档位：{}", request.tier), None, None);
    }
    let _guard = match state.try_acquire_kind(ACTION) {
        Ok(guard) => guard,
        Err(message) => return fail_logged(app, ACTION, message, None, None),
    };
    state.clear_cancel();
    let cfg = config::load();
    let ww = match require_ww(&cfg) {
        Ok(path) => path.to_path_buf(),
        Err(message) => return fail_logged(app, ACTION, message, None, finish_status()),
    };
    let game_dir = match require_game_dir(&cfg) {
        Ok(path) => path.to_path_buf(),
        Err(message) => return fail_logged(app, ACTION, message, None, finish_status()),
    };
    if !process::running_game_processes().is_empty() {
        return fail_logged(
            app,
            ACTION,
            "游戏正在运行。切换或下载画质档位会改写游戏文件，请先关闭游戏再操作。",
            None,
            finish_status(),
        );
    }
    let tier_label = tier_display(&tier);
    let args = ww_args(&game_dir, &["resource", &tier]);
    emit_log(app, ACTION, format!("> ww resource {tier}"), Some("command"));
    emit_log(
        app,
        ACTION,
        format!("正在准备画质档位 {tier_label}：已安装且同版本会直接切换，否则先下载缺失的资源包…"),
        None,
    );
    let stall = transfer::stall_timeout(90);
    let spec = ResumeSpec::non_resumable(ACTION, &format!("画质档位：{tier_label}"));
    let outcome = match transfer::run_ww(
        app,
        state,
        ACTION,
        &ww,
        &game_dir,
        &args,
        None,
        spec,
        Some(stall),
    ) {
        Ok(outcome) => outcome,
        Err(error) => {
            return fail_logged(
                app,
                ACTION,
                format!("无法执行 ww resource：{error}"),
                None,
                finish_status(),
            )
        }
    };
    if outcome.cancelled {
        emit_log(
            app,
            ACTION,
            "[提示] 已取消画质档位切换；已下载的资源会保留。",
            Some("warn"),
        );
        return OperationResult::failure(ACTION, "已取消画质档位切换", Some(-1), finish_status());
    }
    if let Some(message) = outcome_cancel_message(&outcome, stall) {
        emit_log(app, ACTION, format!("[失败] {message}"), Some("error"));
        return OperationResult::failure(ACTION, message, Some(-1), finish_status());
    }
    let exit_code = outcome.exit_code.unwrap_or(-1);
    if exit_code != 0 {
        let message = format!("画质档位切换未完成（退出码 {exit_code}）。");
        emit_log(app, ACTION, format!("[失败] {message}"), Some("error"));
        emit_log(
            app,
            ACTION,
            "[提示] 请查看上方 ww 输出；确认网络与磁盘空间后可以重试。",
            Some("warn"),
        );
        return OperationResult::failure(ACTION, message, Some(exit_code), finish_status());
    }
    emit_log(
        app,
        ACTION,
        format!("[完成] 画质档位已切到 {tier_label}。启动游戏时会使用 -krqlv={tier}。"),
        Some("success"),
    );
    OperationResult::success(ACTION, format!("画质档位已切到 {tier_label}"), finish_status())
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameDownloadRequest {
    pub server: String,
    pub tier: String,
}

/// `ww download <server> <tier>`: first-time full client download into the
/// configured game directory.
pub fn run_game_download(
    app: &AppHandle,
    state: &AppState,
    request: GameDownloadRequest,
) -> OperationResult {
    const ACTION: &str = "game-download";
    let server = request.server.trim().to_ascii_lowercase();
    if !SERVER_IDS.contains(&server.as_str()) {
        return fail_logged(app, ACTION, format!("未知的服务器：{}", request.server), None, None);
    }
    let tier = request.tier.trim().to_ascii_lowercase();
    if !TIER_IDS.contains(&tier.as_str()) {
        return fail_logged(app, ACTION, format!("未知的画质档位：{}", request.tier), None, None);
    }
    let _guard = match state.try_acquire_kind(ACTION) {
        Ok(guard) => guard,
        Err(message) => return fail_logged(app, ACTION, message, None, None),
    };
    state.clear_cancel();
    let cfg = config::load();
    let ww = match require_ww(&cfg) {
        Ok(path) => path.to_path_buf(),
        Err(message) => return fail_logged(app, ACTION, message, None, finish_status()),
    };
    let Some(game_dir) = cfg.game_dir.clone() else {
        return fail_logged(
            app,
            ACTION,
            "还没有设置游戏目录：请先在初始化向导里选择要安装游戏的文件夹。",
            None,
            finish_status(),
        );
    };
    if let Err(error) = fs::create_dir_all(&game_dir) {
        return fail_logged(
            app,
            ACTION,
            format!("无法创建游戏目录 {}：{error}", game_dir.display()),
            None,
            finish_status(),
        );
    }
    if !process::running_game_processes().is_empty() {
        return fail_logged(
            app,
            ACTION,
            "游戏正在运行。下载游戏本体会写入游戏目录，请先关闭游戏。",
            None,
            finish_status(),
        );
    }
    let server_label = server_name(&server);
    let tier_label = tier_display(&tier);
    let args = ww_args(&game_dir, &["download", &server, &tier]);
    emit_log(app, ACTION, format!("> ww download {server} {tier}"), Some("command"));
    emit_log(
        app,
        ACTION,
        format!(
            "开始下载{server_label}游戏本体（{tier_label}）到：{}。文件较多，请保持窗口开启…",
            game_dir.display()
        ),
        None,
    );
    let stall = transfer::stall_timeout(90);
    let spec = ResumeSpec::non_resumable(
        ACTION,
        &format!("下载游戏本体：{server_label} · {tier_label}"),
    );
    let outcome = match transfer::run_ww(
        app,
        state,
        ACTION,
        &ww,
        &game_dir,
        &args,
        None,
        spec,
        Some(stall),
    ) {
        Ok(outcome) => outcome,
        Err(error) => {
            return fail_logged(
                app,
                ACTION,
                format!("无法执行 ww download：{error}"),
                None,
                finish_status(),
            )
        }
    };
    if outcome.cancelled {
        emit_log(
            app,
            ACTION,
            "[提示] 已取消游戏本体下载；已下载的文件会保留，之后可以重试。",
            Some("warn"),
        );
        return OperationResult::failure(ACTION, "已取消游戏本体下载", Some(-1), finish_status());
    }
    if let Some(message) = outcome_cancel_message(&outcome, stall) {
        emit_log(app, ACTION, format!("[失败] {message}"), Some("error"));
        return OperationResult::failure(ACTION, message, Some(-1), finish_status());
    }
    let exit_code = outcome.exit_code.unwrap_or(-1);
    if exit_code != 0 {
        let message = format!("游戏本体下载未完成（退出码 {exit_code}）。");
        emit_log(app, ACTION, format!("[失败] {message}"), Some("error"));
        emit_log(
            app,
            ACTION,
            "[提示] 请查看上方 ww 输出；已下载的文件会保留，恢复网络后可以重试。",
            Some("warn"),
        );
        return OperationResult::failure(ACTION, message, Some(exit_code), finish_status());
    }
    // Remember where the game exe landed so the launcher can start it.
    #[cfg(windows)]
    let (dir_for_cfg, exe_for_cfg) = {
        let direct = game_dir.join("Wuthering Waves.exe");
        let nested = game_dir.join("Wuthering Waves Game").join("Wuthering Waves.exe");
        if direct.is_file() {
            (game_dir.clone(), direct)
        } else if nested.is_file() {
            (game_dir.join("Wuthering Waves Game"), nested)
        } else {
            (game_dir.clone(), direct)
        }
    };
    #[cfg(not(windows))]
    let (dir_for_cfg, exe_for_cfg) = (
        game_dir.clone(),
        crate::runtime::game_exe(&game_dir),
    );
    if exe_for_cfg.is_file() {
        let dir_text = dir_for_cfg.to_string_lossy().into_owned();
        let exe_text = exe_for_cfg.to_string_lossy().into_owned();
        let _ = config::save_launcher_values(&[
            ("GameDir", dir_text.as_str()),
            ("GameExe", exe_text.as_str()),
        ]);
    }
    emit_log(app, ACTION, "[完成] 游戏本体下载完成。", Some("success"));
    OperationResult::success(
        ACTION,
        format!("{server_label}游戏本体已下载完成"),
        finish_status(),
    )
}

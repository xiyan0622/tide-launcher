use std::collections::HashMap;
use std::env;
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

pub const CACHE_MODES: [&str; 3] = ["auto", "full", "patch"];
pub const SERVER_IDS: [&str; 3] = ["cn", "bilibili", "global"];

/// Launcher-side settings, read from the same `config.ini` as the legacy
/// PowerShell launcher. `WW_LAUNCHER_*` overrides exist for isolated tests so
/// destructive paths can be exercised without touching the real game folder.
#[derive(Clone, Debug)]
pub struct LauncherConfig {
    pub config_dir: PathBuf,
    pub config_file: PathBuf,
    pub ww_exe: Option<PathBuf>,
    pub game_dir: Option<PathBuf>,
    pub game_exe: Option<PathBuf>,
    pub game_tier: String,
    #[allow(dead_code)]
    pub game_args: String,
    pub cache_mode: Option<String>,
    pub launch_command: String,
    pub proton_version: String,
    pub proton_dir: String,
    pub prefix_path: String,
    pub resolution: String,
    pub fullscreen: bool,
    pub extra_args: String,
    pub gamescope: bool,
    pub gamemode: bool,
    pub fps_overlay: bool,
    pub env_vars: String,
}

fn env_nonempty(name: &str) -> Option<String> {
    env::var(name).ok().map(|v| v.trim().to_string()).filter(|v| !v.is_empty())
}

fn home_dir() -> Option<PathBuf> {
    let key = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    env::var_os(key).filter(|v| !v.is_empty()).map(PathBuf::from)
}

pub fn config_dir() -> PathBuf {
    if let Some(dir) = env_nonempty("WW_LAUNCHER_CONFIG_DIR") {
        return PathBuf::from(dir);
    }
    if cfg!(windows) {
        if let Some(local) = env::var_os("LOCALAPPDATA").filter(|v| !v.is_empty()) {
            return PathBuf::from(local).join("WwLauncher");
        }
        return home_dir()
            .map(|h| h.join("AppData").join("Local").join("WwLauncher"))
            .unwrap_or_else(|| PathBuf::from("WwLauncher"));
    }
    let base = env_nonempty("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            home_dir()
                .unwrap_or_else(|| PathBuf::from("."))
                .join(".config")
        });
    base.join("WwLauncher")
}

fn find_in_path(name: &str) -> Option<PathBuf> {
    let path = env::var_os("PATH")?;
    env::split_paths(&path)
        .map(|dir| dir.join(name))
        .find(|candidate| candidate.is_file())
}

fn uv_tool_python() -> PathBuf {
    let bin = if cfg!(windows) { "Scripts" } else { "bin" };
    let exe = if cfg!(windows) { "python.exe" } else { "python" };
    PathBuf::from(bin).join(exe)
}

fn read_ini(path: &Path) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let Ok(bytes) = fs::read(path) else {
        return map;
    };
    let text = String::from_utf8_lossy(bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(&bytes));
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') || trimmed.starts_with(';') {
            continue;
        }
        if let Some((key, value)) = trimmed.split_once('=') {
            map.insert(key.trim().to_ascii_lowercase(), value.trim().to_string());
        }
    }
    map
}

fn find_ww_exe() -> Option<PathBuf> {
    if let Some(path) = env_nonempty("WW_LAUNCHER_WW_EXE") {
        return Some(PathBuf::from(path));
    }
    if let Some(path) = env_nonempty("WW_LAUNCHER_WW") {
        return Some(PathBuf::from(path));
    }
    let bin = if cfg!(windows) { "Scripts" } else { "bin" };
    let exe = if cfg!(windows) { "ww.exe" } else { "ww" };
    let mut candidates = Vec::new();
    candidates.push(crate::backend::managed_ww_exe());
    if let Some(home) = home_dir() {
        candidates.push(home.join(".local").join("bin").join(exe));
        candidates.push(
            home.join(".local")
                .join("share")
                .join("uv")
                .join("tools")
                .join("ww-manager")
                .join(bin)
                .join(exe),
        );
    }
    if cfg!(windows) {
        if let Some(local) = env::var_os("LOCALAPPDATA").filter(|v| !v.is_empty()) {
            candidates.push(PathBuf::from(local).join("Programs").join("ww").join("ww.exe"));
        }
        if let Some(app) = env::var_os("APPDATA").filter(|v| !v.is_empty()) {
            candidates.push(
                PathBuf::from(app)
                    .join("uv")
                    .join("tools")
                    .join("ww-manager")
                    .join("Scripts")
                    .join("ww.exe"),
            );
        }
    }
    candidates
        .into_iter()
        .find(|p| p.is_file())
        .or_else(|| find_in_path(exe))
}

fn default_game_exe(game_dir: &Path) -> PathBuf {
    if cfg!(windows) {
        return game_dir.join("Wuthering Waves.exe");
    }
    let client = game_dir
        .join("Client")
        .join("Binaries")
        .join("Win64")
        .join("Client-Win64-Shipping.exe");
    if client.is_file() {
        client
    } else {
        let launcher = game_dir.join("Wuthering Waves.exe");
        if launcher.is_file() {
            launcher
        } else {
            client
        }
    }
}

fn ini_bool(ini: &HashMap<String, String>, key: &str, default: bool) -> bool {
    match ini.get(key).map(|v| v.trim().to_ascii_lowercase()) {
        Some(value) if matches!(value.as_str(), "1" | "true" | "yes" | "on") => true,
        Some(value) if matches!(value.as_str(), "0" | "false" | "no" | "off") => false,
        _ => default,
    }
}

pub fn load() -> LauncherConfig {
    let dir = config_dir();
    let config_file = dir.join("config.ini");
    let ini = read_ini(&config_file);

    let ww_exe = env_nonempty("WW_LAUNCHER_WW_EXE")
        .map(PathBuf::from)
        .or_else(|| {
            ini.get("wwexe")
                .filter(|v| !v.is_empty())
                .map(PathBuf::from)
                .filter(|p| p.is_file())
        })
        .or_else(find_ww_exe);

    let game_dir = env_nonempty("WW_LAUNCHER_GAME_DIR")
        .map(PathBuf::from)
        .or_else(|| {
            ini.get("gamedir")
                .filter(|v| !v.is_empty())
                .map(PathBuf::from)
                .filter(|p| p.is_dir())
        });

    let game_exe = env_nonempty("WW_LAUNCHER_GAME_EXE").map(PathBuf::from).or_else(|| {
        ini.get("gameexe")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
            .or_else(|| game_dir.as_ref().map(|d| default_game_exe(d)))
    });

    let game_tier = ini
        .get("gametier")
        .map(|v| v.to_ascii_lowercase())
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| "auto".to_string());
    let game_args = ini.get("gameargs").cloned().unwrap_or_default();
    let cache_mode = ini
        .get("cachemode")
        .map(|v| v.to_ascii_lowercase())
        .filter(|v| CACHE_MODES.contains(&v.as_str()));

    LauncherConfig {
        config_dir: dir,
        config_file,
        ww_exe,
        game_dir,
        game_exe,
        game_tier,
        game_args,
        cache_mode,
        launch_command: ini.get("launchcommand").cloned().unwrap_or_default(),
        proton_version: ini
            .get("protonversion")
            .cloned()
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| "latest".to_string()),
        proton_dir: ini.get("protondir").cloned().unwrap_or_default(),
        prefix_path: ini.get("prefixpath").cloned().unwrap_or_default(),
        resolution: ini.get("resolution").cloned().unwrap_or_default(),
        fullscreen: ini_bool(&ini, "fullscreen", false),
        extra_args: ini.get("extraargs").cloned().unwrap_or_default(),
        gamescope: ini_bool(&ini, "gamescope", false),
        gamemode: ini_bool(&ini, "gamemode", true),
        fps_overlay: ini_bool(&ini, "mangohud", false),
        env_vars: ini.get("envvars").cloned().unwrap_or_default(),
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LaunchSettings {
    #[serde(default)]
    pub launch_command: String,
    #[serde(default = "default_proton_version")]
    pub proton_version: String,
    #[serde(default)]
    pub proton_dir: String,
    #[serde(default)]
    pub prefix_path: String,
    #[serde(default)]
    pub resolution: String,
    #[serde(default)]
    pub fullscreen: bool,
    #[serde(default)]
    pub extra_args: String,
    #[serde(default)]
    pub gamescope: bool,
    #[serde(default = "default_gamemode")]
    pub gamemode: bool,
    #[serde(default)]
    pub fps_overlay: bool,
    #[serde(default)]
    pub env_vars: String,
}

fn default_proton_version() -> String {
    "latest".to_string()
}

fn default_gamemode() -> bool {
    true
}

impl Default for LaunchSettings {
    fn default() -> Self {
        Self {
            launch_command: String::new(),
            proton_version: default_proton_version(),
            proton_dir: String::new(),
            prefix_path: String::new(),
            resolution: String::new(),
            fullscreen: false,
            extra_args: String::new(),
            gamescope: false,
            gamemode: default_gamemode(),
            fps_overlay: false,
            env_vars: String::new(),
        }
    }
}

impl LaunchSettings {
    pub fn from_config(cfg: &LauncherConfig) -> Self {
        Self {
            launch_command: cfg.launch_command.clone(),
            proton_version: cfg.proton_version.clone(),
            proton_dir: cfg.proton_dir.clone(),
            prefix_path: cfg.prefix_path.clone(),
            resolution: cfg.resolution.clone(),
            fullscreen: cfg.fullscreen,
            extra_args: cfg.extra_args.clone(),
            gamescope: cfg.gamescope,
            gamemode: cfg.gamemode,
            fps_overlay: cfg.fps_overlay,
            env_vars: cfg.env_vars.clone(),
        }
    }
}

fn validate_single_line(name: &str, value: &str) -> Result<(), String> {
    if value.contains(['\n', '\r', '\0']) {
        return Err(format!("「{name}」不能包含换行或空字符。"));
    }
    Ok(())
}

fn validate_resolution(value: &str) -> Result<(), String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Ok(());
    }
    let Some((width, height)) = trimmed.split_once(['x', 'X']) else {
        return Err("分辨率格式应为 1920x1080。".to_string());
    };
    let width: u32 = width
        .trim()
        .parse()
        .map_err(|_| "分辨率宽度无效。".to_string())?;
    let height: u32 = height
        .trim()
        .parse()
        .map_err(|_| "分辨率高度无效。".to_string())?;
    if width == 0 || height == 0 {
        return Err("分辨率必须大于 0。".to_string());
    }
    Ok(())
}

fn normalize_env_vars(raw: &str) -> Result<String, String> {
    let mut entries = Vec::new();
    for raw_line in raw.split(['\n', ';']) {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let line = line.strip_prefix("export ").unwrap_or(line);
        let Some((key, value)) = line.split_once('=') else {
            return Err(format!("「环境变量」缺少 '='：{line}"));
        };
        let key = key.trim();
        if key.is_empty()
            || key.contains(char::is_whitespace)
            || key.contains('\0')
            || !key
                .chars()
                .all(|ch| ch.is_ascii_alphanumeric() || ch == '_')
        {
            return Err(format!("「环境变量」名称无效：{key}"));
        }
        entries.push(format!("{key}={}", value.trim()));
    }
    Ok(entries.join(";"))
}

pub fn save_launch_settings(settings: &LaunchSettings) -> Result<(), String> {
    validate_single_line("自定义启动命令", &settings.launch_command)?;
    validate_single_line("dwproton 目录", &settings.proton_dir)?;
    validate_single_line("prefix 路径", &settings.prefix_path)?;
    validate_single_line("额外启动参数", &settings.extra_args)?;
    validate_single_line("dwproton 版本", &settings.proton_version)?;
    validate_resolution(&settings.resolution)?;
    let env_vars = normalize_env_vars(&settings.env_vars)?;
    let version = settings.proton_version.trim();
    let version = if version.is_empty() { "latest" } else { version };
    let fs_text = if settings.fullscreen { "1" } else { "0" };
    let gamescope = if settings.gamescope { "1" } else { "0" };
    let gamemode = if settings.gamemode { "1" } else { "0" };
    let fps = if settings.fps_overlay { "1" } else { "0" };
    save_launcher_values(&[
        ("LaunchCommand", settings.launch_command.trim()),
        ("ProtonVersion", version),
        ("ProtonDir", settings.proton_dir.trim()),
        ("PrefixPath", settings.prefix_path.trim()),
        ("Resolution", settings.resolution.trim()),
        ("Fullscreen", fs_text),
        ("ExtraArgs", settings.extra_args.trim()),
        ("Gamescope", gamescope),
        ("Gamemode", gamemode),
        ("MangoHud", fps),
        ("EnvVars", env_vars.as_str()),
    ])
}

/// Persist only the launcher preference line, preserving the rest of the
/// user's existing `config.ini` byte-for-byte in meaning (comments, order,
/// BOM and newline style are kept).
pub fn save_cache_preference(mode: &str) -> Result<(), String> {
    if !CACHE_MODES.contains(&mode) {
        return Err(format!("无效的缓存策略：{mode}"));
    }
    save_launcher_values(&[("CacheMode", mode)])
}

/// Write one or more `Key=Value` lines into `config.ini`, keeping comments,
/// ordering, BOM and newline style of the existing file. Existing keys are
/// matched case-insensitively and rewritten with the canonical key name.
pub fn save_launcher_values(entries: &[(&str, &str)]) -> Result<(), String> {
    if entries.is_empty() {
        return Ok(());
    }
    let cfg = load();
    let original = fs::read(&cfg.config_file).ok();
    let had_bom = original
        .as_ref()
        .map(|b| b.starts_with(&[0xEF, 0xBB, 0xBF]))
        .unwrap_or(true);
    let text = original
        .as_ref()
        .map(|b| String::from_utf8_lossy(b.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(b)).into_owned())
        .unwrap_or_default();
    let newline = if text.contains("\r\n") { "\r\n" } else { "\n" };
    let mut lines: Vec<String> = text.lines().map(ToString::to_string).collect();
    for (key, value) in entries {
        let mut found = false;
        for line in &mut lines {
            let is_key = line
                .split_once('=')
                .map(|(name, _)| name.trim().eq_ignore_ascii_case(key))
                .unwrap_or(false);
            if is_key {
                *line = format!("{key}={value}");
                found = true;
                break;
            }
        }
        if !found {
            lines.push(format!("{key}={value}"));
        }
    }
    let mut joined = lines.join(newline);
    joined.push_str(newline);
    let mut bytes = Vec::with_capacity(joined.len() + 3);
    if had_bom {
        bytes.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
    }
    bytes.extend_from_slice(joined.as_bytes());
    if let Some(parent) = cfg.config_file.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("无法创建配置目录：{e}"))?;
    }
    fs::write(&cfg.config_file, bytes).map_err(|e| format!("无法写入启动器配置：{e}"))
}

pub fn find_ww_python() -> Option<PathBuf> {
    if let Some(path) = env_nonempty("WW_LAUNCHER_PYTHON") {
        return Some(PathBuf::from(path));
    }
    let mut candidates = Vec::new();
    candidates.push(crate::backend::managed_python());
    if let Some(dir) = env_nonempty("UV_TOOL_DIR") {
        candidates.push(PathBuf::from(dir).join("ww-manager").join(uv_tool_python()));
    }
    if cfg!(windows) {
        if let Some(app) = env::var_os("APPDATA").filter(|v| !v.is_empty()) {
            candidates.push(
                PathBuf::from(app)
                    .join("uv")
                    .join("tools")
                    .join("ww-manager")
                    .join("Scripts")
                    .join("python.exe"),
            );
        }
        if let Some(local) = env::var_os("LOCALAPPDATA").filter(|v| !v.is_empty()) {
            candidates.push(
                PathBuf::from(local)
                    .join("uv")
                    .join("tools")
                    .join("ww-manager")
                    .join("Scripts")
                    .join("python.exe"),
            );
        }
    }
    if let Some(home) = home_dir() {
        candidates.push(
            home.join(".local")
                .join("share")
                .join("uv")
                .join("tools")
                .join("ww-manager")
                .join(uv_tool_python()),
        );
    }
    candidates.into_iter().find(|p| p.is_file())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_multiline_env_vars_to_single_line() {
        let normalized =
            normalize_env_vars("WINEDLLOVERRIDES=n,b\n# comment\nDXVK_HUD=fps\n\nexport FOO = bar")
                .unwrap();
        assert_eq!(normalized, "WINEDLLOVERRIDES=n,b;DXVK_HUD=fps;FOO=bar");
        assert!(normalize_env_vars("NO_EQUALS").is_err());
        assert!(normalize_env_vars("BAD KEY=1").is_err());
    }
}

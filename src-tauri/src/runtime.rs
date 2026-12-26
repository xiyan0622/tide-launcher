//! Linux game runtime: dwproton installation, Wine prefix setup, and launching
//! the Windows game client through Wine. Windows keeps its native launcher in
//! ww.rs and reports `supported: false` here.

use serde::{Deserialize, Serialize};

use crate::config::LaunchSettings;
use crate::state::AppState;

pub const RUNTIME_ACTION: &str = "runtime-install";

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeStatus {
    pub supported: bool,
    pub ready: bool,
    pub proton_version: Option<String>,
    pub proton_dir: Option<String>,
    pub prefix_ready: bool,
    pub prefix_dir: String,
    pub linux_home: String,
    pub game_exe_exists: bool,
    pub missing_tools: Vec<String>,
}

#[cfg(unix)]
mod imp {
    use super::*;
    use std::env;
    use std::fs::{self, OpenOptions};
    use std::os::unix::fs::PermissionsExt;
    use std::os::unix::process::CommandExt;
    use std::path::{Path, PathBuf};
    use std::process::{Child, Command, Stdio};
    use std::thread;
    use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

    use serde_json::Value;

    use crate::process;

    const DWPROTON_RELEASE_API: &str =
        "https://dawn.wine/api/v1/repos/dawn-winery/dwproton/releases/latest";
    const DWPROTON_DOWNLOAD_BASE: &str =
        "https://dawn.wine/dawn-winery/dwproton/releases/download";
    const DWPROTON_FALLBACK_VERSION: &str = "11.0-17";
    const DEFAULT_MANGOHUD_CONFIG: &str = "fps,frametime,gpu_temp,cpu_temp";
    const DEFAULT_GAMESCOPE_ARGS: &str = "-W 1920 -H 1080 -f -F fsr";
    const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(3600);
    const SMALL_COMMAND_TIMEOUT: Duration = Duration::from_secs(120);

    extern "C" {
        fn setsid() -> i32;
    }

    #[derive(Debug)]
    pub struct SpawnedGame {
        pub child: Child,
        #[allow(dead_code)]
        pub mode: String,
    }

    pub fn expand_home(value: &str) -> PathBuf {
        let value = value.trim();
        if let Some(rest) = value.strip_prefix("~/") {
            if let Some(home) = env::var_os("HOME") {
                return PathBuf::from(home).join(rest);
            }
        }
        PathBuf::from(value)
    }

    pub fn data_home() -> PathBuf {
        env::var_os("XDG_DATA_HOME")
            .filter(|value| !value.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| {
                env::var_os("HOME")
                    .map(PathBuf::from)
                    .unwrap_or_else(|| PathBuf::from("."))
                    .join(".local")
                    .join("share")
            })
    }

    pub fn linux_home() -> PathBuf {
        env::var_os("WW_LINUX_HOME")
            .filter(|value| !value.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| data_home().join("ww-linux"))
    }

    pub fn game_log_path() -> PathBuf {
        linux_home().join("logs").join("game.log")
    }

    pub fn prefix_dir(settings: &LaunchSettings) -> PathBuf {
        if let Some(value) = env::var_os("WW_WINEPREFIX").filter(|value| !value.is_empty()) {
            return PathBuf::from(value);
        }
        if !settings.prefix_path.trim().is_empty() {
            return expand_home(&settings.prefix_path);
        }
        linux_home().join("prefix")
    }

    pub fn game_exe(game_dir: &Path) -> PathBuf {
        game_dir
            .join("Client")
            .join("Binaries")
            .join("Win64")
            .join("Client-Win64-Shipping.exe")
    }

    fn emit(log: &mut dyn FnMut(String), line: impl Into<String>) {
        log(line.into());
    }

    fn is_executable(path: &Path) -> bool {
        path.is_file()
            && path
                .metadata()
                .map(|metadata| metadata.permissions().mode() & 0o111 != 0)
                .unwrap_or(false)
    }

    fn find_in_path(name: &str) -> Option<PathBuf> {
        let path = env::var_os("PATH")?;
        for dir in env::split_paths(&path) {
            let candidate = dir.join(name);
            if is_executable(&candidate) {
                return Some(candidate);
            }
        }
        None
    }

    fn join_paths<const N: usize>(prefix: [PathBuf; N], current: Option<String>) -> String {
        let mut parts: Vec<String> = prefix
            .into_iter()
            .map(|path| path.display().to_string())
            .collect();
        if let Some(current) = current.filter(|value| !value.is_empty()) {
            parts.push(current);
        }
        parts.join(":")
    }

    fn proton_version_file(dir: &Path) -> Option<String> {
        let text = fs::read_to_string(dir.join("version")).ok()?;
        text.split_whitespace()
            .find(|token| token.starts_with("dwproton-"))
            .map(|token| {
                token
                    .trim_start_matches("dwproton-")
                    .trim_end_matches("-x86_64")
                    .to_string()
            })
    }

    fn proton_dir_version(dir: &Path) -> Option<String> {
        proton_version_file(dir).or_else(|| {
            let name = dir.file_name()?.to_str()?;
            name.strip_prefix("dwproton-")
                .map(|value| value.trim_end_matches("-x86_64").to_string())
        })
    }

    fn proton_dir_valid(dir: &Path, version: Option<&str>) -> bool {
        if !is_executable(&dir.join("files").join("bin").join("wine")) {
            return false;
        }
        match version {
            Some(expected) => proton_dir_version(dir).as_deref() == Some(expected),
            None => true,
        }
    }

    fn proton_candidates() -> Vec<PathBuf> {
        let home = linux_home();
        let mut candidates = Vec::new();
        for key in ["DWPROTON", "WW_PROTON_DIR"] {
            if let Some(value) = env::var_os(key).filter(|value| !value.is_empty()) {
                candidates.push(PathBuf::from(value));
            }
        }
        if let Ok(record) = fs::read_to_string(home.join("dwproton.path")) {
            let value = record.trim();
            if !value.is_empty() {
                candidates.push(PathBuf::from(value));
            }
        }
        if let Ok(entries) = fs::read_dir(&home) {
            let mut dirs: Vec<PathBuf> = entries
                .filter_map(Result::ok)
                .map(|entry| entry.path())
                .filter(|path| {
                    path.is_dir()
                        && path
                            .file_name()
                            .and_then(|name| name.to_str())
                            .is_some_and(|name| name.starts_with("dwproton-"))
                })
                .collect();
            dirs.sort();
            candidates.extend(dirs.into_iter().rev());
        }
        for base in [data_home().join("dwproton"), data_home().join("ww-prefix")] {
            if let Ok(entries) = fs::read_dir(base) {
                candidates.extend(
                    entries
                        .filter_map(Result::ok)
                        .map(|entry| entry.path())
                        .filter(|path| {
                            path.file_name()
                                .and_then(|name| name.to_str())
                                .is_some_and(|name| name.starts_with("dwproton-"))
                        }),
                );
            }
        }
        candidates
    }

    fn find_installed_proton(
        custom_dir: Option<&Path>,
        version: Option<&str>,
    ) -> Option<(PathBuf, String)> {
        if let Some(dir) = custom_dir {
            if proton_dir_valid(dir, version) {
                return Some((
                    dir.to_path_buf(),
                    proton_dir_version(dir).unwrap_or_default(),
                ));
            }
        }
        for candidate in proton_candidates() {
            if proton_dir_valid(&candidate, version) {
                if let Some(found) = proton_dir_version(&candidate) {
                    return Some((candidate, found));
                }
            }
        }
        None
    }

    fn configured_proton(settings: &LaunchSettings) -> Option<(PathBuf, String)> {
        let requested = settings.proton_version.trim();
        let custom_dir = if settings.proton_dir.trim().is_empty() {
            None
        } else {
            Some(expand_home(&settings.proton_dir))
        };
        let version_filter = if requested.is_empty() || requested.eq_ignore_ascii_case("latest") {
            None
        } else {
            Some(requested)
        };
        find_installed_proton(custom_dir.as_deref(), version_filter)
    }

    fn prefix_ready(prefix: &Path) -> bool {
        prefix.join("system.reg").is_file()
            && prefix
                .join("drive_c/windows/system32/kernel32.dll")
                .is_file()
    }

    fn missing_tools() -> Vec<String> {
        ["curl", "tar", "sha512sum"]
            .into_iter()
            .filter(|tool| find_in_path(tool).is_none())
            .map(ToString::to_string)
            .collect()
    }

    pub fn status(settings: &LaunchSettings, game_dir: Option<&Path>) -> RuntimeStatus {
        let installed = configured_proton(settings);
        let prefix = prefix_dir(settings);
        let prefix_ok = prefix_ready(&prefix);
        let game_ok = game_dir.is_some_and(|dir| game_exe(dir).is_file());
        RuntimeStatus {
            supported: true,
            ready: installed.is_some() && prefix_ok,
            proton_version: installed.as_ref().map(|(_, version)| version.clone()),
            proton_dir: installed
                .as_ref()
                .map(|(dir, _)| dir.display().to_string()),
            prefix_ready: prefix_ok,
            prefix_dir: prefix.display().to_string(),
            linux_home: linux_home().display().to_string(),
            game_exe_exists: game_ok,
            missing_tools: missing_tools(),
        }
    }

    pub fn parse_env_vars(raw: &str) -> Result<Vec<(String, String)>, String> {
        let mut values = Vec::new();
        for (index, raw_line) in raw.split(['\n', ';']).enumerate() {
            let line = raw_line.trim();
            if line.is_empty() || line.starts_with('#') {
                continue;
            }
            let line = line.strip_prefix("export ").unwrap_or(line);
            let Some((key, value)) = line.split_once('=') else {
                return Err(format!("环境变量第 {} 项缺少 '='：{line}", index + 1));
            };
            let key = key.trim();
            if key.is_empty()
                || key.contains(char::is_whitespace)
                || key.contains('\0')
                || !key
                    .chars()
                    .all(|ch| ch.is_ascii_alphanumeric() || ch == '_')
            {
                return Err(format!("环境变量名无效：{key}"));
            }
            values.push((key.to_string(), value.trim().to_string()));
        }
        Ok(values)
    }

    fn parse_resolution(raw: &str) -> Result<Option<(u32, u32)>, String> {
        let raw = raw.trim();
        if raw.is_empty() {
            return Ok(None);
        }
        let (width, height) = raw
            .split_once(['x', 'X'])
            .ok_or_else(|| format!("分辨率格式应为 1920x1080：{raw}"))?;
        let width: u32 = width
            .trim()
            .parse()
            .map_err(|_| format!("分辨率宽度无效：{raw}"))?;
        let height: u32 = height
            .trim()
            .parse()
            .map_err(|_| format!("分辨率高度无效：{raw}"))?;
        if width == 0 || height == 0 {
            return Err(format!("分辨率必须大于 0：{raw}"));
        }
        Ok(Some((width, height)))
    }

    fn shell_split(raw: &str) -> Vec<String> {
        let mut args = Vec::new();
        let mut current = String::new();
        let mut quote: Option<char> = None;
        let mut chars = raw.chars().peekable();
        while let Some(ch) = chars.next() {
            match ch {
                '\'' | '"' if quote == Some(ch) => quote = None,
                '\'' | '"' if quote.is_none() => quote = Some(ch),
                '\\' if quote != Some('\'') => {
                    if let Some(next) = chars.next() {
                        current.push(next);
                    }
                }
                ch if ch.is_whitespace() && quote.is_none() => {
                    if !current.is_empty() {
                        args.push(std::mem::take(&mut current));
                    }
                }
                other => current.push(other),
            }
        }
        if !current.is_empty() {
            args.push(current);
        }
        args
    }

    fn cancelled(state: Option<&AppState>) -> bool {
        state.map(|s| s.is_cancelled()).unwrap_or(false)
    }

    fn check_cancel(state: Option<&AppState>) -> Result<(), String> {
        if cancelled(state) {
            Err("已取消".to_string())
        } else {
            Ok(())
        }
    }

    fn run_capture(
        cmd: Command,
        timeout: Duration,
        state: Option<&AppState>,
    ) -> Result<process::Captured, String> {
        match state {
            Some(state) => process::capture_cancellable(cmd, timeout, state),
            None => process::capture(cmd, timeout),
        }
    }

    fn curl_output(args: &[&str], state: Option<&AppState>) -> Result<String, String> {
        let mut cmd = Command::new("curl");
        cmd.args(args).stdin(Stdio::null());
        let captured = run_capture(cmd, SMALL_COMMAND_TIMEOUT, state)
            .map_err(|error| format!("无法执行 curl：{error}"))?;
        if captured.exit_code != 0 {
            return Err(if captured.stderr.trim().is_empty() {
                format!("curl 退出码 {}", captured.exit_code)
            } else {
                captured.stderr.trim().to_string()
            });
        }
        Ok(captured.stdout.trim().to_string())
    }

    fn latest_proton_version(state: Option<&AppState>) -> Result<String, String> {
        let body = curl_output(
            &[
                "-fsSL",
                "--connect-timeout",
                "20",
                "--max-time",
                "60",
                DWPROTON_RELEASE_API,
            ],
            state,
        )?;
        let value: Value = serde_json::from_str(&body)
            .map_err(|error| format!("解析 dwproton 发布信息失败：{error}"))?;
        let tag = value
            .get("tag_name")
            .and_then(Value::as_str)
            .ok_or_else(|| "dwproton 发布信息缺少 tag_name".to_string())?;
        let version = tag.trim().trim_start_matches("dwproton-");
        if version.is_empty()
            || !version
                .chars()
                .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '-'))
            || !version.starts_with(|ch: char| ch.is_ascii_digit())
        {
            return Err(format!("无法识别的 dwproton 版本号：{tag}"));
        }
        Ok(version.to_string())
    }

    fn resolve_proton_version(
        settings: &LaunchSettings,
        state: Option<&AppState>,
        log: &mut dyn FnMut(String),
    ) -> Result<String, String> {
        let requested = env::var("WW_DWPROTON_VERSION")
            .ok()
            .filter(|value| !value.trim().is_empty())
            .unwrap_or_else(|| settings.proton_version.trim().to_string());
        let requested = requested.trim();
        if !requested.is_empty() && !requested.eq_ignore_ascii_case("latest") {
            let version = requested.trim_start_matches("dwproton-");
            return Ok(version.trim_end_matches("-x86_64").to_string());
        }
        match latest_proton_version(state) {
            Ok(version) => Ok(version),
            Err(error) => {
                let fallback = find_installed_proton(None, None)
                    .map(|(_, version)| version)
                    .filter(|version| !version.is_empty())
                    .unwrap_or_else(|| DWPROTON_FALLBACK_VERSION.to_string());
                emit(
                    &mut *log,
                    format!("无法获取 dwproton 最新版本（{error}），改用 {fallback}"),
                );
                Ok(fallback)
            }
        }
    }

    fn require_tool(name: &str) -> Result<(), String> {
        if find_in_path(name).is_some() {
            Ok(())
        } else {
            Err(format!(
                "缺少系统命令 {name}，请先用系统包管理器安装后重试"
            ))
        }
    }

    fn download_file(
        url: &str,
        destination: &Path,
        state: Option<&AppState>,
        log: &mut dyn FnMut(String),
    ) -> Result<(), String> {
        if let Some(parent) = destination.parent() {
            fs::create_dir_all(parent)
                .map_err(|error| format!("无法创建下载目录 {}：{error}", parent.display()))?;
        }
        let part = destination.with_extension(format!(
            "{}.part",
            destination
                .extension()
                .and_then(|value| value.to_str())
                .unwrap_or("download")
        ));
        emit(&mut *log, format!("下载 {url}"));
        let mut cmd = Command::new("curl");
        cmd.args([
            "-fsSL",
            "--retry",
            "5",
            "--retry-delay",
            "3",
            "--retry-all-errors",
            "--connect-timeout",
            "20",
            "--speed-limit",
            "1024",
            "--speed-time",
            "60",
            "-o",
        ])
        .arg(&part)
        .arg(url)
        .stdin(Stdio::null());
        let captured = match run_capture(cmd, DOWNLOAD_TIMEOUT, state) {
            Ok(captured) => captured,
            Err(error) => {
                let _ = fs::remove_file(&part);
                return Err(format!("下载失败：{error}"));
            }
        };
        if captured.exit_code != 0 {
            let _ = fs::remove_file(&part);
            let detail = if captured.stderr.trim().is_empty() {
                format!("退出码 {}", captured.exit_code)
            } else {
                captured.stderr.trim().to_string()
            };
            return Err(format!("下载失败：{detail}"));
        }
        fs::rename(&part, destination)
            .map_err(|error| format!("无法写入 {}：{error}", destination.display()))
    }

    fn sha512_of(path: &Path, state: Option<&AppState>) -> Result<String, String> {
        let mut cmd = Command::new("sha512sum");
        cmd.arg(path).stdin(Stdio::null());
        let output = run_capture(cmd, SMALL_COMMAND_TIMEOUT, state)
            .map_err(|error| format!("无法执行 sha512sum：{error}"))?;
        if output.exit_code != 0 {
            return Err(format!(
                "sha512sum 计算失败：{}",
                output.stderr.trim()
            ));
        }
        Ok(output
            .stdout
            .split_whitespace()
            .next()
            .unwrap_or("")
            .to_ascii_lowercase())
    }

    fn published_sha512(url: &str, state: Option<&AppState>) -> Option<String> {
        let filename = url.rsplit('/').next()?;
        let checksum_url = format!("{}/{filename}.sha512sum", url.rsplit_once('/')?.0);
        let body = curl_output(
            &[
                "-fsSL",
                "--connect-timeout",
                "20",
                "--max-time",
                "60",
                &checksum_url,
            ],
            state,
        )
        .ok()?;
        let checksum = body.split_whitespace().next()?.to_ascii_lowercase();
        (checksum.len() == 128 && checksum.chars().all(|ch| ch.is_ascii_hexdigit()))
            .then_some(checksum)
    }

    fn write_proton_record(dir: &Path) {
        let home = linux_home();
        if fs::create_dir_all(&home).is_ok() {
            let _ = fs::write(home.join("dwproton.path"), format!("{}\n", dir.display()));
        }
    }

    fn ensure_proton(
        version: &str,
        custom_dir: Option<&Path>,
        state: Option<&AppState>,
        log: &mut dyn FnMut(String),
    ) -> Result<PathBuf, String> {
        if let Some((dir, _)) = find_installed_proton(custom_dir, Some(version)) {
            emit(
                &mut *log,
                format!("复用已安装的 dwproton {version}：{}", dir.display()),
            );
            write_proton_record(&dir);
            return Ok(dir);
        }
        let home = linux_home();
        let asset = format!("dwproton-{version}-x86_64");
        let target = home.join(&asset);
        if is_executable(&target.join("files").join("bin").join("wine")) {
            write_proton_record(&target);
            return Ok(target);
        }
        let archive = home.join("downloads").join(format!("{asset}.tar.xz"));
        let url = env::var("WW_DWPROTON_URL")
            .ok()
            .filter(|value| !value.trim().is_empty())
            .unwrap_or_else(|| format!("{DWPROTON_DOWNLOAD_BASE}/dwproton-{version}/{asset}.tar.xz"));
        if !archive.is_file() {
            download_file(&url, &archive, state, log)?;
        }
        check_cancel(state)?;
        let expected = env::var("WW_DWPROTON_SHA512")
            .ok()
            .filter(|value| !value.trim().is_empty())
            .map(|value| value.trim().to_ascii_lowercase())
            .or_else(|| published_sha512(&url, state));
        if let Some(expected) = expected {
            let actual = sha512_of(&archive, state)?;
            if actual != expected {
                let _ = fs::remove_file(&archive);
                return Err("dwproton 校验失败，已删除下载文件".into());
            }
            emit(&mut *log, "dwproton SHA512 校验通过");
        } else {
            emit(&mut *log, "警告：未取到 dwproton 官方 SHA512，跳过校验");
        }
        check_cancel(state)?;
        emit(&mut *log, "解压 dwproton");
        let mut cmd = Command::new("tar");
        cmd.arg("-xJf")
            .arg(&archive)
            .arg("-C")
            .arg(&home)
            .stdin(Stdio::null());
        let unpacked = run_capture(cmd, DOWNLOAD_TIMEOUT, state)
            .map_err(|error| format!("无法执行 tar：{error}"))?;
        if unpacked.exit_code != 0 {
            return Err(format!("解压 dwproton 失败：{}", archive.display()));
        }
        if !is_executable(&target.join("files").join("bin").join("wine")) {
            return Err(format!(
                "解压后找不到 {}",
                target.join("files/bin/wine").display()
            ));
        }
        write_proton_record(&target);
        Ok(target)
    }

    fn base_runtime_env(proton: &Path) -> Vec<(String, String)> {
        let lib = proton.join("files/lib");
        let lib86 = lib.join("x86_64-linux-gnu");
        let wine_lib = lib.join("wine");
        let vkd3d_lib = lib.join("vkd3d");
        vec![
            ("WINEARCH".into(), "wow64".into()),
            (
                "LD_LIBRARY_PATH".into(),
                join_paths([lib.clone(), lib86], env::var("LD_LIBRARY_PATH").ok()),
            ),
            (
                "WINEDLLPATH".into(),
                join_paths([vkd3d_lib, wine_lib], env::var("WINEDLLPATH").ok()),
            ),
            ("WINEDEBUG".into(), "fixme-all".into()),
            (
                "GST_PLUGIN_SYSTEM_PATH_1_0".into(),
                lib.join("x86_64-linux-gnu/gstreamer-1.0")
                    .display()
                    .to_string(),
            ),
        ]
    }

    fn wineboot_log_path() -> PathBuf {
        linux_home().join("logs").join("wineboot.log")
    }

    fn run_logged(
        program: &Path,
        args: &[String],
        envs: &[(String, String)],
        log_path: &Path,
        timeout: Duration,
        state: Option<&AppState>,
    ) -> Result<bool, String> {
        if let Some(parent) = log_path.parent() {
            fs::create_dir_all(parent).map_err(|error| format!("无法创建日志目录：{error}"))?;
        }
        let log_file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(log_path)
            .map_err(|error| format!("无法写入日志 {}：{error}", log_path.display()))?;
        let stderr = log_file
            .try_clone()
            .map_err(|error| format!("无法复制日志句柄：{error}"))?;
        let mut command = Command::new(program);
        command
            .args(args)
            .envs(envs.iter().cloned())
            .stdin(Stdio::null())
            .stdout(Stdio::from(log_file))
            .stderr(Stdio::from(stderr));
        let mut child = command
            .spawn()
            .map_err(|error| format!("无法执行 {}：{error}", program.display()))?;
        let pid = child.id();
        if let Some(state) = state {
            if !state.register_child(pid) {
                process::terminate_process_tree(pid);
                let _ = child.wait();
                return Err("已取消".to_string());
            }
        }
        let started = Instant::now();
        let result = loop {
            match child.try_wait() {
                Ok(Some(status)) => break Ok(status.success()),
                Ok(None) => {}
                Err(_) => break Ok(false),
            }
            if cancelled(state) {
                process::terminate_process_tree(pid);
                let _ = child.wait();
                break Err("已取消".to_string());
            }
            if started.elapsed() >= timeout {
                process::terminate_process_tree(pid);
                let _ = child.wait();
                break Err(format!(
                    "{} 超时（{} 秒），日志：{}",
                    program.display(),
                    timeout.as_secs(),
                    log_path.display()
                ));
            }
            thread::sleep(Duration::from_millis(50));
        };
        if let Some(state) = state {
            state.clear_child(pid);
        }
        result
    }

    fn copy_overwrite(source: &Path, destination: &Path) -> Result<bool, String> {
        if !source.is_file() {
            return Ok(false);
        }
        if let Some(parent) = destination.parent() {
            fs::create_dir_all(parent)
                .map_err(|error| format!("无法创建目录 {}：{error}", parent.display()))?;
        }
        let _ = fs::remove_file(destination);
        fs::copy(source, destination).map_err(|error| {
            format!(
                "无法复制 {} 到 {}：{error}",
                source.display(),
                destination.display()
            )
        })?;
        Ok(true)
    }

    fn link_or_copy(source: &Path, destination: &Path) {
        if !source.is_file() {
            return;
        }
        if let Some(parent) = destination.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let _ = fs::remove_file(destination);
        if std::os::unix::fs::symlink(source, destination).is_err() {
            let _ = fs::copy(source, destination);
        }
    }

    fn install_prefix_libraries(proton: &Path, prefix: &Path, log: &mut dyn FnMut(String)) {
        let windows = prefix.join("drive_c/windows");
        for (arch, dest) in [("x86_64-windows", "system32"), ("i386-windows", "syswow64")] {
            let dest_dir = windows.join(dest);
            for dll in ["dxgi", "d3d11"] {
                let source = proton
                    .join("files/lib/wine/dxvk")
                    .join(arch)
                    .join(format!("{dll}.dll"));
                if let Err(error) = copy_overwrite(&source, &dest_dir.join(format!("{dll}.dll")))
                {
                    emit(&mut *log, format!("警告：复制 {dll}.dll 失败：{error}"));
                }
            }
            for dll in ["d3d12", "d3d12core"] {
                let source = proton
                    .join("files/lib/wine/vkd3d-proton")
                    .join(arch)
                    .join(format!("{dll}.dll"));
                let _ = copy_overwrite(&source, &dest_dir.join(format!("{dll}.dll")));
            }
            let nvapi = proton.join("files/lib/wine/nvapi").join(arch);
            if let Ok(entries) = fs::read_dir(&nvapi) {
                for entry in entries.filter_map(Result::ok) {
                    let path = entry.path();
                    if path.extension().and_then(|value| value.to_str()) == Some("dll") {
                        if let Some(name) = path.file_name() {
                            let _ = copy_overwrite(&path, &dest_dir.join(name));
                        }
                    }
                }
            }
            for dll in ["icuin68", "icuuc68", "icudt68"] {
                let source = proton
                    .join("files/lib/wine/icu")
                    .join(arch)
                    .join(format!("{dll}.dll"));
                let _ = copy_overwrite(&source, &dest_dir.join(format!("{dll}.dll")));
            }
        }
        let mut ngx_found = false;
        for dir in [
            PathBuf::from("/usr/lib/nvidia/wine"),
            PathBuf::from("/usr/lib64/nvidia/wine"),
            PathBuf::from("/usr/lib/x86_64-linux-gnu/nvidia/wine"),
        ] {
            if dir.join("nvngx.dll").is_file() {
                for dll in ["nvngx", "_nvngx"] {
                    let _ = copy_overwrite(
                        &dir.join(format!("{dll}.dll")),
                        &windows.join("system32").join(format!("{dll}.dll")),
                    );
                }
                emit(&mut *log, format!("NGX 运行时已安装：{}", dir.display()));
                ngx_found = true;
                break;
            }
        }
        if !ngx_found {
            emit(
                &mut *log,
                "提示：未找到驱动自带 nvngx.dll，DLSS 相关选项可能不显示",
            );
        }
        let component = linux_home().join("component").join("riched20.dll");
        if component.is_file() {
            let _ = copy_overwrite(
                &component,
                &windows.join("system32").join("riched20.dll"),
            );
            emit(&mut *log, "riched20 补丁组件已应用");
        } else {
            let stock = proton.join("files/lib/wine/x86_64-windows/riched20.dll");
            let _ = copy_overwrite(&stock, &windows.join("system32").join("riched20.dll"));
            emit(
                &mut *log,
                "警告：未提供 riched20 补丁组件，登录协议文本可能乱码",
            );
        }
    }

    fn install_prefix_fonts(proton: &Path, prefix: &Path, log: &mut dyn FnMut(String)) {
        let source = proton.join("files/share/fonts");
        let Ok(entries) = fs::read_dir(&source) else {
            emit(&mut *log, "提示：dwproton 未携带字体目录，跳过字体链接");
            return;
        };
        let dest = prefix.join("drive_c/windows/Fonts");
        if let Err(error) = fs::create_dir_all(&dest) {
            emit(&mut *log, format!("警告：无法创建字体目录：{error}"));
            return;
        }
        let mut linked = 0usize;
        for entry in entries.filter_map(Result::ok) {
            let path = entry.path();
            if path.is_file() {
                if let Some(name) = path.file_name() {
                    link_or_copy(&path, &dest.join(name));
                    linked += 1;
                }
            }
        }
        emit(&mut *log, format!("字体已链接：{linked} 个"));
    }

    fn prefix_env(proton: &Path, prefix: &Path) -> Vec<(String, String)> {
        let mut envs = base_runtime_env(proton);
        envs.push(("WINEPREFIX".into(), prefix.display().to_string()));
        envs.push((
            "LANG".into(),
            env::var("LANG").unwrap_or_else(|_| "zh_CN.UTF-8".into()),
        ));
        envs.push((
            "LC_ALL".into(),
            env::var("LC_ALL").unwrap_or_else(|_| "zh_CN.UTF-8".into()),
        ));
        envs
    }

    fn init_prefix(
        proton: &Path,
        prefix: &Path,
        state: Option<&AppState>,
        log: &mut dyn FnMut(String),
    ) -> Result<(), String> {
        let envs = prefix_env(proton, prefix);
        if prefix_ready(prefix) {
            emit(&mut *log, format!("prefix 已就绪：{}", prefix.display()));
        } else {
            if prefix.exists() {
                let backup = prefix.with_file_name(format!(
                    "{}.incomplete-{}",
                    prefix
                        .file_name()
                        .and_then(|name| name.to_str())
                        .unwrap_or("prefix"),
                    SystemTime::now()
                        .duration_since(UNIX_EPOCH)
                        .map(|duration| duration.as_secs())
                        .unwrap_or(0)
                ));
                fs::rename(prefix, &backup)
                    .map_err(|error| format!("无法移走残缺 prefix 到 {}：{error}", backup.display()))?;
                emit(
                    &mut *log,
                    format!("残缺 prefix 已移到 {}", backup.display()),
                );
            }
            fs::create_dir_all(prefix)
                .map_err(|error| format!("无法创建 prefix 目录 {}：{error}", prefix.display()))?;
            emit(&mut *log, format!("初始化 prefix：{}", prefix.display()));
            let wine = proton.join("files/bin/wine");
            let log_path = wineboot_log_path();
            let ok = run_logged(
                &wine,
                &["wineboot.exe".to_string(), "-i".to_string()],
                &envs,
                &log_path,
                Duration::from_secs(120),
                state,
            )?;
            if !ok {
                return Err(format!("wineboot 失败，详见 {}", log_path.display()));
            }
            let wineserver = proton.join("files/bin/wineserver");
            if is_executable(&wineserver) {
                let _ = run_logged(
                    &wineserver,
                    &["-w".to_string()],
                    &envs,
                    &log_path,
                    Duration::from_secs(30),
                    state,
                );
            }
            if !prefix_ready(prefix) {
                return Err(format!(
                    "wineboot 后 prefix 仍不完整，日志：{}",
                    log_path.display()
                ));
            }
        }
        install_prefix_libraries(proton, prefix, log);
        install_prefix_fonts(proton, prefix, log);
        if linux_home().join("component/riched20.dll").is_file() {
            let _ = run_logged(
                &proton.join("files/bin/wine"),
                &[
                    "reg.exe".into(),
                    "add".into(),
                    r"HKCU\Software\Wine\AppDefaults\Client-Win64-Shipping.exe\DllOverrides".into(),
                    "/v".into(),
                    "riched20".into(),
                    "/t".into(),
                    "REG_SZ".into(),
                    "/d".into(),
                    "n,b".into(),
                    "/f".into(),
                ],
                &envs,
                &wineboot_log_path(),
                Duration::from_secs(15),
                state,
            );
        }
        emit(&mut *log, format!("prefix 配置完成：{}", prefix.display()));
        Ok(())
    }

    fn verify_prefix(proton: &Path, prefix: &Path, log: &mut dyn FnMut(String)) -> Result<(), String> {
        let mut missing = Vec::new();
        for (arch, dest) in [("x86_64-windows", "system32"), ("i386-windows", "syswow64")] {
            let dest_dir = prefix.join("drive_c/windows").join(dest);
            let required = [
                ("dxvk", "dxgi.dll"),
                ("dxvk", "d3d11.dll"),
                ("vkd3d-proton", "d3d12.dll"),
                ("vkd3d-proton", "d3d12core.dll"),
                ("icu", "icuin68.dll"),
                ("icu", "icuuc68.dll"),
                ("icu", "icudt68.dll"),
            ];
            for (source_dir, dll) in required {
                let target = dest_dir.join(dll);
                if target.is_file() {
                    continue;
                }
                let source = proton
                    .join("files/lib/wine")
                    .join(source_dir)
                    .join(arch)
                    .join(dll);
                if !copy_overwrite(&source, &target).unwrap_or(false) {
                    missing.push(format!("{dest}/{dll}"));
                }
            }
        }
        if missing.is_empty() {
            emit(&mut *log, "prefix 关键 DLL 自检通过");
            Ok(())
        } else {
            Err(format!("prefix 自检缺少：{}", missing.join(", ")))
        }
    }

    pub fn setup(
        settings: &LaunchSettings,
        game_dir: &Path,
        state: Option<&AppState>,
        log: &mut dyn FnMut(String),
    ) -> Result<RuntimeStatus, String> {
        if !game_dir.exists() {
            return Err(format!("游戏目录不存在：{}", game_dir.display()));
        }
        if !game_exe(game_dir).is_file() {
            return Err(format!(
                "找不到游戏主程序：{}",
                game_exe(game_dir).display()
            ));
        }
        let prefix = prefix_dir(settings);
        emit(&mut *log, format!("游戏目录：{}", game_dir.display()));
        emit(
            &mut *log,
            format!("运行环境目录：{}", linux_home().display()),
        );
        for tool in ["curl", "tar", "sha512sum"] {
            require_tool(tool)?;
        }
        check_cancel(state)?;
        let version = resolve_proton_version(settings, state, log)?;
        emit(&mut *log, format!("解析 dwproton 版本：{version}"));
        let custom_dir = if settings.proton_dir.trim().is_empty() {
            None
        } else {
            Some(expand_home(&settings.proton_dir))
        };
        let proton = ensure_proton(&version, custom_dir.as_deref(), state, log)?;
        check_cancel(state)?;
        init_prefix(&proton, &prefix, state, log)?;
        verify_prefix(&proton, &prefix, log)?;
        emit(&mut *log, "Linux 运行环境安装完成");
        Ok(status(settings, Some(game_dir)))
    }

    fn launch_env(
        settings: &LaunchSettings,
        game_dir: &Path,
        tier: Option<&str>,
        log: &mut dyn FnMut(String),
    ) -> Result<Vec<(String, String)>, String> {
        let home = linux_home();
        let logs = home.join("logs");
        let cache = home.join("cache");
        fs::create_dir_all(&logs).map_err(|error| format!("无法创建日志目录：{error}"))?;
        fs::create_dir_all(&cache).map_err(|error| format!("无法创建缓存目录：{error}"))?;
        let prefix = prefix_dir(settings);
        let mut envs = vec![
            ("WINEPREFIX".into(), prefix.display().to_string()),
            ("WW_GAME_DIR".into(), game_dir.display().to_string()),
            ("WW_LINUX_HOME".into(), home.display().to_string()),
            ("WW_TIER".into(), tier.unwrap_or("hd").to_string()),
            ("WINEARCH".into(), "wow64".into()),
            ("DXVK_ENABLE_NVAPI".into(), "1".into()),
            (
                "WINEDLLOVERRIDES".into(),
                "dxgi,d3d11=n,b;d3d12,d3d12core=n;nvapi,nvapi64=n;dcomp=".into(),
            ),
            (
                "WINE_GST_REGISTRY_DIR".into(),
                home.join("gstreamer-1.0").display().to_string(),
            ),
            ("DXVK_LOG_PATH".into(), logs.display().to_string()),
            ("DXVK_STATE_CACHE_PATH".into(), cache.display().to_string()),
            (
                "VKD3D_SHADER_CACHE_PATH".into(),
                cache.display().to_string(),
            ),
        ];
        if let Some(proton) = configured_proton(settings).map(|(dir, _)| dir) {
            for (key, value) in base_runtime_env(&proton) {
                if key == "WINEDEBUG" {
                    continue;
                }
                envs.push((key, value));
            }
        }
        if settings.fps_overlay {
            let mangohud_available = find_in_path("mangohud").is_some()
                || env::var_os("HOME")
                    .map(PathBuf::from)
                    .is_some_and(|home| home.join(".local/share/mangohud").is_dir());
            if mangohud_available {
                envs.push(("MANGOHUD".into(), "1".into()));
                envs.push((
                    "MANGOHUD_CONFIG".into(),
                    env::var("MANGOHUD_CONFIG")
                        .ok()
                        .filter(|value| !value.is_empty())
                        .unwrap_or_else(|| DEFAULT_MANGOHUD_CONFIG.into()),
                ));
                if let Some(home) = env::var_os("HOME").map(PathBuf::from) {
                    let layer_dir = home.join(".local/share/mangohud/implicit_layer.d");
                    if layer_dir.is_dir() {
                        envs.push((
                            "VK_ADD_IMPLICIT_LAYER_PATH".into(),
                            join_paths([layer_dir], env::var("VK_ADD_IMPLICIT_LAYER_PATH").ok()),
                        ));
                    }
                    let config_file = home.join(".config/MangoHud/MangoHud.conf");
                    if config_file.is_file() {
                        envs.push((
                            "MANGOHUD_CONFIGFILE".into(),
                            config_file.display().to_string(),
                        ));
                    }
                }
            } else {
                emit(
                    &mut *log,
                    "提示：未安装 MangoHud，改用 DXVK_HUD=fps 显示帧率",
                );
                envs.push(("DXVK_HUD".into(), "fps".into()));
            }
        }
        for (key, value) in parse_env_vars(&settings.env_vars)? {
            envs.push((key, value));
        }
        Ok(envs)
    }

    fn build_native_command(
        proton: &Path,
        game_dir: &Path,
        settings: &LaunchSettings,
        tier: &str,
        log: &mut dyn FnMut(String),
    ) -> Result<(String, Vec<String>), String> {
        let exe = game_exe(game_dir);
        if !exe.is_file() {
            return Err(format!("找不到游戏主程序：{}", exe.display()));
        }
        let wine = proton.join("files/bin/wine");
        if !is_executable(&wine) {
            return Err(format!("找不到 dwproton wine：{}", wine.display()));
        }
        let mut game_args = vec![format!("-krqlv={tier}")];
        if let Some((width, height)) = parse_resolution(&settings.resolution)? {
            game_args.push(format!("-ResX={width}"));
            game_args.push(format!("-ResY={height}"));
        }
        if settings.fullscreen {
            game_args.push("-fullscreen".into());
        }
        game_args.extend(shell_split(&settings.extra_args));
        let mut command: Vec<String> = vec![
            wine.display().to_string(),
            "./Client-Win64-Shipping.exe".into(),
        ];
        command.extend(game_args);
        if settings.gamescope {
            if let Some(gamescope) = find_in_path("gamescope") {
                let mut wrapped = vec![gamescope.display().to_string()];
                wrapped.extend(shell_split(DEFAULT_GAMESCOPE_ARGS));
                wrapped.push("--".into());
                wrapped.extend(command);
                command = wrapped;
            } else {
                emit(&mut *log, "警告：未安装 gamescope，已忽略 Gamescope 封装");
            }
        }
        if settings.gamemode {
            if let Some(gamemoderun) = find_in_path("gamemoderun") {
                command.insert(0, gamemoderun.display().to_string());
            } else {
                emit(&mut *log, "警告：未安装 gamemode，已忽略 GameMode");
            }
        }
        Ok((command.remove(0), command))
    }

    pub fn launch(
        settings: &LaunchSettings,
        game_dir: &Path,
        tier: Option<&str>,
        log: &mut dyn FnMut(String),
    ) -> Result<SpawnedGame, String> {
        if !game_dir.is_dir() {
            return Err(format!("游戏目录不存在：{}", game_dir.display()));
        }
        if !game_exe(game_dir).is_file() {
            return Err(format!("找不到游戏主程序：{}", game_exe(game_dir).display()));
        }
        let log_path = game_log_path();
        if let Some(parent) = log_path.parent() {
            fs::create_dir_all(parent).map_err(|error| format!("无法创建日志目录：{error}"))?;
        }
        let envs = launch_env(settings, game_dir, tier, log)?;
        let custom = settings.launch_command.trim();
        let (program, args, mode, working_dir) = if !custom.is_empty() {
            let mut parts = shell_split(custom);
            if parts.is_empty() {
                return Err("自定义启动命令为空".into());
            }
            let executable = parts.remove(0);
            let path = if executable.contains('/') || executable.starts_with('~') {
                expand_home(&executable)
            } else {
                find_in_path(&executable)
                    .ok_or_else(|| format!("自定义启动命令不可执行：{executable}"))?
            };
            if !is_executable(&path) {
                return Err(format!("自定义启动命令不可执行：{}", path.display()));
            }
            (
                path.display().to_string(),
                parts,
                "custom".to_string(),
                game_dir.to_path_buf(),
            )
        } else {
            let Some((proton, _)) = configured_proton(settings) else {
                return Err("未找到已安装的 dwproton，请先在启动设置或安装引导中安装 Linux 运行环境".into());
            };
            let prefix = prefix_dir(settings);
            if !prefix_ready(&prefix) {
                return Err(format!(
                    "prefix 未初始化：{}，请先在启动设置或安装引导中安装 Linux 运行环境",
                    prefix.display()
                ));
            }
            let Some(tier) = tier else {
                return Err(
                    "无法确认资源档位，请先在安装引导或 ww-manager 中选择已安装的画质档位".into(),
                );
            };
            let (program, args) = build_native_command(&proton, game_dir, settings, tier, log)?;
            let binaries = game_dir.join("Client/Binaries/Win64");
            (program, args, "native".to_string(), binaries)
        };
        let log_file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&log_path)
            .map_err(|error| format!("无法写入日志 {}：{error}", log_path.display()))?;
        let stderr = log_file
            .try_clone()
            .map_err(|error| format!("无法复制日志句柄：{error}"))?;
        let mut command = Command::new(&program);
        command
            .args(&args)
            .current_dir(&working_dir)
            .envs(envs.iter().cloned())
            .stdin(Stdio::null())
            .stdout(Stdio::from(log_file))
            .stderr(Stdio::from(stderr));
        unsafe {
            command.pre_exec(|| {
                let result = setsid();
                if result == -1 {
                    Err(std::io::Error::last_os_error())
                } else {
                    Ok(())
                }
            });
        }
        let child = command
            .spawn()
            .map_err(|error| format!("无法启动游戏：{error}"))?;
        Ok(SpawnedGame { child, mode })
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn parses_env_vars_and_rejects_bad_lines() {
            let envs =
                parse_env_vars("FOO=bar; export BAZ = hello=world\n# comment\n\nWINEDLLOVERRIDES=n,b")
                    .unwrap();
            assert_eq!(
                envs,
                vec![
                    ("FOO".into(), "bar".into()),
                    ("BAZ".into(), "hello=world".into()),
                    ("WINEDLLOVERRIDES".into(), "n,b".into()),
                ]
            );
            assert!(parse_env_vars("NO_EQUALS").is_err());
            assert!(parse_env_vars("BAD KEY=1").is_err());
        }

        #[test]
        fn parses_resolution_and_shell_args() {
            assert_eq!(parse_resolution("").unwrap(), None);
            assert_eq!(parse_resolution("1920x1080").unwrap(), Some((1920, 1080)));
            assert_eq!(parse_resolution("2560X1440").unwrap(), Some((2560, 1440)));
            assert!(parse_resolution("1920").is_err());
            assert_eq!(
                shell_split("-windowed -ResX=1920 \"-name hello world\" 'a b'"),
                vec!["-windowed", "-ResX=1920", "-name hello world", "a b"]
            );
        }

        #[test]
        fn builds_native_wine_command() {
            let root = env::temp_dir().join(format!("ww-runtime-native-{}", std::process::id()));
            let _ = fs::remove_dir_all(&root);
            let game_dir = root.join("game");
            let exe = game_exe(&game_dir);
            fs::create_dir_all(exe.parent().unwrap()).unwrap();
            fs::write(&exe, b"").unwrap();
            let proton = root.join("proton");
            fs::create_dir_all(proton.join("files/bin")).unwrap();
            let wine = proton.join("files/bin/wine");
            fs::write(&wine, b"#!/bin/sh\n").unwrap();
            fs::set_permissions(&wine, fs::Permissions::from_mode(0o755)).unwrap();
            let settings = LaunchSettings {
                gamemode: false,
                resolution: "1920x1080".into(),
                fullscreen: true,
                extra_args: "-windowed".into(),
                ..LaunchSettings::default()
            };
            let mut log = |_line: String| {};
            let (program, args) =
                build_native_command(&proton, &game_dir, &settings, "hd", &mut log).unwrap();
            assert_eq!(program, wine.display().to_string());
            assert_eq!(args[0], "./Client-Win64-Shipping.exe");
            assert_eq!(args[1], "-krqlv=hd");
            assert!(args.contains(&"-ResX=1920".to_string()));
            assert!(args.contains(&"-ResY=1080".to_string()));
            assert!(args.contains(&"-fullscreen".to_string()));
            assert!(args.contains(&"-windowed".to_string()));
            let _ = fs::remove_dir_all(&root);
        }
    }
}

#[cfg(unix)]
pub use imp::{game_exe, launch, setup, status};

#[cfg(not(unix))]
pub fn status(
    _settings: &LaunchSettings,
    _game_dir: Option<&std::path::Path>,
) -> RuntimeStatus {
    RuntimeStatus {
        supported: false,
        ready: false,
        ..RuntimeStatus::default()
    }
}

#[cfg(not(unix))]
pub fn setup(
    _settings: &LaunchSettings,
    _game_dir: &std::path::Path,
    _state: Option<&AppState>,
    _log: &mut dyn FnMut(String),
) -> Result<RuntimeStatus, String> {
    Err("Linux 运行环境只支持在 Linux 上安装。".to_string())
}

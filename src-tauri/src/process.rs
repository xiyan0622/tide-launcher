use std::ffi::OsStr;
use std::io::Read;
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

use serde::Serialize;
use tauri::{AppHandle, Emitter};

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[cfg(unix)]
extern "C" {
    fn kill(pid: i32, signal: i32) -> i32;
}

#[cfg(unix)]
const SIGTERM: i32 = 15;
#[cfg(unix)]
const SIGKILL: i32 = 9;

pub const RUN_EVENT: &str = "launcher://run-event";

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunEvent {
    pub action: String,
    pub kind: String,
    pub text: Option<String>,
    pub tone: Option<String>,
    pub stage: Option<String>,
    pub progress: Option<u8>,
}

pub fn hidden_command(program: impl AsRef<OsStr>) -> Command {
    let mut cmd = Command::new(program);
    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd.env("PYTHONUTF8", "1")
        .env("PYTHONIOENCODING", "utf-8")
        .env("PYTHONUNBUFFERED", "1")
        .env("NO_COLOR", "1")
        .env("TERM", "dumb");
    cmd
}

pub fn strip_ansi(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '\u{1b}' {
            if matches!(chars.peek(), Some('[')) {
                chars.next();
                for code in chars.by_ref() {
                    if ('@'..='~').contains(&code) {
                        break;
                    }
                }
            } else {
                chars.next();
            }
        } else if ch != '\u{feff}' {
            out.push(ch);
        }
    }
    out
}

fn classify_line(line: &str) -> &'static str {
    let trimmed = line.trim();
    let lower = trimmed.to_ascii_lowercase();
    if trimmed.starts_with("> ") {
        return "command";
    }
    if trimmed.starts_with("[完成]") || trimmed.starts_with("[成功]") {
        return "success";
    }
    if trimmed.starts_with("[失败]")
        || trimmed.starts_with("[错误]")
        || trimmed.contains("失败")
        || trimmed.contains("错误")
        || lower.contains("traceback")
        || lower.contains("exception")
        || lower.contains("error:")
    {
        return "error";
    }
    if trimmed.starts_with("[提示]")
        || trimmed.starts_with("[警告]")
        || trimmed.contains("警告")
        || lower.contains("warning")
        || trimmed.contains("更新未完成")
    {
        return "warn";
    }
    if trimmed.starts_with("[开始]") || trimmed.contains("完成") || trimmed.contains("成功") {
        return "success";
    }
    "default"
}

pub fn emit_log(app: &AppHandle, action: &str, text: impl Into<String>, tone: Option<&str>) {
    let text = text.into();
    let resolved = tone.unwrap_or_else(|| classify_line(&text)).to_string();
    let _ = app.emit(
        RUN_EVENT,
        RunEvent {
            action: action.to_string(),
            kind: "log".to_string(),
            text: Some(text),
            tone: Some(resolved),
            stage: None,
            progress: None,
        },
    );
}

pub fn emit_stage(app: &AppHandle, action: &str, stage: &str, progress: u8) {
    let _ = app.emit(
        RUN_EVENT,
        RunEvent {
            action: action.to_string(),
            kind: "stage".to_string(),
            text: None,
            tone: None,
            stage: Some(stage.to_string()),
            progress: Some(progress),
        },
    );
}

#[derive(Debug, Clone)]
pub struct Captured {
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
}

/// Bounded-output process capture for short read-only commands (status,
/// config, tasklist). Output is collected concurrently so pipes cannot block.
pub fn capture(cmd: Command, timeout: Duration) -> Result<Captured, String> {
    capture_with(cmd, timeout, None)
}

/// Like `capture`, but stops the child process tree as soon as the person
/// presses cancel, so backend installs/updates can be interrupted.
pub fn capture_cancellable(
    cmd: Command,
    timeout: Duration,
    state: &crate::state::AppState,
) -> Result<Captured, String> {
    capture_with(cmd, timeout, Some(state))
}

fn capture_with(
    mut cmd: Command,
    timeout: Duration,
    state: Option<&crate::state::AppState>,
) -> Result<Captured, String> {
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| format!("无法启动进程：{e}"))?;
    let pid = child.id();
    if let Some(state) = state {
        if !state.register_child(pid) {
            let _ = child.kill();
            let _ = child.wait();
            state.clear_child(pid);
            return Err("已取消".to_string());
        }
    }
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let out_handle = stdout.map(|mut pipe| {
        thread::spawn(move || {
            let mut bytes = Vec::new();
            let _ = pipe.read_to_end(&mut bytes);
            bytes
        })
    });
    let err_handle = stderr.map(|mut pipe| {
        thread::spawn(move || {
            let mut bytes = Vec::new();
            let _ = pipe.read_to_end(&mut bytes);
            bytes
        })
    });
    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Ok(status),
            Ok(None) => {
                if state.map(|s| s.is_cancelled()).unwrap_or(false) {
                    terminate_process_tree(pid);
                    let _ = child.kill();
                    let _ = child.wait();
                    break Err("已取消".to_string());
                }
                if Instant::now() >= deadline {
                    terminate_process_tree(pid);
                    let _ = child.kill();
                    let _ = child.wait();
                    break Err(format!(
                        "命令响应超时（{} 秒）",
                        timeout.as_secs().max(1)
                    ));
                }
                thread::sleep(Duration::from_millis(25));
            }
            Err(e) => {
                terminate_process_tree(pid);
                let _ = child.kill();
                let _ = child.wait();
                break Err(format!("读取进程状态失败：{e}"));
            }
        }
    };
    if let Some(state) = state {
        state.clear_child(pid);
    }
    let stdout = out_handle
        .and_then(|h| h.join().ok())
        .unwrap_or_default();
    let stderr = err_handle
        .and_then(|h| h.join().ok())
        .unwrap_or_default();
    let status = status?;
    if let Some(state) = state {
        if state.is_cancelled() {
            return Err("已取消".to_string());
        }
    }
    Ok(Captured {
        exit_code: status.code().unwrap_or(-1),
        stdout: String::from_utf8_lossy(&stdout).into_owned(),
        stderr: String::from_utf8_lossy(&stderr).into_owned(),
    })
}

fn process_names() -> Vec<String> {
    if let Ok(raw) = std::env::var("WW_LAUNCHER_TEST_PROCESSES") {
        let names: Vec<String> = raw
            .split(',')
            .map(|v| v.trim().to_ascii_lowercase())
            .filter(|v| !v.is_empty())
            .collect();
        if !names.is_empty() {
            return names;
        }
    }
    vec![
        "wuthering waves.exe".to_string(),
        "client-win64-shipping.exe".to_string(),
    ]
}

#[cfg(windows)]
fn parse_csv_line(line: &str) -> Vec<String> {
    let mut fields = Vec::new();
    let mut current = String::new();
    let mut quoted = false;
    for ch in line.chars() {
        match ch {
            '"' => quoted = !quoted,
            ',' if !quoted => {
                fields.push(std::mem::take(&mut current));
            }
            _ => current.push(ch),
        }
    }
    fields.push(current);
    fields
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameProcess {
    pub name: String,
    pub pid: u32,
}

#[cfg(windows)]
pub fn running_game_processes() -> Vec<GameProcess> {
    let wanted = process_names();
    let mut cmd = hidden_command("tasklist.exe");
    cmd.args(["/FO", "CSV", "/NH"]);
    let Ok(output) = cmd.output() else {
        return Vec::new();
    };
    let text = String::from_utf8_lossy(&output.stdout);
    let mut result = Vec::new();
    for line in text.lines() {
        let fields = parse_csv_line(line.trim());
        if fields.len() < 2 {
            continue;
        }
        let name = fields[0].trim().to_ascii_lowercase();
        if !wanted.contains(&name) {
            continue;
        }
        if let Ok(pid) = fields[1].trim().parse::<u32>() {
            result.push(GameProcess {
                name: fields[0].trim().to_string(),
                pid,
            });
        }
    }
    result
}

#[cfg(unix)]
fn proc_stat(pid: u32) -> Option<(char, u32)> {
    let text = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    let (_, rest) = text.rsplit_once(')')?;
    let mut fields = rest.split_whitespace();
    let state = fields.next()?.chars().next()?;
    let ppid = fields.next()?.parse().ok()?;
    Some((state, ppid))
}

#[cfg(unix)]
fn proc_cmdline_tokens(pid: u32) -> Vec<String> {
    let Ok(raw) = std::fs::read(format!("/proc/{pid}/cmdline")) else {
        return Vec::new();
    };
    raw.split(|byte| *byte == 0)
        .filter(|part| !part.is_empty())
        .map(|part| String::from_utf8_lossy(part).into_owned())
        .collect()
}

#[cfg(unix)]
fn process_display_name(token: &str) -> String {
    let cleaned = token.replace('\\', "/");
    cleaned
        .rsplit('/')
        .next()
        .unwrap_or(token)
        .to_string()
}

#[cfg(unix)]
pub fn running_game_processes() -> Vec<GameProcess> {
    let wanted = process_names();
    let own = std::process::id();
    let Ok(entries) = std::fs::read_dir("/proc") else {
        return Vec::new();
    };
    let mut result = Vec::new();
    for entry in entries.filter_map(Result::ok) {
        let Ok(pid) = entry.file_name().to_string_lossy().parse::<u32>() else {
            continue;
        };
        if pid == own {
            continue;
        }
        if let Some((state, _)) = proc_stat(pid) {
            if state == 'Z' || state == 'X' {
                continue;
            }
        }
        let tokens = proc_cmdline_tokens(pid);
        let Some(first) = tokens.first() else {
            continue;
        };
        let display = process_display_name(first);
        let lower = display.to_ascii_lowercase();
        if wanted.contains(&lower) {
            result.push(GameProcess { name: display, pid });
            continue;
        }
        if tokens.iter().any(|token| {
            let lowered = token.replace('\\', "/").to_ascii_lowercase();
            wanted.iter().any(|name| lowered.contains(name))
        }) {
            let matched = wanted
                .iter()
                .find(|name| {
                    tokens.iter().any(|token| {
                        token
                            .replace('\\', "/")
                            .to_ascii_lowercase()
                            .contains(name.as_str())
                    })
                })
                .cloned()
                .unwrap_or(lower);
            result.push(GameProcess {
                name: matched,
                pid,
            });
        }
    }
    result
}

#[cfg(unix)]
fn descendants(pid: u32) -> Vec<u32> {
    let Ok(entries) = std::fs::read_dir("/proc") else {
        return Vec::new();
    };
    let mut children: Vec<(u32, u32)> = Vec::new();
    for entry in entries.filter_map(Result::ok) {
        let Ok(candidate) = entry.file_name().to_string_lossy().parse::<u32>() else {
            continue;
        };
        if let Some((_, ppid)) = proc_stat(candidate) {
            children.push((candidate, ppid));
        }
    }
    let mut found = Vec::new();
    let mut frontier = vec![pid];
    while let Some(current) = frontier.pop() {
        for (child, ppid) in &children {
            if *ppid == current && !found.contains(child) && *child != pid {
                found.push(*child);
                frontier.push(*child);
            }
        }
    }
    found
}

/// Stop a child and every descendant it may have created. The launcher uses
/// this on close and watchdog timeouts, never for arbitrary user-named tools:
/// the pid always comes from a child process it spawned itself.
pub fn terminate_process_tree(pid: u32) {
    #[cfg(windows)]
    {
        let pid_text = pid.to_string();
        let mut cmd = hidden_command("taskkill.exe");
        cmd.args(["/PID", &pid_text, "/T", "/F"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        let Ok(mut killer) = cmd.spawn() else {
            return;
        };
        let deadline = Instant::now() + Duration::from_millis(1800);
        loop {
            match killer.try_wait() {
                Ok(Some(_)) => break,
                Ok(None) => {
                    if Instant::now() >= deadline {
                        let _ = killer.kill();
                        let _ = killer.wait();
                        break;
                    }
                    thread::sleep(Duration::from_millis(20));
                }
                Err(_) => break,
            }
        }
    }
    #[cfg(unix)]
    {
        let mut targets = descendants(pid);
        targets.push(pid);
        for target in &targets {
            unsafe {
                kill(*target as i32, SIGTERM);
            }
        }
        thread::sleep(Duration::from_millis(200));
        for target in &targets {
            unsafe {
                kill(*target as i32, SIGKILL);
            }
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KillResult {
    pub ok: bool,
    pub killed: usize,
    pub remaining: usize,
    pub message: String,
}

/// Terminate only the two known game image names. Used after explicit UI
/// confirmation; the backend never accepts arbitrary process names.
pub fn force_kill_game_processes() -> KillResult {
    let before = running_game_processes();
    if before.is_empty() {
        return KillResult {
            ok: true,
            killed: 0,
            remaining: 0,
            message: "没有正在运行的游戏进程。".to_string(),
        };
    }
    for process in &before {
        #[cfg(windows)]
        {
            let pid = process.pid.to_string();
            let mut cmd = hidden_command("taskkill.exe");
            cmd.args(["/PID", &pid, "/T", "/F"]);
            let _ = cmd.output();
        }
        #[cfg(unix)]
        {
            terminate_process_tree(process.pid);
        }
    }
    #[cfg(unix)]
    thread::sleep(Duration::from_millis(150));
    let after = running_game_processes();
    let killed = before
        .iter()
        .filter(|old| !after.iter().any(|now| now.pid == old.pid))
        .count();
    if after.is_empty() {
        KillResult {
            ok: true,
            killed,
            remaining: 0,
            message: format!("已强制结束 {killed} 个游戏进程。"),
        }
    } else {
        let names = after
            .iter()
            .map(|p| format!("{} (PID {})", p.name, p.pid))
            .collect::<Vec<_>>()
            .join("、");
        KillResult {
            ok: false,
            killed,
            remaining: after.len(),
            message: format!("仍有进程未能结束：{names}。请手动结束后重试。"),
        }
    }
}

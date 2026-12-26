//! Linux file and folder pickers backed by fixed system programs.
//!
//! Windows uses the native Win32 dialogs in backend.rs and background.rs.
//! Linux tries zenity, kdialog, then a small GTK helper through python3.

use std::path::{Path, PathBuf};
use std::process::Command;

fn find_in_path(name: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path)
        .map(|dir| dir.join(name))
        .find(|candidate| candidate.is_file())
}

fn run_picker(program: &Path, args: &[String]) -> Result<Option<PathBuf>, String> {
    let output = Command::new(program)
        .args(args)
        .output()
        .map_err(|error| format!("无法启动文件选择器 {}：{error}", program.display()))?;
    if !output.status.success() {
        if output.status.code() == Some(1) {
            return Ok(None);
        }
        let detail = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if detail.is_empty() {
            format!("文件选择器 {} 退出码 {}", program.display(), output.status)
        } else {
            format!("文件选择器失败：{detail}")
        });
    }
    let picked = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if picked.is_empty() {
        Ok(None)
    } else {
        Ok(Some(PathBuf::from(picked)))
    }
}

fn zenity_args(title: &str, folder: bool, filter_name: &str, patterns: &[String]) -> Vec<String> {
    let mut args = vec!["--file-selection".to_string(), format!("--title={title}")];
    if folder {
        args.push("--directory".to_string());
    } else if !patterns.is_empty() {
        args.push(format!("--file-filter={filter_name} | {}", patterns.join(" ")));
    }
    args
}

fn kdialog_args(title: &str, folder: bool, filter_name: &str, patterns: &[String]) -> Vec<String> {
    if folder {
        vec![
            "--getexistingdirectory".to_string(),
            ".".to_string(),
            "--title".to_string(),
            title.to_string(),
        ]
    } else {
        let filter = if patterns.is_empty() {
            "*".to_string()
        } else {
            format!("{filter_name} ({})", patterns.join(" "))
        };
        vec![
            "--getopenfilename".to_string(),
            ".".to_string(),
            filter,
            "--title".to_string(),
            title.to_string(),
        ]
    }
}

const GTK_PICKER: &str = r#"
import sys
import gi
gi.require_version("Gtk", "3.0")
from gi.repository import Gtk

mode, title = sys.argv[1], sys.argv[2]
action = Gtk.FileChooserAction.SELECT_FOLDER if mode == "folder" else Gtk.FileChooserAction.OPEN
dialog = Gtk.FileChooserDialog(title=title, action=action)
dialog.add_buttons(Gtk.STOCK_CANCEL, Gtk.ResponseType.CANCEL, Gtk.STOCK_OPEN, Gtk.ResponseType.OK)
if mode == "file" and len(sys.argv) > 3:
    file_filter = Gtk.FileFilter()
    file_filter.set_name(sys.argv[3])
    for pattern in sys.argv[4:]:
        file_filter.add_pattern(pattern)
    dialog.add_filter(file_filter)
response = dialog.run()
path = dialog.get_filename() if response == Gtk.ResponseType.OK else None
dialog.destroy()
if path:
    print(path)
"#;

fn gtk_picker(title: &str, folder: bool, filter_name: &str, patterns: &[String]) -> Result<Option<PathBuf>, String> {
    let python = find_in_path("python3")
        .or_else(|| find_in_path("python"))
        .ok_or_else(|| "未找到可用的文件选择器（zenity、kdialog 或 python3-gi），请手动输入路径。".to_string())?;
    let mut args = vec![
        "-c".to_string(),
        GTK_PICKER.to_string(),
        if folder { "folder" } else { "file" }.to_string(),
        title.to_string(),
    ];
    if !folder {
        args.push(filter_name.to_string());
        args.extend(patterns.iter().cloned());
    }
    run_picker(&python, &args)
}

fn pick(title: &str, folder: bool, filter_name: &str, patterns: &[String]) -> Result<Option<PathBuf>, String> {
    if let Some(zenity) = find_in_path("zenity") {
        return run_picker(&zenity, &zenity_args(title, folder, filter_name, patterns));
    }
    if let Some(kdialog) = find_in_path("kdialog") {
        return run_picker(&kdialog, &kdialog_args(title, folder, filter_name, patterns));
    }
    gtk_picker(title, folder, filter_name, patterns)
}

pub fn pick_folder(title: &str) -> Result<Option<PathBuf>, String> {
    pick(title, true, "", &[])
}

pub fn pick_file(title: &str, filter_name: &str, patterns: &[String]) -> Result<Option<PathBuf>, String> {
    pick(title, false, filter_name, patterns)
}

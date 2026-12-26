//! Custom local background: remember a chosen directory / image, scan its
//! images, and derive a readable launcher palette from each image.
//!
//! Settings live in the launcher's own profile dir (`background.json`).
//! Images are referenced in place (never copied); the asset-protocol scope is
//! extended at runtime to the chosen file/directory only.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::config;

pub const SUPPORTED_EXTENSIONS: [&str; 6] = ["jpg", "jpeg", "png", "webp", "gif", "bmp"];
const DEFAULT_INTERVAL_SECONDS: u64 = 15;
const MIN_INTERVAL_SECONDS: u64 = 1;
const MAX_INTERVAL_SECONDS: u64 = 86_400;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackgroundSettings {
    /// `official` (bundled scenes / fetched official pack) or `custom`.
    pub source: String,
    /// `directory` or `file` when a custom source has been chosen.
    pub custom_kind: Option<String>,
    pub custom_path: Option<String>,
    /// `interval`, `random` (a random pick on every launch) or `fixed`.
    pub rotation_mode: String,
    pub interval_seconds: u64,
    /// Last wallpaper shown in `fixed` mode (asset id or custom image path).
    pub fixed_key: Option<String>,
}

impl Default for BackgroundSettings {
    fn default() -> Self {
        Self {
            source: "official".to_string(),
            custom_kind: None,
            custom_path: None,
            rotation_mode: "interval".to_string(),
            interval_seconds: DEFAULT_INTERVAL_SECONDS,
            fixed_key: None,
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomImage {
    pub path: String,
    pub name: String,
    pub size: u64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackgroundStatus {
    pub settings: BackgroundSettings,
    pub images: Vec<CustomImage>,
}

/// Palette consumed by the launcher's CSS variables for a custom image.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WallpaperTheme {
    pub ink: String,
    pub ink1: String,
    pub ink2: String,
    pub ink3: String,
    pub panel_rgb: String,
    pub panel_strong_rgb: String,
    pub accent: String,
    pub accent_rgb: String,
    pub accent_bright: String,
    pub accent_bright_rgb: String,
    pub accent_ink: String,
    pub mist: String,
    pub mist2: String,
    pub mist3: String,
    pub mist_rgb: String,
    pub mist2_rgb: String,
    pub mist3_rgb: String,
    pub gold: String,
    pub gold_rgb: String,
    pub gold_bright: String,
    pub coral: String,
    pub coral_rgb: String,
    pub line_rgb: String,
}

fn settings_file() -> PathBuf {
    config::config_dir().join("background.json")
}

fn cache_file() -> PathBuf {
    config::config_dir().join("background-themes.json")
}

fn normalize_settings(mut settings: BackgroundSettings) -> BackgroundSettings {
    if settings.source != "official" && settings.source != "custom" {
        settings.source = "official".to_string();
    }
    if !matches!(settings.custom_kind.as_deref(), Some("directory") | Some("file"))
        || settings.custom_path.as_deref().map(str::trim).unwrap_or("").is_empty()
    {
        settings.custom_kind = None;
        settings.custom_path = None;
    }
    if settings.source == "custom" && settings.custom_kind.is_none() {
        settings.source = "official".to_string();
    }
    if !matches!(settings.rotation_mode.as_str(), "interval" | "random" | "fixed") {
        settings.rotation_mode = "interval".to_string();
    }
    settings.interval_seconds = settings
        .interval_seconds
        .clamp(MIN_INTERVAL_SECONDS, MAX_INTERVAL_SECONDS);
    settings.fixed_key = settings
        .fixed_key
        .and_then(|key| if key.trim().is_empty() { None } else { Some(key) });
    settings
}

pub fn load_settings() -> BackgroundSettings {
    let Ok(bytes) = fs::read(settings_file()) else {
        return BackgroundSettings::default();
    };
    match serde_json::from_slice::<BackgroundSettings>(&bytes) {
        Ok(settings) => normalize_settings(settings),
        Err(_) => BackgroundSettings::default(),
    }
}

fn save_settings(settings: &BackgroundSettings) -> Result<(), String> {
    let path = settings_file();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("无法创建设置目录：{error}"))?;
    }
    let text = serde_json::to_string_pretty(settings).map_err(|error| error.to_string())?;
    fs::write(&path, text).map_err(|error| format!("无法保存背景设置：{error}"))
}

fn is_supported_extension(path: &Path) -> bool {
    let Some(ext) = path.extension().and_then(|value| value.to_str()) else {
        return false;
    };
    let ext = ext.to_ascii_lowercase();
    SUPPORTED_EXTENSIONS.contains(&ext.as_str())
}

fn image_entry(path: &Path) -> Option<CustomImage> {
    let meta = fs::metadata(path).ok()?;
    if !meta.is_file() || !is_supported_extension(path) {
        return None;
    }
    Some(CustomImage {
        path: path.to_string_lossy().into_owned(),
        name: path.file_name()?.to_string_lossy().into_owned(),
        size: meta.len(),
    })
}

fn collect_images(settings: &BackgroundSettings) -> Vec<CustomImage> {
    let (Some(kind), Some(raw)) = (settings.custom_kind.as_deref(), settings.custom_path.as_deref())
    else {
        return Vec::new();
    };
    let path = PathBuf::from(raw);
    match kind {
        "file" => image_entry(&path).into_iter().collect(),
        "directory" => {
            let Ok(entries) = fs::read_dir(&path) else {
                return Vec::new();
            };
            let mut images: Vec<CustomImage> = entries
                .filter_map(|entry| entry.ok())
                .filter_map(|entry| image_entry(&entry.path()))
                .collect();
            images.sort_by(|a, b| {
                a.name
                    .to_ascii_lowercase()
                    .cmp(&b.name.to_ascii_lowercase())
            });
            images
        }
        _ => Vec::new(),
    }
}

pub fn status() -> BackgroundStatus {
    let settings = load_settings();
    let images = collect_images(&settings);
    BackgroundStatus { settings, images }
}

fn allow_scope(app: &AppHandle, kind: &str, path: &Path) {
    let scope = app.asset_protocol_scope();
    if kind == "directory" {
        let _ = scope.allow_directory(path, false);
    } else if kind == "file" {
        let _ = scope.allow_file(path);
    }
}

/// Re-allow the saved custom path at launch: runtime scope is not persisted.
pub fn allow_saved_scope(app: &AppHandle) {
    let settings = load_settings();
    if let (Some(kind), Some(raw)) = (settings.custom_kind.as_deref(), settings.custom_path.as_deref())
    {
        allow_scope(app, kind, Path::new(raw));
    }
}

pub fn pick_dir_and_apply(app: &AppHandle) -> Result<Option<BackgroundStatus>, String> {
    let Some(dir) = pick_directory()? else {
        return Ok(None);
    };
    if !dir.is_dir() {
        return Err("所选路径不是文件夹。".to_string());
    }
    let mut settings = load_settings();
    settings.custom_kind = Some("directory".to_string());
    settings.custom_path = Some(dir.to_string_lossy().into_owned());
    if collect_images(&settings).is_empty() {
        return Err(
            "所选目录里没有支持的图片（jpg / jpeg / png / webp / gif / bmp，只读取这一层）。"
                .to_string(),
        );
    }
    settings.source = "custom".to_string();
    settings.fixed_key = None;
    save_settings(&settings)?;
    allow_scope(app, "directory", &dir);
    Ok(Some(status()))
}

pub fn pick_file_and_apply(app: &AppHandle) -> Result<Option<BackgroundStatus>, String> {
    let Some(file) = pick_image()? else {
        return Ok(None);
    };
    if !file.is_file() {
        return Err("所选图片不存在。".to_string());
    }
    if !is_supported_extension(&file) {
        return Err("只支持 jpg / jpeg / png / webp / gif / bmp 图片。".to_string());
    }
    let mut settings = load_settings();
    settings.custom_kind = Some("file".to_string());
    settings.custom_path = Some(file.to_string_lossy().into_owned());
    settings.source = "custom".to_string();
    settings.fixed_key = None;
    save_settings(&settings)?;
    allow_scope(app, "file", &file);
    Ok(Some(status()))
}

pub fn clear_custom() -> Result<BackgroundStatus, String> {
    let mut settings = load_settings();
    settings.source = "official".to_string();
    settings.custom_kind = None;
    settings.custom_path = None;
    settings.fixed_key = None;
    save_settings(&settings)?;
    Ok(status())
}

pub fn set_source(source: &str) -> Result<BackgroundStatus, String> {
    let mut settings = load_settings();
    match source {
        "official" => settings.source = "official".to_string(),
        "custom" => {
            if settings.custom_kind.is_none() {
                return Err("还没有选择自定义背景的目录或图片。".to_string());
            }
            settings.source = "custom".to_string();
        }
        _ => return Err("未知的背景来源。".to_string()),
    }
    save_settings(&settings)?;
    Ok(status())
}

pub fn set_rotation(mode: &str, interval_seconds: u64) -> Result<BackgroundStatus, String> {
    if !matches!(mode, "interval" | "random" | "fixed") {
        return Err("未知的轮播模式。".to_string());
    }
    let mut settings = load_settings();
    settings.rotation_mode = mode.to_string();
    settings.interval_seconds = interval_seconds.clamp(MIN_INTERVAL_SECONDS, MAX_INTERVAL_SECONDS);
    save_settings(&settings)?;
    Ok(status())
}

pub fn set_fixed_key(key: &str) -> Result<(), String> {
    let mut settings = load_settings();
    let key = key.trim();
    settings.fixed_key = if key.is_empty() {
        None
    } else {
        Some(key.to_string())
    };
    save_settings(&settings)
}

/* ------------------------------------------------------------------------- */
/* Palette extraction                                                         */
/* ------------------------------------------------------------------------- */

fn clamp_f32(value: f32, min: f32, max: f32) -> f32 {
    value.max(min).min(max)
}

fn hsl_to_rgb(hue: f32, saturation: f32, lightness: f32) -> [u8; 3] {
    let hue = ((hue % 360.0) + 360.0) % 360.0;
    let saturation = clamp_f32(saturation, 0.0, 1.0);
    let lightness = clamp_f32(lightness, 0.0, 1.0);
    let chroma = (1.0 - (2.0 * lightness - 1.0).abs()) * saturation;
    let hp = hue / 60.0;
    let x = chroma * (1.0 - ((hp % 2.0) - 1.0).abs());
    let (r, g, b) = match hp as u32 {
        0 => (chroma, x, 0.0),
        1 => (x, chroma, 0.0),
        2 => (0.0, chroma, x),
        3 => (0.0, x, chroma),
        4 => (x, 0.0, chroma),
        _ => (chroma, 0.0, x),
    };
    let m = lightness - chroma / 2.0;
    [
        ((r + m).clamp(0.0, 1.0) * 255.0).round() as u8,
        ((g + m).clamp(0.0, 1.0) * 255.0).round() as u8,
        ((b + m).clamp(0.0, 1.0) * 255.0).round() as u8,
    ]
}

fn rgb_to_hsl(rgb: [u8; 3]) -> (f32, f32, f32) {
    let r = rgb[0] as f32 / 255.0;
    let g = rgb[1] as f32 / 255.0;
    let b = rgb[2] as f32 / 255.0;
    let max = r.max(g).max(b);
    let min = r.min(g).min(b);
    let lightness = (max + min) / 2.0;
    let delta = max - min;
    if delta < 1e-6 {
        return (0.0, 0.0, lightness);
    }
    let saturation = delta / (1.0 - (2.0 * lightness - 1.0).abs()).max(1e-6);
    let hue = if (max - r).abs() < 1e-6 {
        let mut h = ((g - b) / delta) % 6.0;
        if h < 0.0 {
            h += 6.0;
        }
        h * 60.0
    } else if (max - g).abs() < 1e-6 {
        ((b - r) / delta + 2.0) * 60.0
    } else {
        ((r - g) / delta + 4.0) * 60.0
    };
    (hue, clamp_f32(saturation, 0.0, 1.0), lightness)
}

fn relative_luminance(rgb: [u8; 3]) -> f32 {
    fn linear(channel: u8) -> f32 {
        let value = channel as f32 / 255.0;
        if value <= 0.04045 {
            value / 12.92
        } else {
            ((value + 0.055) / 1.055).powf(2.4)
        }
    }
    0.2126 * linear(rgb[0]) + 0.7152 * linear(rgb[1]) + 0.0722 * linear(rgb[2])
}

/// Pick the HSL lightness (same hue/saturation) whose WCAG luminance is closest
/// to `target`; keeps generated accents readable against the dark panels.
fn tone_at_luminance(hue: f32, saturation: f32, target: f32) -> [u8; 3] {
    let mut best = hsl_to_rgb(hue, saturation, 0.5);
    let mut best_delta = (relative_luminance(best) - target).abs();
    for step in 1..=49 {
        let candidate = hsl_to_rgb(hue, saturation, step as f32 * 0.02);
        let delta = (relative_luminance(candidate) - target).abs();
        if delta < best_delta {
            best_delta = delta;
            best = candidate;
        }
    }
    best
}

fn to_hex(rgb: [u8; 3]) -> String {
    format!("#{:02x}{:02x}{:02x}", rgb[0], rgb[1], rgb[2])
}

fn to_rgb_list(rgb: [u8; 3]) -> String {
    format!("{}, {}, {}", rgb[0], rgb[1], rgb[2])
}

fn analyze_theme(path: &Path) -> Result<WallpaperTheme, String> {
    let image = image::open(path).map_err(|error| format!("无法读取图片：{error}"))?;
    let thumb = image.thumbnail(128, 128).to_rgb8();
    let mut total = 0u64;
    let mut sums = [0u64; 3];
    let mut bins = [(0.0f32, 0.0f32, 0.0f32, 0.0f32); 18];
    for pixel in thumb.pixels() {
        let rgb = [pixel.0[0], pixel.0[1], pixel.0[2]];
        total += 1;
        for (index, value) in sums.iter_mut().enumerate() {
            *value += rgb[index] as u64;
        }
        let (hue, saturation, lightness) = rgb_to_hsl(rgb);
        if saturation >= 0.16 && lightness >= 0.08 && lightness <= 0.95 {
            let weight = saturation * (0.4 + lightness.min(0.8));
            let slot = ((hue / 360.0) * 18.0).floor() as usize % 18;
            let bin = &mut bins[slot];
            bin.0 += weight;
            bin.1 += rgb[0] as f32 * weight;
            bin.2 += rgb[1] as f32 * weight;
            bin.3 += rgb[2] as f32 * weight;
        }
    }
    if total == 0 {
        return Err("图片里没有可用的像素。".to_string());
    }
    let average = [
        (sums[0] / total) as u8,
        (sums[1] / total) as u8,
        (sums[2] / total) as u8,
    ];
    let (avg_hue, avg_sat, _) = rgb_to_hsl(average);
    let mut best = bins[0];
    for bin in bins.iter().skip(1) {
        if bin.0 > best.0 {
            best = *bin;
        }
    }
    let (accent_hue, accent_sat) = if best.0 > 0.0 {
        let raw = [
            (best.1 / best.0).round().clamp(0.0, 255.0) as u8,
            (best.2 / best.0).round().clamp(0.0, 255.0) as u8,
            (best.3 / best.0).round().clamp(0.0, 255.0) as u8,
        ];
        let (hue, saturation, _) = rgb_to_hsl(raw);
        (hue, clamp_f32(saturation.max(0.45), 0.45, 0.82))
    } else {
        let hue = if avg_sat > 0.05 { avg_hue } else { 195.0 };
        (hue, 0.42)
    };

    let accent = tone_at_luminance(accent_hue, accent_sat, 0.56);
    let accent_bright = tone_at_luminance(accent_hue, accent_sat * 0.9, 0.72);
    let accent_ink = tone_at_luminance(accent_hue, (accent_sat * 0.75).min(0.6), 0.012);

    let base_hue = if avg_sat > 0.04 { avg_hue } else { accent_hue };
    let base_sat = clamp_f32(avg_sat * 0.9, 0.18, 0.52);
    let ink = hsl_to_rgb(base_hue, base_sat, 0.045);
    let ink1 = hsl_to_rgb(base_hue, base_sat, 0.062);
    let ink2 = hsl_to_rgb(base_hue, base_sat, 0.085);
    let ink3 = hsl_to_rgb(base_hue, base_sat * 0.9, 0.12);

    let mist = hsl_to_rgb(accent_hue, 0.32, 0.96);
    let mist2 = hsl_to_rgb(accent_hue, 0.28, 0.86);
    let mist3 = hsl_to_rgb(accent_hue, 0.24, 0.72);
    let gold = hsl_to_rgb(42.0, 0.55, 0.74);
    let gold_bright = hsl_to_rgb(42.0, 0.60, 0.82);
    let coral = hsl_to_rgb(6.0, 0.90, 0.82);

    Ok(WallpaperTheme {
        ink: to_hex(ink),
        ink1: to_hex(ink1),
        ink2: to_hex(ink2),
        ink3: to_hex(ink3),
        panel_rgb: to_rgb_list(ink1),
        panel_strong_rgb: to_rgb_list(ink2),
        accent: to_hex(accent),
        accent_rgb: to_rgb_list(accent),
        accent_bright: to_hex(accent_bright),
        accent_bright_rgb: to_rgb_list(accent_bright),
        accent_ink: to_hex(accent_ink),
        mist: to_hex(mist),
        mist2: to_hex(mist2),
        mist3: to_hex(mist3),
        mist_rgb: to_rgb_list(mist),
        mist2_rgb: to_rgb_list(mist2),
        mist3_rgb: to_rgb_list(mist3),
        gold: to_hex(gold),
        gold_rgb: to_rgb_list(gold),
        gold_bright: to_hex(gold_bright),
        coral: to_hex(coral),
        coral_rgb: to_rgb_list(coral),
        line_rgb: to_rgb_list(accent_bright),
    })
}

static THEME_CACHE: Mutex<Option<HashMap<String, WallpaperTheme>>> = Mutex::new(None);

fn load_theme_cache() -> HashMap<String, WallpaperTheme> {
    fs::read(cache_file())
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn save_theme_cache(cache: &HashMap<String, WallpaperTheme>) {
    let Ok(text) = serde_json::to_string_pretty(cache) else {
        return;
    };
    if let Some(parent) = cache_file().parent() {
        let _ = fs::create_dir_all(parent);
    }
    let _ = fs::write(cache_file(), text);
}

fn theme_cache_key(path: &Path) -> Option<String> {
    let meta = fs::metadata(path).ok()?;
    let modified = meta
        .modified()
        .ok()?
        .duration_since(UNIX_EPOCH)
        .ok()?
        .as_nanos();
    Some(format!(
        "{}|{}|{}",
        path.to_string_lossy(),
        meta.len(),
        modified
    ))
}

fn ensure_allowed_custom_path(path: &Path) -> Result<PathBuf, String> {
    let settings = load_settings();
    let (Some(kind), Some(configured)) = (
        settings.custom_kind.as_deref(),
        settings.custom_path.as_deref(),
    ) else {
        return Err("还没有选择自定义背景。".to_string());
    };
    let canonical = fs::canonicalize(path).map_err(|_| "找不到这张背景图片。".to_string())?;
    if !canonical.is_file() || !is_supported_extension(&canonical) {
        return Err("只支持 jpg / jpeg / png / webp / gif / bmp 图片。".to_string());
    }
    match kind {
        "file" => {
            let allowed = fs::canonicalize(configured)
                .map_err(|_| "自定义背景图片已不存在。".to_string())?;
            if canonical != allowed {
                return Err("这张图片不是当前选择的自定义背景。".to_string());
            }
        }
        "directory" => {
            let dir = fs::canonicalize(configured)
                .map_err(|_| "自定义背景目录已不存在。".to_string())?;
            if canonical.parent() != Some(dir.as_path()) {
                return Err("这张图片不在当前的自定义背景目录里。".to_string());
            }
        }
        _ => return Err("还没有选择自定义背景。".to_string()),
    }
    Ok(canonical)
}

pub fn theme_for(path: &str) -> Result<WallpaperTheme, String> {
    let canonical = ensure_allowed_custom_path(Path::new(path))?;
    let key = theme_cache_key(&canonical).ok_or_else(|| "找不到这张背景图片。".to_string())?;
    {
        let Ok(mut guard) = THEME_CACHE.lock() else {
            return Err("主题缓存不可用。".to_string());
        };
        if guard.is_none() {
            *guard = Some(load_theme_cache());
        }
        if let Some(theme) = guard.as_ref().and_then(|cache| cache.get(&key)) {
            return Ok(theme.clone());
        }
    }
    let theme = analyze_theme(&canonical)?;
    if let Ok(mut guard) = THEME_CACHE.lock() {
        if guard.is_none() {
            *guard = Some(load_theme_cache());
        }
        if let Some(cache) = guard.as_mut() {
            if cache.len() >= 256 {
                cache.clear();
            }
            cache.insert(key, theme.clone());
            save_theme_cache(cache);
        }
    }
    Ok(theme)
}

/* ------------------------------------------------------------------------- */
/* Native Windows pickers                                                     */
/* ------------------------------------------------------------------------- */

#[cfg(windows)]
pub fn pick_directory() -> Result<Option<PathBuf>, String> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::UI::Shell::{
        BIF_NEWDIALOGSTYLE, BIF_RETURNONLYFSDIRS, BROWSEINFOW, ILFree, SHBrowseForFolderW,
        SHGetPathFromIDListW,
    };

    let title: Vec<u16> = std::ffi::OsStr::new("选择自定义背景目录（只读取这一层里的图片）")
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
    Ok(Some(PathBuf::from(String::from_utf16_lossy(
        &buffer[..length],
    ))))
}

#[cfg(not(windows))]
pub fn pick_directory() -> Result<Option<PathBuf>, String> {
    crate::dialog::pick_folder("选择自定义背景目录（只读取这一层里的图片）")
}

#[cfg(windows)]
pub fn pick_image() -> Result<Option<PathBuf>, String> {
    use windows_sys::Win32::UI::Controls::Dialogs::{
        GetOpenFileNameW, OFN_EXPLORER, OFN_FILEMUSTEXIST, OFN_HIDEREADONLY, OFN_NOCHANGEDIR,
        OFN_PATHMUSTEXIST, OPENFILENAMEW,
    };

    let filter: Vec<u16> =
        "图片 (*.jpg;*.jpeg;*.png;*.webp;*.gif;*.bmp)\0*.jpg;*.jpeg;*.png;*.webp;*.gif;*.bmp\0\0"
            .encode_utf16()
            .collect();
    let title: Vec<u16> = "选择自定义背景图片"
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    let mut buffer = vec![0u16; 1024];
    let mut ofn: OPENFILENAMEW = unsafe { std::mem::zeroed() };
    ofn.lStructSize = std::mem::size_of::<OPENFILENAMEW>() as u32;
    ofn.hwndOwner = std::ptr::null_mut();
    ofn.lpstrFilter = filter.as_ptr();
    ofn.nFilterIndex = 1;
    ofn.lpstrFile = buffer.as_mut_ptr();
    ofn.nMaxFile = buffer.len() as u32;
    ofn.lpstrTitle = title.as_ptr();
    ofn.Flags = OFN_EXPLORER | OFN_FILEMUSTEXIST | OFN_PATHMUSTEXIST | OFN_NOCHANGEDIR
        | OFN_HIDEREADONLY;
    let ok = unsafe { GetOpenFileNameW(&mut ofn) } != 0;
    if !ok {
        return Ok(None);
    }
    let length = buffer
        .iter()
        .position(|&value| value == 0)
        .unwrap_or(buffer.len());
    Ok(Some(PathBuf::from(String::from_utf16_lossy(
        &buffer[..length],
    ))))
}

#[cfg(not(windows))]
pub fn pick_image() -> Result<Option<PathBuf>, String> {
    let patterns = SUPPORTED_EXTENSIONS
        .iter()
        .map(|extension| format!("*.{extension}"))
        .collect::<Vec<_>>();
    crate::dialog::pick_file("选择自定义背景图片", "图片", &patterns)
}

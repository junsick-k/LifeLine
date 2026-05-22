use base64::Engine;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::collections::{hash_map::DefaultHasher, BTreeMap, BTreeSet};
use std::env;
use std::fs;
use std::hash::{Hash, Hasher};
use std::io::{Read, Seek, SeekFrom};
#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::mpsc;
use std::thread;
use std::time::Duration;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};

const MIN_ARCHIVE_YEAR: u16 = 1970;
const MAX_ARCHIVE_YEAR: u16 = 2026;
const PDF_DAY_TEXT_TIMEOUT_SECONDS: u64 = 25;
const PDF_DEEP_TEXT_TIMEOUT_SECONDS: u64 = 60;
const DIARY_PENDING_EXCERPT: &str = "Diary analysis pending.";
const DIARY_CACHE_VERSION: u32 = 4;
const MONTHLY_DIARY_PLACEHOLDER_EXCERPT: &str = "Monthly diary day placeholder.";
const DATABASE_FILE_NAME: &str = "lifeline.sqlite3";
const DEFAULT_DIARY_NAME_PATTERNS: &[&str] = &[
    "diary",
    "journal",
    "haema",
    "\u{C77C}\u{AE30}",
    "yyyy-mm",
    "yyyymm",
    "yy-mm-dd",
];
const KO_AM: &str = "\u{C624}\u{C804}";
const KO_PM: &str = "\u{C624}\u{D6C4}";
const KO_YOUTUBE_SEARCHED: &str =
    "\u{AC80}\u{C0C9}\u{D588}\u{C2B5}\u{B2C8}\u{B2E4}";
const KO_YOUTUBE_WATCHED: &str =
    "\u{C2DC}\u{CCAD}\u{D588}\u{C2B5}\u{B2C8}\u{B2E4}";
const KO_YOUTUBE_PRODUCT: &str = "\u{C81C}\u{D488}: YouTube";
const KO_OBJECT_SUFFIX_PAREN: &str = "\u{C744}(\u{B97C})";
const KO_OBJECT_SUFFIX_EUL: &str = "\u{C744}";
const KO_OBJECT_SUFFIX_REUL: &str = "\u{B97C}";

#[derive(Debug, Clone, Serialize, Deserialize)]
struct ArchiveItem {
    name: String,
    path: String,
    source_path: String,
    kind: String,
    date: String,
    size: u64,
    modified_ms: u128,
    page: Option<usize>,
    excerpt: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
struct ScanProgress {
    processed: usize,
    total: usize,
    current_path: String,
}

#[derive(Debug, Clone, Serialize)]
struct ScanLogEntry {
    path: String,
    file_name: String,
    status: String,
    reason: String,
    record_count: usize,
    date: String,
    kind: String,
}

#[derive(Debug, Clone, Serialize)]
struct ScanResult {
    items: Vec<ArchiveItem>,
    log: Vec<ScanLogEntry>,
}

#[derive(Debug, Clone, Serialize)]
struct ArchiveSearchHit {
    item_path: String,
    source_path: String,
    matched_in: String,
    snippet: String,
}

#[derive(Debug, Clone, Serialize)]
struct MapTimelinePoint {
    latitude: f64,
    longitude: f64,
    time: Option<String>,
    label: Option<String>,
    activity_type: Option<String>,
    source: String,
}

#[derive(Debug, Clone, Serialize)]
struct MapPhotoPoint {
    latitude: f64,
    longitude: f64,
    altitude: Option<f64>,
    taken_at: Option<String>,
    file_name: String,
    source_path: String,
    item_path: String,
    source: String,
}

#[derive(Debug, Clone, Serialize)]
struct DayLocationSummary {
    timeline_point_count: usize,
    place_count: usize,
    photo_gps_count: usize,
    first_time: Option<String>,
    last_time: Option<String>,
    distance_km: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
struct DayLocationMapData {
    date: String,
    timeline_points: Vec<MapTimelinePoint>,
    photo_points: Vec<MapPhotoPoint>,
    summary: DayLocationSummary,
    warnings: Vec<String>,
}

#[derive(Debug, Clone)]
struct TimelinePointDraft {
    date: String,
    time: Option<String>,
    latitude: f64,
    longitude: f64,
    label: Option<String>,
    activity_type: Option<String>,
}

#[derive(Debug, Clone)]
struct PhotoGps {
    latitude: f64,
    longitude: f64,
    altitude: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
struct ChatMessage {
    author: String,
    time: String,
    content: String,
}

#[derive(Debug, Clone, Serialize)]
struct DiaryDayContent {
    content: Option<String>,
    page: Option<usize>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct ArchiveState {
    folders: Vec<String>,
    items: Vec<ArchiveItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct DiaryCacheEntry {
    #[serde(default)]
    version: u32,
    size: u64,
    modified_ms: u128,
    items: Vec<ArchiveItem>,
}

type DiaryCache = BTreeMap<String, DiaryCacheEntry>;

#[tauri::command]
async fn scan_directory(
    app: AppHandle,
    path: String,
    diary_patterns: Option<Vec<String>>,
) -> Result<ScanResult, String> {
    tauri::async_runtime::spawn_blocking(move || scan_directory_sync(app, path, diary_patterns))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn scan_files(
    paths: Vec<String>,
    diary_patterns: Option<Vec<String>>,
    forced_kind: Option<String>,
) -> Result<ScanResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        scan_files_sync(paths, diary_patterns, forced_kind)
    })
    .await
    .map_err(|error| error.to_string())?
}

fn scan_files_sync(
    paths: Vec<String>,
    diary_patterns: Option<Vec<String>>,
    forced_kind: Option<String>,
) -> Result<ScanResult, String> {
    let diary_patterns = normalize_diary_patterns(diary_patterns);
    let forced_kind = forced_kind
        .map(|kind| kind.trim().to_lowercase())
        .filter(|kind| !kind.is_empty());
    let diary_cache = read_diary_cache();
    let mut items = Vec::new();
    let mut log = Vec::new();

    for path_text in paths {
        let path = PathBuf::from(path_text);
        let current_path = archive_absolute_path(&path);
        let file_name = path
            .file_name()
            .and_then(|value| value.to_str())
            .unwrap_or("unknown")
            .to_string();

        if !path.exists() {
            log.push(ScanLogEntry {
                path: current_path,
                file_name,
                status: "failed".to_string(),
                reason: "File does not exist.".to_string(),
                record_count: 0,
                date: "unknown".to_string(),
                kind: "unknown".to_string(),
            });
            continue;
        }

        if path.is_dir() {
            let mut file_paths = Vec::new();
            if let Some(kind) = forced_kind.as_deref() {
                collect_forced_kind_files(&path, kind, &mut file_paths)?;
            } else {
                collect_supported_files(&path, &mut file_paths, &diary_patterns)?;
            }

            if file_paths.is_empty() {
                log.push(ScanLogEntry {
                    path: current_path,
                    file_name,
                    status: "failed".to_string(),
                    reason: "이 폴더에서 추가할 수 있는 파일을 찾지 못했습니다.".to_string(),
                    record_count: 0,
                    date: "unknown".to_string(),
                    kind: forced_kind.clone().unwrap_or_else(|| "unknown".to_string()),
                });
                continue;
            }

            for file_path in file_paths {
                let current_path = archive_absolute_path(&file_path);
                let file_name = file_path
                    .file_name()
                    .and_then(|value| value.to_str())
                    .unwrap_or("unknown")
                    .to_string();
                let result = if let Some(kind) = forced_kind.as_deref() {
                    process_archive_file_as_kind(&file_path, kind, &diary_cache)
                } else {
                    process_archive_file(&file_path, &diary_cache, &diary_patterns)
                };

                match result {
                    Ok(mut file_items) => {
                        let record_count = file_items.len();
                        let first = file_items.first();
                        let has_unknown_date = file_items.is_empty()
                            || file_items.iter().any(|item| item.date == "unknown");

                        log.push(ScanLogEntry {
                            path: current_path,
                            file_name,
                            status: if has_unknown_date {
                                "unknown".to_string()
                            } else {
                                "recognized".to_string()
                            },
                            reason: if has_unknown_date {
                                "날짜를 확정하지 못한 기록이 있습니다.".to_string()
                            } else {
                                "Recognized".to_string()
                            },
                            record_count,
                            date: first
                                .map(|item| item.date.clone())
                                .unwrap_or_else(|| "unknown".to_string()),
                            kind: first.map(|item| item.kind.clone()).unwrap_or_else(|| {
                                forced_kind.clone().unwrap_or_else(|| "unknown".to_string())
                            }),
                        });
                        items.append(&mut file_items);
                    }
                    Err(error) => {
                        log.push(ScanLogEntry {
                            path: current_path,
                            file_name,
                            status: "failed".to_string(),
                            reason: error,
                            record_count: 0,
                            date: "unknown".to_string(),
                            kind: forced_kind.clone().unwrap_or_else(|| "unknown".to_string()),
                        });
                    }
                }
            }

            continue;
        }

        if !path.is_file() {
            log.push(ScanLogEntry {
                path: current_path,
                file_name,
                status: "failed".to_string(),
                reason: "Please select a file, not a folder.".to_string(),
                record_count: 0,
                date: "unknown".to_string(),
                kind: "unknown".to_string(),
            });
            continue;
        }

        let result = if let Some(kind) = forced_kind.as_deref() {
            process_archive_file_as_kind(&path, kind, &diary_cache)
        } else {
            process_archive_file(&path, &diary_cache, &diary_patterns)
        };

        match result {
            Ok(mut file_items) => {
                let record_count = file_items.len();
                let first = file_items.first();
                let has_unknown_date =
                    file_items.is_empty() || file_items.iter().any(|item| item.date == "unknown");

                log.push(ScanLogEntry {
                    path: current_path,
                    file_name,
                    status: if has_unknown_date {
                        "unknown".to_string()
                    } else {
                        "recognized".to_string()
                    },
                    reason: if file_items.is_empty() {
                        "No supported record was found in this file.".to_string()
                    } else if has_unknown_date {
                        "A record exists, but LifeLine could not decide its date.".to_string()
                    } else {
                        "Recognized".to_string()
                    },
                    record_count,
                    date: first
                        .map(|item| item.date.clone())
                        .unwrap_or_else(|| "unknown".to_string()),
                    kind: first.map(|item| item.kind.clone()).unwrap_or_else(|| {
                        forced_kind.clone().unwrap_or_else(|| "unknown".to_string())
                    }),
                });
                items.append(&mut file_items);
            }
            Err(error) => {
                log.push(ScanLogEntry {
                    path: current_path,
                    file_name,
                    status: "failed".to_string(),
                    reason: error,
                    record_count: 0,
                    date: "unknown".to_string(),
                    kind: forced_kind.clone().unwrap_or_else(|| "unknown".to_string()),
                });
            }
        }
    }

    let mut items = dedupe_chat_items(items);
    items.sort_by(|a, b| b.date.cmp(&a.date).then_with(|| a.name.cmp(&b.name)));

    Ok(ScanResult { items, log })
}

fn scan_directory_sync(
    app: AppHandle,
    path: String,
    diary_patterns: Option<Vec<String>>,
) -> Result<ScanResult, String> {
    let root = PathBuf::from(path);
    let diary_patterns = normalize_diary_patterns(diary_patterns);

    if !root.exists() {
        return Err("Folder does not exist.".to_string());
    }

    if !root.is_dir() {
        return Err("Please enter a folder path, not a file path.".to_string());
    }

    let mut files = Vec::new();
    collect_supported_files(&root, &mut files, &diary_patterns)?;

    let total = files.len();
    let mut items = Vec::new();
    let mut log = Vec::new();
    let diary_cache = read_diary_cache();

    for (index, path) in files.iter().enumerate() {
        let current_path = archive_absolute_path(path);
        let _ = app.emit(
            "scan-progress",
            ScanProgress {
                processed: index,
                total,
                current_path: current_path.clone(),
            },
        );

        match process_archive_file(path, &diary_cache, &diary_patterns) {
            Ok(mut file_items) => {
                let file_name = path
                    .file_name()
                    .and_then(|value| value.to_str())
                    .unwrap_or("unknown")
                    .to_string();
                let record_count = file_items.len();
                let first = file_items.first();
                let has_unknown_date = file_items.iter().any(|item| item.date == "unknown");

                log.push(ScanLogEntry {
                    path: current_path,
                    file_name,
                    status: if has_unknown_date {
                        "unknown".to_string()
                    } else {
                        "recognized".to_string()
                    },
                    reason: if has_unknown_date {
                        "날짜를 확정하지 못한 기록이 있습니다.".to_string()
                    } else {
                        "인식 완료".to_string()
                    },
                    record_count,
                    date: first
                        .map(|item| item.date.clone())
                        .unwrap_or_else(|| "unknown".to_string()),
                    kind: first
                        .map(|item| item.kind.clone())
                        .unwrap_or_else(|| "unknown".to_string()),
                });
                items.append(&mut file_items);
            }
            Err(error) => {
                let file_name = path
                    .file_name()
                    .and_then(|value| value.to_str())
                    .unwrap_or("unknown")
                    .to_string();

                log.push(ScanLogEntry {
                    path: current_path,
                    file_name,
                    status: "failed".to_string(),
                    reason: error,
                    record_count: 0,
                    date: "unknown".to_string(),
                    kind: "unknown".to_string(),
                });
            }
        }
    }

    let _ = app.emit(
        "scan-progress",
        ScanProgress {
            processed: total,
            total,
            current_path: "done".to_string(),
        },
    );

    let mut items = dedupe_chat_items(items);
    items.sort_by(|a, b| b.date.cmp(&a.date).then_with(|| a.name.cmp(&b.name)));

    Ok(ScanResult { items, log })
}

#[tauri::command]
fn open_path(path: String) -> Result<(), String> {
    open_with_system(&path)
}

#[tauri::command]
fn reveal_path(path: String) -> Result<(), String> {
    reveal_in_folder(&path)
}

#[tauri::command]
fn get_chat_day_messages(path: String, date: String) -> Result<Vec<ChatMessage>, String> {
    let text = read_text_source_with_fallback(&path)?;
    Ok(extract_chat_messages_for_date(&text, &date))
}

fn read_text_source_with_fallback(path: &str) -> Result<String, String> {
    let clean_path = strip_record_fragment(path);
    if !clean_path.trim().is_empty() {
        if let Ok(text) = fs::read_to_string(clean_path) {
            return Ok(text);
        }
    }

    let file_name = Path::new(clean_path)
        .file_name()
        .and_then(|value| value.to_str())
        .filter(|value| !value.trim().is_empty())
        .or_else(|| {
            Path::new(path)
                .file_name()
                .and_then(|value| value.to_str())
                .filter(|value| !value.trim().is_empty())
        });

    if let Some(file_name) = file_name {
        if let Some(found_path) = find_file_in_saved_scan_folders(file_name) {
            return fs::read_to_string(&found_path).map_err(|error| {
                format!(
                    "채팅 파일을 찾았지만 읽지 못했습니다: {} ({error})",
                    found_path.display()
                )
            });
        }
    }

    Err(format!(
        "원본 채팅 파일을 찾지 못했습니다: {}. 파일을 옮겼다면 해당 폴더를 다시 스캔해 주세요.",
        clean_path
    ))
}

fn strip_record_fragment(path: &str) -> &str {
    path.split_once('#').map(|(clean, _)| clean).unwrap_or(path)
}

fn find_file_in_saved_scan_folders(file_name: &str) -> Option<PathBuf> {
    let conn = open_database().ok()?;
    let folders = load_scan_folders_from_db(&conn).ok()?;

    folders
        .iter()
        .find_map(|folder| find_file_named_under_dir(Path::new(folder), file_name))
}

fn find_file_named_under_dir(root: &Path, file_name: &str) -> Option<PathBuf> {
    if !root.is_dir() {
        return None;
    }

    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };

        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                stack.push(path);
                continue;
            }

            if path
                .file_name()
                .and_then(|value| value.to_str())
                .is_some_and(|name| name.eq_ignore_ascii_case(file_name))
            {
                return Some(path);
            }
        }
    }

    None
}

#[tauri::command]
async fn get_diary_day_content(
    path: String,
    date: String,
    page_hint: Option<usize>,
) -> Result<DiaryDayContent, String> {
    tauri::async_runtime::spawn_blocking(move || get_diary_day_content_sync(path, date, page_hint))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
fn get_image_data_url(path: String) -> Result<String, String> {
    let path_buf = PathBuf::from(&path);
    let mime = image_mime_type(&path_buf).ok_or_else(|| "Unsupported image type.".to_string())?;
    let bytes = fs::read(path_buf).map_err(|error| error.to_string())?;
    let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);

    Ok(format!("data:{mime};base64,{encoded}"))
}

#[tauri::command]
fn get_file_data_url(path: String) -> Result<String, String> {
    let path_buf = PathBuf::from(&path);
    let mime = embeddable_mime_type(&path_buf)
        .ok_or_else(|| "Unsupported embeddable file type.".to_string())?;
    let bytes = fs::read(path_buf).map_err(|error| error.to_string())?;
    let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);

    Ok(format!("data:{mime};base64,{encoded}"))
}

#[tauri::command]
fn load_archive_state() -> Result<ArchiveState, String> {
    load_archive_state_from_db()
}

#[tauri::command]
fn save_archive_state(state: ArchiveState) -> Result<(), String> {
    save_archive_state_to_db(&state)
}

#[tauri::command]
async fn search_archive_items(
    query: String,
    items: Vec<ArchiveItem>,
) -> Result<Vec<ArchiveSearchHit>, String> {
    tauri::async_runtime::spawn_blocking(move || search_archive_items_sync(query, items))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn get_day_location_map(
    date: String,
    items: Vec<ArchiveItem>,
) -> Result<DayLocationMapData, String> {
    tauri::async_runtime::spawn_blocking(move || get_day_location_map_sync(date, items))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
fn read_text_file(path: String) -> Result<String, String> {
    fs::read_to_string(path).map_err(|error| error.to_string())
}

#[tauri::command]
fn write_text_file(path: String, content: String) -> Result<(), String> {
    fs::write(path, content).map_err(|error| error.to_string())
}

#[tauri::command]
fn get_database_path() -> Result<String, String> {
    database_path()
        .map(|path| path.to_string_lossy().to_string())
        .ok_or_else(|| "Database path is not available.".to_string())
}

#[tauri::command]
async fn analyze_diary_file(path: String) -> Result<Vec<ArchiveItem>, String> {
    tauri::async_runtime::spawn_blocking(move || analyze_diary_file_sync(path))
        .await
        .map_err(|error| error.to_string())?
}

fn analyze_diary_file_sync(path: String) -> Result<Vec<ArchiveItem>, String> {
    let path_buf = PathBuf::from(&path);
    let metadata = fs::metadata(&path_buf).map_err(|error| error.to_string())?;
    let modified_ms = metadata
        .modified()
        .unwrap_or(SystemTime::UNIX_EPOCH)
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    let name = path_buf
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("unknown")
        .to_string();

    let cache = read_diary_cache();
    if let Some(items) = cached_diary_items(&cache, &path, metadata.len(), modified_ms) {
        return Ok(items);
    }

    let items = build_diary_items_deep(&path_buf, &name, metadata.len(), modified_ms);
    write_diary_cache_entry(&path, metadata.len(), modified_ms, &items);

    Ok(items)
}

fn search_archive_items_sync(
    query: String,
    items: Vec<ArchiveItem>,
) -> Result<Vec<ArchiveSearchHit>, String> {
    let normalized_query = query.trim().to_lowercase();
    if normalized_query.chars().count() < 2 {
        return Ok(Vec::new());
    }

    let mut hits = Vec::new();

    for item in items {
        if let Some(hit) = search_item_metadata(&item, &normalized_query) {
            hits.push(hit);
        }
    }

    hits.truncate(80);
    Ok(hits)
}

fn get_day_location_map_sync(
    date: String,
    items: Vec<ArchiveItem>,
) -> Result<DayLocationMapData, String> {
    if !is_valid_archive_date(&date) {
        return Err("날짜 형식이 올바르지 않습니다.".to_string());
    }

    let mut timeline_points = Vec::new();
    let mut photo_points = Vec::new();
    let mut warnings = Vec::new();

    let mut seen_location_sources = BTreeSet::new();
    let mut has_location_source = false;

    for item in &items {
        if item.kind == "location" {
            let source_path = strip_record_fragment(&item.source_path);
            let source_key = normalize_path_key(source_path);
            if !seen_location_sources.insert(source_key) {
                continue;
            }

            has_location_source = true;
            match fs::read_to_string(source_path) {
                Ok(text) => {
                    timeline_points.extend(
                        extract_google_timeline_points(&text)
                            .into_iter()
                            .filter(|point| point.date == date)
                            .map(|point| MapTimelinePoint {
                                latitude: point.latitude,
                                longitude: point.longitude,
                                time: point.time,
                                label: point.label,
                                activity_type: point.activity_type,
                                source: "timeline".to_string(),
                            }),
                    );
                }
                Err(error) => warnings.push(format!("Timeline 파일을 읽지 못했습니다: {error}")),
            }
        }

        if item.kind == "photo" && item.date == date {
            match extract_photo_gps(Path::new(strip_record_fragment(&item.source_path))) {
                Some(gps) => photo_points.push(MapPhotoPoint {
                    latitude: gps.latitude,
                    longitude: gps.longitude,
                    altitude: gps.altitude,
                    taken_at: extract_photo_metadata_time(Path::new(strip_record_fragment(
                        &item.source_path,
                    ))),
                    file_name: source_file_name(item),
                    source_path: item.source_path.clone(),
                    item_path: item.path.clone(),
                    source: "photo".to_string(),
                }),
                None => {}
            }
        }
    }

    timeline_points.sort_by(|left, right| left.time.cmp(&right.time));
    dedupe_map_timeline_points(&mut timeline_points);
    dedupe_map_photo_points(&mut photo_points);

    let place_count = timeline_points
        .iter()
        .filter(|point| {
            point
                .label
                .as_deref()
                .is_some_and(|label| !label.trim().is_empty())
        })
        .count();
    let first_time = timeline_points
        .iter()
        .filter_map(|point| point.time.clone())
        .min();
    let last_time = timeline_points
        .iter()
        .filter_map(|point| point.time.clone())
        .max();
    let distance_km =
        (timeline_points.len() >= 2).then(|| approximate_distance_km(&timeline_points));

    if !has_location_source {
        warnings.push("이 날짜에 Google Timeline 기록은 없습니다.".to_string());
    }

    if has_location_source && timeline_points.len() < 2 {
        warnings.push(
            "이 날짜에서 연결할 Timeline 좌표가 2개 미만이라 이동 선을 그릴 수 없습니다."
                .to_string(),
        );
    }

    if items.iter().any(|item| item.kind == "photo") && photo_points.is_empty() {
        warnings
            .push("일부 또는 전체 사진은 GPS 정보가 없어 지도에 표시되지 않았습니다.".to_string());
    }

    Ok(DayLocationMapData {
        date,
        summary: DayLocationSummary {
            timeline_point_count: timeline_points.len(),
            place_count,
            photo_gps_count: photo_points.len(),
            first_time,
            last_time,
            distance_km,
        },
        timeline_points,
        photo_points,
        warnings,
    })
}

fn dedupe_map_timeline_points(points: &mut Vec<MapTimelinePoint>) {
    let mut seen = std::collections::BTreeSet::new();
    points.retain(|point| {
        seen.insert(format!(
            "{}|{:.6}|{:.6}",
            point.time.as_deref().unwrap_or(""),
            point.latitude,
            point.longitude
        ))
    });
}

fn dedupe_map_photo_points(points: &mut Vec<MapPhotoPoint>) {
    let mut seen = std::collections::BTreeSet::new();
    points.retain(|point| seen.insert(point.source_path.clone()));
}

fn approximate_distance_km(points: &[MapTimelinePoint]) -> f64 {
    points
        .windows(2)
        .map(|window| {
            haversine_km(
                window[0].latitude,
                window[0].longitude,
                window[1].latitude,
                window[1].longitude,
            )
        })
        .filter(|distance| distance.is_finite() && *distance < 500.0)
        .sum()
}

fn haversine_km(left_lat: f64, left_lon: f64, right_lat: f64, right_lon: f64) -> f64 {
    let radius_km = 6371.0;
    let d_lat = (right_lat - left_lat).to_radians();
    let d_lon = (right_lon - left_lon).to_radians();
    let lat1 = left_lat.to_radians();
    let lat2 = right_lat.to_radians();
    let a = (d_lat / 2.0).sin().powi(2) + lat1.cos() * lat2.cos() * (d_lon / 2.0).sin().powi(2);
    2.0 * radius_km * a.sqrt().asin()
}

fn search_item_metadata(item: &ArchiveItem, normalized_query: &str) -> Option<ArchiveSearchHit> {
    let extension = file_extension(&item.source_path);
    let metadata = [
        ("파일명", item.name.as_str()),
        ("경로", item.source_path.as_str()),
        ("날짜", item.date.as_str()),
        ("확장자", extension.as_str()),
        ("타입", item.kind.as_str()),
        ("요약", item.excerpt.as_deref().unwrap_or_default()),
    ];

    metadata.iter().find_map(|(label, value)| {
        value
            .to_lowercase()
            .contains(normalized_query)
            .then(|| ArchiveSearchHit {
                item_path: item.path.clone(),
                source_path: item.source_path.clone(),
                matched_in: (*label).to_string(),
                snippet: snippet_around(value, normalized_query),
            })
    })
}

fn file_extension(path: &str) -> String {
    Path::new(path)
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase()
}

fn snippet_around(value: &str, normalized_query: &str) -> String {
    let lower_value = value.to_lowercase();
    lower_value
        .find(normalized_query)
        .map(|index| snippet_from_byte_index(value, index))
        .unwrap_or_else(|| value.chars().take(120).collect())
}

fn snippet_from_byte_index(value: &str, byte_index: usize) -> String {
    let char_positions: Vec<usize> = value.char_indices().map(|(index, _)| index).collect();
    let char_index = char_positions
        .iter()
        .position(|index| *index >= byte_index)
        .unwrap_or(char_positions.len());
    let start = char_index.saturating_sub(28);
    let end = (char_index + 72).min(char_positions.len());
    let snippet: String = value
        .chars()
        .skip(start)
        .take(end.saturating_sub(start))
        .collect();

    snippet.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn collect_supported_files(
    dir: &Path,
    files: &mut Vec<PathBuf>,
    diary_patterns: &[String],
) -> Result<(), String> {
    let entries = fs::read_dir(dir)
        .map_err(|error| error.to_string())?
        .map(|entry| {
            entry
                .map(|entry| entry.path())
                .map_err(|error| error.to_string())
        })
        .collect::<Result<Vec<_>, _>>()?;
    let has_discord_chat_export = directory_contains_discord_export_chat_file(&entries);

    for path in entries {
        if path.is_dir() {
            collect_supported_files(&path, files, diary_patterns)?;
            continue;
        }

        if should_ignore_file(&path) {
            continue;
        }

        if has_discord_chat_export && is_discord_export_sidecar_path(&path) {
            continue;
        }

        if classify_file(&path, diary_patterns).is_some() {
            files.push(path);
        }
    }

    Ok(())
}

fn directory_contains_discord_export_chat_file(entries: &[PathBuf]) -> bool {
    entries
        .iter()
        .any(|path| path.is_file() && is_discord_chat_export_file(path))
}

fn is_discord_chat_export_file(path: &Path) -> bool {
    let Some(extension) = path.extension().and_then(|value| value.to_str()) else {
        return false;
    };
    let extension = extension.to_ascii_lowercase();

    if !matches!(extension.as_str(), "html" | "htm" | "txt" | "csv") {
        return false;
    }

    let name = path
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_lowercase();

    if name.contains("direct messages") || name.contains("discord") {
        return true;
    }

    let Ok(prefix) = read_file_prefix(path, 256 * 1024) else {
        return false;
    };
    let text = String::from_utf8_lossy(&prefix);
    text.contains("chatlog__") || (text.contains("Guild:") && text.contains("Channel:"))
}

fn collect_forced_kind_files(
    dir: &Path,
    kind: &str,
    files: &mut Vec<PathBuf>,
) -> Result<(), String> {
    let entries = fs::read_dir(dir).map_err(|error| error.to_string())?;

    for entry in entries {
        let entry = entry.map_err(|error| error.to_string())?;
        let path = entry.path();

        if path.is_dir() {
            collect_forced_kind_files(&path, kind, files)?;
            continue;
        }

        if should_ignore_file(&path) {
            continue;
        }

        let Some(extension) = path.extension().and_then(|value| value.to_str()) else {
            continue;
        };
        let extension = extension.to_ascii_lowercase();

        if forced_kind_extensions(kind).contains(&extension.as_str()) {
            files.push(path);
        }
    }

    Ok(())
}

fn forced_kind_extensions(kind: &str) -> &'static [&'static str] {
    match kind {
        "photo" => &["jpg", "jpeg", "png", "webp", "gif", "heic"],
        "video" => &["mp4", "mov", "avi", "mkv", "webm"],
        "music" => &["mp3", "wav", "flac", "m4a", "aac", "ogg"],
        "location" => &["json"],
        "diary" => &["pdf", "txt", "json"],
        "chat" => &["html", "htm", "txt", "csv"],
        "youtube" => &["html", "htm"],
        "calendar" => &["ics"],
        "text" => &["txt"],
        "other" | "unknown" => &["txt", "pdf", "json", "html", "htm", "csv"],
        _ => &[],
    }
}

fn process_archive_file(
    path: &Path,
    diary_cache: &DiaryCache,
    diary_patterns: &[String],
) -> Result<Vec<ArchiveItem>, String> {
    let Some(kind) = classify_file(path, diary_patterns) else {
        return Ok(Vec::new());
    };

    let metadata = fs::metadata(path).map_err(|error| error.to_string())?;
    let modified_ms = metadata
        .modified()
        .unwrap_or(SystemTime::UNIX_EPOCH)
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();

    let name = path
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("unknown")
        .to_string();

    if kind == "diary" {
        return Ok(build_diary_items_fast(
            path,
            &name,
            metadata.len(),
            modified_ms,
            diary_cache,
        ));
    }

    if kind == "chat" {
        return Ok(build_chat_items(path, &name, metadata.len(), modified_ms));
    }

    if kind == "youtube" {
        return Ok(build_youtube_items(path, &name, metadata.len(), modified_ms));
    }

    if kind == "calendar" {
        return Ok(build_calendar_items(
            path,
            &name,
            metadata.len(),
            modified_ms,
        ));
    }

    if kind == "location" {
        return Ok(build_google_timeline_items(
            path,
            &name,
            metadata.len(),
            modified_ms,
        ));
    }

    let date = extract_media_date(path, &name, &kind, &metadata);
    let source_path = archive_absolute_path(path);

    Ok(vec![ArchiveItem {
        name,
        path: source_path.clone(),
        source_path,
        kind,
        date,
        size: metadata.len(),
        modified_ms,
        page: None,
        excerpt: None,
    }])
}

fn process_archive_file_as_kind(
    path: &Path,
    kind: &str,
    diary_cache: &DiaryCache,
) -> Result<Vec<ArchiveItem>, String> {
    let metadata = fs::metadata(path).map_err(|error| error.to_string())?;
    let modified_ms = metadata
        .modified()
        .unwrap_or(SystemTime::UNIX_EPOCH)
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    let name = path
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("unknown")
        .to_string();

    match kind {
        "diary" => Ok(build_diary_items_fast(
            path,
            &name,
            metadata.len(),
            modified_ms,
            diary_cache,
        )),
        "chat" => Ok(build_chat_items(path, &name, metadata.len(), modified_ms)),
        "youtube" => Ok(build_youtube_items(path, &name, metadata.len(), modified_ms)),
        "calendar" => Ok(build_calendar_items(
            path,
            &name,
            metadata.len(),
            modified_ms,
        )),
        "location" => Ok(build_google_timeline_items(
            path,
            &name,
            metadata.len(),
            modified_ms,
        )),
        "photo" | "video" | "music" | "text" | "other" | "unknown" => {
            let date = extract_media_date(path, &name, kind, &metadata);
            let source_path = archive_absolute_path(path);
            Ok(vec![ArchiveItem {
                name,
                path: source_path.clone(),
                source_path,
                kind: kind.to_string(),
                date,
                size: metadata.len(),
                modified_ms,
                page: None,
                excerpt: None,
            }])
        }
        _ => Err(format!("Unsupported forced kind: {kind}")),
    }
}

fn build_calendar_items(
    path: &Path,
    _name: &str,
    size: u64,
    modified_ms: u128,
) -> Vec<ArchiveItem> {
    let source_path = archive_absolute_path(path);
    let text = fs::read_to_string(path).unwrap_or_default();

    extract_ics_events(&text)
        .into_iter()
        .enumerate()
        .filter_map(|(index, event)| {
            calendar_item_from_ics_event(event, &source_path, size, modified_ms, index)
        })
        .collect()
}

fn calendar_item_from_ics_event(
    event: BTreeMap<String, String>,
    source_path: &str,
    size: u64,
    modified_ms: u128,
    index: usize,
) -> Option<ArchiveItem> {
    let start_value = event.get("DTSTART")?;
    let date = parse_ics_date(start_value)?;
    let title = unescape_ics_text(
        event
            .get("SUMMARY")
            .map(String::as_str)
            .unwrap_or("캘린더 일정"),
    )
    .trim()
    .to_string();
    let title = if title.is_empty() {
        "캘린더 일정".to_string()
    } else {
        title
    };
    let description = unescape_ics_text(event.get("DESCRIPTION").map(String::as_str).unwrap_or(""))
        .trim()
        .to_string();
    let location = unescape_ics_text(event.get("LOCATION").map(String::as_str).unwrap_or(""))
        .trim()
        .to_string();
    let time_text = format_ics_time_range(
        start_value,
        event.get("DTEND").map(String::as_str).unwrap_or_default(),
    );
    let excerpt = [time_text, location_to_excerpt(&location), description]
        .into_iter()
        .filter(|value| !value.trim().is_empty())
        .collect::<Vec<_>>()
        .join("\n");
    let uid = event
        .get("UID")
        .map(String::as_str)
        .unwrap_or(title.as_str())
        .to_string();

    Some(ArchiveItem {
        name: title,
        path: format!(
            "{source_path}#calendar-{date}-{}-{index}",
            sanitize_record_id(&uid)
        ),
        source_path: source_path.to_string(),
        kind: "calendar".to_string(),
        date,
        size,
        modified_ms,
        page: None,
        excerpt: (!excerpt.is_empty()).then_some(excerpt),
    })
}

fn build_google_timeline_items(
    path: &Path,
    name: &str,
    size: u64,
    modified_ms: u128,
) -> Vec<ArchiveItem> {
    let source_path = archive_absolute_path(path);
    let text = fs::read_to_string(path).unwrap_or_default();
    let mut by_date: BTreeMap<String, Vec<TimelinePointDraft>> = BTreeMap::new();

    for point in extract_google_timeline_points(&text) {
        by_date.entry(point.date.clone()).or_default().push(point);
    }

    by_date
        .into_iter()
        .map(|(date, points)| {
            let place_count = points.iter().filter(|point| point.label.is_some()).count();
            let first_time = points.iter().filter_map(|point| point.time.clone()).min();
            let last_time = points.iter().filter_map(|point| point.time.clone()).max();
            let excerpt = [
                format!("Google Timeline · 위치 기록 {}개", points.len()),
                (place_count > 0)
                    .then(|| format!("방문 장소 {place_count}곳"))
                    .unwrap_or_default(),
                match (first_time, last_time) {
                    (Some(first), Some(last)) => format!("{first} - {last}"),
                    _ => String::new(),
                },
            ]
            .into_iter()
            .filter(|value| !value.is_empty())
            .collect::<Vec<_>>()
            .join("\n");

            ArchiveItem {
                name: format!("{date} Google Timeline - {name}"),
                path: format!("{source_path}#location-{date}"),
                source_path: source_path.clone(),
                kind: "location".to_string(),
                date,
                size,
                modified_ms,
                page: None,
                excerpt: Some(excerpt),
            }
        })
        .collect()
}

fn looks_like_google_timeline_json(text: &str) -> bool {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(text) else {
        return false;
    };

    if value.as_array().is_some() {
        return value_contains_timeline_shape(&value);
    }

    value
        .get("locations")
        .and_then(|value| value.as_array())
        .is_some()
        || value
            .get("timelineObjects")
            .and_then(|value| value.as_array())
            .is_some()
        || value
            .get("semanticSegments")
            .and_then(|value| value.as_array())
            .is_some()
        || value
            .get("timelinePath")
            .and_then(|value| value.as_array())
            .is_some()
        || value_contains_timeline_shape(&value)
}

fn value_contains_timeline_shape(value: &serde_json::Value) -> bool {
    match value {
        serde_json::Value::Object(map) => {
            (map.contains_key("startTime")
                && (map.contains_key("visit") || map.contains_key("activity")))
                || object_coordinates(map).next().is_some()
                || map.values().any(value_contains_timeline_shape)
        }
        serde_json::Value::Array(values) => {
            values.iter().take(24).any(value_contains_timeline_shape)
        }
        _ => false,
    }
}

fn extract_google_timeline_points(text: &str) -> Vec<TimelinePointDraft> {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(text) else {
        return Vec::new();
    };

    let mut points = Vec::new();
    collect_timeline_points_from_value(&value, None, None, None, &mut points);
    dedupe_timeline_points(points)
}

fn collect_timeline_points_from_value(
    value: &serde_json::Value,
    inherited_time: Option<String>,
    inherited_label: Option<String>,
    inherited_activity: Option<String>,
    points: &mut Vec<TimelinePointDraft>,
) {
    match value {
        serde_json::Value::Object(map) => {
            let current_time = object_timestamp(map).or(inherited_time);
            let current_label = object_label(map).or(inherited_label);
            let current_activity = object_activity_type(map).or(inherited_activity);

            for (latitude, longitude) in object_coordinates(map) {
                if let Some((date, time)) = current_time
                    .as_deref()
                    .and_then(parse_google_time_to_date_time)
                {
                    points.push(TimelinePointDraft {
                        date,
                        time,
                        latitude,
                        longitude,
                        label: current_label.clone(),
                        activity_type: current_activity.clone(),
                    });
                }
            }

            for child in map.values() {
                collect_timeline_points_from_value(
                    child,
                    current_time.clone(),
                    current_label.clone(),
                    current_activity.clone(),
                    points,
                );
            }
        }
        serde_json::Value::Array(values) => {
            for child in values {
                collect_timeline_points_from_value(
                    child,
                    inherited_time.clone(),
                    inherited_label.clone(),
                    inherited_activity.clone(),
                    points,
                );
            }
        }
        _ => {}
    }
}

fn object_coordinates(
    map: &serde_json::Map<String, serde_json::Value>,
) -> impl Iterator<Item = (f64, f64)> {
    let mut coordinates = Vec::new();

    if let (Some(latitude), Some(longitude)) = (
        number_field(map, &["latitude", "lat"]).or_else(|| {
            number_field(map, &["latitudeE7", "latE7"]).map(|value| value / 10_000_000.0)
        }),
        number_field(map, &["longitude", "lng", "lon"]).or_else(|| {
            number_field(map, &["longitudeE7", "lngE7", "lonE7"]).map(|value| value / 10_000_000.0)
        }),
    ) {
        if valid_coordinate(latitude, longitude) {
            coordinates.push((latitude, longitude));
        }
    }

    for key in ["placeLocation", "start", "end", "location", "point"] {
        if let Some(coordinate) = map
            .get(key)
            .and_then(|value| value.as_str())
            .and_then(parse_geo_coordinate)
        {
            coordinates.push(coordinate);
        }
    }

    coordinates.into_iter()
}

fn number_field(map: &serde_json::Map<String, serde_json::Value>, keys: &[&str]) -> Option<f64> {
    keys.iter().find_map(|key| {
        map.get(*key).and_then(|value| {
            value
                .as_f64()
                .or_else(|| value.as_i64().map(|number| number as f64))
                .or_else(|| value.as_str()?.parse::<f64>().ok())
        })
    })
}

fn object_timestamp(map: &serde_json::Map<String, serde_json::Value>) -> Option<String> {
    for key in [
        "timestamp",
        "timestampMs",
        "startTimestamp",
        "endTimestamp",
        "time",
        "startTime",
    ] {
        if let Some(value) = map.get(key).and_then(value_to_string) {
            return Some(value);
        }
    }

    map.get("duration")
        .and_then(|value| value.as_object())
        .and_then(|duration| {
            duration
                .get("startTimestamp")
                .or_else(|| duration.get("startTimestampMs"))
                .or_else(|| duration.get("startTime"))
                .and_then(value_to_string)
        })
}

fn object_label(map: &serde_json::Map<String, serde_json::Value>) -> Option<String> {
    for key in ["name", "address", "place", "placeId"] {
        if let Some(value) = map.get(key).and_then(value_to_string) {
            if !value.trim().is_empty() {
                return Some(value);
            }
        }
    }

    map.get("location")
        .and_then(|value| value.as_object())
        .and_then(object_label)
}

fn object_activity_type(map: &serde_json::Map<String, serde_json::Value>) -> Option<String> {
    for key in ["activityType", "type"] {
        if let Some(value) = map.get(key).and_then(value_to_string) {
            return Some(normalize_activity_type(&value));
        }
    }

    map.get("activity")
        .and_then(|value| value.as_object())
        .and_then(object_activity_type)
        .or_else(|| {
            map.get("topCandidate")
                .and_then(|value| value.as_object())
                .and_then(object_activity_type)
        })
}

fn parse_geo_coordinate(value: &str) -> Option<(f64, f64)> {
    let coordinate = value.trim().strip_prefix("geo:").unwrap_or(value.trim());
    let (latitude, longitude) = coordinate.split_once(',')?;
    let latitude = latitude.trim().parse::<f64>().ok()?;
    let longitude = longitude.trim().parse::<f64>().ok()?;

    valid_coordinate(latitude, longitude).then_some((latitude, longitude))
}

fn normalize_activity_type(value: &str) -> String {
    value
        .trim()
        .replace(' ', "_")
        .replace('-', "_")
        .to_uppercase()
}

fn value_to_string(value: &serde_json::Value) -> Option<String> {
    value
        .as_str()
        .map(|value| value.to_string())
        .or_else(|| value.as_i64().map(|value| value.to_string()))
}

fn parse_google_time_to_date_time(value: &str) -> Option<(String, Option<String>)> {
    let trimmed = value.trim();
    if trimmed.len() >= 10 && trimmed.as_bytes().get(4) == Some(&b'-') {
        let date = trimmed.get(0..10)?.to_string();
        if !is_valid_archive_date(&date) {
            return None;
        }

        let time = trimmed
            .get(11..16)
            .filter(|time| time.chars().all(|ch| ch.is_ascii_digit() || ch == ':'))
            .map(|time| time.to_string());

        return Some((date, time));
    }

    let millis = trimmed.parse::<i64>().ok()?;
    let seconds = if trimmed.len() > 10 {
        millis / 1000
    } else {
        millis
    };
    unix_seconds_to_date_time(seconds)
}

fn unix_seconds_to_date_time(seconds: i64) -> Option<(String, Option<String>)> {
    let days = seconds.div_euclid(86_400);
    let day_seconds = seconds.rem_euclid(86_400);
    let (year, month, day) = civil_from_days(days);
    let date = format!("{year:04}-{month:02}-{day:02}");
    if !is_valid_archive_date(&date) {
        return None;
    }
    let hour = day_seconds / 3600;
    let minute = (day_seconds % 3600) / 60;
    Some((date, Some(format!("{hour:02}:{minute:02}"))))
}

fn dedupe_timeline_points(points: Vec<TimelinePointDraft>) -> Vec<TimelinePointDraft> {
    let mut seen = std::collections::BTreeSet::new();
    let mut output = Vec::new();

    for point in points {
        let key = format!(
            "{}|{}|{:.6}|{:.6}",
            point.date,
            point.time.as_deref().unwrap_or(""),
            point.latitude,
            point.longitude
        );
        if seen.insert(key) {
            output.push(point);
        }
    }

    output.sort_by(|left, right| {
        left.date
            .cmp(&right.date)
            .then_with(|| left.time.cmp(&right.time))
    });
    output
}

fn extract_ics_events(text: &str) -> Vec<BTreeMap<String, String>> {
    let mut events = Vec::new();
    let mut current_event: Option<BTreeMap<String, String>> = None;

    for line in unfold_ics_lines(text) {
        let Some((name, value)) = parse_ics_line(&line) else {
            continue;
        };

        if name == "BEGIN" && value.eq_ignore_ascii_case("VEVENT") {
            current_event = Some(BTreeMap::new());
            continue;
        }

        if name == "END" && value.eq_ignore_ascii_case("VEVENT") {
            if let Some(event) = current_event.take() {
                events.push(event);
            }
            continue;
        }

        if let Some(event) = current_event.as_mut() {
            event.insert(name, value);
        }
    }

    events
}

fn unfold_ics_lines(text: &str) -> Vec<String> {
    let mut lines: Vec<String> = Vec::new();

    for raw_line in text.replace("\r\n", "\n").replace('\r', "\n").split('\n') {
        if raw_line.starts_with(' ') || raw_line.starts_with('\t') {
            if let Some(previous_line) = lines.last_mut() {
                previous_line.push_str(raw_line.trim_start());
            }
        } else {
            lines.push(raw_line.to_string());
        }
    }

    lines
}

fn parse_ics_line(line: &str) -> Option<(String, String)> {
    let (head, value) = line.split_once(':')?;
    let name = head.split(';').next()?.trim().to_ascii_uppercase();
    (!name.is_empty()).then_some((name, value.to_string()))
}

fn parse_ics_date(value: &str) -> Option<String> {
    let digits: String = value
        .chars()
        .filter(|character| character.is_ascii_digit())
        .take(8)
        .collect();

    if digits.len() != 8 {
        return None;
    }

    normalize_date(
        digits[0..4].to_string(),
        digits[4..6].to_string(),
        digits[6..8].to_string(),
    )
}

fn format_ics_time_range(start_value: &str, end_value: &str) -> String {
    let start_time = parse_ics_time(start_value);
    let end_time = parse_ics_time(end_value);

    match (start_time, end_time) {
        (Some(start), Some(end)) => format!("{start} - {end}"),
        (Some(start), None) => start,
        (None, Some(end)) => end,
        (None, None) => "하루 종일".to_string(),
    }
}

fn parse_ics_time(value: &str) -> Option<String> {
    let time_index = value.find('T')?;
    let digits: String = value[time_index + 1..]
        .chars()
        .filter(|character| character.is_ascii_digit())
        .take(4)
        .collect();

    (digits.len() == 4).then(|| format!("{}:{}", &digits[0..2], &digits[2..4]))
}

fn unescape_ics_text(value: &str) -> String {
    value
        .replace("\\n", "\n")
        .replace("\\N", "\n")
        .replace("\\,", ",")
        .replace("\\;", ";")
        .replace("\\\\", "\\")
}

fn location_to_excerpt(location: &str) -> String {
    if location.is_empty() {
        String::new()
    } else {
        format!("장소: {location}")
    }
}

fn sanitize_record_id(value: &str) -> String {
    let sanitized: String = value
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || matches!(character, '-' | '_') {
                character
            } else {
                '-'
            }
        })
        .take(80)
        .collect();

    if sanitized.trim_matches('-').is_empty() {
        "event".to_string()
    } else {
        sanitized
    }
}

fn build_chat_items(path: &Path, name: &str, size: u64, modified_ms: u128) -> Vec<ArchiveItem> {
    let source_path = archive_absolute_path(path);
    let text = fs::read_to_string(path).unwrap_or_default();
    let date_counts = extract_chat_message_date_counts(&text);
    let display_name = chat_display_name(path, name, &text);

    if date_counts.is_empty() {
        let date = extract_date_from_name(name).unwrap_or_else(|| "unknown".to_string());

        return vec![ArchiveItem {
            name: display_name,
            path: source_path.clone(),
            source_path,
            kind: "chat".to_string(),
            date,
            size,
            modified_ms,
            page: None,
            excerpt: None,
        }];
    }

    date_counts
        .into_iter()
        .map(|(date, count)| ArchiveItem {
            name: format!("{date} chat - {display_name}"),
            path: format!("{source_path}#chat-{date}"),
            source_path: source_path.clone(),
            kind: "chat".to_string(),
            date,
            size,
            modified_ms,
            page: None,
            excerpt: Some(format!("{count} chat messages found on this date.")),
        })
        .collect()
}

fn build_youtube_items(path: &Path, name: &str, size: u64, modified_ms: u128) -> Vec<ArchiveItem> {
    let source_path = archive_absolute_path(path);
    let text = fs::read_to_string(path).unwrap_or_default();
    let history_kind = youtube_history_kind_from_name(name);
    let blocks = split_youtube_activity_blocks_v2(&text);
    let mut items = Vec::new();

    for (index, block) in blocks.iter().enumerate() {
        let clean_text = clean_html_text(block);
        if !looks_like_youtube_takeout_entry_v2(&clean_text, history_kind) {
            continue;
        }

        let Some((date, time)) = parse_youtube_kst_datetime_v2(&clean_text) else {
            continue;
        };

        let anchors = extract_html_links(block);
        let action = detect_youtube_action_v2(history_kind, &clean_text);
        let (title, channel, url) = if action == "search" {
            let query = extract_youtube_search_query_v2(&clean_text)
                .or_else(|| anchors.first().map(|entry| entry.1.clone()))
                .unwrap_or_else(|| "YouTube 검색".to_string());
            let search_url = anchors.first().map(|entry| entry.0.clone()).unwrap_or_default();
            (query, None, search_url)
        } else {
            let title = anchors
                .first()
                .map(|entry| entry.1.clone())
                .or_else(|| extract_youtube_watch_title_v2(&clean_text))
                .unwrap_or_else(|| "YouTube 시청".to_string());
            let channel = anchors.get(1).map(|entry| entry.1.clone());
            let video_url = anchors.first().map(|entry| entry.0.clone()).unwrap_or_default();
            (title, channel, video_url)
        };

        let name_prefix = if action == "search" {
            "youtube search"
        } else {
            "youtube watch"
        };
        let display_title = if action == "search" {
            format!("{title} 검색")
        } else {
            title.clone()
        };
        let mut excerpt_parts = vec![
            if action == "search" {
                "youtube_search_history".to_string()
            } else {
                "youtube_watch_history".to_string()
            },
            format!("time={}", time.clone().unwrap_or_default()),
            format!("title={title}"),
        ];
        if let Some(channel_name) = channel.as_deref().filter(|value| !value.trim().is_empty()) {
            excerpt_parts.push(format!("channel={channel_name}"));
        }
        if !url.trim().is_empty() {
            excerpt_parts.push(format!("url={url}"));
        }

        items.push(ArchiveItem {
            name: format!("{date} {name_prefix} - {display_title}"),
            path: format!("{source_path}#youtube-{action}-{date}-{index}"),
            source_path: source_path.clone(),
            kind: "youtube".to_string(),
            date,
            size,
            modified_ms,
            page: Some(index + 1),
            excerpt: Some(excerpt_parts.join(" | ")),
        });
    }

    dedupe_exact_archive_records(items)
}

fn split_youtube_activity_blocks_v2(text: &str) -> Vec<String> {
    let marker = "content-cell";
    if text.contains(marker) {
        return text
            .split(marker)
            .skip(1)
            .map(|part| part.to_string())
            .collect();
    }

    text.split("outer-cell")
        .skip(1)
        .map(|part| part.to_string())
        .collect()
}

fn looks_like_youtube_takeout_entry_v2(clean_text: &str, file_kind: Option<&str>) -> bool {
    clean_text.contains("YouTube")
        && clean_text.contains("KST")
        && (file_kind.is_some()
            || clean_text.contains(KO_YOUTUBE_SEARCHED)
            || clean_text.contains(KO_YOUTUBE_WATCHED)
            || clean_text.contains("searched for")
            || clean_text.contains("watched")
            || clean_text.contains(KO_YOUTUBE_PRODUCT)
            || clean_text.contains("Product: YouTube"))
}

fn detect_youtube_action_v2(file_kind: Option<&str>, clean_text: &str) -> &'static str {
    if file_kind == Some("search")
        || clean_text.contains(KO_YOUTUBE_SEARCHED)
        || clean_text.contains("searched for")
    {
        "search"
    } else {
        "watch"
    }
}

fn clean_youtube_action_subject(value: &str) -> String {
    let mut cleaned = value.trim().trim_matches('"').trim().to_string();
    for suffix in [
        KO_OBJECT_SUFFIX_PAREN,
        KO_OBJECT_SUFFIX_EUL,
        KO_OBJECT_SUFFIX_REUL,
        ".",
    ] {
        cleaned = cleaned.trim_end_matches(suffix).trim().to_string();
    }
    cleaned
}

fn extract_youtube_search_query_v2(clean_text: &str) -> Option<String> {
    let mut cursor = 0;
    while let Some(start_offset) = clean_text[cursor..].find('"') {
        let start = cursor + start_offset;
        let Some(end_offset) = clean_text[start + 1..].find('"') else {
            break;
        };
        let end = start + 1 + end_offset;
        let value = clean_text[start + 1..end].trim();
        if !value.is_empty() && !value.eq_ignore_ascii_case("youtube") {
            return Some(value.to_string());
        }
        cursor = end + 1;
    }

    clean_text
        .split(KO_YOUTUBE_SEARCHED)
        .next()
        .and_then(|prefix| prefix.split("YouTube").last())
        .map(clean_youtube_action_subject)
        .filter(|value| !value.is_empty())
}

fn extract_youtube_watch_title_v2(clean_text: &str) -> Option<String> {
    clean_text
        .split(KO_YOUTUBE_WATCHED)
        .next()
        .and_then(|prefix| prefix.split("YouTube").last())
        .map(clean_youtube_action_subject)
        .filter(|value| !value.is_empty())
}

fn parse_youtube_kst_datetime_v2(clean_text: &str) -> Option<(String, Option<String>)> {
    let tokens = clean_text.split_whitespace().collect::<Vec<_>>();

    for index in 0..tokens.len().saturating_sub(5) {
        if tokens.get(index + 5).copied() != Some("KST") {
            continue;
        }

        let year = tokens[index].trim_end_matches('.').parse::<u16>().ok()?;
        let month = tokens[index + 1].trim_end_matches('.').parse::<u8>().ok()?;
        let day = tokens[index + 2].trim_end_matches('.').parse::<u8>().ok()?;
        let meridiem = tokens[index + 3];
        let time_parts = tokens[index + 4]
            .split(':')
            .filter_map(|part| part.parse::<u8>().ok())
            .collect::<Vec<_>>();
        if time_parts.len() < 2 {
            continue;
        }
        let mut hour = time_parts[0];
        let minute = time_parts[1];
        let second = *time_parts.get(2).unwrap_or(&0);
        if meridiem.eq_ignore_ascii_case("PM") && hour < 12 {
            hour += 12;
        }
        if meridiem.eq_ignore_ascii_case("AM") && hour == 12 {
            hour = 0;
        }
        if meridiem == KO_PM && hour < 12 {
            hour += 12;
        }
        if meridiem == KO_AM && hour == 12 {
            hour = 0;
        }

        return Some((
            format!("{year:04}-{month:02}-{day:02}"),
            Some(format!("{hour:02}:{minute:02}:{second:02}")),
        ));
    }

    None
}

#[allow(dead_code)]
fn build_youtube_items_legacy(path: &Path, name: &str, size: u64, modified_ms: u128) -> Vec<ArchiveItem> {
    let source_path = archive_absolute_path(path);
    let text = fs::read_to_string(path).unwrap_or_default();
    let history_kind = youtube_history_kind_from_name(name);
    let blocks = split_youtube_activity_blocks(&text);
    let mut items = Vec::new();

    for (index, block) in blocks.iter().enumerate() {
        let clean_text = clean_html_text(block);
        if !looks_like_youtube_takeout_entry(&clean_text) {
            continue;
        }

        let Some((date, time)) = parse_youtube_kst_datetime(&clean_text) else {
            continue;
        };

        let anchors = extract_html_links(block);
        let action = detect_youtube_action(history_kind, &clean_text);
        let (title, channel, url) = if action == "search" {
            let query = extract_youtube_search_query(&clean_text)
                .or_else(|| anchors.first().map(|entry| entry.1.clone()))
                .unwrap_or_else(|| "YouTube 검색".to_string());
            let search_url = anchors.first().map(|entry| entry.0.clone()).unwrap_or_default();
            (query, None, search_url)
        } else {
            let title = anchors
                .first()
                .map(|entry| entry.1.clone())
                .or_else(|| extract_youtube_watch_title(&clean_text))
                .unwrap_or_else(|| "YouTube 시청".to_string());
            let channel = anchors.get(1).map(|entry| entry.1.clone());
            let video_url = anchors.first().map(|entry| entry.0.clone()).unwrap_or_default();
            (title, channel, video_url)
        };

        let name_prefix = if action == "search" {
            "youtube search"
        } else {
            "youtube watch"
        };
        let display_title = if action == "search" {
            format!("{title} 검색")
        } else {
            title.clone()
        };
        let mut excerpt_parts = vec![
            format!(
                "{}",
                if action == "search" {
                    "youtube_search_history"
                } else {
                    "youtube_watch_history"
                }
            ),
            format!("time={}", time.clone().unwrap_or_default()),
            format!("title={title}"),
        ];
        if let Some(channel_name) = channel.as_deref().filter(|value| !value.trim().is_empty()) {
            excerpt_parts.push(format!("channel={channel_name}"));
        }
        if !url.trim().is_empty() {
            excerpt_parts.push(format!("url={url}"));
        }

        items.push(ArchiveItem {
            name: format!("{date} {name_prefix} - {display_title}"),
            path: format!("{source_path}#youtube-{action}-{date}-{index}"),
            source_path: source_path.clone(),
            kind: "youtube".to_string(),
            date,
            size,
            modified_ms,
            page: Some(index + 1),
            excerpt: Some(excerpt_parts.join(" | ")),
        });
    }

    dedupe_exact_archive_records(items)
}

fn youtube_history_kind_from_name(name: &str) -> Option<&'static str> {
    let normalized_name = name.to_ascii_lowercase();
    if normalized_name.contains("search-history") {
        Some("search")
    } else if normalized_name.contains("watch-history") {
        Some("watch")
    } else {
        None
    }
}

fn looks_like_youtube_takeout_html(path: &Path, name: &str, text: &str) -> bool {
    let Some(history_kind) = youtube_history_kind_from_name(name) else {
        return false;
    };
    let normalized_path = path.to_string_lossy().to_lowercase();
    let clean_text = clean_html_text(text);
    let has_youtube_marker = clean_text.contains("YouTube") || normalized_path.contains("youtube");
    let has_action = match history_kind {
        "search" => clean_text.contains("검색했습니다") || clean_text.contains("searched for"),
        "watch" => clean_text.contains("시청했습니다") || clean_text.contains("watched"),
        _ => false,
    };

    has_youtube_marker && (has_action || clean_text.contains("제품: YouTube") || clean_text.contains("Product: YouTube"))
}

fn split_youtube_activity_blocks(text: &str) -> Vec<String> {
    let marker = "content-cell";
    if text.contains(marker) {
        return text
            .split(marker)
            .skip(1)
            .map(|part| part.to_string())
            .collect();
    }

    text.split("outer-cell")
        .skip(1)
        .map(|part| part.to_string())
        .collect()
}

fn looks_like_youtube_takeout_entry(clean_text: &str) -> bool {
    clean_text.contains("YouTube")
        && clean_text.contains("KST")
        && (clean_text.contains("검색했습니다")
            || clean_text.contains("시청했습니다")
            || clean_text.contains("searched for")
            || clean_text.contains("watched")
            || clean_text.contains("제품: YouTube")
            || clean_text.contains("Product: YouTube"))
}

fn detect_youtube_action(file_kind: Option<&str>, clean_text: &str) -> &'static str {
    if file_kind == Some("search") || clean_text.contains("검색했습니다") || clean_text.contains("searched for") {
        "search"
    } else {
        "watch"
    }
}

fn extract_youtube_search_query(clean_text: &str) -> Option<String> {
    let mut cursor = 0;
    while let Some(start_offset) = clean_text[cursor..].find('"') {
        let start = cursor + start_offset;
        let Some(end_offset) = clean_text[start + 1..].find('"') else {
            break;
        };
        let end = start + 1 + end_offset;
        let value = clean_text[start + 1..end].trim();
        let rest = &clean_text[end + 1..];
        if !value.is_empty()
            && !value.eq_ignore_ascii_case("youtube")
            && (rest.contains("검색했습니다") || rest.contains("searched for"))
        {
            return Some(value.to_string());
        }
        cursor = end + 1;
    }

    clean_text
        .split("를 검색했습니다")
        .next()
        .and_then(|prefix| prefix.split("YouTube").last())
        .map(|value| value.trim().trim_matches('"').to_string())
        .filter(|value| !value.is_empty())
}

fn extract_youtube_watch_title(clean_text: &str) -> Option<String> {
    clean_text
        .split("시청했습니다")
        .next()
        .and_then(|prefix| prefix.split("YouTube").last())
        .map(|value| value.trim().trim_matches('"').to_string())
        .filter(|value| !value.is_empty())
}

fn parse_youtube_kst_datetime(clean_text: &str) -> Option<(String, Option<String>)> {
    let tokens = clean_text.split_whitespace().collect::<Vec<_>>();

    for index in 0..tokens.len().saturating_sub(5) {
        if tokens.get(index + 5).copied() != Some("KST") {
            continue;
        }

        let year = tokens[index].trim_end_matches('.').parse::<u16>().ok()?;
        let month = tokens[index + 1].trim_end_matches('.').parse::<u8>().ok()?;
        let day = tokens[index + 2].trim_end_matches('.').parse::<u8>().ok()?;
        let meridiem = tokens[index + 3];
        let time_parts = tokens[index + 4]
            .split(':')
            .filter_map(|part| part.parse::<u8>().ok())
            .collect::<Vec<_>>();
        if time_parts.len() < 2 {
            continue;
        }
        let mut hour = time_parts[0];
        let minute = time_parts[1];
        let second = *time_parts.get(2).unwrap_or(&0);
        if meridiem.eq_ignore_ascii_case("PM") && hour < 12 {
            hour += 12;
        }
        if meridiem.eq_ignore_ascii_case("AM") && hour == 12 {
            hour = 0;
        }
        if meridiem == "오후" && hour < 12 {
            hour += 12;
        }
        if meridiem == "오전" && hour == 12 {
            hour = 0;
        }

        return Some((
            format!("{year:04}-{month:02}-{day:02}"),
            Some(format!("{hour:02}:{minute:02}:{second:02}")),
        ));
    }

    None
}

fn extract_html_links(block: &str) -> Vec<(String, String)> {
    let mut links = Vec::new();
    let mut cursor = 0;

    while let Some(anchor_start_offset) = block[cursor..].find("<a") {
        let anchor_start = cursor + anchor_start_offset;
        let Some(tag_end_offset) = block[anchor_start..].find('>') else {
            break;
        };
        let tag_end = anchor_start + tag_end_offset;
        let tag = &block[anchor_start..=tag_end];
        let href = extract_html_attribute(tag, "href").unwrap_or_default();
        let Some(anchor_end_offset) = block[tag_end + 1..].find("</a>") else {
            cursor = tag_end + 1;
            continue;
        };
        let anchor_end = tag_end + 1 + anchor_end_offset;
        let label = clean_html_text(&block[tag_end + 1..anchor_end]);

        if !label.trim().is_empty() {
            links.push((decode_basic_html_entities(&href), label));
        }

        cursor = anchor_end + "</a>".len();
    }

    links
}

fn extract_html_attribute(tag: &str, attribute: &str) -> Option<String> {
    let needle = format!("{attribute}=\"");
    let start = tag.find(&needle)? + needle.len();
    let end = tag[start..].find('"')?;
    Some(tag[start..start + end].to_string())
}

fn chat_display_name(path: &Path, name: &str, text: &str) -> String {
    if looks_like_kakaotalk_export_text(name, text) || path_contains_kakaotalk_marker(path) {
        if let Some(room_name) = extract_kakaotalk_room_name_from_path(path) {
            return format!("카카오톡 - {room_name}");
        }

        if let Some(participants) = extract_kakaotalk_participant_title(text) {
            return format!("카카오톡 - {participants}");
        }

        return "카카오톡 대화".to_string();
    }

    if looks_like_discord_export(path, name, text) {
        if let Some(title) = extract_discord_chat_title(path, name, text) {
            return format!("Discord - {title}");
        }

        return "Discord 대화".to_string();
    }

    name.to_string()
}

fn looks_like_discord_export(path: &Path, name: &str, text: &str) -> bool {
    let normalized_name = name.to_lowercase();
    normalized_name.contains("direct messages")
        || normalized_name.contains("discord")
        || path_contains_discord_marker(path)
        || text.contains("chatlog__")
        || (text.contains("Guild:") && text.contains("Channel:"))
}

fn path_contains_discord_marker(path: &Path) -> bool {
    let normalized_path = path.to_string_lossy().to_lowercase();
    normalized_path.contains("direct messages")
        || normalized_path.contains("discord")
        || normalized_path.contains("discordchatexporter")
        || normalized_path.contains("chatlog")
}

fn extract_discord_chat_title(path: &Path, name: &str, text: &str) -> Option<String> {
    clean_discord_chat_title(name)
        .or_else(|| {
            path.ancestors()
                .filter_map(|ancestor| ancestor.file_name()?.to_str())
                .find_map(clean_discord_chat_title)
        })
        .or_else(|| extract_discord_title_from_text(text))
}

fn clean_discord_chat_title(value: &str) -> Option<String> {
    let mut title = value
        .trim()
        .trim_end_matches(".html")
        .trim_end_matches(".htm")
        .trim_end_matches(".txt")
        .trim_end_matches(".csv")
        .trim();

    if let Some(index) = title.find("Direct Messages - ") {
        title = &title[index + "Direct Messages - ".len()..];
        title = title.split(" [").next().unwrap_or(title).trim();
        return non_empty_title(title);
    }

    if let Some(index) = title.find("Discord - ") {
        title = &title[index + "Discord - ".len()..];
        title = title.split(" [").next().unwrap_or(title).trim();
        return clean_discord_server_channel_title(title);
    }

    None
}

fn extract_discord_title_from_text(text: &str) -> Option<String> {
    let mut guild = None::<String>;
    let mut channel = None::<String>;

    for line in text.lines().take(80) {
        let trimmed = line.trim();
        if let Some(value) = trimmed.strip_prefix("Guild:") {
            guild = non_empty_title(value.trim());
        } else if let Some(value) = trimmed.strip_prefix("Channel:") {
            channel = non_empty_title(value.trim());
        }
    }

    format_discord_chat_title(guild.as_deref(), channel.as_deref())
        .or_else(|| extract_discord_preamble_title(text))
        .or_else(|| extract_html_title(text).and_then(|title| clean_discord_chat_title(&title)))
}

fn extract_discord_preamble_title(text: &str) -> Option<String> {
    let entries = extract_html_class_text_entries(text, "preamble__entry");
    let guild = entries.first().map(String::as_str);
    let channel = entries.get(1).map(String::as_str);

    format_discord_chat_title(guild, channel)
}

fn extract_html_class_text_entries(text: &str, class_name: &str) -> Vec<String> {
    let lower_text = text.to_lowercase();
    let class_name = class_name.to_lowercase();
    let mut entries = Vec::new();
    let mut cursor = 0usize;

    while let Some(relative_marker) = lower_text[cursor..].find(&class_name) {
        let marker_index = cursor + relative_marker;
        let Some(relative_content_start) = lower_text[marker_index..].find('>') else {
            break;
        };
        let content_start = marker_index + relative_content_start + 1;
        let Some(relative_content_end) = lower_text[content_start..].find("</") else {
            break;
        };
        let content_end = content_start + relative_content_end;

        if let Some(value) = clean_html_text_fragment(&text[content_start..content_end]) {
            entries.push(value);
        }

        cursor = content_end + 2;
        if entries.len() >= 4 {
            break;
        }
    }

    entries
}

fn clean_html_text_fragment(value: &str) -> Option<String> {
    let mut output = String::new();
    let mut in_tag = false;

    for character in value.chars() {
        match character {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => output.push(character),
            _ => {}
        }
    }

    let decoded = decode_basic_html_entities(&output);
    let normalized = decoded.split_whitespace().collect::<Vec<_>>().join(" ");
    non_empty_title(&normalized)
}

fn format_discord_chat_title(guild: Option<&str>, channel: Option<&str>) -> Option<String> {
    let guild = guild.and_then(clean_discord_title_part);
    let channel = channel.and_then(clean_discord_title_part);

    match (guild.as_deref(), channel.as_deref()) {
        (Some("Direct Messages"), Some(channel)) => non_empty_title(channel),
        (Some(guild), Some(channel)) if guild.eq_ignore_ascii_case(channel) => {
            non_empty_title(guild)
        }
        (Some(guild), Some(channel)) => {
            non_empty_title(&format!("{guild} #{}", channel.trim_start_matches('#')))
        }
        (_, Some(channel)) => non_empty_title(channel),
        (Some(guild), _) => non_empty_title(guild),
        _ => None,
    }
}

fn clean_discord_server_channel_title(value: &str) -> Option<String> {
    let cleaned = value
        .replace(" / ", " #")
        .replace(" - #", " #")
        .trim()
        .to_string();
    let parts: Vec<String> = cleaned
        .split(" - ")
        .filter_map(clean_discord_title_part)
        .collect();

    if parts.len() >= 2 {
        return non_empty_title(&format!("{} #{}", parts[0], parts[1..].join(" ")));
    }

    clean_discord_title_part(&cleaned)
}

fn clean_discord_title_part(value: &str) -> Option<String> {
    let cleaned = value
        .trim()
        .trim_start_matches('#')
        .split(" [")
        .next()
        .unwrap_or(value)
        .trim();

    non_empty_title(cleaned)
}

fn extract_html_title(text: &str) -> Option<String> {
    let lower_text = text.to_lowercase();
    let start = lower_text.find("<title>")? + "<title>".len();
    let end = lower_text[start..].find("</title>")? + start;
    non_empty_title(&decode_basic_html_entities(&text[start..end]))
}

fn decode_basic_html_entities(value: &str) -> String {
    value
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&nbsp;", " ")
}

fn non_empty_title(value: &str) -> Option<String> {
    let title = value.trim();
    if title.is_empty() {
        None
    } else {
        Some(title.to_string())
    }
}

fn path_contains_kakaotalk_marker(path: &Path) -> bool {
    path.to_string_lossy().to_lowercase().contains("kakaotalk")
        || path.to_string_lossy().to_lowercase().contains("kakao")
}

fn extract_kakaotalk_room_name_from_path(path: &Path) -> Option<String> {
    path.ancestors().find_map(|ancestor| {
        let name = ancestor.file_name()?.to_str()?.trim();
        let normalized = name.to_lowercase();
        if !(normalized.contains("kakaotalk") || normalized.contains("kakao")) {
            return None;
        }

        clean_kakaotalk_room_name(name)
    })
}

fn clean_kakaotalk_room_name(value: &str) -> Option<String> {
    let mut name = value.trim().to_string();
    for prefix in [
        "Kakaotalk_Chat_",
        "KakaoTalk_Chat_",
        "Kakaotalk Chat ",
        "KakaoTalk Chat ",
        "Kakaotalk_",
        "KakaoTalk_",
        "카카오톡_채팅_",
        "카카오톡 채팅 ",
        "카카오톡_",
    ] {
        if name.to_lowercase().starts_with(&prefix.to_lowercase()) {
            name = name[prefix.len()..].to_string();
            break;
        }
    }

    let name = name
        .trim_matches(|character| character == '_' || character == '-' || character == ' ')
        .trim();
    if name.is_empty() || name.eq_ignore_ascii_case("chat") {
        None
    } else {
        Some(name.to_string())
    }
}

fn extract_kakaotalk_participant_title(text: &str) -> Option<String> {
    let mut participants: Vec<String> = Vec::new();

    for message in extract_plain_text_chat_messages(text).into_iter().take(80) {
        let author = message.author.trim();
        if author.is_empty() || participants.iter().any(|person| person == author) {
            continue;
        }

        participants.push(author.to_string());
        if participants.len() >= 3 {
            break;
        }
    }

    if participants.is_empty() {
        None
    } else {
        Some(participants.join(", "))
    }
}

fn dedupe_chat_items(items: Vec<ArchiveItem>) -> Vec<ArchiveItem> {
    let mut output: Vec<ArchiveItem> = Vec::new();
    let mut seen_chat_days: BTreeMap<String, usize> = BTreeMap::new();
    let mut source_signature_cache: BTreeMap<String, BTreeMap<String, String>> = BTreeMap::new();

    for item in items {
        let Some(signature) = chat_item_signature(&item, &mut source_signature_cache) else {
            output.push(item);
            continue;
        };

        if let Some(existing_index) = seen_chat_days.get(&signature).copied() {
            if chat_item_quality(&item) > chat_item_quality(&output[existing_index]) {
                output[existing_index] = item;
            }
            continue;
        }

        seen_chat_days.insert(signature, output.len());
        output.push(item);
    }

    output
}

fn dedupe_exact_archive_records(items: Vec<ArchiveItem>) -> Vec<ArchiveItem> {
    let mut output: Vec<ArchiveItem> = Vec::new();
    let mut seen_records: BTreeMap<String, usize> = BTreeMap::new();

    for item in items {
        let signature = exact_archive_record_signature(&item);

        if let Some(existing_index) = seen_records.get(&signature).copied() {
            if archive_item_quality(&item) > archive_item_quality(&output[existing_index]) {
                output[existing_index] = item;
            }
            continue;
        }

        seen_records.insert(signature, output.len());
        output.push(item);
    }

    output
}

fn exact_archive_record_signature(item: &ArchiveItem) -> String {
    format!(
        "{}::{}::{}::{}",
        normalize_path_key(&item.source_path),
        item.kind,
        item.date,
        item.page
            .map(|page| page.to_string())
            .unwrap_or_else(|| "-".to_string())
    )
}

fn archive_item_quality(item: &ArchiveItem) -> (u8, u64, u128) {
    if item.kind == "chat" {
        return chat_item_quality(item);
    }

    let excerpt_score = item
        .excerpt
        .as_deref()
        .map(|excerpt| (!excerpt.trim().is_empty()) as u8)
        .unwrap_or(0);

    (excerpt_score, item.size, item.modified_ms)
}

fn chat_item_signature(
    item: &ArchiveItem,
    source_signature_cache: &mut BTreeMap<String, BTreeMap<String, String>>,
) -> Option<String> {
    if item.kind != "chat" || item.date == "unknown" {
        return None;
    }

    let source_key = normalize_path_key(&item.source_path);
    if !source_signature_cache.contains_key(&source_key) {
        let signatures = fs::read_to_string(&item.source_path)
            .ok()
            .map(|text| chat_signatures_by_date(&text))
            .unwrap_or_default();
        source_signature_cache.insert(source_key.clone(), signatures);
    }

    source_signature_cache
        .get(&source_key)
        .and_then(|signatures| signatures.get(&item.date))
        .cloned()
}

fn chat_signatures_by_date(text: &str) -> BTreeMap<String, String> {
    extract_chat_messages_by_date(text)
        .into_iter()
        .filter_map(|(date, messages)| {
            (!messages.is_empty()).then(|| {
                let signature = chat_messages_signature(&date, &messages);
                (date, signature)
            })
        })
        .collect()
}

fn chat_messages_signature(date: &str, messages: &[ChatMessage]) -> String {
    let mut hasher = DefaultHasher::new();
    date.hash(&mut hasher);
    messages.len().hash(&mut hasher);

    for message in messages {
        message.time.hash(&mut hasher);
        normalized_chat_message_text(&message.content).hash(&mut hasher);
    }

    hasher.finish().to_string()
}

fn normalized_chat_message_text(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn chat_item_quality(item: &ArchiveItem) -> (u8, u64, u128) {
    let extension_score = Path::new(&item.source_path)
        .extension()
        .and_then(|value| value.to_str())
        .map(|extension| match extension.to_ascii_lowercase().as_str() {
            "html" => 2,
            "txt" => 1,
            _ => 0,
        })
        .unwrap_or(0);

    (extension_score, item.size, item.modified_ms)
}

#[cfg(test)]
fn extract_chat_date_counts(text: &str) -> BTreeMap<String, usize> {
    extract_chat_message_date_counts(text)
}

fn extract_chat_message_date_counts(text: &str) -> BTreeMap<String, usize> {
    let mut counts = BTreeMap::new();

    for container in split_message_containers(text) {
        if let Some(date) = extract_chat_message_date(container) {
            if has_chat_message_body(container) {
                *counts.entry(date).or_insert(0) += 1;
            }
        }
    }

    if counts.is_empty() {
        for message in extract_plain_text_chat_messages(text) {
            *counts.entry(message.date).or_insert(0) += 1;
        }
    }

    counts
}

fn extract_chat_message_date(container: &str) -> Option<String> {
    let title =
        timestamp_title_value(container).or_else(|| first_attr_value(container, "title=\""))?;
    extract_date_from_korean_title(title).or_else(|| extract_date_from_name(title))
}

fn extract_chat_messages_for_date(text: &str, target_date: &str) -> Vec<ChatMessage> {
    extract_chat_messages_by_date(text)
        .remove(target_date)
        .unwrap_or_default()
}

fn extract_chat_messages_by_date(text: &str) -> BTreeMap<String, Vec<ChatMessage>> {
    let mut html_messages: BTreeMap<String, Vec<ChatMessage>> = BTreeMap::new();

    for container in split_message_containers(text) {
        let Some(date) = extract_chat_message_date(container) else {
            continue;
        };

        if let Some(message) = parse_chat_message(container, &date) {
            html_messages.entry(date).or_default().push(message);
        }
    }

    if !html_messages.is_empty() {
        return html_messages;
    }

    let mut plain_messages: BTreeMap<String, Vec<ChatMessage>> = BTreeMap::new();
    for message in extract_plain_text_chat_messages(text) {
        plain_messages
            .entry(message.date)
            .or_default()
            .push(ChatMessage {
                author: message.author,
                time: message.time,
                content: message.content,
            });
    }

    plain_messages
}

#[derive(Debug)]
struct PlainTextChatMessage {
    date: String,
    author: String,
    time: String,
    content: String,
}

fn extract_plain_text_chat_messages(text: &str) -> Vec<PlainTextChatMessage> {
    let mut messages = Vec::new();
    let mut current: Option<PlainTextChatMessageDraft> = None;
    let mut current_kakao_date: Option<String> = None;

    for line in text.lines() {
        if let Some(date) = parse_kakao_date_separator(line) {
            push_plain_text_chat_message(&mut messages, current.take());
            current_kakao_date = Some(date);
            continue;
        }

        if let Some((date, time, author, content)) =
            parse_kakao_bracket_message_line(line, current_kakao_date.as_deref())
        {
            push_plain_text_chat_message(&mut messages, current.take());
            current = Some(PlainTextChatMessageDraft {
                date,
                time,
                author,
                content_lines: vec![content],
            });
            continue;
        }

        if let Some((date, time, author, content)) = parse_kakao_inline_message_line(line) {
            push_plain_text_chat_message(&mut messages, current.take());
            current = Some(PlainTextChatMessageDraft {
                date,
                time,
                author,
                content_lines: vec![content],
            });
            continue;
        }

        if let Some((date, time, author)) = parse_plain_text_chat_header(line) {
            push_plain_text_chat_message(&mut messages, current.take());
            current = Some(PlainTextChatMessageDraft {
                date,
                time,
                author,
                content_lines: Vec::new(),
            });
            continue;
        }

        if let Some(message) = current.as_mut() {
            let trimmed = line.trim();
            if !trimmed.is_empty() {
                message.content_lines.push(trimmed.to_string());
            }
        }
    }

    push_plain_text_chat_message(&mut messages, current);
    messages
}

#[derive(Debug)]
struct PlainTextChatMessageDraft {
    date: String,
    author: String,
    time: String,
    content_lines: Vec<String>,
}

fn push_plain_text_chat_message(
    messages: &mut Vec<PlainTextChatMessage>,
    draft: Option<PlainTextChatMessageDraft>,
) {
    let Some(draft) = draft else {
        return;
    };

    let content = draft.content_lines.join("\n");
    if content.trim().is_empty() {
        return;
    }

    messages.push(PlainTextChatMessage {
        date: draft.date,
        author: draft.author,
        time: draft.time,
        content,
    });
}

fn parse_plain_text_chat_header(line: &str) -> Option<(String, String, String)> {
    let trimmed = line.trim();
    if !trimmed.starts_with('[') {
        return None;
    }

    let close_index = trimmed.find(']')?;
    let header = trimmed[1..close_index].trim();
    let author = trimmed[close_index + 1..].trim().to_string();
    let date = extract_date_from_name(header)?;
    let time = header.get(10..).unwrap_or_default().trim().to_string();

    if author.is_empty() || !looks_like_chat_time(&time) {
        return None;
    }

    Some((date, time, author))
}

fn parse_kakao_date_separator(line: &str) -> Option<String> {
    let trimmed = line.trim().trim_matches('-').trim();

    if trimmed.len() > 80
        || !(trimmed.contains('년') && trimmed.contains('월') && trimmed.contains('일'))
    {
        return None;
    }

    extract_korean_date_anywhere(trimmed)
}

fn parse_kakao_bracket_message_line(
    line: &str,
    current_date: Option<&str>,
) -> Option<(String, String, String, String)> {
    let date = current_date?.to_string();
    let trimmed = line.trim();

    if !trimmed.starts_with('[') {
        return None;
    }

    let first_close = trimmed.find(']')?;
    let author = trimmed[1..first_close].trim().to_string();
    let rest = trimmed[first_close + 1..].trim_start();

    if !rest.starts_with('[') {
        return None;
    }

    let second_close = rest.find(']')?;
    let time = rest[1..second_close].trim().to_string();
    let content = rest[second_close + 1..].trim().to_string();

    if author.is_empty() || content.is_empty() || !looks_like_chat_time(&time) {
        return None;
    }

    Some((date, time, author, content))
}

fn parse_kakao_inline_message_line(line: &str) -> Option<(String, String, String, String)> {
    let trimmed = line.trim();
    let comma_index = trimmed.find(',')?;
    let left = trimmed[..comma_index].trim();
    let right = trimmed[comma_index + 1..].trim();
    let (author, content) = if let Some(colon_index) = right.find(" : ") {
        (
            right[..colon_index].trim().to_string(),
            right[colon_index + 3..].trim().to_string(),
        )
    } else {
        let colon_index = right.find(':')?;
        (
            right[..colon_index].trim().to_string(),
            right[colon_index + 1..].trim().to_string(),
        )
    };

    if author.is_empty() || content.is_empty() {
        return None;
    }

    let date = extract_korean_date_anywhere(left)
        .or_else(|| extract_kakao_numeric_date(left))
        .or_else(|| extract_date_from_name(left))?;
    let time = extract_kakao_time(left)?;

    Some((date, time, author, content))
}

fn extract_kakao_numeric_date(text: &str) -> Option<String> {
    let mut numbers = Vec::new();
    let mut current = String::new();

    for character in text.chars() {
        if character.is_ascii_digit() {
            current.push(character);
            continue;
        }

        if !current.is_empty() {
            numbers.push(current.clone());
            current.clear();
        }

        if numbers.len() >= 3 {
            break;
        }
    }

    if !current.is_empty() && numbers.len() < 3 {
        numbers.push(current);
    }

    if numbers.len() < 3 {
        return None;
    }

    normalize_date(numbers[0].clone(), numbers[1].clone(), numbers[2].clone())
}

fn extract_kakao_time(text: &str) -> Option<String> {
    for marker in ["오전", "오후", "AM", "PM", "am", "pm"] {
        if let Some(index) = text.find(marker) {
            let time = text[index..].trim().to_string();
            if looks_like_chat_time(&time) {
                return Some(time);
            }
        }
    }

    None
}

fn extract_korean_date_anywhere(text: &str) -> Option<String> {
    for (index, character) in text.char_indices() {
        if character.is_ascii_digit() {
            if let Some(date) = extract_date_from_korean_title(&text[index..]) {
                return Some(date);
            }
        }
    }

    None
}

fn looks_like_chat_time(time: &str) -> bool {
    let normalized = time.to_ascii_lowercase();
    normalized.contains(':')
        && (normalized.contains("am")
            || normalized.contains("pm")
            || time.contains("오전")
            || time.contains("오후"))
}

fn split_message_containers(text: &str) -> Vec<&str> {
    let marker = "<div id=chatlog__message-container-";
    let mut containers = Vec::new();
    let mut rest = text;

    while let Some(start) = rest.find(marker) {
        let from_marker = &rest[start..];
        let next_search_start = marker.len();
        let next = from_marker[next_search_start..].find(marker);

        if let Some(next) = next {
            let end = next_search_start + next;
            containers.push(&from_marker[..end]);
            rest = &from_marker[end..];
        } else {
            containers.push(from_marker);
            break;
        }
    }

    containers
}

fn parse_chat_message(container: &str, target_date: &str) -> Option<ChatMessage> {
    let title =
        timestamp_title_value(container).or_else(|| first_attr_value(container, "title=\""))?;
    let date = extract_date_from_korean_title(title).or_else(|| extract_date_from_name(title))?;

    if date != target_date {
        return None;
    }

    let author = extract_between_after(container, "chatlog__author", ">", "</span>")
        .map(clean_html_text)
        .filter(|value| !value.is_empty())
        .unwrap_or_default();

    let time = extract_time_from_title(title).unwrap_or_else(|| {
        extract_between_after(container, "chatlog__timestamp", ">", "</a>")
            .map(clean_html_text)
            .unwrap_or_default()
    });

    let mut parts = extract_chat_message_parts(container);

    let attachment_count = container.matches("chatlog__attachment").count();
    if attachment_count > 0 {
        parts.push(format!("[attachment x{attachment_count}]"));
    }

    if parts.is_empty() {
        return None;
    }

    Some(ChatMessage {
        author,
        time,
        content: parts.join("\n"),
    })
}

fn timestamp_title_value<'a>(container: &'a str) -> Option<&'a str> {
    let timestamp_index = container
        .find("chatlog__timestamp")
        .or_else(|| container.find("chatlog__short-timestamp"))?;
    first_attr_value(&container[timestamp_index..], "title=\"")
}

fn has_chat_message_body(container: &str) -> bool {
    !extract_chat_message_parts(container).is_empty() || container.contains("chatlog__attachment")
}

fn extract_chat_message_parts(container: &str) -> Vec<String> {
    let mut parts = Vec::new();
    let mut rest = container;
    let content_markers = ["chatlog__markdown-preserve", "chatlog__content"];

    loop {
        let Some((marker, index)) = content_markers
            .iter()
            .filter_map(|marker| rest.find(marker).map(|index| (*marker, index)))
            .min_by_key(|(_, index)| *index)
        else {
            break;
        };

        let after_marker = &rest[index + marker.len()..];
        let Some(start) = after_marker.find('>') else {
            break;
        };
        let content_start = start + 1;
        let end = after_marker[content_start..]
            .find("</span>")
            .or_else(|| after_marker[content_start..].find("</div>"));
        let Some(end) = end else {
            break;
        };
        let raw = &after_marker[content_start..content_start + end];
        let cleaned = clean_html_text(raw);

        if !cleaned.is_empty() {
            parts.push(cleaned);
        }

        rest = &after_marker[content_start + end..];
    }

    parts
}

fn first_attr_value<'a>(text: &'a str, marker: &str) -> Option<&'a str> {
    let start = text.find(marker)? + marker.len();
    let rest = &text[start..];
    let end = rest.find('"')?;
    Some(&rest[..end])
}

fn extract_between_after<'a>(
    text: &'a str,
    marker: &str,
    start_marker: &str,
    end_marker: &str,
) -> Option<&'a str> {
    let marker_index = text.find(marker)?;
    let rest = &text[marker_index..];
    let start = rest.find(start_marker)? + start_marker.len();
    let after_start = &rest[start..];
    let end = after_start.find(end_marker)?;
    Some(&after_start[..end])
}

fn extract_time_from_title(title: &str) -> Option<String> {
    let day_index = title.find('일')?;
    let raw = title[day_index + '일'.len_utf8()..].trim();

    if raw.is_empty() {
        None
    } else {
        Some(raw.to_string())
    }
}

fn clean_html_text(text: &str) -> String {
    let without_tags = strip_html_tags(text);

    without_tags
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&nbsp;", " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn strip_html_tags(text: &str) -> String {
    let mut output = String::new();
    let mut in_tag = false;

    for character in text.chars() {
        match character {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => output.push(character),
            _ => {}
        }
    }

    output
}

fn extract_date_from_korean_title(title: &str) -> Option<String> {
    let year_end = title.find('년')?;
    let month_end = title.find('월')?;
    let day_end = title.find('일')?;

    if !(year_end < month_end && month_end < day_end) {
        return None;
    }

    let year = title[..year_end].trim().parse::<u16>().ok()?;
    let month = title[year_end + '년'.len_utf8()..month_end]
        .trim()
        .parse::<u8>()
        .ok()?;
    let day = title[month_end + '월'.len_utf8()..day_end]
        .trim()
        .parse::<u8>()
        .ok()?;

    normalize_date(year.to_string(), month.to_string(), day.to_string())
}

fn build_diary_items_fast(
    path: &Path,
    name: &str,
    size: u64,
    modified_ms: u128,
    diary_cache: &DiaryCache,
) -> Vec<ArchiveItem> {
    let source_path = archive_absolute_path(path);

    if is_json_file(path) {
        return build_json_diary_items(path, name, size, modified_ms);
    }

    if is_plain_text_file(path) {
        return build_text_diary_items(path, name, size, modified_ms);
    }

    if let Some(items) = cached_diary_items(diary_cache, &source_path, size, modified_ms) {
        return items;
    }

    build_diary_placeholder_items(path, name, size, modified_ms)
}

fn build_diary_placeholder_items(
    path: &Path,
    name: &str,
    size: u64,
    modified_ms: u128,
) -> Vec<ArchiveItem> {
    let source_path = archive_absolute_path(path);

    if is_json_file(path) {
        return build_json_diary_items(path, name, size, modified_ms);
    }

    if is_plain_text_file(path) {
        return build_text_diary_items(path, name, size, modified_ms);
    }

    if let Some(date) = extract_date_from_name(name) {
        return vec![single_diary_item(
            name,
            &source_path,
            date,
            size,
            modified_ms,
            None,
            None,
        )];
    }

    let Some((year, month)) = extract_month_from_name(name) else {
        return vec![single_diary_item(
            name,
            &source_path,
            "unknown".to_string(),
            size,
            modified_ms,
            None,
            None,
        )];
    };

    vec![single_diary_item(
        &format!("{year:04}-{month:02} monthly diary - {name}"),
        &source_path,
        format!("{year:04}-{month:02}-01"),
        size,
        modified_ms,
        None,
        Some(DIARY_PENDING_EXCERPT.to_string()),
    )]
}

fn build_diary_items_deep(
    path: &Path,
    name: &str,
    size: u64,
    modified_ms: u128,
) -> Vec<ArchiveItem> {
    let source_path = archive_absolute_path(path);

    if is_json_file(path) {
        return build_json_diary_items(path, name, size, modified_ms);
    }

    if let Some(date) = extract_date_from_name(name) {
        return vec![single_diary_item(
            name,
            &source_path,
            date,
            size,
            modified_ms,
            None,
            None,
        )];
    }

    let Some((year, month)) = extract_month_from_name(name) else {
        return vec![single_diary_item(
            name,
            &source_path,
            "unknown".to_string(),
            size,
            modified_ms,
            None,
            None,
        )];
    };

    let pages_result = extract_pdf_pages_with_timeout(path, PDF_DEEP_TEXT_TIMEOUT_SECONDS);
    let pages = pages_result.as_deref().unwrap_or(&[]);
    let page_items =
        build_diary_items_from_pages(name, &source_path, year, month, pages, size, modified_ms);
    let full_text = pages.join("\n");
    let split_items = split_monthly_diary_text(
        name,
        &source_path,
        year,
        month,
        &full_text,
        size,
        modified_ms,
    );
    let mut diary_items = if split_items.len() > page_items.len() {
        split_items
    } else {
        page_items
    };

    if diary_items.len() <= 1 {
        diary_items =
            build_month_day_placeholder_items(name, &source_path, year, month, size, modified_ms);
    }

    if diary_items.is_empty() {
        return vec![single_diary_item(
            &format!("{year:04}-{month:02} monthly diary - {name}"),
            &source_path,
            format!("{year:04}-{month:02}-01"),
            size,
            modified_ms,
            None,
            Some(pdf_fallback_excerpt(pages_result.as_ref().err())),
        )];
    }

    diary_items
}

fn get_diary_day_content_sync(
    path: String,
    date: String,
    page_hint: Option<usize>,
) -> Result<DiaryDayContent, String> {
    let path_buf = PathBuf::from(&path);

    if !path_buf.exists() {
        return Err("Diary file does not exist.".to_string());
    }

    if is_plain_text_file(&path_buf) {
        let text = fs::read_to_string(&path_buf).map_err(|error| error.to_string())?;
        let content = extract_json_diary_content_for_date(&text, &date)
            .or_else(|| extract_text_diary_content_for_date(&text, &date))
            .or_else(|| {
                let (year, month, day) = parse_iso_date_parts(&date)?;
                let name = path_buf.file_name()?.to_str()?;
                let (file_year, file_month) = extract_month_from_name(name)?;

                (file_year == year && file_month == month).then(|| {
                    split_monthly_diary_sections(year, month, &text)
                        .into_iter()
                        .find_map(|(section_day, section)| (section_day == day).then_some(section))
                })?
            });

        return Ok(DiaryDayContent {
            content,
            page: None,
        });
    }

    if is_json_file(&path_buf) {
        let text = fs::read_to_string(&path_buf).map_err(|error| error.to_string())?;
        return Ok(DiaryDayContent {
            content: extract_json_diary_content_for_date(&text, &date),
            page: None,
        });
    }

    let pages = extract_pdf_pages_with_timeout(&path_buf, PDF_DAY_TEXT_TIMEOUT_SECONDS)?;
    extract_pdf_diary_content_from_pages(&pages, &date, page_hint)
}

fn extract_pdf_diary_content_from_pages(
    pages: &[String],
    date: &str,
    page_hint: Option<usize>,
) -> Result<DiaryDayContent, String> {
    let (year, month, day) =
        parse_iso_date_parts(date).ok_or_else(|| "Invalid diary date.".to_string())?;
    let full_text = pages.join("\n");

    let content = split_monthly_diary_sections(year, month, &full_text)
        .into_iter()
        .find_map(|(section_day, section)| (section_day == day).then_some(section))
        .or_else(|| {
            pages.iter().enumerate().find_map(|(index, page)| {
                let page_day = extract_day_from_text(page, year, month).or_else(|| {
                    let guessed = index + 1;
                    (guessed <= days_in_month(year, month)
                        && pages.len() <= days_in_month(year, month))
                    .then_some(guessed as u8)
                })?;

                (page_day == day).then_some(page.trim().to_string())
            })
        })
        .or_else(|| {
            let index = page_hint?.checked_sub(1)?;
            pages
                .get(index)
                .map(|page| page.trim().to_string())
                .filter(|page| !page.is_empty())
        })
        .or_else(|| {
            let index = usize::from(day.saturating_sub(1));
            pages
                .get(index)
                .map(|page| page.trim().to_string())
                .filter(|page| !page.is_empty())
        })
        .filter(|content| !content.trim().is_empty());

    let page = pages
        .iter()
        .enumerate()
        .find_map(|(index, page)| {
            let page_day = extract_day_from_text(page, year, month).or_else(|| {
                let guessed = index + 1;
                (guessed <= days_in_month(year, month) && pages.len() <= days_in_month(year, month))
                    .then_some(guessed as u8)
            })?;

            (page_day == day).then_some(index + 1)
        })
        .or_else(|| (usize::from(day) <= pages.len()).then_some(usize::from(day)))
        .or(page_hint)
        .or_else(|| Some(usize::from(day)));

    Ok(DiaryDayContent { content, page })
}

fn parse_iso_date_parts(date: &str) -> Option<(u16, u8, u8)> {
    if date.len() != 10 {
        return None;
    }

    let year = date[0..4].parse::<u16>().ok()?;
    let month = date[5..7].parse::<u8>().ok()?;
    let day = date[8..10].parse::<u8>().ok()?;
    normalize_date(year.to_string(), month.to_string(), day.to_string())?;
    Some((year, month, day))
}

fn extract_text_diary_content_for_date(text: &str, date: &str) -> Option<String> {
    split_text_diary_sections_by_full_dates(text)
        .into_iter()
        .find_map(|(section_date, section)| (section_date == date).then_some(section))
}

fn extract_json_diary_content_for_date(text: &str, date: &str) -> Option<String> {
    let root = serde_json::from_str::<serde_json::Value>(text).ok()?;
    let compact_date = date.replace('-', "");

    if let Some(content) = root
        .get("journals")
        .and_then(|value| value.as_array())
        .and_then(|journals| {
            journals.iter().find_map(|journal| {
                let journal_date = journal.get("date")?.as_str()?;
                if journal_date != compact_date {
                    return None;
                }

                journal
                    .get("content")
                    .and_then(|content| content.as_str())
                    .map(|content| content.trim().to_string())
                    .filter(|content| !content.is_empty())
            })
        })
    {
        return Some(content);
    }

    root.get("entries")?.as_array()?.iter().find_map(|journal| {
        let journal_date = journal.get("date")?.as_str()?;
        if journal_date.replace('-', "") != compact_date {
            return None;
        }

        journal
            .get("content")
            .and_then(|content| content.as_str())
            .map(|content| content.trim().to_string())
            .filter(|content| !content.is_empty())
    })
}

fn build_text_diary_items(
    path: &Path,
    name: &str,
    size: u64,
    modified_ms: u128,
) -> Vec<ArchiveItem> {
    let source_path = archive_absolute_path(path);
    let text = fs::read_to_string(path).unwrap_or_default();

    let json_items =
        build_haema_journal_items_from_json(name, &source_path, &text, size, modified_ms);
    if !json_items.is_empty() {
        return json_items;
    }

    let split_items = split_text_diary_by_full_dates(name, &source_path, &text, size, modified_ms);
    if !split_items.is_empty() {
        return split_items;
    }

    if let Some(date) = extract_date_from_name(name) {
        return vec![single_diary_item(
            name,
            &source_path,
            date,
            size,
            modified_ms,
            None,
            excerpt(&text),
        )];
    }

    if let Some((year, month)) = extract_month_from_name(name) {
        let items =
            split_monthly_diary_text(name, &source_path, year, month, &text, size, modified_ms);
        if !items.is_empty() {
            return items;
        }

        return vec![single_diary_item(
            &format!("{year:04}-{month:02} text diary - {name}"),
            &source_path,
            format!("{year:04}-{month:02}-01"),
            size,
            modified_ms,
            None,
            excerpt(&text),
        )];
    }

    vec![single_diary_item(
        name,
        &source_path,
        "unknown".to_string(),
        size,
        modified_ms,
        None,
        excerpt(&text),
    )]
}

fn build_json_diary_items(
    path: &Path,
    name: &str,
    size: u64,
    modified_ms: u128,
) -> Vec<ArchiveItem> {
    let source_path = archive_absolute_path(path);
    let text = fs::read_to_string(path).unwrap_or_default();
    let items = build_haema_journal_items_from_json(name, &source_path, &text, size, modified_ms);

    if !items.is_empty() {
        return items;
    }

    vec![single_diary_item(
        name,
        &source_path,
        extract_date_from_name(name).unwrap_or_else(|| "unknown".to_string()),
        size,
        modified_ms,
        None,
        excerpt(&text),
    )]
}

fn build_haema_journal_items_from_json(
    name: &str,
    source_path: &str,
    text: &str,
    size: u64,
    modified_ms: u128,
) -> Vec<ArchiveItem> {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(text) else {
        return Vec::new();
    };

    let Some(journals) = value
        .get("journals")
        .and_then(|value| value.as_array())
        .or_else(|| value.get("entries").and_then(|value| value.as_array()))
    else {
        return Vec::new();
    };

    journals
        .iter()
        .enumerate()
        .filter_map(|(index, journal)| {
            let date = journal
                .get("date")
                .and_then(|value| value.as_str())
                .and_then(normalize_journal_date)?;
            let content = journal
                .get("content")
                .and_then(|value| value.as_str())
                .unwrap_or_default();
            let image_count = journal
                .get("images")
                .and_then(|value| value.as_array())
                .map(|images| images.len())
                .unwrap_or_default();
            let summary = build_haema_journal_excerpt(content, image_count);

            Some(ArchiveItem {
                name: format!("{date} diary - {name}"),
                path: format!("{source_path}#journal-{date}-{index}"),
                source_path: source_path.to_string(),
                kind: "diary".to_string(),
                date,
                size,
                modified_ms,
                page: None,
                excerpt: summary,
            })
        })
        .collect()
}

fn build_haema_journal_excerpt(content: &str, image_count: usize) -> Option<String> {
    let mut summary = excerpt(content);

    if image_count > 0 {
        let image_note = format!("첨부 이미지 {image_count}개");
        summary = Some(match summary {
            Some(text) if !text.is_empty() => format!("{text} · {image_note}"),
            _ => image_note,
        });
    }

    summary
}

fn normalize_journal_date(value: &str) -> Option<String> {
    let trimmed = value.trim();
    let chars = trimmed.chars().collect::<Vec<_>>();

    parse_compact_date(&chars).or_else(|| extract_date_from_name(trimmed))
}

fn build_month_day_placeholder_items(
    name: &str,
    source_path: &str,
    year: u16,
    month: u8,
    size: u64,
    modified_ms: u128,
) -> Vec<ArchiveItem> {
    (1..=days_in_month(year, month))
        .map(|day| ArchiveItem {
            name: format!("{year:04}-{month:02}-{day:02} diary - {name}"),
            path: format!("{source_path}#day-{day:02}"),
            source_path: source_path.to_string(),
            kind: "diary".to_string(),
            date: format!("{year:04}-{month:02}-{day:02}"),
            size,
            modified_ms,
            page: Some(day),
            excerpt: Some(MONTHLY_DIARY_PLACEHOLDER_EXCERPT.to_string()),
        })
        .collect()
}

fn split_text_diary_by_full_dates(
    name: &str,
    source_path: &str,
    text: &str,
    size: u64,
    modified_ms: u128,
) -> Vec<ArchiveItem> {
    split_text_diary_sections_by_full_dates(text)
        .into_iter()
        .map(|(date, section)| ArchiveItem {
            name: format!("{date} diary - {name}"),
            path: format!("{source_path}#day-{date}"),
            source_path: source_path.to_string(),
            kind: "diary".to_string(),
            date,
            size,
            modified_ms,
            page: None,
            excerpt: excerpt(&section),
        })
        .collect()
}

fn split_text_diary_sections_by_full_dates(text: &str) -> Vec<(String, String)> {
    let mut sections = Vec::<(String, String)>::new();
    let mut current_date = None::<String>;
    let mut current_text = String::new();

    for line in text.lines() {
        if let Some(date) = extract_date_from_name(line) {
            if let Some(previous_date) = current_date.take() {
                sections.push((previous_date, current_text.trim().to_string()));
                current_text.clear();
            }

            current_date = Some(date);
        }

        if current_date.is_some() {
            current_text.push_str(line);
            current_text.push('\n');
        }
    }

    if let Some(date) = current_date {
        sections.push((date, current_text.trim().to_string()));
    }

    sections
        .into_iter()
        .filter(|(_, section)| !section.trim().is_empty())
        .collect()
}

fn extract_pdf_pages_with_timeout(
    path: &Path,
    timeout_seconds: u64,
) -> Result<Vec<String>, String> {
    let path = path.to_path_buf();
    let (sender, receiver) = mpsc::channel();

    thread::spawn(move || {
        let result = pdf_extract::extract_text_by_pages(&path).map_err(|error| error.to_string());
        let _ = sender.send(result);
    });

    receiver
        .recv_timeout(Duration::from_secs(timeout_seconds))
        .map_err(|_| {
            "PDF text extraction timed out, so it is grouped as a monthly diary.".to_string()
        })?
}

fn pdf_fallback_excerpt(error: Option<&String>) -> String {
    error.cloned().unwrap_or_else(|| {
        "Could not find day markers in the PDF text, so it is grouped as a monthly diary."
            .to_string()
    })
}

fn cached_diary_items(
    cache: &DiaryCache,
    source_path: &str,
    size: u64,
    modified_ms: u128,
) -> Option<Vec<ArchiveItem>> {
    let entry = cache.get(&cache_key(source_path))?;

    if entry.version == DIARY_CACHE_VERSION
        && entry.size == size
        && entry.modified_ms == modified_ms
    {
        Some(entry.items.clone())
    } else {
        None
    }
}

fn read_diary_cache() -> DiaryCache {
    let Some(path) = diary_cache_path() else {
        return DiaryCache::new();
    };

    fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str::<DiaryCache>(&text).ok())
        .unwrap_or_default()
}

fn write_diary_cache_entry(source_path: &str, size: u64, modified_ms: u128, items: &[ArchiveItem]) {
    let Some(path) = diary_cache_path() else {
        return;
    };

    let mut cache = read_diary_cache();
    cache.insert(
        cache_key(source_path),
        DiaryCacheEntry {
            version: DIARY_CACHE_VERSION,
            size,
            modified_ms,
            items: items.to_vec(),
        },
    );

    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }

    if let Ok(text) = serde_json::to_string_pretty(&cache) {
        let _ = fs::write(path, text);
    }
}

fn read_archive_state() -> ArchiveState {
    let Some(path) = archive_state_path() else {
        return ArchiveState::default();
    };

    fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str::<ArchiveState>(&text).ok())
        .unwrap_or_default()
}

fn archive_state_path() -> Option<PathBuf> {
    app_data_dir().map(|base| base.join("archive-state.json"))
}

fn diary_cache_path() -> Option<PathBuf> {
    app_data_dir().map(|base| base.join("diary-analysis-cache.json"))
}

fn app_data_dir() -> Option<PathBuf> {
    let base = env::var_os("LOCALAPPDATA")
        .or_else(|| env::var_os("APPDATA"))
        .map(PathBuf::from)
        .or_else(|| env::current_dir().ok())?;

    Some(base.join("LifeLine"))
}

fn cache_key(source_path: &str) -> String {
    source_path.replace('/', "\\").to_lowercase()
}

fn single_diary_item(
    name: &str,
    source_path: &str,
    date: String,
    size: u64,
    modified_ms: u128,
    page: Option<usize>,
    excerpt: Option<String>,
) -> ArchiveItem {
    ArchiveItem {
        name: name.to_string(),
        path: source_path.to_string(),
        source_path: source_path.to_string(),
        kind: "diary".to_string(),
        date,
        size,
        modified_ms,
        page,
        excerpt,
    }
}

fn build_diary_items_from_pages(
    name: &str,
    source_path: &str,
    year: u16,
    month: u8,
    pages: &[String],
    size: u64,
    modified_ms: u128,
) -> Vec<ArchiveItem> {
    let mut items = Vec::new();
    let max_day = days_in_month(year, month);

    for (index, text) in pages.iter().enumerate() {
        let day = extract_day_from_text(text, year, month).or_else(|| {
            let guessed = index + 1;
            (guessed <= max_day && pages.len() <= max_day).then_some(guessed as u8)
        });

        let Some(day) = day else {
            continue;
        };

        items.push(ArchiveItem {
            name: format!("{year:04}-{month:02}-{day:02} diary - {name}"),
            path: format!("{source_path}#day-{day:02}"),
            source_path: source_path.to_string(),
            kind: "diary".to_string(),
            date: format!("{year:04}-{month:02}-{day:02}"),
            size,
            modified_ms,
            page: Some(index + 1),
            excerpt: excerpt(text),
        });
    }

    items
}

fn split_monthly_diary_text(
    name: &str,
    source_path: &str,
    year: u16,
    month: u8,
    text: &str,
    size: u64,
    modified_ms: u128,
) -> Vec<ArchiveItem> {
    split_monthly_diary_sections(year, month, text)
        .into_iter()
        .map(|(day, section)| ArchiveItem {
            name: format!("{year:04}-{month:02}-{day:02} diary - {name}"),
            path: format!("{source_path}#day-{day:02}"),
            source_path: source_path.to_string(),
            kind: "diary".to_string(),
            date: format!("{year:04}-{month:02}-{day:02}"),
            size,
            modified_ms,
            page: None,
            excerpt: excerpt(&section),
        })
        .collect()
}

fn split_monthly_diary_sections(year: u16, month: u8, text: &str) -> Vec<(u8, String)> {
    let mut sections = Vec::<(u8, String)>::new();
    let mut current_day = None::<u8>;
    let mut current_text = String::new();

    for line in text.lines() {
        if let Some(day) = extract_day_from_line(line, year, month) {
            if let Some(previous_day) = current_day {
                sections.push((previous_day, current_text.trim().to_string()));
                current_text.clear();
            }

            current_day = Some(day);
        }

        if current_day.is_some() {
            current_text.push_str(line);
            current_text.push('\n');
        }
    }

    if let Some(day) = current_day {
        sections.push((day, current_text.trim().to_string()));
    }

    sections
}

fn classify_file(path: &Path, diary_patterns: &[String]) -> Option<String> {
    let extension = path.extension()?.to_str()?.to_lowercase();
    let name = path.file_name()?.to_str()?;

    if is_discord_export_sidecar_file(path, &extension) {
        return None;
    }

    let kind = match extension.as_str() {
        "jpg" | "jpeg" | "png" | "webp" | "gif" | "heic" => "photo",
        "mp4" | "mov" | "avi" | "mkv" | "webm" => "video",
        "mp3" | "wav" | "flac" | "m4a" | "aac" | "ogg" => "music",
        "pdf" => {
            if looks_like_diary_file_name(name, diary_patterns) {
                "diary"
            } else {
                "unknown"
            }
        }
        "html" | "htm" => {
            if youtube_history_kind_from_name(name).is_some() {
                return Some("youtube".to_string());
            }
            let prefix = read_file_prefix(path, 512 * 1024).unwrap_or_default();
            let text = String::from_utf8_lossy(&prefix);
            if looks_like_youtube_takeout_html(path, name, &text) {
                "youtube"
            } else {
                "chat"
            }
        }
        "csv" => "chat",
        "ics" => "calendar",
        "json" => {
            let text = fs::read_to_string(path).unwrap_or_default();
            if looks_like_google_timeline_json(&text) {
                "location"
            } else {
                return Some(classify_text_file(path, name, diary_patterns));
            }
        }
        "txt" => return Some(classify_text_file(path, name, diary_patterns)),
        _ => return None,
    };

    Some(kind.to_string())
}

fn is_discord_export_sidecar_path(path: &Path) -> bool {
    path.extension()
        .and_then(|value| value.to_str())
        .map(|extension| is_discord_export_sidecar_extension(&extension.to_ascii_lowercase()))
        .unwrap_or(false)
}

fn is_discord_export_sidecar_file(path: &Path, extension: &str) -> bool {
    is_discord_export_sidecar_extension(extension) && path_contains_discord_marker(path)
}

fn is_discord_export_sidecar_extension(extension: &str) -> bool {
    matches!(
        extension,
        "jpg"
            | "jpeg"
            | "png"
            | "webp"
            | "gif"
            | "svg"
            | "heic"
            | "mp4"
            | "mov"
            | "webm"
            | "avi"
            | "mkv"
            | "mp3"
            | "wav"
            | "flac"
            | "m4a"
            | "aac"
            | "ogg"
            | "url"
            | "webloc"
    )
}

fn should_ignore_file(path: &Path) -> bool {
    let _ = path;
    false
}

fn classify_text_file(path: &Path, name: &str, diary_patterns: &[String]) -> String {
    let text = fs::read_to_string(path).unwrap_or_default();
    let normalized_name = name.to_lowercase();
    let normalized_path = path.to_string_lossy().to_lowercase();
    let matches_diary_name = looks_like_diary_file_name(name, diary_patterns);
    let chat_message_count = extract_chat_message_date_counts(&text)
        .values()
        .sum::<usize>();
    let looks_like_chat_name = normalized_name.contains("direct messages")
        || normalized_name.contains("discord")
        || normalized_name.contains("kakaotalk")
        || normalized_name.contains("kakao")
        || normalized_name.starts_with("talk_")
        || normalized_path.contains("kakaotalk_chat")
        || normalized_path.contains("kakaotalk")
        || normalized_name.contains("chat")
        || normalized_name.contains("\u{B300}\u{D654}");
    let looks_like_kakao_export = looks_like_kakaotalk_export_text(name, &text);

    if matches_diary_name && (looks_like_haema_journal_json(&text) || looks_like_text_diary(&text))
    {
        return "diary".to_string();
    }

    if (looks_like_chat_name || looks_like_kakao_export) && chat_message_count > 0 {
        "chat".to_string()
    } else {
        "unknown".to_string()
    }
}

fn looks_like_kakaotalk_export_text(name: &str, text: &str) -> bool {
    let normalized_name = name.to_lowercase();

    if normalized_name.starts_with("talk_") && text.contains("저장한 날짜") {
        return true;
    }

    text.contains("저장한 날짜")
        && text
            .lines()
            .take(80)
            .any(|line| parse_kakao_inline_message_line(line).is_some())
}

fn normalize_diary_patterns(patterns: Option<Vec<String>>) -> Vec<String> {
    let normalized = patterns
        .unwrap_or_default()
        .into_iter()
        .map(|pattern| pattern.trim().to_lowercase())
        .filter(|pattern| !pattern.is_empty())
        .collect::<Vec<_>>();

    if normalized.is_empty() {
        DEFAULT_DIARY_NAME_PATTERNS
            .iter()
            .map(|pattern| pattern.to_string())
            .collect()
    } else {
        normalized
    }
}

fn looks_like_diary_file_name(name: &str, patterns: &[String]) -> bool {
    let normalized_name = name.to_lowercase();

    patterns
        .iter()
        .any(|pattern| diary_pattern_matches(&normalized_name, pattern))
}

fn diary_pattern_matches(normalized_name: &str, pattern: &str) -> bool {
    let normalized_pattern = pattern.trim().to_lowercase();

    if normalized_pattern.is_empty() {
        return false;
    }

    if matches!(
        normalized_pattern.as_str(),
        "yyyy-mm" | "yyyy_mm" | "yyyy.mm" | "yyyy mm" | "yyyymm"
    ) {
        return extract_month_from_name(normalized_name).is_some();
    }

    if matches!(
        normalized_pattern.as_str(),
        "yyyy-mm-dd"
            | "yyyy_mm_dd"
            | "yyyy.mm.dd"
            | "yyyy mm dd"
            | "yyyymmdd"
            | "yy-mm-dd"
            | "yy_mm_dd"
            | "yy.mm.dd"
            | "yy mm dd"
    ) {
        return extract_date_from_name(normalized_name).is_some();
    }

    normalized_name.contains(&normalized_pattern)
}

fn looks_like_text_diary(text: &str) -> bool {
    count_text_diary_date_headings(text) >= 2
}

fn looks_like_haema_journal_json(text: &str) -> bool {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(text) else {
        return false;
    };

    value
        .get("journals")
        .and_then(|value| value.as_array())
        .map(|journals| {
            journals.iter().any(|journal| {
                journal
                    .get("date")
                    .and_then(|value| value.as_str())
                    .is_some()
                    && journal
                        .get("content")
                        .and_then(|value| value.as_str())
                        .is_some()
            })
        })
        .unwrap_or(false)
}

fn count_text_diary_date_headings(text: &str) -> usize {
    text.lines()
        .filter(|line| is_text_diary_date_heading(line))
        .count()
}

fn is_text_diary_date_heading(line: &str) -> bool {
    let trimmed = line.trim().trim_matches(['[', ']']);
    if trimmed.is_empty() || trimmed.len() > 32 {
        return false;
    }

    let Some(date) = extract_date_from_name(trimmed) else {
        return false;
    };

    let digits = trimmed
        .chars()
        .filter(|character| character.is_ascii_digit())
        .count();
    let separators = trimmed
        .chars()
        .filter(|character| matches!(character, '-' | '_' | '.' | '/' | ' '))
        .count();

    date.len() == 10 && digits == 8 && digits + separators == trimmed.chars().count()
}

fn is_plain_text_file(path: &Path) -> bool {
    path.extension()
        .and_then(|value| value.to_str())
        .map(|extension| extension.eq_ignore_ascii_case("txt"))
        .unwrap_or(false)
}

fn is_json_file(path: &Path) -> bool {
    path.extension()
        .and_then(|value| value.to_str())
        .map(|extension| extension.eq_ignore_ascii_case("json"))
        .unwrap_or(false)
}

fn image_mime_type(path: &Path) -> Option<&'static str> {
    let extension = path.extension()?.to_str()?.to_lowercase();

    match extension.as_str() {
        "jpg" | "jpeg" => Some("image/jpeg"),
        "png" => Some("image/png"),
        "webp" => Some("image/webp"),
        "gif" => Some("image/gif"),
        _ => None,
    }
}

fn embeddable_mime_type(path: &Path) -> Option<&'static str> {
    if let Some(mime) = image_mime_type(path) {
        return Some(mime);
    }

    let extension = path.extension()?.to_str()?.to_lowercase();

    match extension.as_str() {
        "pdf" => Some("application/pdf"),
        "txt" => Some("text/plain; charset=utf-8"),
        "html" | "htm" => Some("text/html; charset=utf-8"),
        "mp3" => Some("audio/mpeg"),
        "wav" => Some("audio/wav"),
        "flac" => Some("audio/flac"),
        "m4a" => Some("audio/mp4"),
        "ogg" => Some("audio/ogg"),
        _ => None,
    }
}

fn extract_media_date(path: &Path, name: &str, kind: &str, metadata: &fs::Metadata) -> String {
    extract_date_from_name(name)
        .or_else(|| match kind {
            "photo" => extract_photo_metadata_date(path),
            "video" => extract_video_metadata_date(path),
            _ => None,
        })
        .or_else(|| extract_file_property_date(metadata))
        .unwrap_or_else(|| "unknown".to_string())
}

fn extract_photo_metadata_date(path: &Path) -> Option<String> {
    let extension = path.extension()?.to_str()?.to_ascii_lowercase();
    let bytes = read_file_prefix(path, 5 * 1024 * 1024).ok()?;

    match extension.as_str() {
        "jpg" | "jpeg" => extract_jpeg_exif_date(&bytes),
        "png" => extract_png_metadata_date(&bytes),
        "webp" => extract_webp_exif_date(&bytes),
        _ => None,
    }
}

fn extract_photo_metadata_time(path: &Path) -> Option<String> {
    extract_photo_metadata_date(path)
}

fn extract_photo_gps(path: &Path) -> Option<PhotoGps> {
    let extension = path.extension()?.to_str()?.to_ascii_lowercase();
    let bytes = read_file_prefix(path, 5 * 1024 * 1024).ok()?;

    match extension.as_str() {
        "jpg" | "jpeg" => extract_jpeg_exif_tiff(&bytes).and_then(extract_exif_gps_from_tiff),
        "png" => extract_png_exif_tiff(&bytes).and_then(extract_exif_gps_from_tiff),
        "webp" => extract_webp_exif_tiff(&bytes).and_then(extract_exif_gps_from_tiff),
        _ => None,
    }
}

fn extract_video_metadata_date(path: &Path) -> Option<String> {
    let extension = path.extension()?.to_str()?.to_ascii_lowercase();

    match extension.as_str() {
        "mp4" | "mov" => {
            let bytes = read_file_edges(path, 8 * 1024 * 1024).ok()?;
            extract_quicktime_creation_date(&bytes)
        }
        _ => None,
    }
}

fn read_file_prefix(path: &Path, limit: usize) -> Result<Vec<u8>, String> {
    let mut file = fs::File::open(path).map_err(|error| error.to_string())?;
    let mut buffer = vec![0; limit];
    let read = file.read(&mut buffer).map_err(|error| error.to_string())?;
    buffer.truncate(read);
    Ok(buffer)
}

fn read_file_edges(path: &Path, edge_size: usize) -> Result<Vec<u8>, String> {
    let mut file = fs::File::open(path).map_err(|error| error.to_string())?;
    let length = file.metadata().map_err(|error| error.to_string())?.len();

    if length <= (edge_size * 2) as u64 {
        let mut buffer = Vec::new();
        file.read_to_end(&mut buffer)
            .map_err(|error| error.to_string())?;
        return Ok(buffer);
    }

    let mut buffer = vec![0; edge_size];
    let front_read = file.read(&mut buffer).map_err(|error| error.to_string())?;
    buffer.truncate(front_read);

    file.seek(SeekFrom::End(-(edge_size as i64)))
        .map_err(|error| error.to_string())?;
    let mut tail = vec![0; edge_size];
    let tail_read = file.read(&mut tail).map_err(|error| error.to_string())?;
    tail.truncate(tail_read);
    buffer.extend_from_slice(&tail);

    Ok(buffer)
}

fn extract_jpeg_exif_date(bytes: &[u8]) -> Option<String> {
    extract_jpeg_exif_tiff(bytes).and_then(extract_exif_date_from_tiff)
}

fn extract_jpeg_exif_tiff(bytes: &[u8]) -> Option<&[u8]> {
    if !bytes.starts_with(&[0xff, 0xd8]) {
        return None;
    }

    let mut index = 2;
    while index + 4 <= bytes.len() {
        if bytes[index] != 0xff {
            index += 1;
            continue;
        }

        while index < bytes.len() && bytes[index] == 0xff {
            index += 1;
        }

        if index >= bytes.len() {
            break;
        }

        let marker = bytes[index];
        index += 1;

        if marker == 0xda || marker == 0xd9 {
            break;
        }

        if index + 2 > bytes.len() {
            break;
        }

        let segment_length = u16::from_be_bytes([bytes[index], bytes[index + 1]]) as usize;
        if segment_length < 2 || index + segment_length > bytes.len() {
            break;
        }

        let segment = &bytes[index + 2..index + segment_length];
        if marker == 0xe1 && segment.starts_with(b"Exif\0\0") {
            return Some(&segment[6..]);
        }

        index += segment_length;
    }

    None
}

fn extract_png_metadata_date(bytes: &[u8]) -> Option<String> {
    if let Some(date) = extract_png_exif_tiff(bytes).and_then(extract_exif_date_from_tiff) {
        return Some(date);
    }

    const PNG_SIGNATURE: &[u8; 8] = b"\x89PNG\r\n\x1a\n";
    if !bytes.starts_with(PNG_SIGNATURE) {
        return None;
    }

    let mut index = 8;
    while index + 12 <= bytes.len() {
        let chunk_length = u32::from_be_bytes([
            bytes[index],
            bytes[index + 1],
            bytes[index + 2],
            bytes[index + 3],
        ]) as usize;
        let chunk_type = &bytes[index + 4..index + 8];
        let data_start = index + 8;
        let data_end = data_start.saturating_add(chunk_length);

        if data_end + 4 > bytes.len() {
            break;
        }

        let data = &bytes[data_start..data_end];
        if chunk_type == b"tEXt" || chunk_type == b"iTXt" {
            if let Ok(text) = std::str::from_utf8(data) {
                if let Some(date) = extract_date_from_name(text) {
                    return Some(date);
                }
            }
        }

        index = data_end + 4;
    }

    None
}

fn extract_png_exif_tiff(bytes: &[u8]) -> Option<&[u8]> {
    const PNG_SIGNATURE: &[u8; 8] = b"\x89PNG\r\n\x1a\n";
    if !bytes.starts_with(PNG_SIGNATURE) {
        return None;
    }

    let mut index = 8;
    while index + 12 <= bytes.len() {
        let chunk_length = u32::from_be_bytes([
            bytes[index],
            bytes[index + 1],
            bytes[index + 2],
            bytes[index + 3],
        ]) as usize;
        let chunk_type = &bytes[index + 4..index + 8];
        let data_start = index + 8;
        let data_end = data_start.saturating_add(chunk_length);

        if data_end + 4 > bytes.len() {
            break;
        }

        let data = &bytes[data_start..data_end];
        if chunk_type == b"eXIf" {
            return Some(data);
        }

        index = data_end + 4;
    }

    None
}

fn extract_webp_exif_date(bytes: &[u8]) -> Option<String> {
    extract_webp_exif_tiff(bytes).and_then(extract_exif_date_from_tiff)
}

fn extract_webp_exif_tiff(bytes: &[u8]) -> Option<&[u8]> {
    if bytes.len() < 12 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WEBP" {
        return None;
    }

    let mut index = 12;
    while index + 8 <= bytes.len() {
        let chunk_type = &bytes[index..index + 4];
        let chunk_length = u32::from_le_bytes([
            bytes[index + 4],
            bytes[index + 5],
            bytes[index + 6],
            bytes[index + 7],
        ]) as usize;
        let data_start = index + 8;
        let data_end = data_start.saturating_add(chunk_length);

        if data_end > bytes.len() {
            break;
        }

        if chunk_type == b"EXIF" {
            return Some(&bytes[data_start..data_end]);
        }

        index = data_end + (chunk_length % 2);
    }

    None
}

fn extract_exif_date_from_tiff(tiff: &[u8]) -> Option<String> {
    if tiff.len() < 8 {
        return None;
    }

    let little_endian = match &tiff[0..2] {
        b"II" => true,
        b"MM" => false,
        _ => return None,
    };

    if read_u16(tiff, 2, little_endian)? != 42 {
        return None;
    }

    let ifd0_offset = read_u32(tiff, 4, little_endian)? as usize;
    let ifd0 = read_exif_ifd_dates(tiff, ifd0_offset, little_endian)?;

    if let Some(exif_offset) = ifd0.exif_offset {
        let exif = read_exif_ifd_dates(tiff, exif_offset as usize, little_endian)?;
        if let Some(date) = exif.original.or(exif.digitized).or(exif.datetime) {
            return Some(date);
        }
    }

    ifd0.original.or(ifd0.digitized).or(ifd0.datetime)
}

#[derive(Default)]
struct ExifIfdDates {
    datetime: Option<String>,
    original: Option<String>,
    digitized: Option<String>,
    exif_offset: Option<u32>,
    gps_offset: Option<u32>,
}

fn read_exif_ifd_dates(tiff: &[u8], offset: usize, little_endian: bool) -> Option<ExifIfdDates> {
    if offset + 2 > tiff.len() {
        return None;
    }

    let entry_count = read_u16(tiff, offset, little_endian)? as usize;
    let mut dates = ExifIfdDates::default();

    for entry_index in 0..entry_count {
        let entry_offset = offset + 2 + entry_index * 12;
        if entry_offset + 12 > tiff.len() {
            break;
        }

        let tag = read_u16(tiff, entry_offset, little_endian)?;
        let field_type = read_u16(tiff, entry_offset + 2, little_endian)?;
        let count = read_u32(tiff, entry_offset + 4, little_endian)? as usize;
        let value_offset = read_u32(tiff, entry_offset + 8, little_endian)?;

        match tag {
            0x0132 => {
                dates.datetime = read_exif_ascii_value(
                    tiff,
                    entry_offset + 8,
                    value_offset,
                    field_type,
                    count,
                    little_endian,
                )
                .and_then(|value| parse_metadata_date(&value))
            }
            0x9003 => {
                dates.original = read_exif_ascii_value(
                    tiff,
                    entry_offset + 8,
                    value_offset,
                    field_type,
                    count,
                    little_endian,
                )
                .and_then(|value| parse_metadata_date(&value))
            }
            0x9004 => {
                dates.digitized = read_exif_ascii_value(
                    tiff,
                    entry_offset + 8,
                    value_offset,
                    field_type,
                    count,
                    little_endian,
                )
                .and_then(|value| parse_metadata_date(&value))
            }
            0x8769 => dates.exif_offset = Some(value_offset),
            0x8825 => dates.gps_offset = Some(value_offset),
            _ => {}
        }
    }

    Some(dates)
}

fn extract_exif_gps_from_tiff(tiff: &[u8]) -> Option<PhotoGps> {
    if tiff.len() < 8 {
        return None;
    }

    let little_endian = match &tiff[0..2] {
        b"II" => true,
        b"MM" => false,
        _ => return None,
    };

    if read_u16(tiff, 2, little_endian)? != 42 {
        return None;
    }

    let ifd0_offset = read_u32(tiff, 4, little_endian)? as usize;
    let ifd0 = read_exif_ifd_dates(tiff, ifd0_offset, little_endian)?;
    let gps_offset = ifd0.gps_offset? as usize;
    read_gps_ifd(tiff, gps_offset, little_endian)
}

fn read_gps_ifd(tiff: &[u8], offset: usize, little_endian: bool) -> Option<PhotoGps> {
    if offset + 2 > tiff.len() {
        return None;
    }

    let entry_count = read_u16(tiff, offset, little_endian)? as usize;
    let mut latitude_ref = None::<String>;
    let mut longitude_ref = None::<String>;
    let mut latitude = None::<f64>;
    let mut longitude = None::<f64>;
    let mut altitude_ref = 0u8;
    let mut altitude = None::<f64>;

    for entry_index in 0..entry_count {
        let entry_offset = offset + 2 + entry_index * 12;
        if entry_offset + 12 > tiff.len() {
            break;
        }

        let tag = read_u16(tiff, entry_offset, little_endian)?;
        let field_type = read_u16(tiff, entry_offset + 2, little_endian)?;
        let count = read_u32(tiff, entry_offset + 4, little_endian)? as usize;
        let value_offset = read_u32(tiff, entry_offset + 8, little_endian)?;

        match tag {
            0x0001 => {
                latitude_ref = read_exif_ascii_value(
                    tiff,
                    entry_offset + 8,
                    value_offset,
                    field_type,
                    count,
                    little_endian,
                )
            }
            0x0002 => {
                latitude =
                    read_exif_rational_triplet(tiff, value_offset, field_type, count, little_endian)
            }
            0x0003 => {
                longitude_ref = read_exif_ascii_value(
                    tiff,
                    entry_offset + 8,
                    value_offset,
                    field_type,
                    count,
                    little_endian,
                )
            }
            0x0004 => {
                longitude =
                    read_exif_rational_triplet(tiff, value_offset, field_type, count, little_endian)
            }
            0x0005 => altitude_ref = tiff.get(entry_offset + 8).copied().unwrap_or(0),
            0x0006 => {
                altitude = read_exif_rational_value(tiff, value_offset as usize, little_endian)
            }
            _ => {}
        }
    }

    let mut lat = latitude?;
    let mut lon = longitude?;
    if latitude_ref
        .as_deref()
        .is_some_and(|value| value.eq_ignore_ascii_case("S"))
    {
        lat = -lat;
    }
    if longitude_ref
        .as_deref()
        .is_some_and(|value| value.eq_ignore_ascii_case("W"))
    {
        lon = -lon;
    }
    if !valid_coordinate(lat, lon) {
        return None;
    }
    if altitude_ref == 1 {
        altitude = altitude.map(|value| -value);
    }

    Some(PhotoGps {
        latitude: lat,
        longitude: lon,
        altitude,
    })
}

fn read_exif_rational_triplet(
    tiff: &[u8],
    value_offset: u32,
    field_type: u16,
    count: usize,
    little_endian: bool,
) -> Option<f64> {
    if field_type != 5 || count < 3 {
        return None;
    }

    let start = value_offset as usize;
    let degrees = read_exif_rational_value(tiff, start, little_endian)?;
    let minutes = read_exif_rational_value(tiff, start + 8, little_endian)?;
    let seconds = read_exif_rational_value(tiff, start + 16, little_endian)?;

    Some(degrees + minutes / 60.0 + seconds / 3600.0)
}

fn read_exif_rational_value(tiff: &[u8], offset: usize, little_endian: bool) -> Option<f64> {
    let numerator = read_u32(tiff, offset, little_endian)? as f64;
    let denominator = read_u32(tiff, offset + 4, little_endian)? as f64;
    (denominator != 0.0).then_some(numerator / denominator)
}

fn read_exif_ascii_value(
    tiff: &[u8],
    inline_offset: usize,
    value_offset: u32,
    field_type: u16,
    count: usize,
    little_endian: bool,
) -> Option<String> {
    if field_type != 2 || count == 0 {
        return None;
    }

    let bytes = if count <= 4 {
        let mut inline = [0; 4];
        inline.copy_from_slice(tiff.get(inline_offset..inline_offset + 4)?);
        let _ = little_endian;
        inline[..count].to_vec()
    } else {
        let start = value_offset as usize;
        let end = start.checked_add(count)?;
        tiff.get(start..end)?.to_vec()
    };

    let value = String::from_utf8_lossy(&bytes)
        .trim_matches(char::from(0))
        .trim()
        .to_string();

    if value.is_empty() {
        None
    } else {
        Some(value)
    }
}

fn read_u16(bytes: &[u8], offset: usize, little_endian: bool) -> Option<u16> {
    let value = [*bytes.get(offset)?, *bytes.get(offset + 1)?];
    Some(if little_endian {
        u16::from_le_bytes(value)
    } else {
        u16::from_be_bytes(value)
    })
}

fn read_u32(bytes: &[u8], offset: usize, little_endian: bool) -> Option<u32> {
    let value = [
        *bytes.get(offset)?,
        *bytes.get(offset + 1)?,
        *bytes.get(offset + 2)?,
        *bytes.get(offset + 3)?,
    ];
    Some(if little_endian {
        u32::from_le_bytes(value)
    } else {
        u32::from_be_bytes(value)
    })
}

fn extract_quicktime_creation_date(bytes: &[u8]) -> Option<String> {
    if bytes.len() < 12 {
        return None;
    }

    for index in 0..=bytes.len() - 12 {
        if &bytes[index..index + 4] != b"mvhd" && &bytes[index..index + 4] != b"tkhd" {
            continue;
        }

        let version = *bytes.get(index + 4)?;
        let creation_seconds = if version == 1 {
            let raw = [
                *bytes.get(index + 8)?,
                *bytes.get(index + 9)?,
                *bytes.get(index + 10)?,
                *bytes.get(index + 11)?,
                *bytes.get(index + 12)?,
                *bytes.get(index + 13)?,
                *bytes.get(index + 14)?,
                *bytes.get(index + 15)?,
            ];
            u64::from_be_bytes(raw)
        } else {
            let raw = [
                *bytes.get(index + 8)?,
                *bytes.get(index + 9)?,
                *bytes.get(index + 10)?,
                *bytes.get(index + 11)?,
            ];
            u32::from_be_bytes(raw) as u64
        };

        if let Some(date) = quicktime_seconds_to_date(creation_seconds) {
            return Some(date);
        }
    }

    None
}

fn quicktime_seconds_to_date(seconds: u64) -> Option<String> {
    const QUICKTIME_TO_UNIX_SECONDS: u64 = 2_082_844_800;
    let unix_seconds = seconds.checked_sub(QUICKTIME_TO_UNIX_SECONDS)?;
    unix_seconds_to_date(unix_seconds)
}

fn extract_file_property_date(metadata: &fs::Metadata) -> Option<String> {
    metadata
        .created()
        .ok()
        .and_then(system_time_to_date)
        .or_else(|| metadata.modified().ok().and_then(system_time_to_date))
}

fn system_time_to_date(time: SystemTime) -> Option<String> {
    let seconds = time.duration_since(UNIX_EPOCH).ok()?.as_secs();
    unix_seconds_to_date(seconds)
}

fn unix_seconds_to_date(seconds: u64) -> Option<String> {
    let days = (seconds / 86_400) as i64;
    let (year, month, day) = civil_from_days(days);
    normalize_date(year.to_string(), format!("{month:02}"), format!("{day:02}"))
}

fn civil_from_days(days: i64) -> (u16, u8, u8) {
    let days = days + 719_468;
    let era = if days >= 0 { days } else { days - 146_096 } / 146_097;
    let day_of_era = days - era * 146_097;
    let year_of_era =
        (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let mut year = year_of_era + era * 400;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_prime = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month_prime + 2) / 5 + 1;
    let month = month_prime + if month_prime < 10 { 3 } else { -9 };

    if month <= 2 {
        year += 1;
    }

    (year as u16, month as u8, day as u8)
}

fn parse_metadata_date(value: &str) -> Option<String> {
    extract_date_from_name(&value.replace(':', "-")).or_else(|| extract_date_from_name(value))
}

fn extract_date_from_name(name: &str) -> Option<String> {
    let chars: Vec<char> = name.chars().collect();

    for index in 0..chars.len() {
        if let Some(date) = parse_compact_date(&chars[index..]) {
            return Some(date);
        }

        if let Some(date) = parse_separated_date(&chars[index..]) {
            return Some(date);
        }

        if let Some(date) = parse_short_separated_date(&chars[index..]) {
            return Some(date);
        }
    }

    None
}

fn extract_month_from_name(name: &str) -> Option<(u16, u8)> {
    let chars: Vec<char> = name.chars().collect();

    for index in 0..chars.len() {
        if let Some(month) = parse_compact_month(&chars[index..]) {
            return Some(month);
        }

        if let Some(month) = parse_separated_month(&chars[index..]) {
            return Some(month);
        }
    }

    None
}

fn parse_compact_date(chars: &[char]) -> Option<String> {
    if chars.len() < 8
        || !chars
            .iter()
            .take(8)
            .all(|character| character.is_ascii_digit())
    {
        return None;
    }

    normalize_date(
        chars[0..4].iter().collect(),
        chars[4..6].iter().collect(),
        chars[6..8].iter().collect(),
    )
}

fn parse_separated_date(chars: &[char]) -> Option<String> {
    if chars.len() < 10 {
        return None;
    }

    let first_separator = chars[4];
    let second_separator = chars[7];
    let valid_separator = |character: char| matches!(character, '-' | '_' | '.' | ' ');

    if !valid_separator(first_separator) || !valid_separator(second_separator) {
        return None;
    }

    if !chars[0..4]
        .iter()
        .all(|character| character.is_ascii_digit())
        || !chars[5..7]
            .iter()
            .all(|character| character.is_ascii_digit())
        || !chars[8..10]
            .iter()
            .all(|character| character.is_ascii_digit())
    {
        return None;
    }

    normalize_date(
        chars[0..4].iter().collect(),
        chars[5..7].iter().collect(),
        chars[8..10].iter().collect(),
    )
}

fn parse_short_separated_date(chars: &[char]) -> Option<String> {
    if chars.len() < 8 {
        return None;
    }

    let first_separator = chars[2];
    let second_separator = chars[5];

    if !matches!(first_separator, '-' | '_' | '.' | '/')
        || first_separator != second_separator
        || !chars[0..2]
            .iter()
            .all(|character| character.is_ascii_digit())
        || !chars[3..5]
            .iter()
            .all(|character| character.is_ascii_digit())
        || !chars[6..8]
            .iter()
            .all(|character| character.is_ascii_digit())
    {
        return None;
    }

    let short_year = chars[0..2].iter().collect::<String>().parse::<u16>().ok()?;
    let year = if short_year >= 70 {
        1900 + short_year
    } else {
        2000 + short_year
    };

    normalize_date(
        year.to_string(),
        chars[3..5].iter().collect(),
        chars[6..8].iter().collect(),
    )
}

fn parse_compact_month(chars: &[char]) -> Option<(u16, u8)> {
    if chars.len() < 6
        || !chars
            .iter()
            .take(6)
            .all(|character| character.is_ascii_digit())
    {
        return None;
    }

    normalize_month(chars[0..4].iter().collect(), chars[4..6].iter().collect())
}

fn parse_separated_month(chars: &[char]) -> Option<(u16, u8)> {
    if chars.len() < 7 {
        return None;
    }

    let separator = chars[4];
    let valid_separator = |character: char| matches!(character, '-' | '_' | '.' | ' ');

    if !valid_separator(separator)
        || !chars[0..4]
            .iter()
            .all(|character| character.is_ascii_digit())
        || !chars[5..7]
            .iter()
            .all(|character| character.is_ascii_digit())
    {
        return None;
    }

    normalize_month(chars[0..4].iter().collect(), chars[5..7].iter().collect())
}

fn extract_day_from_text(text: &str, year: u16, month: u8) -> Option<u8> {
    text.lines()
        .take(12)
        .find_map(|line| extract_day_from_line(line, year, month))
}

fn extract_day_from_line(line: &str, year: u16, month: u8) -> Option<u8> {
    let normalized = line.trim();

    if let Some(day) = parse_day_heading(normalized, year, month) {
        return Some(day);
    }

    for day in 1..=days_in_month(year, month) {
        let day_u8 = day as u8;
        let patterns = [
            format!("{year:04}-{month:02}-{day_u8:02}"),
            format!("{year:04}.{month:02}.{day_u8:02}"),
            format!("{year:04}_{month:02}_{day_u8:02}"),
            format!("{month}month {day_u8}day"),
            format!("{month}/{day_u8}"),
            format!("{month:02}/{day_u8:02}"),
            format!("{day_u8}day"),
            format!("{day_u8:02}day"),
        ];

        if patterns.iter().any(|pattern| normalized.contains(pattern)) {
            return Some(day_u8);
        }

        if contains_korean_month_day(normalized, month, day_u8)
            || contains_korean_day(normalized, day_u8)
        {
            return Some(day_u8);
        }
    }

    None
}

fn parse_day_heading(line: &str, year: u16, month: u8) -> Option<u8> {
    if let Some(date) = extract_date_from_name(line) {
        let expected_prefix = format!("{year:04}-{month:02}-");
        if date.starts_with(&expected_prefix) {
            return date[8..10].parse::<u8>().ok();
        }
    }

    let chars = line.chars().collect::<Vec<_>>();
    if chars.is_empty() || !chars[0].is_ascii_digit() {
        return None;
    }

    let digit_count = chars
        .iter()
        .take_while(|character| character.is_ascii_digit())
        .count();

    if digit_count == 0 || digit_count > 2 {
        return None;
    }

    let day = chars[0..digit_count]
        .iter()
        .collect::<String>()
        .parse::<u8>()
        .ok()?;

    if day == 0 || day as usize > days_in_month(year, month) {
        return None;
    }

    let rest = chars[digit_count..]
        .iter()
        .collect::<String>()
        .trim_start()
        .to_string();

    if rest.is_empty()
        || rest.starts_with('.')
        || rest.starts_with(')')
        || rest.starts_with(']')
        || rest.starts_with('-')
        || rest.starts_with('일')
        || rest.starts_with('日')
        || rest.to_ascii_lowercase().starts_with("day")
    {
        Some(day)
    } else {
        None
    }
}

fn contains_korean_month_day(line: &str, month: u8, day: u8) -> bool {
    line.contains(&format!("{month}월 {day}일"))
        || line.contains(&format!("{month}월{day}일"))
        || line.contains(&format!("{month:02}월 {day:02}일"))
        || line.contains(&format!("{month:02}월{day:02}일"))
}

fn contains_korean_day(line: &str, day: u8) -> bool {
    line == format!("{day}일")
        || line == format!("{day:02}일")
        || line.starts_with(&format!("{day}일 "))
        || line.starts_with(&format!("{day:02}일 "))
        || line.starts_with(&format!("{day}일."))
        || line.starts_with(&format!("{day:02}일."))
}

fn normalize_date(year: String, month: String, day: String) -> Option<String> {
    let year_value = year.parse::<u16>().ok()?;
    let month_value = month.parse::<u8>().ok()?;
    let day_value = day.parse::<u8>().ok()?;

    if !(MIN_ARCHIVE_YEAR..=MAX_ARCHIVE_YEAR).contains(&year_value)
        || !(1..=12).contains(&month_value)
    {
        return None;
    }

    let max_day = days_in_month(year_value, month_value);

    if day_value == 0 || day_value as usize > max_day {
        return None;
    }

    Some(format!("{year_value:04}-{month_value:02}-{day_value:02}"))
}

fn is_valid_archive_date(date: &str) -> bool {
    if date.len() != 10 {
        return false;
    }

    normalize_date(
        date[0..4].to_string(),
        date[5..7].to_string(),
        date[8..10].to_string(),
    )
    .as_deref()
        == Some(date)
}

fn valid_coordinate(latitude: f64, longitude: f64) -> bool {
    latitude.is_finite()
        && longitude.is_finite()
        && (-90.0..=90.0).contains(&latitude)
        && (-180.0..=180.0).contains(&longitude)
}

fn normalize_month(year: String, month: String) -> Option<(u16, u8)> {
    let year_value = year.parse::<u16>().ok()?;
    let month_value = month.parse::<u8>().ok()?;

    if !(MIN_ARCHIVE_YEAR..=MAX_ARCHIVE_YEAR).contains(&year_value)
        || !(1..=12).contains(&month_value)
    {
        return None;
    }

    Some((year_value, month_value))
}

fn days_in_month(year: u16, month: u8) -> usize {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if is_leap_year(year) => 29,
        2 => 28,
        _ => 0,
    }
}

fn is_leap_year(year: u16) -> bool {
    (year % 4 == 0 && year % 100 != 0) || year % 400 == 0
}

fn excerpt(text: &str) -> Option<String> {
    let cleaned = text.split_whitespace().collect::<Vec<_>>().join(" ");

    if cleaned.is_empty() {
        None
    } else {
        Some(cleaned.chars().take(220).collect())
    }
}

fn archive_absolute_path(path: &Path) -> String {
    let absolute_path = fs::canonicalize(path).unwrap_or_else(|_| {
        if path.is_absolute() {
            path.to_path_buf()
        } else {
            env::current_dir()
                .map(|cwd| cwd.join(path))
                .unwrap_or_else(|_| path.to_path_buf())
        }
    });

    normalize_windows_extended_path(absolute_path.to_string_lossy().to_string())
}

fn normalize_windows_extended_path(value: String) -> String {
    if let Some(rest) = value.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{rest}");
    }

    value.strip_prefix(r"\\?\").unwrap_or(&value).to_string()
}

fn open_database() -> Result<Connection, String> {
    let Some(path) = database_path() else {
        return Err("Could not resolve LifeLine database path.".to_string());
    };

    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }

    let conn = Connection::open(path).map_err(|error| error.to_string())?;
    init_database(&conn)?;
    Ok(conn)
}

fn init_database(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "
        PRAGMA foreign_keys = ON;

        CREATE TABLE IF NOT EXISTS files (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            path TEXT NOT NULL UNIQUE,
            file_name TEXT NOT NULL,
            file_type TEXT NOT NULL,
            mime_type TEXT,
            size_bytes INTEGER,
            created_at TEXT,
            modified_at TEXT,
            scanned_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS records (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            file_id INTEGER NOT NULL,
            record_date TEXT NOT NULL,
            record_type TEXT NOT NULL,
            title TEXT,
            summary TEXT,
            content TEXT,
            page_number INTEGER,
            message_count INTEGER,
            importance INTEGER DEFAULT 0,
            created_at TEXT NOT NULL,
            FOREIGN KEY(file_id) REFERENCES files(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS scan_sessions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            folder_path TEXT NOT NULL,
            scan_type TEXT NOT NULL,
            file_count INTEGER DEFAULT 0,
            record_count INTEGER DEFAULT 0,
            started_at TEXT NOT NULL,
            finished_at TEXT
        );

        CREATE INDEX IF NOT EXISTS idx_records_date ON records(record_date);
        CREATE INDEX IF NOT EXISTS idx_records_type ON records(record_type);
        CREATE INDEX IF NOT EXISTS idx_records_file ON records(file_id);
        CREATE INDEX IF NOT EXISTS idx_files_path ON files(path);
        ",
    )
    .map_err(|error| error.to_string())
}

fn load_archive_state_from_db() -> Result<ArchiveState, String> {
    let conn = open_database()?;
    let mut items = load_archive_items_from_db(&conn)?;

    if items.is_empty() {
        let legacy = read_archive_state();
        if !legacy.items.is_empty() {
            save_archive_state_to_db(&legacy)?;
            items = legacy.items;
        }
    }

    let folders = load_scan_folders_from_db(&conn)?;
    let item_count_before_dedupe = items.len();
    let (items, youtube_repaired) = repair_youtube_takeout_items(items);
    let items = dedupe_exact_archive_records(items);
    let state = ArchiveState { folders, items };

    if youtube_repaired || state.items.len() != item_count_before_dedupe {
        save_archive_state_to_db(&state)?;
    }

    Ok(state)
}

fn repair_youtube_takeout_items(items: Vec<ArchiveItem>) -> (Vec<ArchiveItem>, bool) {
    let youtube_sources = items
        .iter()
        .filter(|item| youtube_history_kind_from_source_path(&item.source_path).is_some())
        .map(|item| item.source_path.clone())
        .collect::<BTreeSet<_>>();

    if youtube_sources.is_empty() {
        return (items, false);
    }

    let mut replacements = BTreeMap::new();
    for source_path in youtube_sources {
        let path = PathBuf::from(&source_path);
        if !path.exists() || !path.is_file() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|value| value.to_str()) else {
            continue;
        };
        let metadata = fs::metadata(&path).ok();
        let size = metadata.as_ref().map(|metadata| metadata.len()).unwrap_or(0);
        let modified_ms = metadata
            .and_then(|metadata| metadata.modified().ok())
            .and_then(|modified| modified.duration_since(UNIX_EPOCH).ok())
            .map(|duration| duration.as_millis())
            .unwrap_or(0);
        let parsed = build_youtube_items(&path, name, size, modified_ms);
        if !parsed.is_empty() {
            replacements.insert(source_path, parsed);
        }
    }

    if replacements.is_empty() {
        return (items, false);
    }

    let mut repaired = Vec::new();
    let mut inserted_sources = BTreeSet::new();
    for item in items {
        if let Some(parsed) = replacements.get(&item.source_path) {
            if inserted_sources.insert(item.source_path.clone()) {
                repaired.extend(parsed.iter().cloned());
            }
        } else {
            repaired.push(item);
        }
    }

    (dedupe_exact_archive_records(repaired), true)
}

fn youtube_history_kind_from_source_path(source_path: &str) -> Option<&'static str> {
    Path::new(source_path)
        .file_name()
        .and_then(|value| value.to_str())
        .and_then(youtube_history_kind_from_name)
}

fn save_archive_state_to_db(state: &ArchiveState) -> Result<(), String> {
    let mut conn = open_database()?;
    let tx = conn.transaction().map_err(|error| error.to_string())?;
    let state_items = dedupe_exact_archive_records(state.items.clone());

    tx.execute("DELETE FROM records", [])
        .map_err(|error| error.to_string())?;
    tx.execute("DELETE FROM files", [])
        .map_err(|error| error.to_string())?;
    tx.execute("DELETE FROM scan_sessions", [])
        .map_err(|error| error.to_string())?;

    for folder in &state.folders {
        let record_count = state
            .items
            .iter()
            .filter(|item| is_path_inside_folder_backend(&item.source_path, folder))
            .count();
        let file_count = state
            .items
            .iter()
            .filter(|item| is_path_inside_folder_backend(&item.source_path, folder))
            .map(|item| normalize_path_key(&item.source_path))
            .collect::<std::collections::BTreeSet<_>>()
            .len();

        tx.execute(
            "
            INSERT INTO scan_sessions
                (folder_path, scan_type, file_count, record_count, started_at, finished_at)
            VALUES
                (?1, 'append', ?2, ?3, datetime('now'), datetime('now'))
            ",
            params![folder, file_count as i64, record_count as i64],
        )
        .map_err(|error| error.to_string())?;
    }

    for item in &state_items {
        let file_id = upsert_file(&tx, item)?;
        insert_record(&tx, file_id, item)?;
    }

    tx.commit().map_err(|error| error.to_string())
}

fn upsert_file(conn: &Connection, item: &ArchiveItem) -> Result<i64, String> {
    let metadata = fs::metadata(&item.source_path).ok();
    let created_at = metadata
        .as_ref()
        .and_then(|metadata| metadata.created().ok())
        .map(system_time_to_millis_text);
    let modified_at = Some(item.modified_ms.to_string());
    conn.execute(
        "
        INSERT INTO files
            (path, file_name, file_type, mime_type, size_bytes, created_at, modified_at, scanned_at)
        VALUES
            (?1, ?2, ?3, ?4, ?5, ?6, ?7, datetime('now'))
        ON CONFLICT(path) DO UPDATE SET
            file_name = excluded.file_name,
            file_type = excluded.file_type,
            mime_type = excluded.mime_type,
            size_bytes = excluded.size_bytes,
            created_at = excluded.created_at,
            modified_at = excluded.modified_at,
            scanned_at = excluded.scanned_at
        ",
        params![
            item.source_path,
            source_file_name(item),
            file_type_for_item(item),
            mime_type_for_item(item),
            item.size as i64,
            created_at,
            modified_at
        ],
    )
    .map_err(|error| error.to_string())?;

    conn.query_row(
        "SELECT id FROM files WHERE path = ?1",
        params![item.source_path],
        |row| row.get::<_, i64>(0),
    )
    .map_err(|error| error.to_string())
}

fn insert_record(conn: &Connection, file_id: i64, item: &ArchiveItem) -> Result<(), String> {
    conn.execute(
        "
        INSERT INTO records
            (file_id, record_date, record_type, title, summary, content, page_number, message_count, importance, created_at)
        VALUES
            (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 0, datetime('now'))
        ",
        params![
            file_id,
            item.date,
            item.kind,
            item.name,
            item.excerpt,
            item.excerpt,
            item.page.map(|page| page as i64),
            message_count_from_excerpt(item.excerpt.as_deref())
        ],
    )
    .map_err(|error| error.to_string())?;

    Ok(())
}

fn load_archive_items_from_db(conn: &Connection) -> Result<Vec<ArchiveItem>, String> {
    let mut stmt = conn
        .prepare(
            "
            SELECT
                r.id,
                COALESCE(r.title, f.file_name),
                f.path,
                r.record_type,
                r.record_date,
                COALESCE(f.size_bytes, 0),
                COALESCE(f.modified_at, '0'),
                r.page_number,
                r.summary
            FROM records r
            JOIN files f ON f.id = r.file_id
            ORDER BY r.record_date DESC, r.id ASC
            ",
        )
        .map_err(|error| error.to_string())?;

    let rows = stmt
        .query_map([], archive_item_from_row)
        .map_err(|error| error.to_string())?;

    let mut items = Vec::new();
    for row in rows {
        items.push(row.map_err(|error| error.to_string())?);
    }

    Ok(items)
}

fn load_scan_folders_from_db(conn: &Connection) -> Result<Vec<String>, String> {
    let mut stmt = conn
        .prepare("SELECT folder_path FROM scan_sessions ORDER BY id ASC")
        .map_err(|error| error.to_string())?;
    let rows = stmt
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(|error| error.to_string())?;

    let mut folders = Vec::new();
    for row in rows {
        let folder = row.map_err(|error| error.to_string())?;
        if !folders.iter().any(|current| current == &folder) {
            folders.push(folder);
        }
    }

    Ok(folders)
}

fn archive_item_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<ArchiveItem> {
    let record_id = row.get::<_, i64>(0)?;
    let name = row.get::<_, String>(1)?;
    let source_path = row.get::<_, String>(2)?;
    let kind = row.get::<_, String>(3)?;
    let date = row.get::<_, String>(4)?;
    let size = row.get::<_, i64>(5)?.max(0) as u64;
    let modified_ms = row.get::<_, String>(6)?.parse::<u128>().unwrap_or_default();
    let page = row.get::<_, Option<i64>>(7)?.map(|value| value as usize);
    let excerpt = row.get::<_, Option<String>>(8)?;
    let path = archive_record_path(&source_path, &kind, &date, page, record_id);
    Ok(ArchiveItem {
        name,
        path,
        source_path,
        kind,
        date,
        size,
        modified_ms,
        page,
        excerpt,
    })
}

fn archive_record_path(
    source_path: &str,
    kind: &str,
    date: &str,
    page: Option<usize>,
    record_id: i64,
) -> String {
    match kind {
        "chat" if date != "unknown" => format!("{source_path}#chat-{date}"),
        "diary" if date != "unknown" => {
            if let Some(page) = page {
                format!("{source_path}#diary-{date}-page-{page}")
            } else {
                format!("{source_path}#diary-{date}")
            }
        }
        _ => format!("{source_path}#record-{record_id}"),
    }
}

fn source_file_name(item: &ArchiveItem) -> String {
    Path::new(&item.source_path)
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or(&item.name)
        .to_string()
}

fn file_type_for_item(item: &ArchiveItem) -> &'static str {
    match item.kind.as_str() {
        "photo" => "image",
        "video" => "video",
        "diary" => "diary",
        "chat" => "chat",
        "text" => "text",
        "music" => "music",
        "calendar" => "calendar",
        "location" => "location",
        "youtube" => "youtube",
        _ => "unknown",
    }
}

fn mime_type_for_item(item: &ArchiveItem) -> Option<&'static str> {
    let path = Path::new(&item.source_path);
    match item.kind.as_str() {
        "photo" => image_mime_type(path),
        "video" => Some("video/*"),
        "music" => Some("audio/*"),
        "diary" => Some("application/pdf"),
        "chat" | "text" => Some("text/plain"),
        "calendar" => Some("text/calendar"),
        "location" => Some("application/json"),
        "youtube" => Some("text/html"),
        _ => None,
    }
}

fn message_count_from_excerpt(excerpt: Option<&str>) -> Option<i64> {
    let excerpt = excerpt?;
    let count = excerpt.split_whitespace().next()?.parse::<i64>().ok()?;

    if excerpt.contains("chat messages") {
        Some(count)
    } else {
        None
    }
}

fn system_time_to_millis_text(value: SystemTime) -> String {
    value
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .to_string()
}

fn database_path() -> Option<PathBuf> {
    app_data_dir().map(|base| base.join(DATABASE_FILE_NAME))
}

fn normalize_path_key(path: &str) -> String {
    path.replace('/', "\\")
        .trim_end_matches('\\')
        .to_lowercase()
}

fn is_path_inside_folder_backend(path: &str, folder: &str) -> bool {
    let path = normalize_path_key(path);
    let folder = normalize_path_key(folder);

    path == folder || path.starts_with(&format!("{folder}\\"))
}

fn open_with_system(path: &str) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        let clean_path = path.trim();
        if clean_path.is_empty() {
            return Err("열 경로를 찾을 수 없습니다.".to_string());
        }

        if clean_path.starts_with("http://") || clean_path.starts_with("https://") {
            Command::new("rundll32.exe")
                .args(["url.dll,FileProtocolHandler", clean_path])
                .spawn()
                .map_err(|error| error.to_string())?;
            return Ok(());
        }

        Command::new("explorer.exe")
            .arg(clean_path)
            .spawn()
            .map_err(|error| error.to_string())?;
        return Ok(());
    }

    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(path)
            .spawn()
            .map_err(|error| error.to_string())?;
        return Ok(());
    }

    #[cfg(target_os = "linux")]
    {
        Command::new("xdg-open")
            .arg(path)
            .spawn()
            .map_err(|error| error.to_string())?;
        return Ok(());
    }
}

fn reveal_in_folder(path: &str) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        let clean_path = path.split('#').next().unwrap_or(path);
        if clean_path.trim().is_empty() {
            return Err("원본 파일 경로를 찾을 수 없습니다.".to_string());
        }

        if !Path::new(clean_path).is_absolute() {
            return Err(format!(
                "원본 파일 경로가 절대경로가 아닙니다: {clean_path}"
            ));
        }

        let target_path = fs::canonicalize(clean_path)
            .map_err(|error| format!("원본 파일 위치를 찾지 못했습니다: {clean_path} ({error})"))?;
        let folder_path = if target_path.is_file() {
            target_path
                .parent()
                .map(|path| path.to_path_buf())
                .unwrap_or_else(|| target_path.clone())
        } else {
            target_path.clone()
        };
        let folder = explorer_safe_windows_path(&folder_path);

        if target_path.is_file() {
            let target = explorer_safe_windows_path(&target_path);
            let selected = Command::new("explorer.exe")
                .raw_arg(format!("/select,\"{target}\""))
                .spawn();

            if selected.is_ok() {
                return Ok(());
            }
        }

        Command::new("explorer.exe")
            .arg(folder)
            .spawn()
            .map_err(|error| error.to_string())?;
        return Ok(());
    }

    #[cfg(target_os = "macos")]
    {
        let path = path.split('#').next().unwrap_or(path);
        Command::new("open")
            .args(["-R", path])
            .spawn()
            .map_err(|error| error.to_string())?;
        return Ok(());
    }

    #[cfg(target_os = "linux")]
    {
        let path = path.split('#').next().unwrap_or(path);
        let folder = Path::new(path).parent().unwrap_or_else(|| Path::new(path));
        Command::new("xdg-open")
            .arg(folder)
            .spawn()
            .map_err(|error| error.to_string())?;
        return Ok(());
    }
}

#[cfg(target_os = "windows")]
fn explorer_safe_windows_path(path: &Path) -> String {
    normalize_windows_extended_path(path.to_string_lossy().to_string())
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            scan_directory,
            scan_files,
            open_path,
            reveal_path,
            get_chat_day_messages,
            get_diary_day_content,
            get_image_data_url,
            get_file_data_url,
            load_archive_state,
            save_archive_state,
            search_archive_items,
            get_day_location_map,
            read_text_file,
            write_text_file,
            get_database_path,
            analyze_diary_file
        ])
        .run(tauri::generate_context!())
        .expect("error while running LifeLine");
}

#[cfg(test)]
mod tests {
    use super::{
        archive_record_path, build_chat_items, build_json_diary_items, build_youtube_items,
        build_month_day_placeholder_items, build_text_diary_items, classify_text_file,
        collect_supported_files, dedupe_chat_items, dedupe_exact_archive_records,
        extract_chat_date_counts, extract_chat_messages_for_date, extract_date_from_korean_title,
        extract_date_from_name, extract_day_from_line, extract_exif_date_from_tiff,
        extract_google_timeline_points, extract_month_from_name, extract_plain_text_chat_messages,
        extract_quicktime_creation_date, find_file_named_under_dir, get_day_location_map_sync,
        get_diary_day_content_sync, looks_like_google_timeline_json, normalize_diary_patterns,
        process_archive_file, quicktime_seconds_to_date, repair_youtube_takeout_items, scan_files_sync,
        search_archive_items_sync, should_ignore_file, split_monthly_diary_text, ArchiveItem,
    };
    use std::collections::BTreeMap;

    #[test]
    fn extracts_compact_kakao_style_dates() {
        assert_eq!(
            extract_date_from_name("KakaoTalk_20260428_123000.jpg"),
            Some("2026-04-28".to_string())
        );
    }

    #[test]
    fn extracts_separated_dates() {
        assert_eq!(
            extract_date_from_name("diary-2026-04-28.pdf"),
            Some("2026-04-28".to_string())
        );
        assert_eq!(
            extract_date_from_name("22.10.05~24.09.22.txt"),
            Some("2022-10-05".to_string())
        );
    }

    #[test]
    fn extracts_monthly_diary_months() {
        assert_eq!(
            extract_month_from_name("diary-2026-04.pdf"),
            Some((2026, 4))
        );
        assert_eq!(extract_month_from_name("202604-diary.pdf"), Some((2026, 4)));
    }

    #[test]
    fn extracts_korean_day_markers() {
        assert_eq!(extract_day_from_line("4월 28일", 2026, 4), Some(28));
        assert_eq!(extract_day_from_line("28일 오늘의 기록", 2026, 4), Some(28));
        assert_eq!(extract_day_from_line("1.", 2026, 3), Some(1));
        assert_eq!(extract_day_from_line("03", 2026, 3), Some(3));
        assert_eq!(extract_day_from_line("2026-03-14", 2026, 3), Some(14));
    }

    #[test]
    fn splits_single_page_monthly_pdf_text_by_day_markers() {
        let items = split_monthly_diary_text(
            "2026-03.pdf",
            "C:\\diary\\2026-03.pdf",
            2026,
            3,
            "1.\n첫날 기록\n\n2.\n둘째 날 기록\n\n31.\n마지막 날 기록",
            100,
            0,
        );

        assert_eq!(items.len(), 3);
        assert_eq!(items[0].date, "2026-03-01");
        assert_eq!(items[1].date, "2026-03-02");
        assert_eq!(items[2].date, "2026-03-31");
    }

    #[test]
    fn creates_month_day_placeholders_when_pdf_cannot_be_split() {
        let items = build_month_day_placeholder_items(
            "2025-03.pdf",
            "C:\\diary\\2025-03.pdf",
            2025,
            3,
            100,
            0,
        );

        assert_eq!(items.len(), 31);
        assert_eq!(items[0].date, "2025-03-01");
        assert_eq!(items[0].page, Some(1));
        assert_eq!(items[30].date, "2025-03-31");
        assert_eq!(items[30].page, Some(31));
    }

    #[test]
    fn extracts_discord_korean_timestamp_titles() {
        assert_eq!(
            extract_date_from_korean_title("2023년 10월 29일 일요일 오후 6:54"),
            Some("2023-10-29".to_string())
        );
    }

    #[test]
    fn groups_discord_chat_dates() {
        let html = r#"
            <div id=chatlog__message-container-1 class=chatlog__message-container>
              <span class=chatlog__timestamp title="2023년 10월 29일 일요일 오후 6:54"></span>
              <span class=chatlog__markdown-preserve>첫 메시지</span>
            </div>
            <div id=chatlog__message-container-2 class=chatlog__message-container>
              <div class=chatlog__short-timestamp title="2023년 10월 29일 일요일 오후 6:55"></div>
              <span class=chatlog__markdown-preserve>둘째 메시지</span>
            </div>
            <div id=chatlog__message-container-3 class=chatlog__message-container>
              <span class=chatlog__timestamp title="2023년 11월 3일 금요일 오전 2:44"></span>
              <span class=chatlog__markdown-preserve>다른 날</span>
            </div>
            <span class=not-message title="2023년 12월 1일 금요일 오전 1:00"></span>
        "#;
        let counts = extract_chat_date_counts(html);

        assert_eq!(counts.get("2023-10-29"), Some(&2));
        assert_eq!(counts.get("2023-11-03"), Some(&1));
        assert_eq!(counts.get("2023-12-01"), None);
    }

    #[test]
    fn extracts_discord_messages_for_one_day() {
        let html = r#"
            <div id=chatlog__message-container-1 class=chatlog__message-container>
              <span class=chatlog__author title=user>준식</span>
              <span class=chatlog__timestamp title="2023년 10월 29일 일요일 오후 6:54"><a>2023-10-29 오후 6:54</a></span>
              <span class=chatlog__markdown-preserve>안녕 &amp; 반가워</span>
            </div>
            <div id=chatlog__message-container-2 class=chatlog__message-container>
              <span class=chatlog__author title=user>김밍</span>
              <span class=chatlog__timestamp title="2023년 11월 3일 금요일 오전 2:44"><a>2023-11-03 오전 2:44</a></span>
              <span class=chatlog__markdown-preserve>다른 날</span>
            </div>
        "#;
        let messages = extract_chat_messages_for_date(html, "2023-10-29");

        assert_eq!(messages.len(), 1);
        assert_eq!(messages[0].author, "준식");
        assert_eq!(messages[0].content, "안녕 & 반가워");
    }

    #[test]
    fn leaves_author_empty_for_continuation_messages() {
        let html = r#"
            <div id=chatlog__message-container-1 class=chatlog__message-container>
              <span class=chatlog__timestamp title="2023년 10월 29일 일요일 오후 6:55"><a>2023-10-29 오후 6:55</a></span>
              <span class=chatlog__markdown-preserve>이어지는 말</span>
            </div>
        "#;
        let messages = extract_chat_messages_for_date(html, "2023-10-29");

        assert_eq!(messages.len(), 1);
        assert_eq!(messages[0].author, "");
    }

    #[test]
    fn extracts_plain_text_discord_messages_for_one_day() {
        let text = r#"
==============================================================
Guild: Direct Messages
Channel: sample
==============================================================

[2024-05-17 AM 12:14] junsig6368
first line
second line

[2024-05-18 AM 12:26] mee_ing
other day
        "#;
        let counts = extract_chat_date_counts(text);
        let messages = extract_chat_messages_for_date(text, "2024-05-17");

        assert_eq!(counts.get("2024-05-17"), Some(&1));
        assert_eq!(counts.get("2024-05-18"), Some(&1));
        assert_eq!(messages.len(), 1);
        assert_eq!(messages[0].author, "junsig6368");
        assert_eq!(messages[0].time, "AM 12:14");
        assert_eq!(messages[0].content, "first line\nsecond line");
    }

    #[test]
    fn names_discord_direct_message_chat_records() {
        let temp_dir = std::env::temp_dir();
        let path = temp_dir.join("Direct Messages - 김밍 [1163685637082320996].txt");
        std::fs::write(
            &path,
            "[2024-05-17 AM 12:14] 준식\n안녕\n\n[2024-05-17 AM 12:26] 김밍\nㅎㅇ",
        )
        .unwrap();

        let items = build_chat_items(
            &path,
            "Direct Messages - 김밍 [1163685637082320996].txt",
            100,
            0,
        );
        let _ = std::fs::remove_file(path);

        assert_eq!(items.len(), 1);
        assert!(items[0].name.contains("Discord - 김밍"));
    }

    #[test]
    fn names_discord_server_channel_chat_records_from_metadata() {
        let temp_dir = std::env::temp_dir();
        let path = temp_dir.join("lifeline-discord-server-channel.txt");
        std::fs::write(
            &path,
            r#"
==============================================================
Guild: LifeLine Server
Channel: general
==============================================================

[2024-05-17 AM 12:14] jun
hello
            "#,
        )
        .unwrap();

        let items = build_chat_items(&path, "lifeline-discord-server-channel.txt", 100, 0);
        let _ = std::fs::remove_file(path);

        assert_eq!(items.len(), 1);
        assert!(items[0].name.contains("Discord - LifeLine Server #general"));
    }

    #[test]
    fn names_discord_server_channel_chat_records_from_html_preamble() {
        let temp_dir = std::env::temp_dir();
        let path = temp_dir.join("messages.html");
        std::fs::write(
            &path,
            r#"
<html>
  <body>
    <div class="preamble__entry">Work Room</div>
    <div class="preamble__entry">자료공유</div>
    <div id=chatlog__message-container-1 class=chatlog__message-container>
      <span class=chatlog__timestamp title="2024년 5월 17일 금요일 오전 12:14"></span>
      <span class=chatlog__markdown-preserve>hello</span>
    </div>
  </body>
</html>
            "#,
        )
        .unwrap();

        let items = build_chat_items(&path, "messages.html", 100, 0);
        let _ = std::fs::remove_file(path);

        assert_eq!(items.len(), 1);
        assert!(items[0].name.contains("Discord - Work Room #자료공유"));
    }

    #[test]
    fn ignores_discord_export_attachments_in_marked_folders() {
        let dir = std::env::temp_dir().join("Direct Messages - 김밍 [1163685637082320996]");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("attachment.png");
        std::fs::write(&path, b"fake image").unwrap();

        let items =
            process_archive_file(&path, &BTreeMap::new(), &normalize_diary_patterns(None)).unwrap();
        let _ = std::fs::remove_dir_all(&dir);

        assert!(items.is_empty());
    }

    #[test]
    fn ignores_discord_export_attachments_when_chat_html_is_in_same_folder() {
        let dir = std::env::temp_dir().join(format!(
            "lifeline-generic-discord-export-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let html_path = dir.join("Direct Messages - sample [123].html");
        let png_path = dir.join("uploaded-image.png");
        std::fs::write(
            &html_path,
            r#"<html><body><div class="chatlog__message-container">hello</div></body></html>"#,
        )
        .unwrap();
        std::fs::write(&png_path, b"fake image").unwrap();

        let mut files = Vec::new();
        collect_supported_files(&dir, &mut files, &normalize_diary_patterns(None)).unwrap();
        let _ = std::fs::remove_dir_all(&dir);

        assert!(files
            .iter()
            .any(|path| path.ends_with("Direct Messages - sample [123].html")));
        assert!(!files
            .iter()
            .any(|path| path.ends_with("uploaded-image.png")));
    }

    #[test]
    fn scans_ics_calendar_files_from_normal_folder_scan() {
        let dir =
            std::env::temp_dir().join(format!("lifeline-calendar-scan-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("naver-calendar.ics");
        std::fs::write(
            &path,
            "BEGIN:VCALENDAR\nBEGIN:VEVENT\nDTSTART:20260507T093000\nDTEND:20260507T103000\nSUMMARY:운전면허\nLOCATION:수원\nDESCRIPTION:시험 일정\nUID:test-calendar-event\nEND:VEVENT\nEND:VCALENDAR",
        )
        .unwrap();

        let mut files = Vec::new();
        collect_supported_files(&dir, &mut files, &normalize_diary_patterns(None)).unwrap();
        let items =
            process_archive_file(&path, &BTreeMap::new(), &normalize_diary_patterns(None)).unwrap();
        let _ = std::fs::remove_dir_all(&dir);

        assert!(files
            .iter()
            .any(|file_path| file_path.ends_with("naver-calendar.ics")));
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].kind, "calendar");
        assert_eq!(items[0].date, "2026-05-07");
        assert_eq!(items[0].name, "운전면허");
        assert!(items[0]
            .excerpt
            .as_deref()
            .unwrap_or_default()
            .contains("09:30 - 10:30"));
    }

    #[test]
    fn extracts_google_timeline_geo_uri_array_export() {
        let text = r#"
[
  {
    "endTime" : "2017-09-21T11:31:41.939+09:00",
    "startTime" : "2017-09-21T00:34:16.112+09:00",
    "visit" : {
      "topCandidate" : {
        "semanticType" : "Unknown",
        "placeID" : "ChIJgVl6Yr9CezUR-d7o1Q_Yy60",
        "placeLocation" : "geo:37.283750,126.975626"
      }
    }
  },
  {
    "endTime" : "2017-09-21T12:37:14.933+09:00",
    "startTime" : "2017-09-21T11:31:41.939+09:00",
    "activity" : {
      "end" : "geo:37.554713,126.970788",
      "topCandidate" : {
        "type" : "in subway",
        "probability" : "0.000000"
      },
      "distanceMeters" : "169650.000000",
      "start" : "geo:37.282224,126.975588"
    }
  }
]
        "#;
        let points = extract_google_timeline_points(text);

        assert!(looks_like_google_timeline_json(text));
        assert_eq!(points.len(), 3);
        assert_eq!(points[0].date, "2017-09-21");
        assert_eq!(points[0].time.as_deref(), Some("00:34"));
        assert_eq!(points[0].latitude, 37.283750);
        assert_eq!(points[1].activity_type.as_deref(), Some("IN_SUBWAY"));
    }

    #[test]
    fn scans_google_timeline_geo_uri_array_as_location_records() {
        let temp_path = std::env::temp_dir().join("lifeline_google_timeline_geo_array.json");
        std::fs::write(&temp_path, google_geo_uri_array_sample()).unwrap();

        let items = process_archive_file(
            &temp_path,
            &BTreeMap::new(),
            &normalize_diary_patterns(None),
        )
        .unwrap();
        let _ = std::fs::remove_file(&temp_path);

        assert!(items.iter().any(|item| item.kind == "location"));
        assert!(items.iter().any(|item| item.date == "2017-09-21"));
        assert!(items.iter().any(|item| item.date == "2017-09-23"));
    }

    #[test]
    fn location_map_reads_registered_timeline_source_for_requested_date() {
        let temp_path = std::env::temp_dir().join("lifeline_google_timeline_map_lookup.json");
        std::fs::write(&temp_path, google_geo_uri_array_sample()).unwrap();
        let source_path = temp_path.to_string_lossy().to_string();
        let item = ArchiveItem {
            name: "2017-09-23 Google Timeline".to_string(),
            path: format!("{source_path}#location-2017-09-23"),
            source_path: source_path.clone(),
            kind: "location".to_string(),
            date: "2017-09-23".to_string(),
            size: 1,
            modified_ms: 1,
            page: None,
            excerpt: None,
        };

        let map_data = get_day_location_map_sync("2017-09-21".to_string(), vec![item]).unwrap();
        let _ = std::fs::remove_file(&temp_path);

        assert_eq!(map_data.summary.timeline_point_count, 3);
        assert!(map_data.summary.distance_km.is_some());
    }

    #[test]
    fn scans_youtube_takeout_watch_and_search_html() {
        let watch_path = std::env::temp_dir().join("watch-history.html");
        let search_path = std::env::temp_dir().join("search-history.html");
        std::fs::write(
            &watch_path,
            r#"
            <div class="outer-cell">
              <div class="content-cell">
                YouTube<br>
                <a href="https://www.youtube.com/watch?v=abc">EBS 건강 다큐</a><br>
                <a href="https://www.youtube.com/channel/test">EBS 채널</a><br>
                2026. 5. 21. 오전 11:17:16 KST<br>
                제품: YouTube
              </div>
            </div>
            "#,
        )
        .unwrap();
        std::fs::write(
            &search_path,
            r#"
            <div class="outer-cell">
              <div class="content-cell">
                YouTube<br>
                "스펙 쌓기"를 검색했습니다.<br>
                2026. 5. 21. 오후 12:52:11 KST<br>
                제품: YouTube
              </div>
            </div>
            "#,
        )
        .unwrap();

        let watch_items = build_youtube_items(&watch_path, "watch-history.html", 100, 0);
        let search_items = build_youtube_items(&search_path, "search-history.html", 100, 0);
        let _ = std::fs::remove_file(&watch_path);
        let _ = std::fs::remove_file(&search_path);

        assert_eq!(watch_items.len(), 1);
        assert_eq!(watch_items[0].kind, "youtube");
        assert_eq!(watch_items[0].date, "2026-05-21");
        assert!(watch_items[0].excerpt.as_deref().unwrap_or_default().contains("youtube_watch_history"));
        assert!(watch_items[0].excerpt.as_deref().unwrap_or_default().contains("channel=EBS 채널"));

        assert_eq!(search_items.len(), 1);
        assert_eq!(search_items[0].date, "2026-05-21");
        assert!(search_items[0].name.contains("스펙 쌓기"));
        assert!(search_items[0].excerpt.as_deref().unwrap_or_default().contains("time=12:52:11"));
        assert!(search_items[0].excerpt.as_deref().unwrap_or_default().contains("youtube_search_history"));
    }

    #[test]
    fn scans_korean_youtube_takeout_html_cards() {
        let watch_path = std::env::temp_dir().join("watch-history.html");
        let search_path = std::env::temp_dir().join("search-history.html");
        std::fs::write(
            &watch_path,
            r#"
            <div class="outer-cell">
              <div class="content-cell">
                YouTube<br>
                <a href="https://www.youtube.com/watch?v=abc">목마사지와 뇌졸중 #ebs건강</a> 을(를) 시청했습니다.<br>
                <a href="https://www.youtube.com/channel/test">EBS 건강</a><br>
                2026. 5. 21. 오전 11:17:12 KST<br>
                제품: YouTube
              </div>
            </div>
            "#,
        )
        .unwrap();
        std::fs::write(
            &search_path,
            r#"
            <div class="outer-cell">
              <div class="content-cell">
                YouTube<br>
                <a href="https://www.youtube.com/results?search_query=test">영듀</a> 을(를) 검색했습니다.<br>
                2026. 5. 21. 오후 12:52:11 KST<br>
                제품: YouTube
              </div>
            </div>
            "#,
        )
        .unwrap();

        let watch_items = build_youtube_items(&watch_path, "watch-history.html", 100, 0);
        let search_items = build_youtube_items(&search_path, "search-history.html", 100, 0);
        let _ = std::fs::remove_file(&watch_path);
        let _ = std::fs::remove_file(&search_path);

        assert_eq!(watch_items.len(), 1);
        assert_eq!(watch_items[0].kind, "youtube");
        assert_eq!(watch_items[0].date, "2026-05-21");
        assert!(watch_items[0].excerpt.as_deref().unwrap_or_default().contains("youtube_watch_history"));
        assert!(watch_items[0].excerpt.as_deref().unwrap_or_default().contains("channel="));

        assert_eq!(search_items.len(), 1);
        assert_eq!(search_items[0].date, "2026-05-21");
        assert_eq!(search_items[0].kind, "youtube");
        assert!(search_items[0].excerpt.as_deref().unwrap_or_default().contains("time=12:52:11"));
        assert!(search_items[0].excerpt.as_deref().unwrap_or_default().contains("youtube_search_history"));
    }

    #[test]
    fn repairs_existing_youtube_takeout_source_records_on_load() {
        let temp_dir = std::env::temp_dir().join(format!(
            "lifeline-youtube-repair-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        std::fs::create_dir_all(&temp_dir).unwrap();
        let watch_path = temp_dir.join("watch-history.html");
        std::fs::write(
            &watch_path,
            r#"
            <div class="outer-cell">
              <div class="content-cell">
                YouTube<br>
                <a href="https://www.youtube.com/watch?v=abc">복구 테스트 영상</a> 을(를) 시청했습니다.<br>
                <a href="https://www.youtube.com/channel/test">복구 채널</a><br>
                2026. 5. 21. 오전 10:10:10 KST<br>
                제품: YouTube
              </div>
            </div>
            "#,
        )
        .unwrap();
        let source_path = watch_path.to_string_lossy().to_string();
        let old_item = ArchiveItem {
            name: "2026-05-21 chat - watch-history.html".to_string(),
            path: format!("{source_path}#chat-2026-05-21"),
            source_path: source_path.clone(),
            kind: "chat".to_string(),
            date: "2026-05-21".to_string(),
            size: 100,
            modified_ms: 0,
            page: None,
            excerpt: Some("1 chat messages found on this date.".to_string()),
        };

        let (repaired, changed) = repair_youtube_takeout_items(vec![old_item]);
        let _ = std::fs::remove_file(&watch_path);
        let _ = std::fs::remove_dir_all(&temp_dir);

        assert!(changed);
        assert_eq!(repaired.len(), 1);
        assert_eq!(repaired[0].kind, "youtube");
        assert!(repaired[0].excerpt.as_deref().unwrap_or_default().contains("youtube_watch_history"));
        assert!(repaired[0].name.contains("복구 테스트 영상"));
    }

    #[test]
    fn classifies_youtube_takeout_html_by_filename_during_normal_scan() {
        let temp_dir = std::env::temp_dir().join(format!(
            "lifeline-youtube-normal-scan-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        std::fs::create_dir_all(&temp_dir).unwrap();
        let watch_path = temp_dir.join("watch-history.html");
        std::fs::write(
            &watch_path,
            format!(
                "{}{}",
                " ".repeat(620 * 1024),
                r#"
                <div class="outer-cell">
                  <div class="content-cell">
                    YouTube<br>
                    <a href="https://www.youtube.com/watch?v=late">Late parsed video</a><br>
                    <a href="https://www.youtube.com/channel/late">Late channel</a><br>
                    2026. 5. 21. AM 11:17:12 KST<br>
                    Product: YouTube
                  </div>
                </div>
                "#
            ),
        )
        .unwrap();

        let result = scan_files_sync(vec![watch_path.to_string_lossy().to_string()], None, None).unwrap();
        let _ = std::fs::remove_dir_all(&temp_dir);

        assert_eq!(result.items.len(), 1);
        assert_eq!(result.items[0].kind, "youtube");
        assert!(result.items[0].excerpt.as_deref().unwrap_or_default().contains("youtube_watch_history"));
    }

    fn google_geo_uri_array_sample() -> &'static str {
        r#"
[
  {
    "endTime" : "2017-09-21T11:31:41.939+09:00",
    "startTime" : "2017-09-21T00:34:16.112+09:00",
    "visit" : {
      "topCandidate" : {
        "semanticType" : "Unknown",
        "placeID" : "ChIJgVl6Yr9CezUR-d7o1Q_Yy60",
        "placeLocation" : "geo:37.283750,126.975626"
      }
    }
  },
  {
    "endTime" : "2017-09-21T12:37:14.933+09:00",
    "startTime" : "2017-09-21T11:31:41.939+09:00",
    "activity" : {
      "end" : "geo:37.554713,126.970788",
      "topCandidate" : {
        "type" : "in subway",
        "probability" : "0.000000"
      },
      "distanceMeters" : "169650.000000",
      "start" : "geo:37.282224,126.975588"
    }
  },
  {
    "endTime" : "2017-09-23T21:15:04.907+09:00",
    "startTime" : "2017-09-23T19:34:35.382+09:00",
    "visit" : {
      "topCandidate" : {
        "placeLocation" : "geo:37.282652,126.970078"
      }
    }
  }
]
        "#
    }

    #[test]
    fn extracts_kakaotalk_bracket_export_messages() {
        let text = r#"
--------------- 2024년 5월 17일 금요일 ---------------
[김밍] [오후 10:31] 오늘 진짜 웃겼다 ㅋㅋ
[나] [오후 10:32] 인정ㅋㅋㅋ
이어지는 줄
--------------- 2024년 5월 18일 토요일 ---------------
[김밍] [오전 9:01] 다음 날
        "#;
        let counts = extract_chat_date_counts(text);
        let messages = extract_chat_messages_for_date(text, "2024-05-17");

        assert_eq!(counts.get("2024-05-17"), Some(&2));
        assert_eq!(counts.get("2024-05-18"), Some(&1));
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[0].author, "김밍");
        assert_eq!(messages[0].time, "오후 10:31");
        assert_eq!(messages[1].content, "인정ㅋㅋㅋ\n이어지는 줄");
    }

    #[test]
    fn extracts_kakaotalk_inline_export_messages() {
        let text = r#"
2024. 5. 17. 오후 10:31, 김밍 : 오늘 진짜 웃겼다 ㅋㅋ
2024. 5. 17. 오후 10:32, 나 : 인정ㅋㅋㅋ
2024. 5. 18. 오전 9:01, 김밍 : 다음 날
        "#;
        let counts = extract_chat_date_counts(text);
        let messages = extract_chat_messages_for_date(text, "2024-05-17");

        assert_eq!(counts.get("2024-05-17"), Some(&2));
        assert_eq!(counts.get("2024-05-18"), Some(&1));
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[0].author, "김밍");
        assert_eq!(messages[0].time, "오후 10:31");
        assert_eq!(messages[0].content, "오늘 진짜 웃겼다 ㅋㅋ");
    }

    #[test]
    fn extracts_kakaotalk_saved_txt_export_messages() {
        let text = r#"
Talk_2026.5.7 00:30-1.txt
저장한 날짜 : 2026. 5. 7. 오전 1:10



2023년 11월 27일 월요일
2023. 11. 27. 오후 2:09, 호나는❤️ : 30,000원을 보냈어요.
2023. 11. 27. 오후 2:09, 강준식 : 30,000원 받기 완료!

2023년 12월 16일 토요일
2023. 12. 16. 오후 2:22, 호나는❤️ : 엔화
2023. 12. 16. 오후 2:23, 강준식 : 엉 편한거로 아무거나 가능
        "#;
        let counts = extract_chat_date_counts(text);
        let messages = extract_plain_text_chat_messages(text);

        assert_eq!(messages.len(), 4);
        assert_eq!(counts.get("2023-11-27"), Some(&2));
        assert_eq!(counts.get("2023-12-16"), Some(&2));
        assert_eq!(messages[0].author, "호나는❤️");
        assert_eq!(messages[0].time, "오후 2:09");
        assert_eq!(messages[2].content, "엔화");
    }

    #[test]
    fn scans_kakaotalk_export_folder_as_chat_files() {
        let dir = std::env::temp_dir().join("Kakaotalk_Chat_호나는❤️");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join("Talk_2026.5.7 00_30-1.txt"),
            "2023년 11월 27일 월요일\n2023. 11. 27. 오후 2:09, 호나는❤️ : 안녕",
        )
        .unwrap();
        std::fs::write(
            dir.join("Talk_2026.5.7 00_30-2.txt"),
            "2023년 11월 28일 화요일\n2023. 11. 28. 오전 1:18, 강준식 : ㅎㅇ",
        )
        .unwrap();

        let result = scan_files_sync(
            vec![dir.to_string_lossy().to_string()],
            None,
            Some("chat".to_string()),
        )
        .unwrap();
        let _ = std::fs::remove_dir_all(&dir);

        assert_eq!(result.items.len(), 2);
        assert!(result.items.iter().any(|item| item.date == "2023-11-27"));
        assert!(result.items.iter().any(|item| item.date == "2023-11-28"));
        assert!(result
            .items
            .iter()
            .all(|item| item.name.contains("호나는❤️")));
    }

    #[test]
    fn classifies_kakaotalk_talk_txt_as_chat_during_folder_scan() {
        let dir = std::env::temp_dir().join("Kakaotalk_Chat_auto_classify_test");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("Talk_2026.5.7 00_30-1.txt");
        std::fs::write(
            &path,
            "저장한 날짜 : 2026. 5. 7. 오전 1:10\n\n2023년 11월 27일 월요일\n2023. 11. 27. 오후 2:09, 호나는❤️ : 안녕",
        )
        .unwrap();

        let kind = classify_text_file(
            &path,
            "Talk_2026.5.7 00_30-1.txt",
            &normalize_diary_patterns(None),
        );
        let _ = std::fs::remove_dir_all(&dir);

        assert_eq!(kind, "chat");
    }

    #[test]
    fn finds_chat_source_file_by_name_under_scanned_folder() {
        let dir = std::env::temp_dir().join("Kakaotalk_Chat_find_source_test");
        let nested = dir.join("inner");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&nested).unwrap();
        let path = nested.join("Talk_2026.5.7 00_30-2.txt");
        std::fs::write(&path, "hello").unwrap();

        let found = find_file_named_under_dir(&dir, "Talk_2026.5.7 00_30-2.txt");
        let _ = std::fs::remove_dir_all(&dir);

        assert!(found.is_some());
    }

    #[test]
    fn dedupes_chat_exports_with_different_author_names() {
        let temp_dir = std::env::temp_dir();
        let first_path = temp_dir.join("lifeline_chat_author_a.txt");
        let second_path = temp_dir.join("lifeline_chat_author_b.txt");

        std::fs::write(
            &first_path,
            "[2024-10-30 PM 11:10] 준식\nsame message\n\n[2024-10-30 PM 11:12] 김밍\nsame reply",
        )
        .unwrap();
        std::fs::write(
            &second_path,
            "[2024-10-30 PM 11:10] junsig6368\nsame message\n\n[2024-10-30 PM 11:12] 김밍\nsame reply",
        )
        .unwrap();

        let first_source = first_path.to_string_lossy().to_string();
        let second_source = second_path.to_string_lossy().to_string();
        let items = vec![
            ArchiveItem {
                name: "2024-10-30 chat - A".to_string(),
                path: format!("{first_source}#chat-2024-10-30"),
                source_path: first_source.clone(),
                kind: "chat".to_string(),
                date: "2024-10-30".to_string(),
                size: 10,
                modified_ms: 1,
                page: None,
                excerpt: Some("2 chat messages found on this date.".to_string()),
            },
            ArchiveItem {
                name: "2024-10-30 chat - B".to_string(),
                path: format!("{second_source}#chat-2024-10-30"),
                source_path: second_source.clone(),
                kind: "chat".to_string(),
                date: "2024-10-30".to_string(),
                size: 10,
                modified_ms: 1,
                page: None,
                excerpt: Some("2 chat messages found on this date.".to_string()),
            },
        ];

        let deduped = dedupe_chat_items(items);
        let _ = std::fs::remove_file(first_path);
        let _ = std::fs::remove_file(second_path);

        assert_eq!(deduped.len(), 1);
    }

    #[test]
    fn dedupes_same_source_chat_records_loaded_from_db() {
        let source = r"C:\archive\discord.html".to_string();
        let items = vec![
            ArchiveItem {
                name: "2024-10-30 chat - A".to_string(),
                path: format!("{source}#record-1"),
                source_path: source.clone(),
                kind: "chat".to_string(),
                date: "2024-10-30".to_string(),
                size: 10,
                modified_ms: 1,
                page: None,
                excerpt: Some("2 chat messages found on this date.".to_string()),
            },
            ArchiveItem {
                name: "2024-10-30 chat - B".to_string(),
                path: format!("{source}#record-2"),
                source_path: source.clone(),
                kind: "chat".to_string(),
                date: "2024-10-30".to_string(),
                size: 10,
                modified_ms: 2,
                page: None,
                excerpt: Some("2 chat messages found on this date.".to_string()),
            },
        ];

        let deduped = dedupe_exact_archive_records(items);

        assert_eq!(deduped.len(), 1);
        assert_eq!(deduped[0].modified_ms, 2);
    }

    #[test]
    fn restores_stable_chat_record_path_from_db_rows() {
        assert_eq!(
            archive_record_path(r"C:\archive\discord.html", "chat", "2024-10-30", None, 99),
            r"C:\archive\discord.html#chat-2024-10-30"
        );
    }

    #[test]
    fn treats_unreadable_txt_as_unknown_even_with_diary_name() {
        let path = std::path::Path::new("haema_backup.txt");
        assert_eq!(
            classify_text_file(path, "haema_backup.txt", &normalize_diary_patterns(None)),
            "unknown"
        );
    }

    #[test]
    fn treats_bracket_date_diary_txt_as_diary() {
        let temp_path = std::env::temp_dir().join("lifeline_bracket_diary.txt");
        std::fs::write(
            &temp_path,
            "[2024-07-19]\n오늘 일기\n\n[2024-07-20]\n다음 일기",
        )
        .unwrap();

        assert_eq!(
            classify_text_file(
                &temp_path,
                "22.10.05~24.09.22.txt",
                &normalize_diary_patterns(None)
            ),
            "diary"
        );

        let items = build_text_diary_items(&temp_path, "22.10.05~24.09.22.txt", 120, 0);
        let _ = std::fs::remove_file(temp_path);

        assert_eq!(items.len(), 2);
        assert_eq!(items[0].date, "2024-07-19");
        assert_eq!(items[0].excerpt.as_deref(), Some("[2024-07-19] 오늘 일기"));
    }

    #[test]
    fn splits_text_diary_by_full_dates() {
        let path = std::path::Path::new("haema_backup.txt");
        let items = build_text_diary_items(path, "haema_backup.txt", 120, 0);

        assert_eq!(items.len(), 1);
        assert_eq!(items[0].date, "unknown");

        let temp_path = std::env::temp_dir().join("lifeline_text_diary_test.txt");
        std::fs::write(&temp_path, "2024-05-17\n오늘 기록\n\n2024-05-18\n다음 기록").unwrap();

        let items = build_text_diary_items(&temp_path, "haema_backup.txt", 120, 0);
        let _ = std::fs::remove_file(temp_path);

        assert_eq!(items.len(), 2);
        assert_eq!(items[0].date, "2024-05-17");
        assert_eq!(items[1].date, "2024-05-18");
    }

    #[test]
    fn splits_text_diary_with_short_year_dates() {
        let temp_path = std::env::temp_dir().join("22.10.05~24.09.22.txt");
        std::fs::write(&temp_path, "22.10.05\n첫 기록\n\n24.09.22\n마지막 기록").unwrap();

        let items = build_text_diary_items(&temp_path, "22.10.05~24.09.22.txt", 120, 0);
        let _ = std::fs::remove_file(temp_path);

        assert_eq!(items.len(), 2);
        assert_eq!(items[0].date, "2022-10-05");
        assert_eq!(items[1].date, "2024-09-22");
    }

    #[test]
    fn treats_spaced_date_block_txt_as_diary() {
        let temp_path = std::env::temp_dir().join("lifeline_spaced_date_diary.txt");
        std::fs::write(
            &temp_path,
            r#"
--------------------------------------------------

                    2023 07 30

밤샜는데 잠안옴
중간에 디코 이야기 좀 함
--------------------------------------------------

                    2023 07 29

내일 캠핑가는날 ㅋ
11시쯤 고메가 디코와서 답장함
--------------------------------------------------
"#,
        )
        .unwrap();

        assert_eq!(
            classify_text_file(
                &temp_path,
                "lifeline_spaced_date_diary.txt",
                &normalize_diary_patterns(None)
            ),
            "diary"
        );

        let items = build_text_diary_items(&temp_path, "lifeline_spaced_date_diary.txt", 120, 0);
        let _ = std::fs::remove_file(temp_path);

        assert_eq!(items.len(), 2);
        assert_eq!(items[0].date, "2023-07-30");
        assert_eq!(items[1].date, "2023-07-29");
        assert_eq!(items[0].kind, "diary");
    }

    #[test]
    fn splits_haema_journal_json_as_diary() {
        let temp_path = std::env::temp_dir().join("lifeline_haema_journal.json");
        std::fs::write(
            &temp_path,
            r#"{
              "os": "iOS",
              "journals": [
                {
                  "images": [{"fileName": "haema_journal_2024_09_23.jpg"}],
                  "date": "20240922",
                  "emotion": "HAPPINESS",
                  "content": "첫 번째 일기"
                },
                {
                  "images": [],
                  "date": "20240921",
                  "emotion": "CALMNESS",
                  "content": "두 번째 일기"
                }
              ]
            }"#,
        )
        .unwrap();

        assert_eq!(
            classify_text_file(
                &temp_path,
                "haema_backup.json",
                &normalize_diary_patterns(None)
            ),
            "diary"
        );

        let items = build_json_diary_items(&temp_path, "haema_backup.json", 120, 0);
        let _ = std::fs::remove_file(temp_path);

        assert_eq!(items.len(), 2);
        assert_eq!(items[0].date, "2024-09-22");
        assert_eq!(items[0].kind, "diary");
        assert_eq!(
            items[0].excerpt.as_deref(),
            Some("첫 번째 일기 · 첨부 이미지 1개")
        );
        assert_eq!(items[1].date, "2024-09-21");
    }

    #[test]
    fn searches_indexed_record_metadata_without_reading_source_files() {
        let items = vec![ArchiveItem {
            name: "2024-09-22 diary - haema_backup.json".to_string(),
            path: "missing-source#journal-2024-09-22-0".to_string(),
            source_path: "missing-source.json".to_string(),
            kind: "diary".to_string(),
            date: "2024-09-22".to_string(),
            size: 120,
            modified_ms: 0,
            page: None,
            excerpt: Some("여의도공원에서 보드게임을 했다".to_string()),
        }];

        let hits = search_archive_items_sync("보드게임".to_string(), items).unwrap();

        assert_eq!(hits.len(), 1);
        assert!(hits[0].item_path.contains("2024-09-22"));
        assert!(hits[0].snippet.contains("보드게임"));
    }

    #[test]
    fn splits_haema_journal_json_inside_txt_as_diary() {
        let temp_path = std::env::temp_dir().join("haema_backup (1).txt");
        std::fs::write(
            &temp_path,
            r#"{
              "os": "iOS",
              "journals": [
                {
                  "images": [],
                  "date": "20240922",
                  "emotion": "HAPPINESS",
                  "content": "TXT 안에 들어있는 JSON 일기"
                },
                {
                  "images": [],
                  "date": "20240921",
                  "emotion": "CALMNESS",
                  "content": "전날 일기"
                }
              ]
            }"#,
        )
        .unwrap();

        assert!(!should_ignore_file(std::path::Path::new(
            "haema_backup (1).txt"
        )));
        assert_eq!(
            classify_text_file(
                &temp_path,
                "haema_backup (1).txt",
                &normalize_diary_patterns(None)
            ),
            "diary"
        );

        let items = build_text_diary_items(&temp_path, "haema_backup (1).txt", 120, 0);
        let _ = std::fs::remove_file(temp_path);

        assert_eq!(items.len(), 2);
        assert_eq!(items[0].date, "2024-09-22");
        assert_eq!(items[0].kind, "diary");
        assert_eq!(items[1].date, "2024-09-21");
    }

    #[test]
    fn reads_haema_journal_content_from_txt_json() {
        let temp_path = std::env::temp_dir().join("haema_backup_content.txt");
        std::fs::write(
            &temp_path,
            r#"{
              "os": "iOS",
              "journals": [
                {
                  "images": [],
                  "date": "20240922",
                  "emotion": "HAPPINESS",
                  "content": "전문 일기 내용"
                }
              ]
            }"#,
        )
        .unwrap();

        let content = get_diary_day_content_sync(
            temp_path.to_string_lossy().to_string(),
            "2024-09-22".to_string(),
            None,
        )
        .unwrap();
        let _ = std::fs::remove_file(temp_path);

        assert_eq!(content.content.as_deref(), Some("전문 일기 내용"));
    }

    #[test]
    fn reads_lifeline_entries_content_from_json() {
        let temp_path = std::env::temp_dir().join("lifeline_diary.json");
        std::fs::write(
            &temp_path,
            r#"{
              "type": "lifeline_diary",
              "version": 1,
              "entries": [
                {
                  "date": "2024-09-22",
                  "content": "변환된 일기 내용"
                }
              ]
            }"#,
        )
        .unwrap();

        let content = get_diary_day_content_sync(
            temp_path.to_string_lossy().to_string(),
            "2024-09-22".to_string(),
            None,
        )
        .unwrap();
        let _ = std::fs::remove_file(temp_path);

        assert_eq!(content.content.as_deref(), Some("변환된 일기 내용"));
    }

    #[test]
    fn splits_lifeline_entries_json_as_diary() {
        let temp_path = std::env::temp_dir().join("lifeline_entries_diary.json");
        std::fs::write(
            &temp_path,
            r#"{
              "type": "lifeline_diary",
              "version": 1,
              "entries": [
                {
                  "date": "2024-09-22",
                  "content": "변환된 첫 일기"
                },
                {
                  "date": "2024-09-21",
                  "content": "변환된 둘째 일기"
                }
              ]
            }"#,
        )
        .unwrap();

        let items = build_json_diary_items(&temp_path, "lifeline_entries_diary.json", 120, 0);
        let _ = std::fs::remove_file(temp_path);

        assert_eq!(items.len(), 2);
        assert_eq!(items[0].date, "2024-09-22");
        assert_eq!(items[0].excerpt.as_deref(), Some("변환된 첫 일기"));
        assert_eq!(items[1].date, "2024-09-21");
    }

    #[test]
    fn scans_haema_backup_copy() {
        assert!(!should_ignore_file(std::path::Path::new(
            "haema_backup (1).txt"
        )));
        assert!(!should_ignore_file(std::path::Path::new(
            "haema_backup.txt"
        )));
    }

    #[test]
    fn ignores_invalid_dates() {
        assert_eq!(extract_date_from_name("photo_20261345.png"), None);
    }

    #[test]
    fn rejects_out_of_archive_range_years() {
        assert_eq!(extract_date_from_name("old_19030101.jpg"), None);
        assert_eq!(extract_date_from_name("future_20300101.jpg"), None);
    }

    #[test]
    fn extracts_exif_original_date_from_tiff() {
        let mut tiff = Vec::new();
        tiff.extend_from_slice(b"II");
        tiff.extend_from_slice(&42u16.to_le_bytes());
        tiff.extend_from_slice(&8u32.to_le_bytes());
        tiff.extend_from_slice(&1u16.to_le_bytes());
        tiff.extend_from_slice(&0x9003u16.to_le_bytes());
        tiff.extend_from_slice(&2u16.to_le_bytes());
        tiff.extend_from_slice(&20u32.to_le_bytes());
        tiff.extend_from_slice(&26u32.to_le_bytes());
        tiff.extend_from_slice(&0u32.to_le_bytes());
        tiff.extend_from_slice(b"2024:09:22 02:11:07\0");

        assert_eq!(
            extract_exif_date_from_tiff(&tiff),
            Some("2024-09-22".to_string())
        );
    }

    #[test]
    fn extracts_quicktime_mvhd_creation_date() {
        let mut bytes = vec![0; 4];
        bytes.extend_from_slice(b"mvhd");
        bytes.extend_from_slice(&[0, 0, 0, 0]);
        bytes.extend_from_slice(&3_809_808_000u32.to_be_bytes());

        assert_eq!(
            extract_quicktime_creation_date(&bytes),
            Some("2024-09-22".to_string())
        );
        assert_eq!(
            quicktime_seconds_to_date(2_082_844_800),
            Some("1970-01-01".to_string())
        );
    }
}

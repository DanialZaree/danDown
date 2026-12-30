use std::path::Path;
use tauri::Manager;
use tokio::fs;

use crate::registry::Registry;

impl super::File {
    #[allow(dead_code)]
    pub async fn get_default_path(file_name: &str) -> Result<String, String> {
        let home_dir = Registry::get_state()
            .app_handle
            .path()
            .home_dir()
            .map_err(|e| e.to_string())?;

        let mut download_dir = home_dir
            .join("Downloads".to_string())
            .join("danDown".to_string());

        if fs::metadata(&download_dir).await.is_err() {
            fs::create_dir_all(&download_dir)
                .await
                .map_err(|e| e.to_string())?;
        }

        download_dir.push(file_name);

        let result = download_dir.to_str().unwrap().to_string();

        Ok(result)
    }

    pub fn get_file_name(file_path: &str) -> Result<String, String> {
        let path = Path::new(file_path);
        let file_name = path
            .file_name()
            .ok_or("cannot get filename from full path")?;

        Ok(file_name.to_string_lossy().into_owned())
    }

    pub async fn get_available_filename(full_path: &str) -> Result<String, String> {
        let path = Path::new(full_path);

        if fs::metadata(path).await.is_err() {
            return Ok(full_path.to_string());
        }

        let file_stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("file");
        let ext = path.extension().and_then(|e| e.to_str());
        let dir = path.parent().unwrap_or_else(|| Path::new("."));

        for i in 1.. {
            let file_name = match ext {
                Some(e) => format!("{} ({}).{}", file_stem, i, e),
                None => format!("{} ({})", file_stem, i),
            };

            let candidate = dir.join(file_name);

            if fs::metadata(&candidate).await.is_err() {
                return Ok(candidate.to_string_lossy().into_owned());
            }
        }

        Err("cannot available filename".to_string())
    }

    /// Bumps the `Date Modified` timestamp on the `danDown` root folder (and any
    /// intermediate category/playlist subfolder) so `danDown` jumps to the top of
    /// `Downloads` in Windows Explorer / macOS Finder / Linux file managers whenever
    /// a download starts or finishes inside a subfolder like `danDown/video`.
    pub async fn touch_download_ancestors(target_file_path: &str) {
        let cleaned = target_file_path.trim_start_matches(r"\\?\").to_string();
        let default_dir = crate::bridge::current_app_defaults()
            .default_download_dir
            .map(|d| d.trim().trim_matches('"').trim_start_matches(r"\\?\").to_string())
            .filter(|s| !s.is_empty());

        let _ = tokio::task::spawn_blocking(move || {
            let file_path = Path::new(&cleaned);
            let Some(mut cur) = file_path.parent() else {
                return;
            };

            let default_dir_path = default_dir.as_deref().map(Path::new);
            let mut dirs_to_touch: Vec<std::path::PathBuf> = Vec::new();

            for depth in 0..4 {
                if !cur.is_dir() {
                    break;
                }
                let is_dandown_root = cur
                    .file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| n.eq_ignore_ascii_case("dandown"));
                let is_default_root = default_dir_path.is_some_and(|d| d == cur);

                if depth == 0 || is_dandown_root || is_default_root {
                    dirs_to_touch.push(cur.to_path_buf());
                } else {
                    // Intermediate folder (e.g. category folder under playlist subfolder)
                    dirs_to_touch.push(cur.to_path_buf());
                }

                if is_dandown_root || is_default_root {
                    break;
                }

                match cur.parent() {
                    Some(parent) => cur = parent,
                    None => break,
                }
            }

            // Only touch ancestors if we actually found `danDown` or the configured
            // default download directory (never bump arbitrary unrelated parent folders
            // like `C:\Users\name` if the user saved to a custom folder).
            let matched_root = dirs_to_touch.last().is_some_and(|last| {
                last.file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| n.eq_ignore_ascii_case("dandown"))
                    || default_dir_path.is_some_and(|d| d == last.as_path())
            });

            if !matched_root {
                // Still touch immediate parent if user picked a custom save dir.
                if let Some(first) = dirs_to_touch.first() {
                    touch_directory_mtime(first);
                }
                return;
            }

            for dir in dirs_to_touch {
                touch_directory_mtime(&dir);
            }
        })
        .await;
    }
}

fn touch_directory_mtime(dir: &Path) {
    let probe_name = format!(
        ".dandown_touch_{}_{:08x}",
        std::process::id(),
        fastrand::u32(..)
    );
    let probe_path = dir.join(probe_name);
    if std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&probe_path)
        .is_ok()
    {
        let _ = std::fs::remove_file(&probe_path);
    }
}

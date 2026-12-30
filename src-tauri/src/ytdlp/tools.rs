use std::{
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};

use futures_util::StreamExt;
use tauri::Manager;
use tokio::io::AsyncWriteExt;
use tokio::process::Command;

use super::{YtdlpStatusInfo, FFMPEG_INSTALL_LOCK, YTDLP_UPDATE_LOCK};
use crate::registry::Registry;
pub(super) fn kill_process_tree(pid: Option<u32>) {
    let Some(pid) = pid else {
        return;
    };
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let _ = std::process::Command::new("taskkill")
            .args(["/F", "/T", "/PID", &pid.to_string()])
            .creation_flags(CREATE_NO_WINDOW)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = std::process::Command::new("kill")
            .args(["-TERM", &pid.to_string()])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
}

pub(super) fn cleanup_zero_byte_partials(parent: &Path, safe_stem: &str) {
    let Ok(entries) = std::fs::read_dir(parent) else {
        return;
    };
    let mut has_non_empty_part = false;
    let mut paths = Vec::new();
    for entry in entries.flatten() {
        let p = entry.path();
        let Some(name) = p.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if !name.starts_with(safe_stem) {
            continue;
        }
        if name.ends_with(".part") || name.contains(".part-Frag") {
            let len = entry.metadata().map(|m| m.len()).unwrap_or(0);
            if len > 0 {
                has_non_empty_part = true;
            }
            paths.push((p, true, len));
        } else if name.ends_with(".ytdl") {
            paths.push((p, false, 0));
        }
    }
    for (p, is_part, len) in paths {
        if (is_part && len == 0) || (!is_part && !has_non_empty_part) {
            let _ = std::fs::remove_file(p);
        }
    }
}

pub fn find_ytdlp_binary(custom_path: Option<&str>) -> Option<PathBuf> {
    if let Some(custom) = custom_path.map(str::trim).filter(|s| !s.is_empty()) {
        let p = PathBuf::from(custom);
        let valid_name = p
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.to_ascii_lowercase().starts_with("yt-dlp"));
        if valid_name && p.is_file() {
            return Some(p);
        }
    }

    let bin_name = if cfg!(windows) {
        "yt-dlp.exe"
    } else {
        "yt-dlp"
    };

    if let Some(dir) = app_bin_dir() {
        let managed = dir.join(bin_name);
        if managed.is_file() {
            return Some(managed);
        }
    }

    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let adjacent = dir.join(bin_name);
            if adjacent.is_file() {
                return Some(adjacent);
            }
            if cfg!(windows) {
                let sidecar = dir.join("yt-dlp-x86_64-pc-windows-msvc.exe");
                if sidecar.is_file() {
                    return Some(sidecar);
                }
            } else if let Ok(entries) = std::fs::read_dir(dir) {
                for entry in entries.flatten() {
                    let p = entry.path();
                    if p.is_file()
                        && p.file_name()
                            .and_then(|n| n.to_str())
                            .is_some_and(|n| n.starts_with("yt-dlp"))
                    {
                        return Some(p);
                    }
                }
            }
        }
    }

    if let Ok(cwd) = std::env::current_dir() {
        for base in [cwd.join("binaries"), cwd.join("src-tauri").join("binaries")] {
            if cfg!(windows) {
                let dev_win = base.join("yt-dlp-x86_64-pc-windows-msvc.exe");
                if dev_win.is_file() {
                    return Some(dev_win);
                }
            }
            if let Ok(entries) = std::fs::read_dir(&base) {
                for entry in entries.flatten() {
                    let p = entry.path();
                    if p.is_file()
                        && p.file_name()
                            .and_then(|n| n.to_str())
                            .is_some_and(|n| n.starts_with("yt-dlp"))
                    {
                        return Some(p);
                    }
                }
            }
        }
    }

    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            let candidate = dir.join(bin_name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        let mut fallback_dirs = vec![
            PathBuf::from("/opt/homebrew/bin"),
            PathBuf::from("/usr/local/bin"),
            PathBuf::from("/usr/bin"),
        ];
        if let Some(home) = std::env::var_os("HOME") {
            fallback_dirs.push(PathBuf::from(home).join(".local").join("bin"));
        }
        for dir in fallback_dirs {
            let candidate = dir.join(bin_name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }

    None
}

pub(super) fn configure_no_window(cmd: &mut Command) {
    cmd.env("PYTHONUTF8", "1");
    #[cfg(target_os = "windows")]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
}

/// Discovers a usable JavaScript runtime (`node`, `bun`, `deno`) and clears yt-dlp's
/// default runtime list so an older unsupported binary (such as Deno 2.1) cannot shadow Node.
pub(super) fn collect_js_runtime_args() -> Vec<String> {
    let defs: &[(&str, &str)] = if cfg!(windows) {
        &[
            ("node", "node.exe"),
            ("bun", "bun.exe"),
            ("deno", "deno.exe"),
        ]
    } else {
        &[("node", "node"), ("bun", "bun"), ("deno", "deno")]
    };

    let mut search_dirs: Vec<PathBuf> = Vec::new();
    if let Some(path_var) = std::env::var_os("PATH") {
        search_dirs.extend(std::env::split_paths(&path_var));
    }

    #[cfg(target_os = "windows")]
    {
        search_dirs.push(PathBuf::from(r"C:\Program Files\nodejs"));
        search_dirs.push(PathBuf::from(r"C:\Program Files (x86)\nodejs"));
        if let Ok(profile) = std::env::var("USERPROFILE") {
            let prof = PathBuf::from(profile);
            search_dirs.push(prof.join(".bun").join("bin"));
            search_dirs.push(prof.join(".deno").join("bin"));
        }
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            let loc = PathBuf::from(local);
            search_dirs.push(loc.join("Programs").join("nodejs"));
            search_dirs.push(loc.join("fnm_multishells"));
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        search_dirs.push(PathBuf::from("/opt/homebrew/bin"));
        search_dirs.push(PathBuf::from("/usr/local/bin"));
        search_dirs.push(PathBuf::from("/usr/bin"));
        if let Ok(home) = std::env::var("HOME") {
            let h = PathBuf::from(home);
            search_dirs.push(h.join(".bun").join("bin"));
            search_dirs.push(h.join(".deno").join("bin"));
        }
    }

    for &(runtime, bin) in defs {
        for dir in &search_dirs {
            let candidate = dir.join(bin);
            if candidate.is_file() {
                let clean = candidate
                    .to_string_lossy()
                    .trim_start_matches(r"\\?\")
                    .to_string();
                return vec![
                    "--no-js-runtimes".to_string(),
                    "--js-runtimes".to_string(),
                    format!("{runtime}:{clean}"),
                ];
            }
        }
    }

    Vec::new()
}

pub(super) fn has_firefox_profile() -> bool {
    #[cfg(target_os = "windows")]
    {
        return std::env::var("APPDATA")
            .ok()
            .map(|p| {
                PathBuf::from(p)
                    .join("Mozilla")
                    .join("Firefox")
                    .join("Profiles")
                    .is_dir()
            })
            .unwrap_or(false);
    }
    #[cfg(target_os = "macos")]
    {
        return std::env::var("HOME")
            .ok()
            .map(|p| {
                PathBuf::from(p)
                    .join("Library")
                    .join("Application Support")
                    .join("Firefox")
                    .join("Profiles")
                    .is_dir()
            })
            .unwrap_or(false);
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::env::var("HOME")
            .ok()
            .map(|p| PathBuf::from(p).join(".mozilla").join("firefox").is_dir())
            .unwrap_or(false)
    }
}

pub(super) fn app_bin_dir() -> Option<PathBuf> {
    Registry::get_state()
        .app_handle
        .path()
        .app_local_data_dir()
        .ok()
        .map(|d| d.join("bin"))
}

pub(super) fn find_ffmpeg_dir() -> Option<PathBuf> {
    let bin_name = if cfg!(windows) {
        "ffmpeg.exe"
    } else {
        "ffmpeg"
    };

    if let Some(dir) = app_bin_dir() {
        if dir.join(bin_name).is_file() {
            return Some(dir);
        }
    }

    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            if dir.join(bin_name).is_file() {
                return Some(dir.to_path_buf());
            }
        }
    }

    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            if dir.join(bin_name).is_file() {
                return Some(dir);
            }
        }
    }

    let mut extras = Vec::new();
    #[cfg(target_os = "windows")]
    {
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            let loc = PathBuf::from(local);
            extras.push(loc.join("Microsoft").join("WinGet").join("Links"));
            extras.push(loc.join("Programs").join("ffmpeg").join("bin"));
        }
        if let Ok(profile) = std::env::var("USERPROFILE") {
            extras.push(PathBuf::from(profile).join("scoop").join("shims"));
        }
        extras.push(PathBuf::from(r"C:\ProgramData\chocolatey\bin"));
        extras.push(PathBuf::from(r"C:\ffmpeg\bin"));
    }
    #[cfg(not(target_os = "windows"))]
    {
        extras.push(PathBuf::from("/opt/homebrew/bin"));
        extras.push(PathBuf::from("/usr/local/bin"));
        extras.push(PathBuf::from("/usr/bin"));
    }

    extras.into_iter().find(|dir| dir.join(bin_name).is_file())
}

pub(super) fn has_ffmpeg() -> bool {
    find_ffmpeg_dir().is_some()
}

pub async fn install_ffmpeg() -> Result<String, String> {
    let _guard = FFMPEG_INSTALL_LOCK.lock().await;
    if let Some(dir) = find_ffmpeg_dir() {
        return Ok(dir.to_string_lossy().into_owned());
    }

    let bin_dir = app_bin_dir().ok_or_else(|| "Could not resolve app data folder".to_string())?;
    tokio::fs::create_dir_all(&bin_dir)
        .await
        .map_err(|e| format!("Failed to create bin folder: {e}"))?;

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;

        let url = "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip";
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(300))
            .user_agent("danDown/0.1")
            .build()
            .map_err(|e| e.to_string())?;

        let resp = client
            .get(url)
            .send()
            .await
            .map_err(|e| format!("Failed to download FFmpeg: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("FFmpeg download returned HTTP {}", resp.status()));
        }

        let tmp_root = std::env::temp_dir().join("dandown_ffmpeg_install");
        let _ = tokio::fs::remove_dir_all(&tmp_root).await;
        tokio::fs::create_dir_all(&tmp_root)
            .await
            .map_err(|e| e.to_string())?;

        let zip_path = tmp_root.join("ffmpeg.zip");
        let extract_dir = tmp_root.join("extracted");
        let target_exe = bin_dir.join("ffmpeg.exe");
        let target_probe = bin_dir.join("ffprobe.exe");

        let mut file = tokio::fs::File::create(&zip_path)
            .await
            .map_err(|e| format!("Failed to create temp zip: {e}"))?;
        let mut stream = resp.bytes_stream();
        while let Some(chunk) = stream.next().await {
            let bytes = chunk.map_err(|e| format!("Failed while downloading FFmpeg: {e}"))?;
            file.write_all(&bytes)
                .await
                .map_err(|e| format!("Failed writing FFmpeg archive: {e}"))?;
        }
        file.flush().await.map_err(|e| e.to_string())?;
        drop(file);

        let zip_str = zip_path
            .to_string_lossy()
            .trim_start_matches(r"\\?\")
            .to_string();
        let ext_str = extract_dir
            .to_string_lossy()
            .trim_start_matches(r"\\?\")
            .to_string();
        let dst_str = target_exe
            .to_string_lossy()
            .trim_start_matches(r"\\?\")
            .to_string();
        let probe_str = target_probe
            .to_string_lossy()
            .trim_start_matches(r"\\?\")
            .to_string();

        let status = tokio::task::spawn_blocking(move || {
            std::process::Command::new("powershell")
                .args([
                    "-NoProfile",
                    "-NonInteractive",
                    "-WindowStyle",
                    "Hidden",
                    "-Command",
                    "Expand-Archive -Path $env:DD_ZIP -DestinationPath $env:DD_EXT -Force; $exe = Get-ChildItem -Recurse -File -Path $env:DD_EXT -Filter 'ffmpeg.exe' | Select-Object -First 1; if (-not $exe) { exit 2 }; Copy-Item -Path $exe.FullName -Destination $env:DD_DST -Force; $probe = Get-ChildItem -Recurse -File -Path $env:DD_EXT -Filter 'ffprobe.exe' | Select-Object -First 1; if ($probe) { Copy-Item -Path $probe.FullName -Destination $env:DD_PROBE -Force }",
                ])
                .env("DD_ZIP", &zip_str)
                .env("DD_EXT", &ext_str)
                .env("DD_DST", &dst_str)
                .env("DD_PROBE", &probe_str)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .creation_flags(CREATE_NO_WINDOW)
                .status()
        })
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| format!("Failed to extract FFmpeg: {e}"))?;

        let _ = tokio::fs::remove_dir_all(&tmp_root).await;

        if !status.success() || !target_exe.is_file() {
            return Err("Could not extract ffmpeg.exe from archive".to_string());
        }

        return Ok(target_exe.to_string_lossy().into_owned());
    }

    #[cfg(target_os = "macos")]
    {
        let brew_bins = ["/opt/homebrew/bin/brew", "/usr/local/bin/brew", "brew"];
        for brew_cmd in brew_bins {
            let Ok(status) = Command::new(brew_cmd)
                .args(["install", "ffmpeg"])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .await
            else {
                continue;
            };
            if status.success() {
                if let Some(dir) = find_ffmpeg_dir() {
                    return Ok(dir.to_string_lossy().into_owned());
                }
            }
        }
        return Err("Install FFmpeg via Homebrew (`brew install ffmpeg`)".to_string());
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        Err(
            "Install ffmpeg using your Linux package manager (e.g. `sudo apt install ffmpeg`)."
                .to_string(),
        )
    }
}

pub async fn check_status(custom_path: Option<String>) -> YtdlpStatusInfo {
    let ffmpeg_available = has_ffmpeg();
    let Some(binary) = find_ytdlp_binary(custom_path.as_deref()) else {
        return YtdlpStatusInfo {
            available: false,
            binary_path: None,
            version: None,
            ffmpeg_available,
            message: "Bundled yt-dlp binary missing".to_string(),
        };
    };

    let mut cmd = Command::new(&binary);
    cmd.arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    configure_no_window(&mut cmd);

    let version = cmd
        .output()
        .await
        .ok()
        .and_then(|out| String::from_utf8(out.stdout).ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    YtdlpStatusInfo {
        available: true,
        binary_path: Some(binary.to_string_lossy().into_owned()),
        version,
        ffmpeg_available,
        message: "Built-in yt-dlp ready".to_string(),
    }
}

pub async fn update_ytdlp() -> Result<YtdlpStatusInfo, String> {
    let _guard = YTDLP_UPDATE_LOCK.lock().await;

    let asset_name = if cfg!(target_os = "windows") {
        "yt-dlp.exe"
    } else if cfg!(target_os = "macos") {
        "yt-dlp_macos"
    } else {
        "yt-dlp"
    };
    let target_name = if cfg!(windows) {
        "yt-dlp.exe"
    } else {
        "yt-dlp"
    };

    let bin_dir =
        app_bin_dir().ok_or_else(|| "Could not determine app data bin directory".to_string())?;
    tokio::fs::create_dir_all(&bin_dir)
        .await
        .map_err(|e| format!("Failed creating bin directory: {e}"))?;

    let client = tauri_plugin_http::reqwest::Client::builder()
        .timeout(Duration::from_secs(180))
        .user_agent("danDown/1.0")
        .build()
        .map_err(|e| e.to_string())?;

    let sums_url = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/SHA2-256SUMS";
    let sums_text = client
        .get(sums_url)
        .send()
        .await
        .map_err(|e| format!("Failed fetching yt-dlp checksums: {e}"))?
        .error_for_status()
        .map_err(|e| format!("yt-dlp checksums HTTP error: {e}"))?
        .text()
        .await
        .map_err(|e| format!("Failed reading yt-dlp checksums: {e}"))?;

    let expected_sha = sums_text
        .lines()
        .find_map(|line| {
            let mut parts = line.split_whitespace();
            let hash = parts.next()?;
            let name = parts.next()?.trim_start_matches('*');
            (name == asset_name && hash.len() == 64).then(|| hash.to_ascii_lowercase())
        })
        .ok_or_else(|| format!("SHA-256 entry for {asset_name} not found in SHA2-256SUMS"))?;

    let bin_url = format!("https://github.com/yt-dlp/yt-dlp/releases/latest/download/{asset_name}");
    let resp = client
        .get(&bin_url)
        .send()
        .await
        .map_err(|e| format!("Failed downloading yt-dlp: {e}"))?
        .error_for_status()
        .map_err(|e| format!("yt-dlp download HTTP error: {e}"))?;

    let mut bytes = Vec::new();
    let mut stream = resp.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let data = chunk.map_err(|e| format!("Stream read failed during yt-dlp update: {e}"))?;
        bytes.extend_from_slice(&data);
    }

    if bytes.is_empty() {
        return Err("Downloaded yt-dlp binary was empty".to_string());
    }

    let actual_sha = crate::checksum::sha256_bytes_hex(&bytes);
    if actual_sha != expected_sha {
        return Err(format!(
            "yt-dlp SHA-256 mismatch (expected {expected_sha}, got {actual_sha})"
        ));
    }

    let target_path = bin_dir.join(target_name);
    let tmp_path = bin_dir.join(format!("{target_name}.tmp"));
    tokio::fs::write(&tmp_path, &bytes)
        .await
        .map_err(|e| format!("Failed writing updated yt-dlp binary: {e}"))?;

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&tmp_path, std::fs::Permissions::from_mode(0o755));
    }

    if target_path.exists() {
        let _ = tokio::fs::remove_file(&target_path).await;
    }
    tokio::fs::rename(&tmp_path, &target_path)
        .await
        .map_err(|e| format!("Failed replacing yt-dlp binary: {e}"))?;

    Ok(check_status(None).await)
}


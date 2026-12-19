use std::{
    io::Write,
    net::{SocketAddr, TcpStream},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Duration,
};

use log::warn;
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    window::{ProgressBarState, ProgressBarStatus},
    Manager, RunEvent,
};

static TRAY_AVAILABLE: AtomicBool = AtomicBool::new(false);

mod aria2;
mod bridge;
mod checksum;
mod client;
mod command;
mod commands;
mod emitter;
mod engine;
mod file;
mod manager;
mod models;
mod registry;
mod repository;
mod worker;
mod ytdlp;

#[macro_use]
mod macros;

use crate::engine::{sidecar, spawn_sync_loop, EngineState};
use crate::registry::Registry;

fn notify_existing_instance(silent_wake: bool) -> bool {
    let addr: SocketAddr = "127.0.0.1:17890".parse().unwrap();
    let Ok(mut stream) = TcpStream::connect_timeout(&addr, Duration::from_millis(150)) else {
        return false;
    };
    if !silent_wake {
        let _ = stream.write_all(
            b"POST /show HTTP/1.1\r\nHost: 127.0.0.1:17890\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
        );
    }
    true
}

#[cfg(target_os = "windows")]
fn register_url_protocol() {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x08000000;
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let exe_str = exe
        .to_string_lossy()
        .trim_start_matches(r"\\?\")
        .to_string();
    let cmd_val = format!("\"{exe_str}\" \"%1\"");

    let _ = std::process::Command::new("reg.exe")
        .args([
            "add",
            r"HKCU\Software\Classes\dandown",
            "/ve",
            "/d",
            "URL:danDown Protocol",
            "/f",
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .output();
    let _ = std::process::Command::new("reg.exe")
        .args([
            "add",
            r"HKCU\Software\Classes\dandown",
            "/v",
            "URL Protocol",
            "/d",
            "",
            "/f",
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .output();
    let _ = std::process::Command::new("reg.exe")
        .args([
            "add",
            r"HKCU\Software\Classes\dandown\shell\open\command",
            "/ve",
            "/d",
            &cmd_val,
            "/f",
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .output();
}

fn show_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_icon(tauri::include_image!("icons/128x128.png"));
        let _ = window.set_skip_taskbar(false);
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
        let state = aggregate_taskbar_progress();
        apply_taskbar_progress(&window, state);
    }
}

/// Computes aggregate progress across the native Rust engine, `aria2c`, and `yt-dlp`.
/// Returns `(mode, progress_percent)` where `mode`: `0` = none, `1` = normal, `2` = indeterminate.
fn aggregate_taskbar_progress() -> (u8, Option<u64>) {
    let mut downloaded_sum: u64 = 0;
    let mut total_sum: u64 = 0;
    let mut active_count: usize = 0;

    let reports = &Registry::get_state().reports;
    for entry in reports.iter() {
        active_count += 1;
        let dl = entry.value().total_downloaded_bytes.load(Ordering::Relaxed);
        let tot = entry.value().total_bytes;
        if tot > 0 {
            downloaded_sum = downloaded_sum.saturating_add(dl.min(tot));
            total_sum = total_sum.saturating_add(tot);
        }
    }

    for (dl, tot) in aria2::snapshot_active_progress() {
        active_count += 1;
        if tot > 0 {
            downloaded_sum = downloaded_sum.saturating_add(dl.min(tot));
            total_sum = total_sum.saturating_add(tot);
        }
    }

    for (dl, tot) in ytdlp::snapshot_active_progress() {
        active_count += 1;
        if tot > 0 {
            downloaded_sum = downloaded_sum.saturating_add(dl.min(tot));
            total_sum = total_sum.saturating_add(tot);
        }
    }

    if active_count == 0 {
        return (0, None);
    }

    if total_sum > 0 {
        let pct = ((downloaded_sum as u128 * 100) / total_sum as u128).clamp(1, 100) as u64;
        (1, Some(pct))
    } else {
        (2, None)
    }
}

fn apply_taskbar_progress(window: &tauri::WebviewWindow, state: (u8, Option<u64>)) {
    let pb = match state.0 {
        1 => ProgressBarState {
            status: Some(ProgressBarStatus::Normal),
            progress: state.1,
        },
        2 => ProgressBarState {
            status: Some(ProgressBarStatus::Indeterminate),
            progress: None,
        },
        _ => ProgressBarState {
            status: Some(ProgressBarStatus::None),
            progress: None,
        },
    };
    let _ = window.set_progress_bar(pb);
}

fn spawn_taskbar_progress_loop(app_handle: tauri::AppHandle) {
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_millis(400));
        let mut last_state: Option<(u8, Option<u64>)> = None;

        loop {
            interval.tick().await;
            let state = aggregate_taskbar_progress();
            if last_state == Some(state) {
                continue;
            }
            if let Some(window) = app_handle.get_webview_window("main") {
                apply_taskbar_progress(&window, state);
            }
            last_state = Some(state);
        }
    });
}

fn setup_system_tray(app: &tauri::App) -> tauri::Result<()> {
    let show_item = MenuItem::with_id(app, "show", "Open danDown", true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, "quit", "Quit danDown", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show_item, &separator, &quit_item])?;

    let mut builder = TrayIconBuilder::with_id("danDown-tray")
        .menu(&menu)
        .tooltip("danDown Download Manager")
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show" => show_main_window(app),
            "quit" => {
                let _ = dispatch!(registry, CloseRequested);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| match event {
            TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            }
            | TrayIconEvent::DoubleClick { .. } => {
                show_main_window(tray.app_handle());
            }
            _ => {}
        });

    builder = builder.icon(tauri::include_image!("icons/32x32.png"));

    builder.build(app)?;
    Ok(())
}

#[tokio::main]
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub async fn run() {
    let args: Vec<String> = std::env::args().collect();
    let is_silent_wake = args
        .iter()
        .any(|a| a.starts_with("dandown://") || a == "--background");

    if notify_existing_instance(is_silent_wake) {
        return;
    }

    #[cfg(target_os = "windows")]
    register_url_protocol();

    dotenvy::dotenv().ok();
    env_logger::builder()
        .format_module_path(false)
        .format_level(false)
        .format_timestamp(None)
        .init();

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_os::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_shell::init())
        .invoke_handler(tauri::generate_handler![
            command::add_new_download,
            command::add_batch_downloads,
            command::import_dropped_files,
            command::update_download_url,
            command::check_aria2_status,
            command::open_extension_folder,
            command::launch_installer,
            command::get_startup_enabled,
            command::set_startup_enabled,
            command::get_download_list,
            command::resume_download,
            command::pause_download,
            command::remove_download,
            command::open_download_file,
            command::reveal_download_file,
            command::get_download_details,
            command::compute_file_checksum,
            command::set_global_speed_limit,
            command::execute_post_download_action,
            command::check_ytdlp_status,
            command::update_ytdlp,
            command::install_ffmpeg,
            command::probe_video_formats,
            command::probe_video_playlist,
            command::download_video_with_ytdlp,
            commands::engine_get_version,
            commands::engine_add_uri,
            commands::engine_add_torrent,
            commands::engine_pause,
            commands::engine_unpause,
            commands::engine_remove,
            commands::engine_tell_active,
            commands::engine_tell_waiting,
            commands::engine_tell_stopped,
            commands::engine_get_global_stat,
            commands::engine_change_global_option,
            commands::engine_set_remote_endpoint,
            commands::engine_use_local_sidecar,
        ])
        .setup(move |app| {
            let app_handle = app.app_handle().clone();

            if let Some(window) = app.get_webview_window("main") {
                let _ = window.set_icon(tauri::include_image!("icons/128x128.png"));
                let _ = window.set_resizable(true);
                let _ = window.set_min_size(Some(tauri::LogicalSize::new(760.0, 500.0)));
            }

            match setup_system_tray(app) {
                Ok(()) => TRAY_AVAILABLE.store(true, Ordering::SeqCst),
                Err(err) => warn!("failed to initialize system tray: {err}"),
            }

            tokio::task::block_in_place(|| {
                tokio::runtime::Handle::current().block_on(async move {
                    Registry::new(app_handle.clone()).await;

                    match sidecar::start_sidecar(&app_handle).await {
                        Ok(engine_state) => {
                            aria2::register_sidecar_client(engine_state.client.clone()).await;
                            spawn_sync_loop(app_handle.clone(), Arc::clone(&engine_state));
                            app_handle.manage(engine_state);
                        }
                        Err(err) => {
                            warn!("aria2c sidecar unavailable at startup: {err}");
                        }
                    }
                });
            });

            bridge::spawn_browser_bridge();
            spawn_taskbar_progress_loop(app.app_handle().clone());
            tokio::spawn(async {
                if let Err(err) = crate::ytdlp::install_ffmpeg().await {
                    log::debug!("background ffmpeg install skipped: {err}");
                }
            });
            command::ensure_default_startup(app.app_handle());

            if is_silent_wake && TRAY_AVAILABLE.load(Ordering::SeqCst) {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.set_skip_taskbar(true);
                    let _ = window.hide();
                }
            }

            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.label() != "main" {
                    return;
                }
                if TRAY_AVAILABLE.load(Ordering::SeqCst) {
                    // Minimize to system tray so active downloads continue in the background.
                    api.prevent_close();
                    let _ = window.set_skip_taskbar(true);
                    let _ = window.hide();
                } else {
                    let _ = dispatch!(registry, CloseRequested);
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            if let Some(engine_state) = app_handle.try_state::<Arc<EngineState>>() {
                let state = Arc::clone(&engine_state);
                tokio::task::block_in_place(|| {
                    tokio::runtime::Handle::current().block_on(async move {
                        state.shutdown_gracefully().await;
                    });
                });
            }
        }
    });
}

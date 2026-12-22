// Hides the console window on Windows release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use gittor_service::Service;
use serde_json::Value;
use tauri::menu::{AboutMetadata, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Emitter, Manager, Runtime, State};

/// Runs a command of the service by name, as the dev server does. The command runs off the UI thread,
/// because git can take a while on a large repository. `body` holds the arguments, and "root" names the
/// repository of the command. A failure is `{ error, kind }`.
#[tauri::command(async)]
fn call(state: State<'_, Service>, cmd: String, body: Value) -> Result<Value, Value> {
    let out = state.dispatch(&cmd, &body.to_string()).map_err(|e| gittor_service::errors::error_json(&e))?;
    serde_json::from_str(&out).map_err(|e| gittor_service::errors::error_json(&e.to_string()))
}

/// The repository path given on the command line, if any.
#[tauri::command]
fn initial_path() -> Option<String> {
    std::env::args().nth(1).filter(|a| !a.starts_with('-'))
}

/// Zooms the page of the window, as the zoom of a browser: 1.0 is 100%. The text and the layout scale
/// together, so the editors keep their mouse positions.
#[tauri::command]
fn set_zoom(webview: tauri::Webview, level: f64) -> Result<(), String> {
    webview.set_zoom(level.clamp(0.5, 3.0)).map_err(|e| e.to_string())
}

/// The app checks for updates only when the build has the public key of the updater. A release build
/// on GitHub gets it from `tauri.build.conf.json` (`scripts/build-dmg.sh --updater`); a local build has none.
struct Updates(bool);

/// True when this build can check for updates and install them.
#[tauri::command]
fn updates_enabled(updates: State<'_, Updates>) -> bool {
    updates.0
}

/// Opens a repository in a new window at a place on the screen, for a tab that the user drags out of
/// the tab bar. The window gets the path from an initialization script, and it does not keep the tabs
/// of the session. The command is async: a window made on the main thread of a
/// synchronous command can deadlock on Windows.
#[tauri::command(async)]
#[allow(clippy::too_many_arguments)]
fn open_window(app: tauri::AppHandle, window: tauri::WebviewWindow, path: String, x: f64, y: f64, width: f64, height: f64, anchor: Option<String>) -> Result<(), String> {
    // The new window gets the size of the window that opens it. The web view does not give its own outer
    // size on each platform, so the size of the caller comes from Tauri, and the arguments are a fallback.
    let (width, height) = match (window.inner_size(), window.scale_factor()) {
        (Ok(size), Ok(scale)) => {
            let size = size.to_logical::<f64>(scale);
            (size.width, size.height)
        }
        _ => (width, height),
    };
    let (width, height) = (width.max(320.0), height.max(400.0));
    let (x, y) = window_place(&app, &window, anchor.as_deref(), width, height).unwrap_or((x, y));
    static NEXT: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(1);
    let label = format!("repo-{}", NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed));
    let name = std::path::Path::new(&path).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| path.clone());
    let data = serde_json::json!({ "repo": path });
    let builder = tauri::WebviewWindowBuilder::new(&app, label, tauri::WebviewUrl::default())
        .title(format!("{name} – Gittor"))
        .position(x, y)
        .inner_size(width, height)
        .min_inner_size(320.0, 400.0)
        .disable_drag_drop_handler()
        .initialization_script(format!("window.__GITTOR_WINDOW__ = {data};"));
    // The same title bar as the main window (tauri.conf.json): the tabs go next to the window buttons.
    // The buttons keep the place that macOS gives them; the tab bar has the height of the title bar.
    #[cfg(target_os = "macos")]
    let builder = builder.title_bar_style(tauri::TitleBarStyle::Overlay).hidden_title(true);
    builder.build().map_err(|e| e.to_string())?;
    Ok(())
}

/// The place of a new window in logical units, from the native positions. The web view does not give
/// true screen positions on each platform (WKWebView, WebKitGTK on Wayland). The anchor "cursor" puts the
/// window under the mouse, for a tab that the user drags out. The anchor "window" puts it 40 points right
/// and down from the window that opens it. The window stays in the work area of its monitor.
fn window_place(app: &tauri::AppHandle, window: &tauri::WebviewWindow, anchor: Option<&str>, width: f64, height: f64) -> Option<(f64, f64)> {
    let (px, py, scale, dx, dy) = match anchor? {
        "cursor" => {
            let p = app.cursor_position().ok()?;
            let scale = app.primary_monitor().ok().flatten().map_or(1.0, |m| m.scale_factor());
            (p.x, p.y, scale, -40.0, -20.0)
        }
        "window" => {
            let p = window.outer_position().ok()?;
            (p.x as f64, p.y as f64, window.scale_factor().ok()?, 40.0, 40.0)
        }
        _ => return None,
    };
    let monitor = app.monitor_from_point(px, py).ok().flatten().or_else(|| window.current_monitor().ok().flatten())?;
    let area = monitor.work_area();
    let m = monitor.scale_factor();
    let left = area.position.x as f64 / m;
    let top = area.position.y as f64 / m;
    let (aw, ah) = (area.size.width as f64 / m, area.size.height as f64 / m);
    Some((
        keep_in(px / scale + dx, width, left, aw),
        keep_in(py / scale + dy, height, top, ah),
    ))
}

/// Moves a span of `size` that starts at `at` into the span of `len` that starts at `start`. A span that
/// is too large starts at `start`.
fn keep_in(at: f64, size: f64, start: f64, len: f64) -> f64 {
    at.min(start + len - size).max(start)
}

/// Brings a window to the front: a repository shows in one window only.
#[tauri::command]
fn focus_window(app: tauri::AppHandle, label: String) -> Result<(), String> {
    let w = app.get_webview_window(&label).ok_or_else(|| format!("no window {label}"))?;
    let _ = w.unminimize();
    w.set_focus().map_err(|e| e.to_string())
}

/// Brings the next app window to the front (`step` 1), or the one before (`step` -1), as Cmd+` on macOS.
/// The order is the main window, then the other windows by the order in which they opened.
#[tauri::command]
fn cycle_window(app: tauri::AppHandle, window: tauri::WebviewWindow, step: i32) -> Result<(), String> {
    let mut labels: Vec<String> = app.webview_windows().into_keys().collect();
    labels.sort_by_key(|l| (l != "main", l.trim_start_matches(|c: char| !c.is_ascii_digit()).parse::<u32>().unwrap_or(0)));
    let Some(at) = labels.iter().position(|l| l == window.label()) else { return Ok(()) };
    let next = &labels[(at as i32 + step).rem_euclid(labels.len() as i32) as usize];
    if next == window.label() {
        return Ok(());
    }
    focus_window(app, next.clone())
}

/// Starts the app again, for example after an update. On macOS, `open` starts it through Launch Services,
/// so the new window comes to the front. The command waits for `open`, while this app is still in front.
#[tauri::command]
fn restart_app(app: tauri::AppHandle) {
    #[cfg(target_os = "macos")]
    if let Some(bundle) = std::env::current_exe().ok().and_then(|exe| exe.ancestors().find(|p| p.extension().is_some_and(|e| e == "app")).map(|p| p.to_path_buf())) {
        let args: Vec<_> = std::env::args_os().skip(1).collect();
        let mut open = std::process::Command::new("/usr/bin/open");
        open.arg("-n").arg(&bundle);
        if !args.is_empty() {
            open.arg("--args").args(args);
        }
        if open.status().is_ok_and(|s| s.success()) {
            app.exit(0);
            return;
        }
    }
    app.restart();
}

/// WebKitGTK draws with OpenGL. Without a GPU render node, Mesa runs OpenGL on the CPU (llvmpipe), and the
/// GL buffers live in normal memory: about 280 MB more on git/git, and more CPU time. The software path of
/// WebKit is cheaper then. A user setting of the variable wins.
#[cfg(target_os = "linux")]
fn use_software_rendering_without_gpu() {
    if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_some() {
        return;
    }
    let has_gpu = std::fs::read_dir("/dev/dri")
        .map(|d| d.flatten().any(|e| e.file_name().to_string_lossy().starts_with("renderD")))
        .unwrap_or(false);
    if !has_gpu {
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    }
}

/// The id of the menu item that closes the window.
const CLOSE_WINDOW: &str = "close-window";

/// The menu of macOS: the default menu of Tauri, but Close Window has Cmd+Shift+W. Cmd+W goes to the
/// page, where it closes the project tab.
fn app_menu<R: Runtime>(h: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let info = h.package_info();
    let about = AboutMetadata { name: Some(info.name.clone()), version: Some(info.version.to_string()), ..Default::default() };
    let close = || MenuItem::with_id(h, CLOSE_WINDOW, "Close Window", true, Some("CmdOrCtrl+Shift+W"));
    Menu::with_items(
        h,
        &[
            &Submenu::with_items(
                h,
                info.name.clone(),
                true,
                &[
                    &PredefinedMenuItem::about(h, None, Some(about))?,
                    &PredefinedMenuItem::separator(h)?,
                    &PredefinedMenuItem::services(h, None)?,
                    &PredefinedMenuItem::separator(h)?,
                    &PredefinedMenuItem::hide(h, None)?,
                    &PredefinedMenuItem::hide_others(h, None)?,
                    &PredefinedMenuItem::separator(h)?,
                    &PredefinedMenuItem::quit(h, None)?,
                ],
            )?,
            &Submenu::with_items(h, "File", true, &[&close()?])?,
            &Submenu::with_items(
                h,
                "Edit",
                true,
                &[
                    &PredefinedMenuItem::undo(h, None)?,
                    &PredefinedMenuItem::redo(h, None)?,
                    &PredefinedMenuItem::separator(h)?,
                    &PredefinedMenuItem::cut(h, None)?,
                    &PredefinedMenuItem::copy(h, None)?,
                    &PredefinedMenuItem::paste(h, None)?,
                    &PredefinedMenuItem::select_all(h, None)?,
                ],
            )?,
            &Submenu::with_items(h, "View", true, &[&PredefinedMenuItem::fullscreen(h, None)?])?,
            &Submenu::with_items(
                h,
                "Window",
                true,
                &[&PredefinedMenuItem::minimize(h, None)?, &PredefinedMenuItem::maximize(h, None)?, &PredefinedMenuItem::separator(h)?, &close()?],
            )?,
        ],
    )
}

fn main() {
    gittor_service::askpass::run_helper_if_requested();
    #[cfg(target_os = "linux")]
    use_software_rendering_without_gpu();
    let context = tauri::generate_context!();
    // A test build (identifier ending in ".dev", see scripts/build-dmg.sh) runs next to a release with
    // its own settings.
    if context.config().identifier.ends_with(".dev") {
        gittor_service::config::use_dev_dir();
    }
    // `gittor review ...` and `gittor skill` run on the command line and end here.
    gittor_service::cli::run_if_requested();
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder.menu(app_menu);
    #[cfg(not(target_os = "macos"))]
    let _ = app_menu::<tauri::Wry>;
    builder
        .on_menu_event(|app, event| {
            if event.id() == CLOSE_WINDOW {
                if let Some(w) = app.webview_windows().into_values().find(|w| w.is_focused().unwrap_or(false)) {
                    let _ = w.close();
                }
            }
        })
        .plugin(tauri_plugin_dialog::init())
        .manage(Service::with_askpass(&std::env::current_exe().expect("current executable")))
        .setup(|app| {
            let pubkey = app.config().plugins.0.get("updater").and_then(|u| u.get("pubkey")).and_then(|k| k.as_str()).unwrap_or("");
            let updates = !pubkey.trim().is_empty();
            if updates {
                app.handle().plugin(tauri_plugin_updater::Builder::new().build())?;
            }
            app.manage(Updates(updates));
            // The backend events go to the window as "backend-event".
            let events = app.state::<Service>().subscribe();
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                for e in events {
                    let _ = handle.emit("backend-event", e);
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![initial_path, call, set_zoom, open_window, focus_window, cycle_window, restart_app, updates_enabled])
        .run(context)
        .expect("error while running Gittor");
}

#[cfg(test)]
mod tests {
    use super::keep_in;

    #[test]
    fn a_new_window_stays_in_the_work_area() {
        assert_eq!(keep_in(100.0, 800.0, 0.0, 1440.0), 100.0);
        assert_eq!(keep_in(1000.0, 800.0, 0.0, 1440.0), 640.0);
        assert_eq!(keep_in(-50.0, 800.0, 0.0, 1440.0), 0.0);
        assert_eq!(keep_in(2000.0, 800.0, 1440.0, 1920.0), 2000.0);
        assert_eq!(keep_in(500.0, 2000.0, 0.0, 1440.0), 0.0);
    }
}

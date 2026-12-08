#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

//! The host owns one local backend. It exposes no shell or filesystem commands
//! to the page, and never connects a client window to a remote workspace.
use serde::Deserialize;
use std::{
    fs::{self, OpenOptions},
    io::{BufRead, BufReader, Read, Write},
    net::{SocketAddr, TcpStream},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Mutex,
    },
    time::Duration,
};
use tauri::{
    ipc::CapabilityBuilder,
    webview::{Cookie, DownloadEvent, NewWindowResponse},
    Manager, Theme, Url, WebviewUrl, WebviewWindowBuilder,
};
#[cfg(target_os = "macos")]
use tauri::{LogicalPosition, TitleBarStyle};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

#[derive(Deserialize)]
struct Ready {
    event: String,
    port: u16,
    session: String,
    protocol: u32,
}

struct Backend {
    child: Mutex<Option<Child>>,
    port: u16,
    session: String,
    exiting: AtomicBool,
    confirming_exit: AtomicBool,
}

fn workspace_download(url: &Url, origin: &str) -> bool {
    // Subtitle exports use blob: URLs whose origin is the local workspace.
    matches!(url.scheme(), "http" | "blob") && url.origin().ascii_serialization() == origin
}

impl Backend {
    fn stop(&self) {
        if let Some(mut child) = self.child.lock().unwrap().take() {
            // EOF is the backend's liveness lease: stop owned workers, then exit.
            drop(child.stdin.take());
            for _ in 0..100 {
                if child.try_wait().ok().flatten().is_some() {
                    return;
                }
                std::thread::sleep(Duration::from_millis(100));
            }
            let _ = child.kill();
            let _ = child.wait();
        }
    }

    fn status(&self) -> Option<(bool, bool)> {
        // An exited service cannot answer HTTP or still own running tasks.
        // Do not leave an unnecessary confirmation in front of a broken workspace.
        let stopped = {
            let mut child = self.child.lock().ok()?;
            match child.as_mut() {
                None => true,
                Some(child) => child.try_wait().ok()?.is_some(),
            }
        };
        if stopped {
            return Some((false, false));
        }
        let address = SocketAddr::from(([127, 0, 0, 1], self.port));
        let mut stream = TcpStream::connect_timeout(&address, Duration::from_secs(2)).ok()?;
        stream.set_read_timeout(Some(Duration::from_secs(2))).ok()?;
        let request = format!("GET /api/desktop/status HTTP/1.0\r\nHost: 127.0.0.1:{}\r\nCookie: magentic_desktop={}\r\n\r\n", self.port, self.session);
        stream.write_all(request.as_bytes()).ok()?;
        let mut response = String::new();
        stream.take(65536).read_to_string(&mut response).ok()?;
        let (_, body) = response.split_once("\r\n\r\n")?;
        let value: serde_json::Value = serde_json::from_str(body).ok()?;
        Some((
            value.get("busy")?.as_bool()?,
            value.get("locale")?.as_str()? == "en",
        ))
    }
}
impl Drop for Backend {
    fn drop(&mut self) {
        self.stop();
    }
}

fn data_directory(app: &tauri::App) -> Result<PathBuf, Box<dyn std::error::Error>> {
    // Explicit operator override enables existing installations without copying
    // or silently taking ownership of a running Web workspace.
    if let Some(value) = std::env::var_os("MAGENTIC_DESKTOP_DATA_DIR") {
        return Ok(PathBuf::from(value));
    }
    Ok(app.path().app_local_data_dir()?)
}

fn start_backend(app: &tauri::App, data: &Path) -> Result<Backend, Box<dyn std::error::Error>> {
    fs::create_dir_all(data)?;
    let log = OpenOptions::new()
        .create(true)
        .append(true)
        .open(data.join("desktop-backend.log"))?;
    let mut command;
    if cfg!(debug_assertions) && std::env::var_os("MAGENTIC_DESKTOP_PYTHON").is_some() {
        command = Command::new(std::env::var_os("MAGENTIC_DESKTOP_PYTHON").unwrap());
        command.args(["-m", "studio.entrypoint"]);
        command.current_dir(Path::new(env!("CARGO_MANIFEST_DIR")).join("../.."));
    } else {
        let executable = if cfg!(windows) {
            "magentic-backend.exe"
        } else {
            "magentic-backend"
        };
        let path = app.path().resource_dir()?.join("backend").join(executable);
        command = Command::new(path);
    }
    command
        .args([
            "--desktop",
            "--host",
            "127.0.0.1",
            "--port",
            "0",
            "--data-dir",
        ])
        .arg(data)
        .env("PYTHONUTF8", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::from(log));
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    let mut child = command.spawn()?;
    let stdout = child.stdout.take().ok_or("Backend stdout unavailable")?;
    let (sender, receiver) = mpsc::channel();
    std::thread::spawn(move || {
        let mut lines = BufReader::new(stdout).lines();
        let result = lines
            .next()
            .ok_or_else(|| "Backend exited before startup".to_string())
            .and_then(|line| line.map_err(|e| e.to_string()))
            .and_then(|line| serde_json::from_str::<Ready>(&line).map_err(|e| e.to_string()));
        let _ = sender.send(result);
        // Drain diagnostics, but never log the private ready/session line.
        for line in lines.map_while(Result::ok) {
            eprintln!("backend: {line}");
        }
    });
    let ready = receiver.recv_timeout(Duration::from_secs(30));
    match ready {
        Ok(Ok(ready))
            if ready.event == "ready"
                && ready.protocol == 1
                && ready.port > 0
                && ready.session.len() >= 32 =>
        {
            Ok(Backend {
                child: Mutex::new(Some(child)),
                port: ready.port,
                session: ready.session,
                exiting: AtomicBool::new(false),
                confirming_exit: AtomicBool::new(false),
            })
        }
        _ => {
            drop(child.stdin.take());
            let _ = child.kill();
            let _ = child.wait();
            Err(format!(
                "Local service did not start. See {}",
                data.join("desktop-backend.log").display()
            )
            .into())
        }
    }
}

fn finish_exit(app: tauri::AppHandle) {
    if app.state::<Backend>().exiting.swap(true, Ordering::SeqCst) {
        return;
    }
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.hide();
    }
    // Keep the native event loop responsive while the backend releases workers.
    std::thread::spawn(move || {
        app.state::<Backend>().stop();
        app.exit(0);
    });
}

fn request_exit(app: tauri::AppHandle) {
    if app.state::<Backend>().exiting.load(Ordering::SeqCst) {
        return;
    }
    if app
        .state::<Backend>()
        .confirming_exit
        .swap(true, Ordering::SeqCst)
    {
        return;
    }
    // Both window close and the OS Quit command use the same task confirmation.
    std::thread::spawn(move || {
        let (busy, english) = app.state::<Backend>().status().unwrap_or((true, false));
        if busy {
            let text = if english {
                "Generation or AI tasks may still be running. Quit and stop local tasks?"
            } else {
                "生成或 AI 任务可能仍在运行。退出并停止本机任务？"
            };
            let exit_app = app.clone();
            let mut dialog = app.dialog()
                .message(text)
                .title("Omni Studio")
                .kind(MessageDialogKind::Warning)
                .buttons(MessageDialogButtons::OkCancel);
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.set_focus();
                dialog = dialog.parent(&window);
            }
            dialog.show(move |confirmed| {
                if confirmed {
                    finish_exit(exit_app);
                } else {
                    exit_app.state::<Backend>().confirming_exit.store(false, Ordering::SeqCst);
                }
            });
        } else {
            finish_exit(app);
        }
    });
}

fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let data = data_directory(app)?;
            let backend = start_backend(app, &data)?;
            let origin = format!("http://127.0.0.1:{}", backend.port);
            let allowed_origin = origin.clone();
            let download_origin = origin.clone();
            let window_capability = CapabilityBuilder::new("workspace-window-chrome")
                .local(false)
                .remote(format!("{origin}/*"))
                .window("main")
                .permission("core:window:allow-start-dragging")
                .permission("core:window:allow-internal-toggle-maximize");
            #[cfg(any(target_os = "windows", target_os = "linux"))]
            let window_capability = window_capability
                .permission("core:window:allow-close")
                .permission("core:window:allow-minimize")
                .permission("core:window:allow-is-maximized");
            app.add_capability(window_capability)?;
            // Start on a bundled inert page, install HttpOnly cookie, then load
            // the authenticated workspace. The cookie never enters JavaScript.
            let window_builder =
                WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                    .title("Omni Studio")
                    .theme(Some(Theme::Dark))
                    .decorations(true)
                    .closable(true)
                    .minimizable(true)
                    .maximizable(true)
                    .resizable(true)
                    .inner_size(1500.0, 960.0)
                    .min_inner_size(800.0, 600.0)
                    .initialization_script(
                        include_str!("window-chrome.js")
                            .replace("__MAGENTIC_WINDOW_PLATFORM__", std::env::consts::OS),
                    );
            #[cfg(target_os = "macos")]
            let window_builder = window_builder
                .title_bar_style(TitleBarStyle::Overlay)
                .hidden_title(true)
                .traffic_light_position(LogicalPosition::new(12.0, 16.0));
            #[cfg(any(target_os = "windows", target_os = "linux"))]
            let window_builder = window_builder.decorations(false).shadow(true);
            let window = window_builder
                    // The workspace uses DOM drag/drop for clips, references,
                    // panels and file inputs. Let WKWebView handle these itself.
                    .disable_drag_drop_handler()
                    .on_navigation(move |url| {
                        url.scheme() == "tauri"
                            || url.host_str() == Some("tauri.localhost")
                            || url.origin().ascii_serialization() == allowed_origin
                    })
                    .on_new_window(|_, _| NewWindowResponse::Deny)
                    // Register the download handler so WebKit saves exports to the
                    // user's Downloads folder (with collision-safe names).
                    .on_download(move |webview, event| match event {
                        DownloadEvent::Requested { url, .. } => {
                            workspace_download(&url, &download_origin)
                        }
                        DownloadEvent::Finished { success, .. } => {
                            #[cfg(debug_assertions)]
                            if std::env::var_os("MAGENTIC_DESKTOP_SMOKE_RESULT").is_some() {
                                let _ = webview.eval(&format!(
                                    "window.dispatchEvent(new CustomEvent('magentic-smoke-download', {{detail: {success}}}))"
                                ));
                            }
                            let _ = (&webview, &success);
                            true
                        }
                        _ => false,
                    })
                    .on_document_title_changed(|window, title| {
                        // Opt-in native WebView acceptance check. Release builds
                        // never read this variable or expose a test bridge.
                        #[cfg(debug_assertions)]
                        if let Some(result) = std::env::var_os("MAGENTIC_DESKTOP_SMOKE_RESULT") {
                            if let Some(report) = title.strip_prefix("MAGENTIC_SMOKE:") {
                                let _ = fs::write(result, report);
                                window.app_handle().state::<Backend>()
                                    .exiting.store(true, Ordering::SeqCst);
                                window.app_handle().exit(if report.starts_with("PASS") {
                                    0
                                } else {
                                    1
                                });
                            }
                        }
                        let _ = (&window, &title);
                    })
                    .build()?;
            window.set_cookie(
                Cookie::build(("magentic_desktop", backend.session.clone()))
                    .domain("127.0.0.1")
                    .path("/")
                    .http_only(true)
                    .same_site(cookie::SameSite::Strict)
                    .build(),
            )?;
            app.manage(backend);
            window.navigate(origin.parse()?)?;
            #[cfg(debug_assertions)]
            if std::env::var_os("MAGENTIC_DESKTOP_SMOKE_RESULT").is_some() {
                let test_window = window.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_secs(3));
                    let _ = test_window.eval(include_str!("../../tests/desktop-webview-smoke.js"));
                });
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let backend = window.state::<Backend>();
                if backend.exiting.load(Ordering::SeqCst) {
                    return;
                }
                api.prevent_close();
                request_exit(window.app_handle().clone());
            }
        })
        .build(tauri::generate_context!())
        .expect("Could not initialize magentic desktop");
    app.run(|handle, event| {
        if let tauri::RunEvent::ExitRequested { ref api, .. } = event {
            if !handle.state::<Backend>().exiting.load(Ordering::SeqCst) {
                api.prevent_exit();
                request_exit(handle.clone());
            }
        }
        if let tauri::RunEvent::Exit = event {
            handle.state::<Backend>().stop();
        }
    });
}

#[cfg(test)]
mod tests {
    use super::workspace_download;
    #[cfg(unix)]
    use super::Backend;
    #[cfg(unix)]
    use std::{
        process::{Command, Stdio},
        sync::{atomic::AtomicBool, Mutex},
    };
    use tauri::Url;

    #[test]
    fn downloads_include_workspace_blobs_but_reject_other_origins() {
        let origin = "http://127.0.0.1:8189";
        for value in [
            "http://127.0.0.1:8189/media/video?download=1",
            "blob:http://127.0.0.1:8189/subtitles",
        ] {
            assert!(workspace_download(&Url::parse(value).unwrap(), origin));
        }
        for value in [
            "http://127.0.0.1:8190/media/video",
            "https://example.com/video",
            "blob:https://example.com/subtitles",
            "blob:null/subtitles",
            "file:///tmp/video.mp4",
        ] {
            assert!(!workspace_download(&Url::parse(value).unwrap(), origin));
        }
    }

    #[cfg(unix)]
    #[test]
    fn backend_shutdown_releases_the_parent_pipe_and_can_repeat() {
        let child = Command::new("sh").args(["-c", "cat >/dev/null"])
            .stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::null())
            .spawn().unwrap();
        let backend = Backend {
            child: Mutex::new(Some(child)), port: 0, session: String::new(),
            exiting: AtomicBool::new(false), confirming_exit: AtomicBool::new(false),
        };
        backend.stop();
        backend.stop();
        assert!(backend.child.lock().unwrap().is_none());
        assert_eq!(backend.status(), Some((false, false)));
    }

    #[cfg(unix)]
    #[test]
    fn exited_backend_does_not_require_a_task_confirmation() {
        let mut child = Command::new("sh").args(["-c", "exit 0"])
            .stdin(Stdio::piped()).spawn().unwrap();
        child.wait().unwrap();
        let backend = Backend {
            child: Mutex::new(Some(child)), port: 0, session: String::new(),
            exiting: AtomicBool::new(false), confirming_exit: AtomicBool::new(false),
        };
        assert_eq!(backend.status(), Some((false, false)));
    }
}

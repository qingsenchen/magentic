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
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};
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
        let address = SocketAddr::from(([127, 0, 0, 1], self.port));
        let mut stream = TcpStream::connect_timeout(&address, Duration::from_secs(2)).ok()?;
        stream.set_read_timeout(Some(Duration::from_secs(2))).ok()?;
        let request = format!("GET /api/desktop/status HTTP/1.0\r\nHost: 127.0.0.1:{}\r\nCookie: shapemove_desktop={}\r\n\r\n", self.port, self.session);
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
    if let Some(value) = std::env::var_os("SHAPEMOVE_DESKTOP_DATA_DIR") {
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
    if cfg!(debug_assertions) && std::env::var_os("SHAPEMOVE_DESKTOP_PYTHON").is_some() {
        command = Command::new(std::env::var_os("SHAPEMOVE_DESKTOP_PYTHON").unwrap());
        command.args(["-m", "studio.entrypoint"]);
        command.current_dir(Path::new(env!("CARGO_MANIFEST_DIR")).join("../.."));
    } else {
        let executable = if cfg!(windows) {
            "shapemove-backend.exe"
        } else {
            "shapemove-backend"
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

fn request_exit(app: tauri::AppHandle) {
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
            app.dialog()
                .message(text)
                .title("ShapeMove")
                .kind(MessageDialogKind::Warning)
                .buttons(MessageDialogButtons::OkCancel)
                .show(move |confirmed| {
                    exit_app
                        .state::<Backend>()
                        .confirming_exit
                        .store(false, Ordering::SeqCst);
                    if confirmed {
                        exit_app
                            .state::<Backend>()
                            .exiting
                            .store(true, Ordering::SeqCst);
                        exit_app.exit(0);
                    }
                });
        } else {
            app.state::<Backend>().exiting.store(true, Ordering::SeqCst);
            app.exit(0);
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
            // Start on a bundled inert page, install HttpOnly cookie, then load
            // the authenticated workspace. The cookie never enters JavaScript.
            let window =
                WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                    .title("ShapeMove")
                    .inner_size(1500.0, 960.0)
                    .min_inner_size(800.0, 600.0)
                    .on_navigation(move |url| {
                        url.scheme() == "tauri"
                            || url.host_str() == Some("tauri.localhost")
                            || url.origin().ascii_serialization() == allowed_origin
                    })
                    .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
                    // Register the download handler so WebKit saves exports to the
                    // user's Downloads folder (with collision-safe names).
                    .on_download(|_, event| match event {
                        tauri::webview::DownloadEvent::Requested { url, .. } => {
                            url.host_str() == Some("127.0.0.1")
                        }
                        _ => true,
                    })
                    .on_document_title_changed(|window, title| {
                        // Opt-in native WebView acceptance check. Release builds
                        // never read this variable or expose a test bridge.
                        #[cfg(debug_assertions)]
                        if let Some(result) = std::env::var_os("SHAPEMOVE_DESKTOP_SMOKE_RESULT") {
                            if let Some(report) = title.strip_prefix("SHAPEMOVE_SMOKE:") {
                                let _ = fs::write(result, report);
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
                tauri::webview::Cookie::build(("shapemove_desktop", backend.session.clone()))
                    .domain("127.0.0.1")
                    .path("/")
                    .http_only(true)
                    .same_site(cookie::SameSite::Strict)
                    .build(),
            )?;
            app.manage(backend);
            window.navigate(origin.parse()?)?;
            #[cfg(debug_assertions)]
            if std::env::var_os("SHAPEMOVE_DESKTOP_SMOKE_RESULT").is_some() {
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
        .expect("Could not initialize ShapeMove desktop");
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

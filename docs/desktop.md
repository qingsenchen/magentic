# Desktop builds and Web deployment

The Tauri 2 app owns a workspace on the current computer. The Web service owns a workspace on the machine where it runs. Both use the same frontend, Python core, plugins, model configuration and asset pipeline. Desktop does not offer a remote-server connection or workspace sync.

## Web

Install Python 3.10+ and FFmpeg/ffprobe with libx264, then:

```bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install .
python -m studio.server --provider demo --host 127.0.0.1 --port 8189 --data-dir ./data
```

On Windows activate `.venv\Scripts\Activate.ps1`. For existing H3 deployments retain `--provider local --local-models /absolute/path/local-models.json`; see [local inference](local-runtime.md). Models run on the workspace host. Demo generates synthetic footage.

## Desktop

Build natively on each target OS. Requirements: Python (CI uses 3.12), Node.js 22, current stable Rust, FFmpeg and ffprobe. Windows needs MSVC C++ tools and WebView2; macOS needs Xcode Command Line Tools. Ubuntu/Debian needs:

```bash
sudo apt install libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev patchelf ffmpeg gstreamer1.0-libav gstreamer1.0-plugins-good
```

From the repository root, in an isolated Python environment:

```bash
python -m pip install . pyinstaller
npm ci --prefix desktop
python scripts/build-desktop-backend.py
cd desktop
npm run dev
```

For debug builds, `MAGENTIC_DESKTOP_PYTHON` can point to an absolute Python executable to run the source backend. Release builds always use the bundled executable. Distribution builds require a reviewed FFmpeg pair:

```bash
export MAGENTIC_FFMPEG_DIR=/absolute/path/to/ffmpeg-bin
python scripts/build-desktop-backend.py --require-ffmpeg
cd desktop
npm run build -- --bundles deb       # Linux; appimage is also configured
# npm run build -- --bundles nsis     # Windows
# npm run build -- --bundles dmg      # macOS ARM64
```

On macOS, a complete local setup can use `brew install python@3.13 ffmpeg@6`,
`python3.13 -m venv .venv-desktop`, and
`.venv-desktop/bin/python -m pip install -e . pyinstaller`. Set
`MAGENTIC_FFMPEG_DIR="$(brew --prefix ffmpeg@6)/bin"` before starting the Web
service or building the backend. Other runnable libx264/AAC-enabled FFmpeg
versions also work. The packager checks both media executables before freezing
and preserves the Python framework's symlinks on macOS.

Start the Web version with `.venv-desktop/bin/python -m studio.server --provider demo --port 8189`.
Then, in another terminal, build the backend as above and run
`npm run build --prefix desktop -- --bundles app,dmg` from the repository root.
Open `desktop/src-tauri/target/release/bundle/macos/Omni Studio.app`.
The application includes Python, FFmpeg and their libraries, so Finder launches
do not require a virtual environment or a shell PATH. Web and desktop keep
separate default workspaces.

The npm build command selects a macOS-supported UTF-8 locale for the DMG tools,
including when the calling terminal uses `C.UTF-8`. Non-interactive builds use
Tauri CI mode to skip Finder automation used only for disk-image icon placement.
macOS 15.1 on Apple Silicon has passed frozen-backend tests and native WKWebView
checks for H.264 playback, seeking, subtitle Blob downloads, MP4/ZIP downloads
and video import. Intel Macs and older macOS versions remain unverified.

PowerShell: `$env:MAGENTIC_FFMPEG_DIR = 'C:\path\to\bin'`. Artifacts appear in `desktop/src-tauri/target/release/bundle/`. The desktop GitHub workflow builds Ubuntu x86_64, Windows x64 and macOS ARM64 on manual dispatch or `desktop-v*` tags, and tests the frozen Python backend. Signing, notarization and automatic updates are not configured; these are test builds.

The bundle excludes weights, CUDA, PyTorch and inference environments. `build-manifest.json` records dependencies and actual FFmpeg configuration. libx264-enabled FFmpeg builds commonly include GPL components. Distributors must review all dependencies and provide required corresponding source; `THIRD-PARTY.txt` is an index, not a complete license audit. The MIT application license does not cover third-party binaries or models.

## Local data and lifecycle

On macOS the title bar overlays the compact top toolbar, retaining native close,
minimize and fullscreen buttons. Empty toolbar space supports window dragging
and double-click zoom; controls and menus remain interactive. Web keeps its normal
toolbar inset. Only the main window's exact private loopback origin receives drag
and double-click zoom permissions for that launch.

Windows and Linux use undecorated windows with minimize, maximize/restore and
close controls on the right of the same toolbar. Controls invoke native window
operations; close still goes through task confirmation and backend cleanup.
Tauri handles toolbar dragging, double-click zoom and window-edge resizing.
Labels follow the UI language, and permissions are limited to the main window's
private loopback origin for that launch. This Windows/Linux chrome change is
code-only and has not been built or platform-tested.

Tauri uses its per-user application data directory, identified by `io.magentic.desktop` (Linux XDG data, Windows LocalAppData, macOS Application Support). Set `MAGENTIC_DESKTOP_DATA_DIR` before launch to explicitly reuse another directory. Only one process can open that workspace at a time. Existing media paths are absolute; copying a database is not a portable migration.

Projects, media, credentials, jobs and `desktop-backend.log` live there. `desktop-preferences.json` stores allowlisted language/layout/project preferences across random startup ports. Model manifests can be placed at `local-models.json` or selected through `STORY_LOCAL_MODELS`.

The desktop host starts a private loopback backend, authenticates it with an HttpOnly cookie and retains a parent-liveness pipe. Closing the app prompts if tasks are active, stops managed children and preserves completed results. Parent-process failure also closes the pipe and triggers cleanup. Web service SIGTERM shuts down tasks; closing a browser leaves Web jobs running.

Window close and OS Quit share the same exit flow, with task confirmation parented
to the main window. Once confirmed, the window hides immediately and child-process
cleanup runs off the native event loop.

## Containers and reverse proxies

```bash
docker compose -f deploy/compose.yaml up -d --build
# localhost:8189 by default; trusted LAN:
# MAGENTIC_BIND=0.0.0.0 docker compose -f deploy/compose.yaml up -d
```

The named volume retains `/data`. Stop the service before backing up the full volume. This CPU image includes the application and FFmpeg. Use a host installation to reuse existing GPU/model environments.

For a reverse proxy set `STORY_PUBLIC_ORIGIN=https://video.example.com`, forward the page/API/uploads/media to the same service, and configure HTTPS, authentication and upload limits at the proxy. For example, use Caddy `basic_auth` with a generated password hash and `reverse_proxy 127.0.0.1:8189`. The service remains a shared workspace without per-user isolation. Public-origin validation does not implement authentication.

## Checks and platform limits

Linux x86_64 has been checked with the native WebView and frozen backend, including test-video playback and export. macOS Apple Silicon acceptance is described above. Windows and AppImage are configured but remain unverified. The container configuration has not been build-tested. Distribution signing and notarization are not configured.

![Linux release app with isolated demo data](screenshots/desktop-linux.png)

```bash
./scripts/check.sh
MAGENTIC_BACKEND="$PWD/desktop/src-tauri/resources/backend/magentic-backend" \
  python -m unittest discover -s tests -p test_desktop.py -v
cd desktop && npm run check
```

The frozen contract tests exercise authentication, origin checks, preferences, restart, parent exit, real FFmpeg generation and MP4 export. Native H.264/AAC playback, seeking, file import and downloads require separate OS checks. Linux needs GStreamer decoder plugins; successful FFmpeg export alone does not prove WebView playback. Windows/macOS CI configuration does not constitute device acceptance. Existing H3 NVFP4 support remains based on the Linux NVIDIA installation.

See the [Chinese guide](desktop.zh-CN.md) for a complete deployment example and the [design rationale](desktop-architecture.md).

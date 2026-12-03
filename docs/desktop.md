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

For debug builds, `SHAPEMOVE_DESKTOP_PYTHON` can point to an absolute Python executable to run the source backend. Release builds always use the bundled executable. Distribution builds require a reviewed FFmpeg pair:

```bash
export SHAPEMOVE_FFMPEG_DIR=/absolute/path/to/ffmpeg-bin
python scripts/build-desktop-backend.py --require-ffmpeg
cd desktop
npm run build -- --bundles deb       # Linux; appimage is also configured
# npm run build -- --bundles nsis     # Windows
# npm run build -- --bundles dmg      # macOS ARM64
```

PowerShell: `$env:SHAPEMOVE_FFMPEG_DIR = 'C:\path\to\bin'`. Artifacts appear in `desktop/src-tauri/target/release/bundle/`. The desktop GitHub workflow builds Ubuntu x86_64, Windows x64 and macOS ARM64 on manual dispatch or `desktop-v*` tags, and tests the frozen Python backend. Signing, notarization and automatic updates are not configured; these are test builds.

The bundle excludes weights, CUDA, PyTorch and inference environments. `build-manifest.json` records dependencies and actual FFmpeg configuration. libx264-enabled FFmpeg builds commonly include GPL components. Distributors must review all dependencies and provide required corresponding source; `THIRD-PARTY.txt` is an index, not a complete license audit. The MIT application license does not cover third-party binaries or models.

## Local data and lifecycle

Tauri uses its per-user application data directory, identified by `io.shapemove.desktop` (Linux XDG data, Windows LocalAppData, macOS Application Support). Set `SHAPEMOVE_DESKTOP_DATA_DIR` before launch to explicitly reuse another directory. Only one process can open that workspace at a time. Existing media paths are absolute; copying a database is not a portable migration.

Projects, media, credentials, jobs and `desktop-backend.log` live there. `desktop-preferences.json` stores allowlisted language/layout/project preferences across random startup ports. Model manifests can be placed at `local-models.json` or selected through `STORY_LOCAL_MODELS`.

The desktop host starts a private loopback backend, authenticates it with an HttpOnly cookie and retains a parent-liveness pipe. Closing the app prompts if tasks are active, stops managed children and preserves completed results. Parent-process failure also closes the pipe and triggers cleanup. Web service SIGTERM shuts down tasks; closing a browser leaves Web jobs running.

## Containers and reverse proxies

```bash
docker compose -f deploy/compose.yaml up -d --build
# localhost:8189 by default; trusted LAN:
# SHAPEMOVE_BIND=0.0.0.0 docker compose -f deploy/compose.yaml up -d
```

The named volume retains `/data`. Stop the service before backing up the full volume. This CPU image includes the application and FFmpeg. Use a host installation to reuse existing GPU/model environments.

For a reverse proxy set `STORY_PUBLIC_ORIGIN=https://video.example.com`, forward the page/API/uploads/media to the same service, and configure HTTPS, authentication and upload limits at the proxy. For example, use Caddy `basic_auth` with a generated password hash and `reverse_proxy 127.0.0.1:8189`. The service remains a shared workspace without per-user isolation. Public-origin validation does not implement authentication.

## Checks and platform limits

Verified on Ubuntu 24.04 x86_64 on 2026-12-03: 36 Python tests, 7 Node contracts, workspace browser regression, and 3 frozen-backend integration tests passed. The native debug WebView with the frozen backend generated and played H.264 test footage. The release window loaded and closed successfully, and a release deb was built. Windows/macOS and AppImage remain unverified. Docker could not be built because the local daemon denies access. Real H3 weight inference was not rerun in this packaging change.

![Linux release app with isolated demo data](screenshots/desktop-linux.png)

```bash
./scripts/check.sh
SHAPEMOVE_BACKEND="$PWD/desktop/src-tauri/resources/backend/shapemove-backend" \
  python -m unittest discover -s tests -p test_desktop.py -v
cd desktop && npm run check
```

The frozen contract tests exercise authentication, origin checks, preferences, restart, parent exit, real FFmpeg generation and MP4 export. Native H.264/AAC playback, seeking, file import and downloads require separate OS checks. Linux needs GStreamer decoder plugins; successful FFmpeg export alone does not prove WebView playback. Windows/macOS CI configuration does not constitute device acceptance. Existing H3 NVFP4 support remains based on the Linux NVIDIA installation.

See the [Chinese guide](desktop.zh-CN.md) for a complete deployment example and the [design rationale](desktop-server-plan.zh-CN.md).

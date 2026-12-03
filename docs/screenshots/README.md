# Screenshots / 截图

Captured from the application using a temporary demo project. The four workspace images use the Chinese UI at 1680 × 1050; the Linux desktop image also uses the Chinese default at 1500 × 960.

| File | View |
| --- | --- |
| `edit.png` | Media library, preview, timeline, and assistant |
| `create.png` | Story structure and shots |
| `generate.png` | A/B take comparison |
| `sound.png` | Dialogue waveforms and properties |
| `desktop-linux.png` | Tauri window on Linux |

Video is FFmpeg test footage, speech is a test tone, and chat uses a mock model. These images demonstrate the interface rather than model output quality.

视频为 FFmpeg 测试画面，语音为测试音，对话使用模拟模型。截图展示界面，不代表生成质量。

## Capture

```bash
npm install --prefix /tmp/magentic-browser playwright
MAGENTIC_PLAYWRIGHT=/tmp/magentic-browser/node_modules/playwright \
  CHROME_PATH=/path/to/chromium \
  node scripts/capture-screenshots.cjs
```

Requires the application dependencies, Node.js, Playwright, and Chromium. The script starts an isolated server, prepares demo data, and overwrites the four workspace PNGs. `PYTHON` selects the Python executable; omit `CHROME_PATH` to use a Playwright browser. The desktop image is captured separately from the native window.

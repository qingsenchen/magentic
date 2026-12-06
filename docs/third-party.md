# Third-party components

## ArtPlayer 5.4.0

- Project: https://github.com/zhw2590582/ArtPlayer
- License: MIT, included in `studio/static/artplayer-LICENSE.txt`.
- Source: https://registry.npmjs.org/artplayer/-/artplayer-5.4.0.tgz
- The npm archive SHA-512 integrity was verified before copying the distribution.
  `sha512-2B+plbx8N2yNsjK4nJU3+EOG8TULm1LRZk/QPkWRAMEX2Ee/MSnZG/WJYz8kcoZxZuLKcQ3uXifqLuPxZOH29A==`

`artplayer.js` is the bundled distribution with fixed inline `style` attributes
removed from its default SVG icons and version link for CSP compatibility. The
removed styles were sizing/display declarations and Dark Reader annotations;
icon sizing is provided by `media-player.css`. Dynamic progress positioning is
unchanged. The MIT copyright header is retained. `artplayer.css` is the
bundle's exported `Artplayer.STYLE`. The stylesheet link uses ArtPlayer's
`artplayer-style` ID so its automatic style registration reuses that element
instead of inserting an inline stylesheet. The application keeps its strict CSP.
All scripts, styles and SVG icons are local; no CDN is used at runtime.

`media-player.js` uses ArtPlayer's documented video proxy to preserve the original
video element. The timeline, splitting, independent audio and A/B synchronization
continue to use that element. Project subtitles are included in the fullscreen
player. Dynamic asset previews are mounted and disposed automatically.
`media-player.css` supplies the shared compact theme. Video decoding still uses
the host browser/WebView.

Browser verification (use a Chrome build with H.264/AAC support for the MP4 fixture):

```bash
MAGENTIC_PLAYWRIGHT=/path/to/node_modules/playwright \
  CHROME_PATH=/path/to/chrome \
  node tests/frontend/media-player.browser.cjs
```

The test uses generated media and an isolated project; it does not call AI models.

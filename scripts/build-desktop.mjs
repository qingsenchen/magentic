#!/usr/bin/env node
/** macOS's DMG tools do not support the C.UTF-8 locale used by some terminals. */
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const desktop = fileURLToPath(new URL('../desktop/', import.meta.url));
const cli = fileURLToPath(new URL('../desktop/node_modules/@tauri-apps/cli/tauri.js', import.meta.url));
const env = { ...process.env };
if (process.platform === 'darwin') {
  for (const name of ['LANG', 'LC_ALL', 'LC_CTYPE']) env[name] = 'en_US.UTF-8';
  // Automated builds cannot answer Finder automation prompts. Tauri's CI mode
  // skips the cosmetic AppleScript while retaining the app and Applications link.
  if (!process.stdout.isTTY && !env.CI) env.CI = 'true';
}
const result = spawnSync(process.execPath, [cli, 'build', ...process.argv.slice(2)], {
  cwd: desktop, env, stdio: 'inherit',
});
if (result.error) console.error(result.error.message);
process.exit(result.status ?? 1);

"""Private loopback session and bounded preferences for the desktop host.

The Rust parent receives a session over its private stdout pipe, installs an
HttpOnly cookie in the WebView, and keeps stdin open as a liveness lease.
No session secret is exposed through a URL, command argument, or browser storage.
"""
import hmac
import json
from http.cookies import SimpleCookie
from pathlib import Path
import secrets
import threading

PREFERENCE_KEYS = {'magentic.locale', 'magentic-workspace-layout-v1', 'magentic-workspaces-v2', 'story-project', 'magentic.timeline-scale', 'omni-project-tabs', 'omni-image-chat'}


class Session:
    def __init__(self, data):
        self.data = Path(data)
        self.token = secrets.token_urlsafe(32)
        self.lock = threading.Lock()

    def authenticated(self, handler):
        try:
            cookie = SimpleCookie(handler.headers.get('Cookie', ''))
            return 'magentic_desktop' in cookie and hmac.compare_digest(cookie['magentic_desktop'].value, self.token)
        except Exception:
            return False

    @property
    def preferences_path(self):
        return self.data / 'desktop-preferences.json'

    def preferences(self):
        try:
            values = json.loads(self.preferences_path.read_text(encoding='utf-8'))
        except (FileNotFoundError, ValueError):
            return {}
        if not isinstance(values, dict):
            return {}
        return {k: v for k, v in values.items() if k in PREFERENCE_KEYS and isinstance(v, str)}

    def save_preferences(self, values):
        if not isinstance(values, dict) or set(values) - PREFERENCE_KEYS or any(not isinstance(v, str) or len(v) > 100_000 for v in values.values()):
            raise ValueError('Invalid desktop preferences')
        with self.lock:
            temporary = self.preferences_path.with_suffix('.tmp')
            temporary.write_text(json.dumps(values, ensure_ascii=False), encoding='utf-8')
            temporary.replace(self.preferences_path)

    def preferences_script(self):
        # Explicitly allowlisted UI preferences only; API keys and form drafts
        # are never serialized. Escape '<' defensively even in external JS.
        values = json.dumps(self.preferences(), ensure_ascii=False).replace('<', '\\u003c')
        return ('window.StudioDesktopPreferences=' + values + ';').encode('utf-8')

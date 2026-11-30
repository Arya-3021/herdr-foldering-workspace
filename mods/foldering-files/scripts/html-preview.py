#!/usr/bin/env python3
"""Open a local HTML file with its relative assets in the default browser."""
import fcntl
import hashlib
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import subprocess
import sys
import time
from urllib.parse import quote
from urllib.request import urlopen


def read(path):
    try:
        return json.loads(path.read_text())
    except (OSError, ValueError):
        return {}


def serve(root, state, key):
    last_access = time.monotonic()

    class Handler(SimpleHTTPRequestHandler):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=str(root), **kwargs)

        def log_message(self, *_args):
            pass

        def translate_path(self, path):
            resolved = Path(super().translate_path(path)).resolve()
            return str(resolved if resolved.is_relative_to(root) else root / '.herdr-unavailable')

        def do_GET(self):
            nonlocal last_access
            last_access = time.monotonic()
            if self.path == '/.__herdr_preview__':
                body = key.encode()
                self.send_response(200)
                self.send_header('Content-Type', 'text/plain')
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            super().do_GET()

    with ThreadingHTTPServer(('127.0.0.1', 0), Handler) as server:
        server.timeout = 1
        record = {'pid': os.getpid(), 'port': server.server_port, 'root': str(root), 'key': key}
        temporary = state.with_name(f'.{state.name}.{os.getpid()}.tmp')
        temporary.write_text(json.dumps(record))
        temporary.chmod(0o600)
        temporary.replace(state)
        try:
            while time.monotonic() - last_access < 3600:
                server.handle_request()
        finally:
            if read(state).get('pid') == os.getpid():
                state.unlink(missing_ok=True)


def healthy(record, key):
    try:
        with urlopen(f"http://127.0.0.1:{record['port']}/.__herdr_preview__", timeout=0.25) as reply:
            return reply.read(128).decode() == key
    except (OSError, KeyError, ValueError):
        return False


def preview(request):
    root = Path(request['root']).expanduser().resolve(strict=True)
    path = Path(request['path']).expanduser().resolve(strict=True)
    if not root.is_dir() or not path.is_file() or not path.is_relative_to(root):
        raise ValueError('선택한 폴더 안의 파일을 열어 주세요.')
    key = hashlib.sha256(str(root).encode()).hexdigest()[:24]
    # Kept outside the mod folder, so writing it never reloads the mod.
    cache = Path(os.environ.get('HERDR_APP_HOME') or Path.home() / '.config/herdr-app') / 'foldering-preview-servers'
    cache.mkdir(mode=0o700, exist_ok=True)
    state = cache / f'{key}.json'
    with (cache / f'{key}.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        record = read(state)
        if not healthy(record, key):
            process = subprocess.Popen(
                [sys.executable, str(Path(__file__).resolve()), '--serve', str(root), str(state), key],
                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                start_new_session=True)
            deadline = time.monotonic() + 4
            while time.monotonic() < deadline:
                record = read(state)
                if healthy(record, key):
                    break
                if process.poll() is not None:
                    raise RuntimeError('HTML 미리보기를 시작하지 못했습니다.')
                time.sleep(0.03)
            else:
                raise RuntimeError('HTML 미리보기 연결 시간이 초과되었습니다.')
    return f"http://127.0.0.1:{record['port']}/{quote(path.relative_to(root).as_posix())}"


if __name__ == '__main__':
    try:
        if sys.argv[1] == '--serve':
            serve(Path(sys.argv[2]), Path(sys.argv[3]), sys.argv[4])
        else:
            url = preview(json.loads(sys.argv[1]))
            if '--url-only' not in sys.argv:
                subprocess.run(['/usr/bin/open', url], check=True)
            print(json.dumps({'url': url}))
    except Exception as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)

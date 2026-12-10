#!/usr/bin/env python3
"""Serve the rig editor and PSD importer on this computer only."""
import argparse
from functools import partial
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
import json
from pathlib import Path
from urllib.parse import unquote, urlparse

from bind_psd import make_rig

ROOT = Path(__file__).resolve().parents[1] / "assets" / "rig-editor"
MAX_REQUEST = 100 * 1024 * 1024
STATIC = {"/": ("index.html", "text/html"), "/editor.css": ("editor.css", "text/css"),
          "/editor.js": ("editor.js", "text/javascript"), "/renderer.js": ("renderer.js", "text/javascript")}


class EditorHandler(BaseHTTPRequestHandler):
    def __init__(self, *args, samples=None, **kwargs):
        self.samples = samples or {}
        super().__init__(*args, **kwargs)

    def reply(self, status, media, data):
        self.send_response(status)
        self.send_header("Content-Type", media)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy",
                         "default-src 'none'; script-src 'self'; style-src 'self'; "
                         "img-src data: blob: 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)

    def json_reply(self, payload, status=HTTPStatus.OK):
        self.reply(status, "application/json; charset=utf-8",
                   json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode())

    def do_GET(self):
        path = urlparse(self.path).path
        if path in STATIC:
            filename, media = STATIC[path]
            self.reply(HTTPStatus.OK, media + "; charset=utf-8", (ROOT / filename).read_bytes())
        elif path == "/api/samples":
            self.json_reply([{"id": str(i), "name": label} for i, (label, _) in self.samples.items()])
        elif path == "/health":
            self.json_reply({"ok": True, "app": "tao-rig-editor"})
        elif path.startswith("/api/sample/") and path.rsplit("/", 1)[-1] in self.samples:
            name, psd_path = self.samples[path.rsplit("/", 1)[-1]]
            self.reply_with_rig(psd_path, name)
        else:
            self.json_reply({"error": "页面不存在。"}, HTTPStatus.NOT_FOUND)

    do_HEAD = do_GET

    def do_POST(self):
        if self.path != "/api/import":
            self.json_reply({"error": "接口不存在。"}, HTTPStatus.NOT_FOUND)
            return
        if self.headers.get("Origin") not in {None, f"http://127.0.0.1:{self.server.server_port}",
                                              f"http://localhost:{self.server.server_port}"}:
            self.json_reply({"error": "请从本机工作室页面导入。"}, HTTPStatus.FORBIDDEN)
            return
        if self.headers.get_content_type() != "application/octet-stream":
            self.json_reply({"error": "请上传二进制 PSD 文件。"}, HTTPStatus.UNSUPPORTED_MEDIA_TYPE)
            return
        try:
            size = int(self.headers.get("Content-Length", ""))
        except ValueError:
            size = -1
        if not 1 <= size <= MAX_REQUEST:
            self.json_reply({"error": "PSD 需小于 100 MB。"}, HTTPStatus.REQUEST_ENTITY_TOO_LARGE)
            return
        source = self.rfile.read(size)
        if len(source) != size or not source.startswith(b"8BPS"):
            self.json_reply({"error": "无法读取 PSD 文件头。"}, HTTPStatus.UNPROCESSABLE_ENTITY)
            return
        file_name = Path(unquote(self.headers.get("X-File-Name", "角色.psd"))).stem[:100]
        self.reply_with_rig(BytesIO(source), file_name)

    def reply_with_rig(self, source, name):
        try:
            model = make_rig(source, name)
        except Exception as exc:
            self.json_reply({"error": f"导入失败：{exc}"}, HTTPStatus.UNPROCESSABLE_ENTITY)
        else:
            self.json_reply(model)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8785)
    parser.add_argument("--sample", action="append", default=[], metavar="NAME=FILE.PSD")
    args = parser.parse_args()
    samples = {}
    for index, sample in enumerate(args.sample):
        name, sep, path = sample.partition("=")
        if not sep or not Path(path).is_file():
            parser.error("--sample requires a name and an existing PSD.")
        samples[str(index)] = (name, Path(path).resolve())
    address = ("127.0.0.1", args.port)
    with ThreadingHTTPServer(address, partial(EditorHandler, samples=samples)) as server:
        print(f"http://127.0.0.1:{server.server_port}/", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()

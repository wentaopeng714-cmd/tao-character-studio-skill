#!/usr/bin/env python3
"""Serve the rig editor and PSD importer on this computer only."""
import argparse
import os
import json
import mimetypes
import re
from functools import partial
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from pathlib import Path
from urllib.parse import unquote, urlparse

from bind_psd import make_rig
from image_jobs import ImageJobs
from image_to_rig import MAX_IMAGE_BYTES
from install_tracking import TRACKING_ROOT, SERVABLE, ready

ROOT = Path(__file__).resolve().parents[1] / "assets" / "rig-editor"
MAX_REQUEST = 100 * 1024 * 1024
STATIC = {"/": ("index.html", "text/html"), "/editor.css": ("editor.css", "text/css"),
          "/editor.js": ("editor.js", "text/javascript"), "/renderer.js": ("renderer.js", "text/javascript"),
          "/performance.js": ("performance.js", "text/javascript"),
          "/performance-config.json": ("performance-config.json", "application/json")}
for module in ("face-capture", "body-capture", "tracking", "arm-motion"):
    STATIC[f"/{module}.js"] = (f"{module}.js", "text/javascript")


class EditorHandler(BaseHTTPRequestHandler):
    def __init__(self, *args, samples=None, jobs=None, **kwargs):
        self.samples = samples or {}
        self.jobs = jobs or ImageJobs(None)
        super().__init__(*args, **kwargs)

    def reply(self, status, media, data, headers=None):
        self.send_response(status)
        self.send_header("Content-Type", media)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy",
                         "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; "
                         "img-src data: blob: 'self'; media-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'")
        self.send_header("Permissions-Policy", "camera=(self), microphone=()")
        for name, value in (headers or {}).items():
            self.send_header(name,value)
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
            self.json_reply([{"id": i, "name": sample["name"],
                              "reference": bool(sample.get("reference")), "voice": bool(sample.get("audio"))}
                             for i, sample in self.samples.items()])
        elif path == "/api/image-config":
            self.json_reply({"enabled":bool(self.jobs.key),"provider":"Nano Banana 3","calls":4})
        elif path == "/api/tracking-config":
            self.json_reply({"enabled":ready(TRACKING_ROOT)})
        elif path.startswith("/tracking-runtime/") and path[len("/tracking-runtime/"):] in SERVABLE:
            asset = TRACKING_ROOT / path[len("/tracking-runtime/"):]
            if not asset.is_file():
                self.json_reply({"error":"尚未安装本机面捕组件。"},HTTPStatus.NOT_FOUND)
                return
            media = {".mjs":"text/javascript", ".js":"text/javascript", ".wasm":"application/wasm"}
            self.reply(HTTPStatus.OK,media.get(asset.suffix,"application/octet-stream"),asset.read_bytes())
        elif path.startswith("/api/image-jobs/"):
            result=self.jobs.get(path.rsplit("/",1)[-1])
            self.json_reply(result or {"error":"没有找到这次生成。"},
                            HTTPStatus.OK if result else HTTPStatus.NOT_FOUND)
        elif path.startswith("/api/sample-media/"):
            self.reply_with_sample_media(path)
        elif path == "/health":
            self.json_reply({"ok": True, "app": "tao-rig-editor"})
        elif path.startswith("/api/sample/") and path.rsplit("/", 1)[-1] in self.samples:
            sample = self.samples[path.rsplit("/", 1)[-1]]
            if "rig" in sample:
                self.reply(HTTPStatus.OK,"application/json; charset=utf-8",sample["rig"].read_bytes())
            else:
                self.reply_with_rig(sample["psd"], sample["name"])
        else:
            self.json_reply({"error": "页面不存在。"}, HTTPStatus.NOT_FOUND)

    do_HEAD = do_GET

    def reply_with_sample_media(self, path):
        fields=path.split("/")
        if len(fields)!=5 or fields[4] not in {"reference","audio","timeline","envelope"}:
            self.json_reply({"error":"素材不存在。"},HTTPStatus.NOT_FOUND)
            return
        sample=self.samples.get(fields[3],{})
        file=sample.get(fields[4])
        if not file:
            self.json_reply({"error":"素材不存在。"},HTTPStatus.NOT_FOUND)
            return
        mime=mimetypes.guess_type(file)[0] or "application/octet-stream"
        data=Path(file).read_bytes()
        if fields[4] != "audio":
            self.reply(HTTPStatus.OK,mime,data)
            return
        headers={"Accept-Ranges":"bytes"}
        range_header=self.headers.get("Range")
        if not range_header:
            self.reply(HTTPStatus.OK,mime,data,headers)
            return
        match=re.fullmatch(r"bytes=(\d{0,16})-(\d{0,16})",range_header)
        size=len(data)
        if match and (match[1] or match[2]):
            if match[1]:
                start=int(match[1])
                end=min(size-1,int(match[2])) if match[2] else size-1
            else:
                start,end=max(0,size-int(match[2])),size-1
            if 0 <= start <= end:
                headers["Content-Range"]=f"bytes {start}-{end}/{size}"
                self.reply(HTTPStatus.PARTIAL_CONTENT,mime,data[start:end+1],headers)
                return
        headers["Content-Range"]=f"bytes */{size}"
        self.reply(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE,mime,b"",headers)

    def do_POST(self):
        image_upload = self.path == "/api/image-import"
        if self.path != "/api/import" and not image_upload:
            self.json_reply({"error": "接口不存在。"}, HTTPStatus.NOT_FOUND)
            return
        if self.headers.get("Origin") not in {None, f"http://127.0.0.1:{self.server.server_port}",
                                              f"http://localhost:{self.server.server_port}"}:
            self.json_reply({"error": "请从本机工作室页面导入。"}, HTTPStatus.FORBIDDEN)
            return
        if self.headers.get_content_type() != "application/octet-stream":
            self.json_reply({"error": "请上传文件。"}, HTTPStatus.UNSUPPORTED_MEDIA_TYPE)
            return
        try:
            size = int(self.headers.get("Content-Length", ""))
        except ValueError:
            size = -1
        if not 1 <= size <= (MAX_IMAGE_BYTES if image_upload else MAX_REQUEST):
            self.json_reply({"error": "立绘需小于 15 MB。" if image_upload else "PSD 需小于 100 MB。"},
                            HTTPStatus.REQUEST_ENTITY_TOO_LARGE)
            return
        source = self.rfile.read(size)
        file_name = Path(unquote(self.headers.get("X-File-Name", "角色.psd"))).stem[:100]
        if image_upload:
            try:
                job = self.jobs.schedule(source,file_name,body_tracking=self.headers.get("X-Bind-Arms")=="1")
            except ValueError as exc:
                self.json_reply({"error":str(exc)},HTTPStatus.SERVICE_UNAVAILABLE)
            except RuntimeError as exc:
                self.json_reply({"error":str(exc)},HTTPStatus.CONFLICT)
            else:
                self.json_reply({"job":job}, HTTPStatus.ACCEPTED)
            return
        if len(source) != size or not source.startswith(b"8BPS"):
            self.json_reply({"error": "无法读取 PSD 文件头。"}, HTTPStatus.UNPROCESSABLE_ENTITY)
            return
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
    parser.add_argument("--sample-rig", action="append", default=[], metavar="NAME=FILE.TAO-RIG.JSON")
    for field in ("reference", "audio", "timeline", "envelope"):
        parser.add_argument(f"--sample-{field}", action="append", default=[], metavar="NAME=FILE")
    parser.add_argument("--gemini",action="store_true",help="Use the hosted image provider for optional decomposition.")
    args = parser.parse_args()
    key = os.environ.get("GEMINI_API_KEY") if args.gemini else None
    if args.gemini and not key:
        parser.error("The hosted image provider is unavailable in this workspace.")
    samples = {}
    examples = [("psd",spec) for spec in args.sample] + [("rig",spec) for spec in args.sample_rig]
    for index, (source, sample) in enumerate(examples):
        name, sep, path = sample.partition("=")
        if not sep or not Path(path).is_file():
            parser.error("Each sample requires a name and an existing file.")
        entry={"name":name,source:Path(path).resolve()}
        for field in ("reference", "audio", "timeline", "envelope"):
            mapping=dict(item.split("=",1) for item in getattr(args,f"sample_{field}"))
            if name in mapping:
                media=Path(mapping[name])
                if not media.is_file():
                    parser.error(f"Sample {name} has a missing {field} file.")
                entry[field]=media.resolve()
        if any(entry.get(f) for f in ("audio","timeline","envelope")) and not all(entry.get(f) for f in ("audio","timeline","envelope")):
            parser.error("Sample audio, timeline and envelope must be supplied together.")
        samples[str(index)] = entry
    address = ("127.0.0.1", args.port)
    with ThreadingHTTPServer(address, partial(EditorHandler, samples=samples, jobs=ImageJobs(key))) as server:
        print(f"http://127.0.0.1:{server.server_port}/", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()

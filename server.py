import json
import os
import socket
import sys
import threading
import time
import urllib.parse
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = 8080
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
SAVE_DIR = os.path.join(BASE_DIR, "Received")
os.makedirs(SAVE_DIR, exist_ok=True)

TRANSFER_LOCK = threading.Lock()
ACTIVE_TRANSFERS = {}
CANCELLED_IDS = set()


def get_local_ip():
    """Return the active LAN/Hotspot IPv4 address of this PC."""
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("8.8.8.8", 80))
            return s.getsockname()[0]
    except Exception:
        try:
            return socket.gethostbyname(socket.gethostname())
        except Exception:
            return "127.0.0.1"


def safe_filename(name):
    cleaned = os.path.basename(name).strip()
    return cleaned or "unnamed_file"


class LanDropHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format, *args):
        # Keep console clean; only log non-200 or startup info
        pass

    def send_json(self, code, payload):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def serve_file(self, filepath, content_type):
        if not os.path.isfile(filepath):
            self.send_error(404, "File not found")
            return
        with open(filepath, "rb") as f:
            data = f.read()
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        qs = urllib.parse.parse_qs(parsed.query)

        if path == "/" or path == "/local.html":
            self.serve_file(os.path.join(BASE_DIR, "local.html"), "text/html; charset=utf-8")
        elif path == "/style.css":
            self.serve_file(os.path.join(BASE_DIR, "style.css"), "text/css; charset=utf-8")
        elif path == "/info":
            ip = get_local_ip()
            files = []
            for entry in os.scandir(SAVE_DIR):
                if entry.is_file() and not entry.name.endswith(".part"):
                    files.append({"name": entry.name, "size": entry.stat().st_size})
            files.sort(key=lambda x: x["name"].lower())
            self.send_json(200, {
                "url": f"http://{ip}:{PORT}",
                "ip": ip,
                "port": PORT,
                "saveDir": SAVE_DIR,
                "files": files,
            })
        elif path == "/progress":
            now = time.time()
            with TRANSFER_LOCK:
                items = []
                stale_keys = []
                for k, v in ACTIVE_TRANSFERS.items():
                    if v["status"] in ("completed", "cancelled") and (now - v["updatedAt"]) > 10:
                        stale_keys.append(k)
                        continue
                    items.append({
                        "id": v.get("id", ""),
                        "name": v["name"],
                        "received": v["received"],
                        "total": v["total"],
                        "speedBps": v["speedBps"],
                        "etaSeconds": v["etaSeconds"],
                        "status": v["status"],
                    })
                for k in stale_keys:
                    del ACTIVE_TRANSFERS[k]
            files = []
            for entry in os.scandir(SAVE_DIR):
                if entry.is_file() and not entry.name.endswith(".part"):
                    files.append({"name": entry.name, "size": entry.stat().st_size})
            files.sort(key=lambda x: x["name"].lower())
            self.send_json(200, {"transfers": items, "files": files})
        elif path == "/upload-status":
            name = safe_filename(qs.get("name", [""])[0])
            part_path = os.path.join(SAVE_DIR, name + ".part")
            final_path = os.path.join(SAVE_DIR, name)
            if os.path.isfile(part_path):
                self.send_json(200, {"received": os.path.getsize(part_path), "done": False})
            elif os.path.isfile(final_path):
                self.send_json(200, {"received": os.path.getsize(final_path), "done": True})
            else:
                self.send_json(200, {"received": 0, "done": False})
        else:
            self.send_error(404, "Not found")

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        qs = urllib.parse.parse_qs(parsed.query)

        if parsed.path == "/cancel":
            name = safe_filename(qs.get("name", [""])[0])
            upload_id = qs.get("id", [""])[0]
            with TRANSFER_LOCK:
                active = ACTIVE_TRANSFERS.get(name)
                target_id = upload_id or (active.get("id", "") if active else "")
                if target_id:
                    CANCELLED_IDS.add(target_id)
                if active:
                    active["status"] = "cancelled"
                    active["speedBps"] = 0
                    active["etaSeconds"] = 0
                    active["updatedAt"] = time.time()
            part_path = os.path.join(SAVE_DIR, name + ".part")
            if os.path.isfile(part_path):
                try:
                    os.remove(part_path)
                except Exception:
                    pass
            print(f"[CANCELLED] {name}")
            self.send_json(200, {"cancelled": True})
            return

        if parsed.path != "/upload":
            self.send_error(404, "Not found")
            return

        name = safe_filename(qs.get("name", [""])[0])
        upload_id = qs.get("id", [""])[0]
        with TRANSFER_LOCK:
            if upload_id and upload_id in CANCELLED_IDS:
                self.send_json(409, {"cancelled": True, "error": "Transfer cancelled"})
                return

        try:
            offset = int(qs.get("offset", ["0"])[0])
            total = int(qs.get("total", ["0"])[0])
            content_length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self.send_json(400, {"error": "Invalid parameters"})
            return

        part_path = os.path.join(SAVE_DIR, name + ".part")
        final_path = os.path.join(SAVE_DIR, name)

        # If starting fresh at offset 0, truncate any stale .part file
        mode = "r+b" if (offset > 0 and os.path.exists(part_path)) else "wb"
        written = 0
        try:
            with open(part_path, mode) as f:
                if offset > 0:
                    f.seek(offset)
                remaining = content_length
                while remaining > 0:
                    chunk = self.rfile.read(min(1024 * 1024, remaining))
                    if not chunk:
                        break
                    f.write(chunk)
                    written += len(chunk)
                    remaining -= len(chunk)
        except Exception as e:
            self.send_json(500, {"error": str(e)})
            return

        new_size = offset + written
        completed = total > 0 and new_size >= total
        now = time.time()

        with TRANSFER_LOCK:
            prev = ACTIVE_TRANSFERS.get(name)
            if not prev or offset == 0 or prev["status"] == "completed":
                start_time = now
                start_offset = offset
            else:
                start_time = prev["startTime"]
                start_offset = prev["startOffset"]

            elapsed = max(now - start_time, 0.2)
            speed_bps = max(0.0, (new_size - start_offset) / elapsed)
            eta_seconds = ((total - new_size) / speed_bps) if (speed_bps > 0 and total > new_size) else 0

            ACTIVE_TRANSFERS[name] = {
                "id": upload_id,
                "name": name,
                "received": new_size,
                "total": total,
                "speedBps": speed_bps,
                "etaSeconds": eta_seconds,
                "status": "completed" if completed else "receiving",
                "startTime": start_time,
                "startOffset": start_offset,
                "updatedAt": now,
            }

        if completed:
            if os.path.exists(final_path):
                base, ext = os.path.splitext(name)
                i = 1
                while os.path.exists(os.path.join(SAVE_DIR, f"{base} ({i}){ext}")):
                    i += 1
                final_path = os.path.join(SAVE_DIR, f"{base} ({i}){ext}")
            os.replace(part_path, final_path)
            print(f"[DONE] Saved: {os.path.basename(final_path)} ({new_size / (1024*1024):.1f} MB)")

        self.send_json(200, {"received": new_size, "completed": completed})


def main():
    ip = get_local_ip()
    url = f"http://{ip}:{PORT}"
    print("=" * 55)
    print("  LanDrop Local Hotspot Server Running!")
    print(f"  PC URL:    http://127.0.0.1:{PORT}")
    print(f"  Phone URL: {url}")
    print(f"  Save Dir:  {SAVE_DIR}")
    print("=" * 55)
    print("Keep this window open while transferring files.")
    print("Press Ctrl+C to stop.\n")

    server = ThreadingHTTPServer(("0.0.0.0", PORT), LanDropHandler)
    try:
        webbrowser.open(f"http://127.0.0.1:{PORT}")
    except Exception:
        pass
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping LanDrop server...")
        server.server_close()
        sys.exit(0)


if __name__ == "__main__":
    main()

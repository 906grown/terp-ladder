"""
Terp Ladder - private test server. Created by TeejTimes and 906grown.

Double-click (or: py serve.py) to serve this folder on your own computer only.
Nothing is uploaded anywhere. Press Ctrl+C or close the window to stop.
"""
import http.server
import os
import socket
import socketserver
import webbrowser

PORT = 8000
os.chdir(os.path.dirname(os.path.abspath(__file__)))


def lan_ip():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("10.255.255.255", 1))      # no traffic is sent; this just picks the Wi-Fi address
        return s.getsockname()[0]
    except OSError:
        return "127.0.0.1"
    finally:
        s.close()


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map,
                      ".js": "text/javascript", ".mjs": "text/javascript", ".webmanifest": "application/manifest+json"}

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")   # always load the newest files while testing
        super().end_headers()

    def log_message(self, *a):
        pass


ip = lan_ip()
print("Terp Ladder test server (only on your own network)\n")
print(f"  This computer:  http://localhost:{PORT}/   (Chrome or Edge)")
print(f"  Your phone:     http://{ip}:{PORT}/   (same Wi-Fi; see the README for the one-time Chrome setting)\n")
print("Close this window to stop.")
socketserver.TCPServer.allow_reuse_address = True
with socketserver.ThreadingTCPServer(("0.0.0.0", PORT), Handler) as httpd:
    try:
        webbrowser.open(f"http://localhost:{PORT}/")
    except Exception:
        pass
    httpd.serve_forever()

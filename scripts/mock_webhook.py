#!/usr/bin/env python3
"""Mock webhook receiver for the axon Phase 2 E2E: records every POST
(headers + body) as JSON lines to /tmp/webhook-inbox.jsonl."""
import json
from http.server import BaseHTTPRequestHandler, HTTPServer


class H(BaseHTTPRequestHandler):
    def do_POST(self):
        n = int(self.headers.get("Content-Length", 0))
        body = self.rfile.read(n).decode()
        rec = {
            "path": self.path,
            "signature": self.headers.get("X-Axon-Signature", ""),
            "body": body,
        }
        with open("/tmp/webhook-inbox.jsonl", "a") as f:
            f.write(json.dumps(rec) + "\n")
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b"ok")

    def log_message(self, *a):
        pass


HTTPServer(("127.0.0.1", 18080), H).serve_forever()

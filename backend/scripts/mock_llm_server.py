#!/usr/bin/env python3
"""
Tiny OpenAI-compatible mock server for testing the LLM path offline.

Groq, OpenAI and this mock all speak the same wire protocol, so pointing the
backend at this server exercises the real client, real retries and real error
handling without needing an API key or internet access.

    python backend/scripts/mock_llm_server.py --port 8770
    LLM_PROVIDER=groq GROQ_API_KEY=test \
    GROQ_BASE_URL=http://127.0.0.1:8770/v1 python -m uvicorn API:app

Flags let you simulate the failure modes that matter:
    --fail-rate 0.2     20% of calls return HTTP 500
    --rate-limit 0.3    30% of calls return HTTP 429
    --latency 0.4       add 400 ms per call
"""
import argparse
import json
import random
import time
from http.server import BaseHTTPRequestHandler, HTTPServer

ARGS = None
STATS = {"calls": 0, "rate_limited": 0, "failed": 0}


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_args):
        pass  # keep the test output clean

    def _json(self, code, payload):
        body = json.dumps(payload).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path.rstrip("/").endswith("/models"):
            return self._json(200, {"data": [{"id": "mock-model", "object": "model"}]})
        return self._json(404, {"error": "not found"})

    def do_POST(self):
        if not self.path.rstrip("/").endswith("/chat/completions"):
            return self._json(404, {"error": "not found"})

        length = int(self.headers.get("Content-Length", 0))
        payload = json.loads(self.rfile.read(length) or b"{}")
        STATS["calls"] += 1

        if ARGS.latency:
            time.sleep(ARGS.latency)

        if random.random() < ARGS.rate_limit:
            STATS["rate_limited"] += 1
            self.send_response(429)
            self.send_header("Retry-After", "1")
            self.send_header("Content-Type", "application/json")
            body = json.dumps({"error": {"message": "rate limit exceeded",
                                         "type": "rate_limit_exceeded"}}).encode()
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            return self.wfile.write(body)

        if random.random() < ARGS.fail_rate:
            STATS["failed"] += 1
            return self._json(500, {"error": {"message": "mock upstream failure"}})

        messages = payload.get("messages", [])
        user_text = next((m.get("content", "") for m in reversed(messages)
                          if m.get("role") == "user"), "")
        reply = (
            "Based on the official COMSATS information provided, here is a short answer to: "
            + str(user_text)[:120].replace("\n", " ")
        )
        return self._json(200, {
            "id": "chatcmpl-mock",
            "object": "chat.completion",
            "created": int(time.time()),
            "model": payload.get("model", "mock-model"),
            "choices": [{
                "index": 0,
                "message": {"role": "assistant", "content": reply},
                "finish_reason": "stop",
            }],
            "usage": {"prompt_tokens": 100, "completion_tokens": 40, "total_tokens": 140},
        })


def main():
    global ARGS
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8770)
    ap.add_argument("--fail-rate", type=float, default=0.0)
    ap.add_argument("--rate-limit", type=float, default=0.0)
    ap.add_argument("--latency", type=float, default=0.0)
    ARGS = ap.parse_args()

    server = HTTPServer(("127.0.0.1", ARGS.port), Handler)
    print(f"mock LLM on http://127.0.0.1:{ARGS.port}/v1 "
          f"(fail={ARGS.fail_rate}, 429={ARGS.rate_limit}, latency={ARGS.latency}s)",
          flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print(f"\nstats: {STATS}")


if __name__ == "__main__":
    main()

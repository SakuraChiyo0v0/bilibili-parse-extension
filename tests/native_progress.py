"""Exercise native framing with a local sample and the installed yt-dlp."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import io
import json
from pathlib import Path
import runpy
import struct
import subprocess
import tempfile
import threading
from unittest.mock import patch

root = Path(__file__).resolve().parents[1]
host = runpy.run_path(str(root / "native/host.py"))
event = host["progress_event"]
assert event("PROGRESS|100|200|none|aac") == dict(type="progress", stage="audio", bytes=100, total=200)
assert event("PROGRESS|10|NA|avc|none") == dict(type="progress", stage="video", bytes=10, total=0)
assert event("ERROR: unexpected output") is None
sample = root / "work/ui-test/merged.mp4"
assert sample.exists(), "run tests/browser.cjs first"
popen = subprocess.Popen


def fixture_process(args, **kwargs):
    assert args[-1] == "https://www.youtube.com/watch?v=testfixture"
    args[-1] = f"http://127.0.0.1:{server.server_port}/{sample.name}"
    return popen(args, **kwargs)


def request(progress):
    data = json.dumps(dict(id="testfixture", progress=progress)).encode()
    source = io.BytesIO(struct.pack("<I", len(data)) + data)
    output = io.BytesIO()
    host["main"](source, output)
    output.seek(0)
    messages = []
    while header := output.read(4):
        messages.append(json.loads(output.read(struct.unpack("<I", header)[0])))
    return messages


with ThreadingHTTPServer(("127.0.0.1", 0), partial(SimpleHTTPRequestHandler, directory=str(sample.parent))) as server:
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        for enabled in (True, False):
            with tempfile.TemporaryDirectory() as tmp:
                folder = Path(tmp)
                (folder / "runtime.json").write_text(json.dumps({"node": "node"}))
                with patch.dict(host["main"].__globals__, {"__file__": str(folder / "host.py")}), \
                        patch.object(Path, "home", return_value=folder), \
                        patch.object(subprocess, "Popen", side_effect=fixture_process):
                    messages = request(enabled)
                assert messages[-1]["ok"], messages
                assert (folder / "Downloads" / messages[-1]["name"]).read_bytes() == sample.read_bytes()
                if enabled:
                    assert any(m.get("total") == sample.stat().st_size and m["bytes"] > 0 for m in messages), messages
                    assert all(set(m) == {"type", "stage", "bytes", "total"} for m in messages[:-1])
                else:
                    assert len(messages) == 1
                print("progress", enabled, "messages", len(messages), "passed")
    finally:
        server.shutdown()

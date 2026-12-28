"""One Native Messaging request per process. Only accept a YouTube video ID."""
import json
import os
from pathlib import Path
import re
import struct
import subprocess
import sys


def download(message):
    video = message.get("id")
    if not isinstance(video, str) or not re.fullmatch(r"[A-Za-z0-9_-]{11}", video):
        raise ValueError("无效的 YouTube 视频 ID")
    folder = Path(__file__).resolve().parent
    node = json.loads((folder / "runtime.json").read_text(encoding="utf-8"))["node"]
    dest = Path.home() / "Downloads"
    dest.mkdir(exist_ok=True)
    args = [
        sys.executable, "-I", "-m", "yt_dlp", "--ignore-config", "--no-playlist",
        "--no-overwrites", "--windows-filenames", "--no-cache-dir", "--quiet",
        "--js-runtimes", "node:" + node, "--ffmpeg-location", str(folder),
        "--encoding", "utf-8", "--print", "after_move:filepath", "--no-simulate",
        "--match-filter", "!is_live", "-f", "bv*+ba/b", "--merge-output-format", "mkv",
        "-P", str(dest), "-o", "%(title).100s [%(id)s].%(ext)s",
        "--", "https://www.youtube.com/watch?v=" + video,
    ]
    result = subprocess.run(args, stdin=subprocess.DEVNULL, capture_output=True,
                            encoding="utf-8", errors="replace", cwd=folder)
    if result.returncode or not result.stdout.strip():
        if "Sign in" in result.stderr:
            raise ValueError("YouTube 要求登录，本机下载仅支持可直接访问的公开视频")
        raise ValueError("下载失败，请确认视频可公开访问，或重新运行 setup.cmd 更新组件")
    path = Path(result.stdout.strip().splitlines()[-1])
    if path.parent.resolve() != dest.resolve() or not path.is_file() or not path.stat().st_size:
        raise ValueError("无法确认下载文件")
    return path.name


def main(source, target):
    try:
        length, = struct.unpack("<I", source.read(4))
        if length > 512:
            raise ValueError("请求过长")
        name = download(json.loads(source.read(length)))
        reply = {"ok": True, "name": name}
    except (ValueError, OSError, struct.error, KeyError, AttributeError, TypeError) as error:
        reply = {"ok": False, "error": str(error)}
    data = json.dumps(reply).encode()
    target.write(struct.pack("<I", len(data)) + data)
    target.flush()


if __name__ == "__main__":
    if sys.platform == "win32":
        import msvcrt
        for stream in (sys.stdin, sys.stdout):
            msvcrt.setmode(stream.fileno(), os.O_BINARY)
    main(sys.stdin.buffer, sys.stdout.buffer)

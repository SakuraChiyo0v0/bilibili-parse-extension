"""One Native Messaging request per process. Only accept a YouTube video ID."""
import json
import os
from pathlib import Path
import re
import struct
import subprocess
import sys


def send(target, reply):
    data = json.dumps(reply).encode()
    target.write(struct.pack("<I", len(data)) + data)
    target.flush()


def progress_event(line):
    fields = line.split("|")
    if len(fields) == 5 and fields[0] == "PROGRESS" and fields[1].isdigit():
        _, downloaded, total, video, audio = fields
        stage = "audio" if video == "none" else "video" if audio == "none" else "file"
        return dict(type="progress", stage=stage, bytes=int(downloaded),
                    total=int(total) if total.isdigit() else 0)
    if line == "MERGING":
        return dict(type="progress", stage="merge", bytes=0, total=0)


def download(message, target):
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
        "--encoding", "utf-8", "--print", "after_move:FILE|%(filepath)s", "--no-simulate",
        "--match-filter", "!is_live", "-f", "bv*+ba/b", "--merge-output-format", "mkv",
        "-P", str(dest), "-o", "%(title).100s [%(id)s].%(ext)s",
    ]
    # Older extension versions expect exactly one response. Only stream
    # counters on explicit request, never pass through stderr or URLs.
    progress = message.get("progress") is True
    if progress:
        args += [
            "--progress", "--newline", "--progress-delta", "0.25",
            "--progress-template", "download:PROGRESS|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(info.vcodec)s|%(info.acodec)s",
            "--print", "post_process:MERGING",
        ]
    args += ["--", "https://www.youtube.com/watch?v=" + video]
    path = None
    failure = "请确认视频可公开访问，或运行 setup.cmd 更新组件"
    with subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          stderr=subprocess.STDOUT, encoding="utf-8", errors="replace",
                          cwd=folder) as process:
        for line in process.stdout:
            line = line.strip()
            if line.startswith("FILE|"):
                path = Path(line[5:])
            elif "Sign in" in line or "LOGIN_REQUIRED" in line:
                failure = "YouTube 要求单独验证，组件无法使用网页登录状态"
            elif "HTTP Error 403" in line:
                failure = "YouTube 拒绝了本机媒体请求 (403)"
            elif progress:
                event = progress_event(line)
                if event:
                    send(target, event)
    if process.returncode or path is None:
        raise ValueError(failure)
    if path.parent.resolve() != dest.resolve() or not path.is_file() or not path.stat().st_size:
        raise ValueError("无法确认下载文件")
    return path.name


def main(source, target):
    try:
        length, = struct.unpack("<I", source.read(4))
        if length > 512:
            raise ValueError("请求过长")
        name = download(json.loads(source.read(length)), target)
        reply = {"ok": True, "name": name}
    except (ValueError, OSError, struct.error, KeyError, AttributeError, TypeError) as error:
        reply = {"ok": False, "error": str(error)}
    send(target, reply)


if __name__ == "__main__":
    if sys.platform == "win32":
        import msvcrt
        for stream in (sys.stdin, sys.stdout):
            msvcrt.setmode(stream.fileno(), os.O_BINARY)
    main(sys.stdin.buffer, sys.stdout.buffer)

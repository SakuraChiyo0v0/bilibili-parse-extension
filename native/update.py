"""One request per native port. All installation paths come from local setup."""
import hashlib
import io
import json
import os
from pathlib import Path
import re
import stat
import struct
import subprocess
import sys
import tempfile
import urllib.request
from urllib.parse import urlsplit
from zipfile import ZipFile, BadZipFile

REPO = "https://github.com/SakuraChiyo0v0/bilibili-parse-extension"
HOSTS = {"github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com"}
LIMIT = 16 * 1024 * 1024


class UpdateError(Exception):
    pass


def require(condition, message="更新包校验失败，未安装"):
    if not condition:
        raise UpdateError(message)


def version(value):
    require(isinstance(value, str) and re.fullmatch(r"[0-9]{1,5}(\.[0-9]{1,5}){2}", value))
    numbers = tuple(map(int, value.split(".")))
    require(value == ".".join(map(str, numbers)) and any(numbers) and max(numbers) <= 65535)
    return numbers


class ReleaseRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        dest = urlsplit(newurl)
        require(dest.scheme == "https" and dest.netloc in HOSTS, "下载地址异常，已停止更新")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def download(suffix, limit):
    req = urllib.request.Request(REPO + "/releases/" + suffix, headers={
        "User-Agent": "VideoParseReleaseUpdater", "Cache-Control": "no-cache"
    })
    try:
        with urllib.request.build_opener(ReleaseRedirect).open(req, timeout=15) as response:
            require(response.status == 200)
            data = response.read(limit + 1)
    except OSError as error:
        raise UpdateError("无法下载 GitHub 正式版，请稍后重试") from error
    require(0 < len(data) <= limit)
    return data


def checksum(tag=None):
    prefix = "download/v" + tag if tag else "latest/download"
    raw = download(prefix + "/SHA256SUMS.txt", 256)
    match = re.fullmatch(rb"([0-9a-f]{64})  bilibili-parse-extension-v([0-9.]+)\.zip\r?\n?", raw)
    require(match)
    digest, number = (part.decode("ascii") for part in match.groups())
    version(number)
    require(not tag or tag == number)
    return number, digest


def read_package(data, number):
    """Never extract arbitrary archive paths or install the bundled host itself."""
    files, seen = {}, set()
    with ZipFile(io.BytesIO(data)) as archive:
        require(re.fullmatch(rb"[0-9a-f]{40}", archive.comment))
        entries = archive.infolist()
        require(len(entries) <= 512 and sum(i.file_size for i in entries) <= 2 * LIMIT)
        for entry in entries:
            name = entry.filename
            require(name == entry.orig_filename and not stat.S_ISLNK(entry.external_attr >> 16))
            for part in name.removesuffix("/").split("/"):
                require(re.fullmatch(r"[A-Za-z0-9_-][A-Za-z0-9._-]*", part) and not part.endswith("."))
                require(not re.fullmatch(r"(?i)(con|aux|prn|nul|com[0-9]|lpt[0-9])(\..*)?", part))
            require(name.lower() not in seen)
            seen.add(name.lower())
            if not entry.is_dir() and name.startswith("extension/"):
                files[name[len("extension/"):]] = archive.read(entry)
        require("manifest.json" in files)
        manifest = json.loads(files["manifest.json"])
        require(manifest["name"] == "视频解析助手" and manifest["manifest_version"] == 3)
        require(manifest["version"] == number and "key" not in manifest and "update_url" not in manifest)
        required = [manifest["background"]["service_worker"], manifest["action"]["default_popup"],
                    *manifest["icons"].values(), "popup.js", "media.js", "segments.js", "updates.js"]
        for script in manifest["content_scripts"]:
            required.extend(script.get("js", []) + script.get("css", []))
        require(all(files.get(path) for path in required))
        return archive.comment.decode(), files


def package(number, digest):
    filename = f"bilibili-parse-extension-v{number}.zip"
    data = download(f"download/v{number}/{filename}", LIMIT)
    require(hashlib.sha256(data).hexdigest() == digest)
    return read_package(data, number)


def check_permissions(old, new):
    for field in ("permissions", "host_permissions", "optional_permissions", "optional_host_permissions"):
        require(set(new.get(field, [])) <= set(old.get(field, [])), "新版申请新的权限，请查看发布说明后手动更新")
    def matches(manifest):
        return {pattern for script in manifest["content_scripts"] for pattern in script["matches"]}
    require(matches(new) <= matches(old) and new.get("externally_connectable") == old.get("externally_connectable"),
            "新版扩展了访问范围，请查看发布说明后手动更新")


def plain(path):
    return not (path.is_symlink() or getattr(path.lstat(), "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT)


def unchanged(folder, expected):
    visited = set()
    for path in folder.rglob("*"):
        require(plain(path), "扩展目录含链接，请手动更新")
        if not path.is_dir():
            key = path.relative_to(folder).as_posix()
            if key not in expected or path.stat().st_size != len(expected[key]) or path.read_bytes() != expected[key]:
                return False
            visited.add(key)
    return visited == expected.keys()


def replace_folder(root, old, new, installed):
    # Stage beside the extension on the same volume. Keep the old directory for
    # recovery and restore it immediately if Windows blocks the second rename.
    folder = root / "extension"
    with tempfile.TemporaryDirectory(prefix=".video-update-", dir=root) as tmp:
        stage = Path(tmp) / "extension"
        for name, data in new.items():
            path = stage / name
            path.parent.mkdir(exist_ok=True, parents=True)
            with path.open("xb") as output:
                output.write(data)
        require(unchanged(stage, new))
        require(unchanged(folder, old), "检测到本地修改，已保留原目录，请手动更新")
        backup = root / ("extension-backup-v" + installed)
        require(not os.path.lexists(backup), "备份目录已存在，请先检查旧备份")
        folder.rename(backup)
        try:
            stage.rename(folder)
        except OSError:
            backup.rename(folder)
            raise


def fast_forward(root, sha, number, files):
    def git(*args):
        try:
            return subprocess.check_output(
                ["git", "-C", str(root), *args],
                env=dict(os.environ, GIT_TERMINAL_PROMPT="0", GCM_INTERACTIVE="Never"),
                stdin=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=60,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        except (OSError, subprocess.SubprocessError) as error:
            raise UpdateError("Git 无法安全快进，请检查仓库状态与网络后重试") from error

    def clean():
        require(git("symbolic-ref", "--short", "HEAD").strip() == b"main", "请先切回 main 分支")
        require(not git("status", "--porcelain", "--untracked-files=all"),
                "仓库有本地修改，请先保存并提交，未覆盖文件")

    require(git("remote", "get-url", "origin").decode().strip() in (REPO, REPO + ".git"),
            "当前仓库与正式版来源不一致")
    clean()
    tag = "refs/tags/v" + number
    git("fetch", "--no-tags", "--no-recurse-submodules", "origin", tag + ":" + tag,
        "refs/heads/main:refs/remotes/origin/main")
    require(git("rev-parse", tag + "^{commit}").decode().strip() == sha, "标签与安装包不一致")
    archive = git("-c", "core.autocrlf=false", "archive", "--format=zip", sha, "--", "extension")
    require(read_package(archive, number)[1] == files)
    git("merge-base", "--is-ancestor", "HEAD", sha)
    git("merge-base", "--is-ancestor", sha, "origin/main")
    clean()
    git("merge", "--ff-only", "--no-overwrite-ignore", sha)
    require(git("rev-parse", "HEAD").decode().strip() == sha)


def install(config, request):
    root = Path(config["root"])
    folder = root / "extension"
    require(root.resolve() == root and plain(root) and plain(folder) and plain(folder / "manifest.json"))
    repo = root / ".git"
    require(config["git"] == os.path.lexists(repo) and (not config["git"] or repo.is_dir() and plain(repo)),
            "安装目录已改变，请重新配置更新助手")
    old = json.loads((folder / "manifest.json").read_bytes())
    require(old["name"] == "视频解析助手")
    current, target = request["current"], request["version"]
    require(version(target) > version(current), "不能重复安装或降级")
    require(old["version"] in (current, target), "磁盘版本已变化，请先重新加载扩展")
    number, digest = checksum()
    require(number == target and digest == request["digest"], "正式版已变化，请重新检查更新")
    sha, files = package(number, digest)
    check_permissions(old, json.loads(files["manifest.json"]))
    if config["git"]:
        fast_forward(root, sha, number, files)
    elif old["version"] == target:
        require(unchanged(folder, files), "检测到本地修改，已保留原目录")
    else:
        _, previous = package(*checksum(current))
        replace_folder(root, previous, files, current)
    return {"version": number}


def handle(config, request):
    if request == {"op": "probe"}:
        return {"protocol": 1}
    if request == {"op": "check"}:
        number, digest = checksum()
        return {"version": number, "digest": digest}
    require(request.get("op") == "install" and set(request) == {"op", "current", "version", "digest"},
            "无效的更新请求")
    if sys.platform != "win32":
        return install(config, request)
    import msvcrt
    with (Path(__file__).resolve().parents[1] / "update.lock").open("a+b") as lock:
        try:
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        except OSError as error:
            raise UpdateError("另一个更新正在进行，请稍候") from error
        return install(config, request)


def main(origin, source, output):
    try:
        home = Path(__file__).resolve().parent
        config = json.loads((home / "update.json").read_bytes())
        require(origin == config["origin"], "扩展 ID 与更新助手不匹配")
        length, = struct.unpack("<I", source.read(4))
        require(0 < length <= 1024)
        payload = source.read(length)
        require(len(payload) == length)
        message = json.loads(payload)
        require(isinstance(message, dict))
        reply = {"ok": True, **handle(config, message)}
    except UpdateError as error:
        reply = {"ok": False, "error": str(error)}
    except (OSError, ValueError, TypeError, KeyError, BadZipFile, struct.error):
        reply = {"ok": False, "error": "未完成更新，请检查安装目录和文件占用情况"}
    data = json.dumps(reply).encode("utf-8")
    output.write(struct.pack("<I", len(data)) + data)
    output.flush()


if __name__ == "__main__":
    if sys.platform == "win32":
        import msvcrt
        for stream in (sys.stdin, sys.stdout):
            msvcrt.setmode(stream.fileno(), os.O_BINARY)
    main(sys.argv[1] if len(sys.argv) > 1 else "", sys.stdin.buffer, sys.stdout.buffer)

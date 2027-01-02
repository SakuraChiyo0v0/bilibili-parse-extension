"""Check a main checkout. Only the publish job may write to GitHub."""
import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
from zipfile import ZipFile

MANIFEST = "extension/manifest.json"
PACKAGE = ("README.md", "extension", "native")
CODE = ("extension", "native", "install.cmd", ":(exclude,icase)*.md")
SUMS = "SHA256SUMS.txt"
RELEASES = "repos/{owner}/{repo}/releases"
BOT = ("-c", "user.name=github-actions[bot]", "-c",
       "user.email=41898282+github-actions[bot]@users.noreply.github.com")


def git(*args):
    return subprocess.check_output(["git", "-c", "core.autocrlf=false", *args])


def commit(ref):
    return git("rev-parse", "--verify", ref + "^{commit}").decode().strip()


def version(value):
    if not isinstance(value, str) or not re.fullmatch(r"[0-9]{1,5}(\.[0-9]{1,5}){2}", value):
        raise ValueError("版本应为无前导零的 x.y.z")
    parts = tuple(map(int, value.split(".")))
    if value != ".".join(map(str, parts)) or not any(parts) or max(parts) > 65535:
        raise ValueError("版本超出 Chrome 限制，请手动指定新版本")
    return parts


def manifest_version(ref):
    return json.loads(git("show", f"{ref}:{MANIFEST}"))["version"]


def plan(latest):
    base = version(latest.removeprefix("v"))
    if not latest.startswith("v") or latest != "v" + manifest_version("refs/tags/" + latest):
        raise ValueError("正式版标签与清单版本不匹配")
    git("merge-base", "--is-ancestor", "refs/tags/" + latest, "HEAD")
    current = version(manifest_version("HEAD"))
    if current < base:
        raise ValueError("清单版本低于最新正式版")
    if current == base:
        if not git("diff", "--name-only", "refs/tags/" + latest, "HEAD", "--", *CODE):
            return None
        current = (*base[:2], base[2] + 1)
    value = ".".join(map(str, current))
    version(value)  # A patch overflow needs a manual minor or major version.
    return "v" + value


def prepare(tag):
    """Make a local version commit if needed, or resume an interrupted upload."""
    ref = "refs/tags/" + tag
    if git("tag", "--list", tag):
        sha = commit(ref)
        git("merge-base", "--is-ancestor", sha, "HEAD")
        if manifest_version(sha) != tag[1:] or git("diff", "--name-only", sha, "HEAD", "--", *CODE):
            raise ValueError(f"{tag} 已指向不同内容，请手动指定更高版本")
        return sha

    if manifest_version("HEAD") != tag[1:]:
        original = git("show", "HEAD:" + MANIFEST)
        updated, count = re.subn(rb'("version"\s*:\s*")[0-9.]+(")',
                                 rb'\g<1>' + tag[1:].encode() + rb'\2', original)
        if count != 1:
            raise ValueError("无法唯一定位 manifest 版本")
        Path(MANIFEST).write_bytes(updated)
        git(*BOT, "commit", "--only", "-m", f"chore: 发布视频解析助手 {tag}", "--", MANIFEST)
    git(*BOT, "tag", "-a", tag, "-m", f"视频解析助手 {tag}")
    return commit("HEAD")


def package_paths(sha):
    # git archive rejects missing paths on tags predating the installer.
    return (*PACKAGE, "install.cmd") if git("ls-tree", sha, "--", "install.cmd") else PACKAGE


def verify_zip(data, sha, tag):
    entries = git("ls-tree", "-rz", sha, "--", *package_paths(sha)).rstrip(b"\0").split(b"\0")
    files = set()
    for entry in entries:
        meta, path = entry.split(b"\t", 1)
        if not meta.startswith(b"100"):
            raise ValueError("发布包只允许普通文件")
        files.add(path.decode())
    with ZipFile(io.BytesIO(data)) as archive:
        names = [item.filename for item in archive.infolist() if not item.is_dir()]
        if archive.comment != sha.encode() or set(names) != files or len(names) != len(set(names)):
            raise ValueError("发布包与提交或文件清单不匹配")
        for name in names:
            if archive.read(name) != git("show", f"{sha}:{name}"):
                raise ValueError(f"发布包文件不匹配 {name}")
        if json.loads(archive.read(MANIFEST))["version"] != tag[1:]:
            raise ValueError("发布包版本与标签不匹配")


def build_zip(sha, tag):
    package = git("archive", "--format=zip", "-6", sha, "--", *package_paths(sha))
    verify_zip(package, sha, tag)
    return package


def gh(*args, data=None):
    return subprocess.check_output(["gh", *args], input=data)


def api(path, *options, data=None):
    body = json.dumps(data).encode() if data is not None else None
    args = ["--input", "-"] if body is not None else []
    return json.loads(gh("api", path, *options, *args, data=body))


def draft_for(tag, sha):
    pages = api(RELEASES + "?per_page=100", "--paginate", "--slurp")
    matches = [r for page in pages for r in page if r["tag_name"] == tag]
    if not matches:
        return None
    release = matches[0]
    if (len(matches) != 1 or not release["draft"] or release["prerelease"]
            or f"<!-- source {sha} -->" not in (release["body"] or "")):
        raise ValueError(f"{tag} 已有其他发布或草稿，拒绝覆盖")
    return release


def download(asset):
    data = gh("api", f"{RELEASES}/assets/{asset['id']}", "-H", "Accept: application/octet-stream")
    if "sha256:" + hashlib.sha256(data).hexdigest() != asset["digest"]:
        raise ValueError("GitHub 附件摘要不匹配")
    return data


def filename(tag):
    return f"bilibili-parse-extension-{tag}.zip"


def assets(release, sha, package=None):
    """Reuse a verified draft ZIP even if the runner's compressor has changed."""
    tag = release["tag_name"]
    name = filename(tag)
    remote = {asset["name"]: asset for asset in release["assets"]}
    if len(remote) != len(release["assets"]) or remote.keys() - {name, SUMS}:
        raise ValueError("发布包含非预期附件")
    if name in remote:
        package = download(remote[name])
        verify_zip(package, sha, tag)
    if package is None:
        raise ValueError("发布缺少 ZIP")
    digest = hashlib.sha256(package).hexdigest()
    sums = f"{digest}  {name}\n".encode()
    if SUMS in remote and download(remote[SUMS]) != sums:
        raise ValueError("校验文件与 ZIP 不一致")
    missing = {k: v for k, v in [(name, package), (SUMS, sums)] if k not in remote}
    if missing and not release["draft"]:
        raise ValueError("正式版附件不完整")
    print(f"{tag}  {sha}  SHA256 {digest}")
    return missing


def notes(latest, tag, sha):
    url = "https://github.com/" + os.environ["GITHUB_REPOSITORY"]
    changes = git("log", "--format=%s", "--no-merges", f"{latest}..{sha}", "--", *CODE)
    subjects = [s for s in changes.decode().splitlines() if s != f"chore: 发布视频解析助手 {tag}"]
    bullets = "\n".join("- " + s for s in subjects)
    install = ("首次安装请完整解压到固定目录，双击 **install.cmd** 选择 Chrome 或 Edge，按提示加载扩展并开启「自动安装新版」（需 Python 3.10+）。"
               if "install.cmd" in package_paths(sha) else
               "首次安装时，在 Chrome 或 Edge 扩展管理页开启开发者模式，选择「加载已解压的扩展程序」，打开解压后的 extension 文件夹。")
    return f"""## [更新内容]({url}/compare/{latest}...{tag})

{bullets}

## 安装或升级

下载 **{filename(tag)}** 并完整解压，可用附件 SHA256SUMS.txt 校验。
{install}
升级时请保留原加载路径，更新文件后重新加载扩展，再刷新视频页。

请只保存有权下载的内容。详见[使用说明]({url}/blob/{tag}/README.md)。
<!-- source {sha} -->"""


def publish(latest, tag):
    if (os.environ.get("GITHUB_REF") != "refs/heads/main" or os.environ.get("GITHUB_SHA") != commit("HEAD")
            or os.environ.get("EXPECTED_TAG") != tag or git("status", "--porcelain")):
        raise ValueError("工作区、提交或版本与测试结果不一致")
    sha = prepare(tag)
    package = build_zip(sha, tag)
    draft = draft_for(tag, sha)
    # Never force either ref. A concurrent push to main must reject the entire update.
    git("push", "--atomic", "origin", "HEAD:refs/heads/main", f"refs/tags/{tag}:refs/tags/{tag}")
    if not draft:
        draft = api(RELEASES, data=dict(tag_name=tag, target_commitish=sha, name=f"视频解析助手 {tag}",
                                        body=notes(latest, tag, sha), draft=True))
    with tempfile.TemporaryDirectory() as folder:
        for name, data in assets(draft, sha, package).items():
            path = Path(folder) / name
            path.write_bytes(data)
            gh("release", "upload", tag, str(path))
    path = f"{RELEASES}/{draft['id']}"
    if assets(api(path), sha):
        raise ValueError("草稿附件不完整")
    api(path, "--method", "PATCH", data=dict(draft=False, make_latest="true"))
    public = api(RELEASES + "/latest")
    if public["id"] != draft["id"] or public["draft"] or public["prerelease"] or public["tag_name"] != tag:
        raise ValueError("正式版状态异常")
    assets(public, sha)
    print(public["html_url"])


def run(write):
    if api("repos/{owner}/{repo}/git/ref/heads/main")["object"]["sha"] != commit("HEAD"):
        print("main 已更新，跳过过期任务")
        return
    release = api(RELEASES + "/latest")
    latest = release["tag_name"]
    tag = plan(latest)
    if not write:
        build_zip(commit("HEAD"), "v" + manifest_version("HEAD"))
    if not tag:
        assets(release, commit("refs/tags/" + latest))
        print(f"插件内容与 {latest} 一致，跳过发布")
    elif write:
        publish(latest, tag)
    else:
        print(f"计划发布 {tag}")
        if "GITHUB_OUTPUT" in os.environ:
            with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
                print(f"tag={tag}", file=output)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--publish", action="store_true")
    run(parser.parse_args().publish)

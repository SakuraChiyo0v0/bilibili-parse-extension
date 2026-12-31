"""Offline updater tests. All installs and Git remotes live in temporary folders."""
import hashlib
import io
import json
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "native"))
import update


def contents(number):
    manifest = json.loads((ROOT / "extension/manifest.json").read_bytes())
    paths = [manifest["background"]["service_worker"], manifest["action"]["default_popup"],
             *manifest["icons"].values(), "popup.js", "media.js", "segments.js", "updates.js"]
    for script in manifest["content_scripts"]:
        paths.extend(script["js"] + script["css"])
    return {**{name: b"fixture" for name in paths},
            "manifest.json": json.dumps(dict(manifest, version=number)).encode()}


def archive(files, sha="b" * 40):
    output = io.BytesIO()
    with ZipFile(output, "w") as package:
        package.comment = sha.encode()
        package.writestr("native/update.py", "not installed")
        for name, data in files.items():
            package.writestr("extension/" + name, data)
    return output.getvalue()


class UpdateTests(unittest.TestCase):
    @staticmethod
    def cleanup(tmp):
        try:
            tmp.cleanup()
        except PermissionError:
            # Windows may still have the last Git subprocess's directory open.
            time.sleep(0.5)
            tmp.cleanup()

    def setUp(self):
        (ROOT / "work").mkdir(exist_ok=True)
        tmp = tempfile.TemporaryDirectory(dir=ROOT / "work", prefix="update-test-")
        self.addCleanup(self.cleanup, tmp)
        self.base = Path(tmp.name)
        self.root = self.base / "video parse"
        self.extension = self.root / "extension"
        self.config = dict(root=str(self.root), git=False, origin="chrome-extension://" + "a" * 32 + "/")
        self.old = contents("1.3.3")
        self.new = contents("1.4.0")
        self.new["popup.js"] = b"new popup"
        self.new["extra.js"] = b"new script"
        self.packages = {"1.3.3": archive(self.old), "1.4.0": archive(self.new)}
        self.write(self.old)
        self.enterContext(patch.object(update, "download", self.download))

    def write(self, files):
        for name, data in files.items():
            target = self.extension / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)

    def download(self, suffix, limit):
        for number, package in self.packages.items():
            prefix = f"download/v{number}/"
            name = f"bilibili-parse-extension-v{number}.zip"
            if suffix == prefix + name:
                return package
            if suffix == prefix + "SHA256SUMS.txt" or number == "1.4.0" and suffix == "latest/download/SHA256SUMS.txt":
                return (hashlib.sha256(package).hexdigest() + "  " + name + "\n").encode()
        self.fail("Unexpected URL")

    def request(self):
        return dict(op="install", current="1.3.3", version="1.4.0",
                    digest=hashlib.sha256(self.packages["1.4.0"]).hexdigest())

    def test_zip_backup_repair_and_retry(self):
        self.assertEqual(update.install(self.config, self.request()), {"version": "1.4.0"})
        self.assertTrue(update.unchanged(self.extension, self.new))
        self.assertTrue(update.unchanged(self.root / "extension-backup-v1.3.3", self.old))
        self.assertFalse((self.root / "native").exists())
        # The previous popup may have closed between installing and reloading.
        self.assertEqual(update.install(self.config, self.request()), {"version": "1.4.0"})
        (self.extension / "popup.js").write_bytes(b"edited")
        with self.assertRaisesRegex(update.UpdateError, "本地修改"):
            update.install(self.config, self.request())

    def test_modified_files_and_blocked_rename_leave_the_original_intact(self):
        custom = self.extension / "my-notes"
        custom.write_bytes(b"keep")
        with self.assertRaisesRegex(update.UpdateError, "本地修改"):
            update.install(self.config, self.request())
        self.assertEqual(custom.read_bytes(), b"keep")
        custom.unlink()
        rename = Path.rename

        def blocked(path, target):
            if path.parent.name.startswith(".video-update-"):
                raise PermissionError("locked")
            return rename(path, target)

        with patch.object(Path, "rename", blocked), self.assertRaises(PermissionError):
            update.install(self.config, self.request())
        self.assertTrue(update.unchanged(self.extension, self.old))

    def test_checksum_changed_release_and_downgrade(self):
        for changes in [dict(version="1.3.2"), dict(version="2.0.0"), dict(digest="0" * 64)]:
            with self.assertRaises(update.UpdateError):
                update.install(self.config, {**self.request(), **changes})
        with patch.object(self, "packages", {"1.4.0": b"modified"}):
            with self.assertRaisesRegex(update.UpdateError, "校验"):
                update.package("1.4.0", "0" * 64)
        self.assertTrue(update.unchanged(self.extension, self.old))

    def test_package_paths_manifest_and_permissions(self):
        for bad in ("../escape", "IconS/icon16.png", "/outside", "aux.js", "one:stream"):
            with self.subTest(path=bad), self.assertRaises(update.UpdateError):
                update.read_package(archive({**self.new, bad: b"bad"}), "1.4.0")
        # zipfile normalizes backslashes on Windows while writing the sample.
        unsafe = archive(self.new).replace(b"icons/icon16.png", b"icons\\icon16.png")
        with self.assertRaises(update.UpdateError):
            update.read_package(unsafe, "1.4.0")
        manifest = json.loads(self.new["manifest.json"])
        manifest["host_permissions"].append("https://example.com/*")
        self.new["manifest.json"] = json.dumps(manifest).encode()
        self.packages["1.4.0"] = archive(self.new)
        with self.assertRaisesRegex(update.UpdateError, "权限"):
            update.install(self.config, self.request())
        self.assertTrue(update.unchanged(self.extension, self.old))

    def test_only_bound_origin_and_allowlisted_operations(self):
        (self.base / "update.json").write_text(json.dumps(self.config))
        def call(origin, payload):
            raw = json.dumps(payload).encode()
            source = io.BytesIO(struct.pack("<I", len(raw)) + raw)
            output = io.BytesIO()
            with patch.object(update, "__file__", str(self.base / "host.py")):
                update.main(origin, source, output)
            response = output.getvalue()
            self.assertEqual(struct.unpack("<I", response[:4])[0], len(response)-4)
            return json.loads(response[4:])

        origin = self.config["origin"]
        self.assertFalse(call("https://example.com/", {"op": "probe"})["ok"])
        self.assertEqual(call(origin, {"op": "probe"}), {"ok": True, "protocol": 1})
        self.assertEqual(call(origin, {"op": "check"})["version"], "1.4.0")
        for extra in ("url", "folder", "command"):
            self.assertFalse(call(origin, {**self.request(), extra: "ignored"})["ok"])

    def test_git_fast_forward_only(self):
        remote = self.base / "origin.git"
        self.config["git"] = True
        def git(*args):
            return subprocess.check_output(["git", "-C", str(self.root), *args]).decode().strip()

        git("init", "-q", "-b", "main")
        git("config", "user.name", "Test")
        git("config", "user.email", "test@example.org")
        git("config", "core.autocrlf", "false")
        git("add", ".")
        git("commit", "-qm", "old")
        old = git("rev-parse", "HEAD")
        git("init", "-q", "--bare", "-b", "main", str(remote))
        git("remote", "add", "origin", remote.as_posix())
        self.write(self.new)
        git("add", ".")
        git("commit", "-qm", "next")
        new = git("rev-parse", "HEAD")
        git("tag", "-a", "v1.4.0", "-m", "new")
        git("push", "-q", "origin", "main", "--tags")
        self.packages["1.4.0"] = archive(self.new, new)
        git("switch", "-qc", "other", old)
        git("branch", "-f", "main", old)
        self.assertEqual(git("remote", "get-url", "origin"), remote.as_posix())
        with patch.object(update, "REPO", remote.as_posix()):
            with self.assertRaisesRegex(update.UpdateError, "main"):
                update.install(self.config, self.request())
            git("switch", "-q", "main")
            custom = self.root / "notes.txt"
            custom.write_text("local edit")
            with self.assertRaisesRegex(update.UpdateError, "本地修改"):
                update.install(self.config, self.request())
            self.assertEqual(git("rev-parse", "HEAD"), old)
            custom.unlink()
            update.install(self.config, self.request())
            self.assertEqual(git("rev-parse", "HEAD"), new)
            self.assertEqual(git("status", "--porcelain"), "")


if __name__ == "__main__":
    unittest.main()

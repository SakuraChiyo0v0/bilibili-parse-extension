"""Exercise real Git pushes against an isolated local remote. No GitHub credentials needed."""
import hashlib
from io import BytesIO
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch
from zipfile import ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / ".github/scripts"))
import release
from release import git, commit, MANIFEST, RELEASES, SUMS


class ReleaseTests(unittest.TestCase):
    @staticmethod
    def cleanup_repo(tmp):
        # Windows can briefly keep a handle on .git after the last Git command.
        try:
            tmp.cleanup()
        except PermissionError:
            time.sleep(0.5)
            tmp.cleanup()

    def setUp(self):
        root = Path.cwd()
        (root / "work").mkdir(exist_ok=True)
        tmp = tempfile.TemporaryDirectory(prefix="release-test-", dir=root / "work")
        self.addCleanup(self.cleanup_repo, tmp)
        self.addCleanup(os.chdir, root)
        os.chdir(tmp.name)
        env = dict(os.environ, GITHUB_REF="refs/heads/main", GITHUB_REPOSITORY="example/test",
                   GITHUB_OUTPUT=str(Path.cwd() / "output"))
        self.enterContext(patch.object(os, "environ", env))
        self.enterContext(patch.object(release, "gh", self.github))
        git("init", "-q", "--bare", "-b", "main", "remote.git")
        Path("repo").mkdir()
        os.chdir("repo")
        git("init", "-q", "-b", "main")
        git("config", "user.name", "Test")
        git("config", "user.email", "test@example.org")
        git("remote", "add", "origin", "../remote.git")
        Path("extension").mkdir()
        Path("native").mkdir()
        Path("README.md").write_text("README")
        Path("native/host.py").write_text("# host")
        Path("extension/media.js").write_text("// media")
        Path(MANIFEST).write_text('{"manifest_version":3, "version": "1.3.1"}\n')
        self.save()
        git("tag", "-a", "v1.3.1", "-m", "baseline")
        git("push", "-q", "origin", "main", "--tags")
        self.latest = {"tag_name": "v1.3.1"}
        self.draft = None
        self.files = {}

    def save(self):
        git("add", ".")
        git("commit", "-qm", "change")
        os.environ["GITHUB_SHA"] = commit("HEAD")

    def remote(self, ref="main"):
        return git("--git-dir=../remote.git", "rev-parse", ref + "^{commit}").decode().strip()

    def github(self, *args, data=None):
        if args[:2] == ("release", "upload"):
            path = Path(args[-1])
            self.assertTrue(self.draft["draft"])
            self.assertEqual(args[2], self.draft["tag_name"])
            self.assertNotIn(path.name, self.files)
            content = self.files[path.name] = path.read_bytes()
            self.draft["assets"].append(dict(name=path.name, id=path.name,
                                             digest="sha256:" + hashlib.sha256(content).hexdigest()))
            return b""
        self.assertEqual(args[0], "api")
        path = args[1]
        if path.endswith("/git/ref/heads/main"):
            return json.dumps({"object": {"sha": self.remote()}})
        if path == RELEASES + "/latest":
            return json.dumps(self.latest)
        if path.startswith(RELEASES + "?"):
            return json.dumps([[self.draft] if self.draft else []])
        if path.startswith(RELEASES + "/assets/"):
            return self.files[path.split("/")[-1]]
        if path == RELEASES:
            self.assertIsNone(self.draft)
            self.draft = dict(json.loads(data), id=1, assets=[], prerelease=False, html_url="local")
            self.assertEqual(self.remote(self.draft["tag_name"]), self.draft["target_commitish"])
        else:
            self.assertEqual(path, RELEASES + "/1")
            if data:
                self.assertEqual(json.loads(data), dict(draft=False, make_latest="true"))
                self.assertEqual(len(self.files), 2)
                self.draft["draft"] = False
                self.latest = self.draft
        return json.dumps(self.draft)

    def test_auto_patch_publish_and_repeat(self):
        Path("extension/media.js").write_text("// new")
        self.save()
        git("push", "-q", "origin", "main")
        before = self.remote()
        release.run(False)
        self.assertEqual(Path(os.environ["GITHUB_OUTPUT"]).read_text(), "tag=v1.3.2\n")
        self.assertEqual(self.remote(), before)
        os.environ["EXPECTED_TAG"] = "v1.3.2"
        release.run(True)
        self.assertEqual(commit("HEAD^"), before)
        self.assertEqual(self.remote(), self.remote("v1.3.2"))
        self.assertEqual(git("cat-file", "-t", "v1.3.2"), b"tag\n")
        self.assertEqual(git("diff", "--name-only", before, "HEAD").decode().strip(), MANIFEST)
        self.assertEqual(Path(MANIFEST).read_text(), '{"manifest_version":3, "version": "1.3.2"}\n')
        package = self.files[release.filename("v1.3.2")]
        with ZipFile(BytesIO(package)) as archive:
            self.assertEqual(archive.comment.decode(), self.remote())
            self.assertEqual(archive.read("extension/media.js"), b"// new")
        release.run(False)
        self.assertIsNone(release.plan("v1.3.2"))
        self.files[SUMS] = b"broken"
        with self.assertRaisesRegex(ValueError, "摘要"):
            release.run(False)

    def test_installer_depends_on_target_commit(self):
        installer = Path("install.cmd")
        installer.write_bytes(b"@echo off\n")
        self.save()
        self.assertEqual(release.plan("v1.3.1"), "v1.3.2")
        sha = release.prepare("v1.3.2")
        installer.unlink()
        for tag, target, present in (("v1.3.1", commit("v1.3.1"), False), ("v1.3.2", sha, True)):
            with ZipFile(BytesIO(release.build_zip(target, tag))) as archive:
                self.assertEqual("install.cmd" in archive.namelist(), present)
            self.assertEqual("install.cmd" in release.notes("v1.3.1", tag, target), present)

    def test_manual_version_and_resume(self):
        Path(MANIFEST).write_text('{"version":"2.0.0"}')
        self.save()
        git("push", "-q", "origin", "main")
        os.environ["EXPECTED_TAG"] = "v2.0.0"
        upload = self.github

        def fail_on_checksum(*args, **kwargs):
            if args[0] == "release" and Path(args[-1]).name == SUMS:
                raise ConnectionError()
            return upload(*args, **kwargs)

        with patch.object(release, "gh", fail_on_checksum), self.assertRaises(ConnectionError):
            release.run(True)
        self.assertTrue(self.draft["draft"])
        self.assertEqual(list(self.files), [release.filename("v2.0.0")])
        self.assertEqual(self.remote("v2.0.0"), os.environ["GITHUB_SHA"])
        release.run(True)
        self.assertEqual(self.latest["tag_name"], "v2.0.0")
        self.assertEqual(self.remote(), os.environ["GITHUB_SHA"])

    def test_only_runtime_changes_count(self):
        for path in ("README.md", "native/README.md", "tests/test.py", ".github/workflows/test.yml"):
            Path(path).parent.mkdir(parents=True, exist_ok=True)
            Path(path).write_text("update")
        self.save()
        self.assertIsNone(release.plan("v1.3.1"))
        Path("native/host.py").write_text("# updated")
        self.save()
        self.assertEqual(release.plan("v1.3.1"), "v1.3.2")
        git("tag", "v1.3.2", "HEAD^")
        with self.assertRaisesRegex(ValueError, "已指向不同内容"):
            release.prepare("v1.3.2")

    def test_version_guards(self):
        for value in ("1.03.0", "1.2.3.4", "0.0.0", "1.2.65536", "v1.2.3", "1.2.3\n"):
            with self.subTest(value=value), self.assertRaises(ValueError):
                release.version(value)
        Path(MANIFEST).write_text('{"version":"1.3.0"}')
        self.save()
        with self.assertRaisesRegex(ValueError, "低于"):
            release.plan("v1.3.1")
        Path(MANIFEST).write_text('{"version":"1.3.65535"}')
        self.save()
        git("tag", "v1.3.65535")
        Path("extension/media.js").write_text("// changed")
        self.save()
        with self.assertRaisesRegex(ValueError, "超出"):
            release.plan("v1.3.65535")

    def test_concurrent_main_push_rejects_tag_too(self):
        Path("native/host.py").write_text("# first")
        self.save()
        first = commit("HEAD")
        Path("native/host.py").write_text("# second")
        self.save()
        git("push", "-q", "origin", "main")
        newest = self.remote()
        git("checkout", "-q", "--detach", first)
        os.environ.update(GITHUB_SHA=first, EXPECTED_TAG="v1.3.2")
        release.run(True)
        self.assertFalse(git("tag", "--list", "v1.3.2"))
        with self.assertRaises(subprocess.CalledProcessError):
            release.publish("v1.3.1", "v1.3.2")
        self.assertEqual(self.remote(), newest)
        self.assertFalse(git("--git-dir=../remote.git", "tag", "--list", "v1.3.2"))
        self.assertIsNone(self.draft)


if __name__ == "__main__":
    unittest.main()

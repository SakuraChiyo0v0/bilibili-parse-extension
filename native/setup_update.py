"""Register the standalone updater for this unpacked extension and Windows user."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import sys
import winreg

NAME = "com.sakurachiyo.video_update"
BROWSERS = {"chrome": r"Google\Chrome", "edge": r"Microsoft\Edge"}


def extension_id(folder):
    # Chromium uses the Windows directory path when there is no manifest key.
    path = str(folder.resolve())
    digest = hashlib.sha256((path[0].upper() + path[1:]).encode("utf-16-le")).hexdigest()
    return digest[:32].translate(str.maketrans("0123456789abcdef", "abcdefghijklmnop"))


def register(browser, remove):
    project = Path(__file__).resolve().parents[1]
    key = rf"Software\{BROWSERS[browser]}\NativeMessagingHosts\{NAME}"
    home = Path(os.environ["LOCALAPPDATA"]) / NAME / browser
    manifest = home / "host.json"
    try:
        existing = Path(winreg.QueryValue(winreg.HKEY_CURRENT_USER, key))
    except FileNotFoundError:
        existing = None
    if existing and existing != manifest:
        sys.exit("Another updater is registered. No changes made.")
    if remove:
        if existing:
            winreg.DeleteKey(winreg.HKEY_CURRENT_USER, key)
        print("Unregistered. Local files remain at", home)
        return

    extension = project / "extension"
    info = json.loads((extension / "manifest.json").read_bytes())
    if info.get("name") != "视频解析助手" or "key" in info or not (extension / "updates.js").is_file():
        sys.exit("Run setup from the extracted Video Parse extension package.")
    origin = "chrome-extension://" + extension_id(extension) + "/"
    config = home / "update.json"
    if existing and json.loads(config.read_bytes()).get("origin") != origin:
        sys.exit("A different folder is registered. Unregister it before changing folders.")
    home.mkdir(parents=True, exist_ok=True)
    launcher = home / "run.cmd"
    python = sys.executable.replace("%", "%%")
    files = {
        "update.py": Path(__file__).with_name("update.py").read_bytes(),
        "run.cmd": (f'@echo off\r\nchcp 65001 >nul\r\n"{python}" -I -B "%~dp0update.py" "%~1"\r\n').encode(),
        "update.json": json.dumps({"root": str(project), "origin": origin,
                                   "git": (project / ".git").exists()}).encode(),
        "host.json": json.dumps({"name": NAME, "type": "stdio", "path": str(launcher),
                                 "description": "Video Parse updater", "allowed_origins": [origin]}).encode()
    }
    for name, data in files.items():
        path = home / name
        temp = home / (name + ".new")
        with temp.open("xb") as stream:
            stream.write(data)
        temp.replace(path)
    winreg.SetValue(winreg.HKEY_CURRENT_USER, key, winreg.REG_SZ, str(manifest))
    print("Registered for", browser, origin, "at", home)


if __name__ == "__main__":
    if sys.version_info < (3, 10):
        sys.exit("Python 3.10+ required.")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--browser", choices=BROWSERS)
    parser.add_argument("--remove", action="store_true")
    args = parser.parse_args()
    browser = args.browser or {"1": "chrome", "2": "edge"}.get(input("Browser [1 Chrome / 2 Edge]: ").strip())
    if not browser:
        sys.exit("Unknown browser.")
    register(browser, args.remove)

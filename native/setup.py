"""Opt-in Windows native host, installed only for the current browser user."""
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import winreg

NAME = "com.sakurachiyo.video_download"
ROOT = Path(os.environ["LOCALAPPDATA"]) / NAME


def install(browser, extension, remove):
    key = rf"Software\{browser}\NativeMessagingHosts\{NAME}"
    folder = ROOT / browser.split("\\")[-1]
    manifest = folder / "host.json"
    try:
        current = winreg.QueryValue(winreg.HKEY_CURRENT_USER, key)
    except FileNotFoundError:
        current = None
    if current and Path(current) != manifest:
        sys.exit("Another installation is registered. No changes made.")
    if remove:
        if current:
            winreg.DeleteKey(winreg.HKEY_CURRENT_USER, key)
        print("Unregistered. Local files remain at", folder)
        return

    if not re.fullmatch("[a-p]{32}", extension):
        sys.exit("Invalid extension ID.")
    node = shutil.which("node.exe")
    if not node or int(subprocess.check_output([node, "-p", "process.versions.node.split('.')[0]"])) < 22:
        sys.exit("Install Node.js 22+ first.")
    folder.mkdir(parents=True, exist_ok=True)
    subprocess.run([sys.executable, "-I", "-m", "venv", str(folder / "env")], check=True)
    python = folder / "env/Scripts/python.exe"
    subprocess.run([python, "-I", "-m", "pip", "install", "-U", "yt-dlp[default]", "imageio-ffmpeg"], check=True)
    probe = "import imageio_ffmpeg; print(imageio_ffmpeg.get_ffmpeg_exe())"
    ffmpeg = subprocess.check_output([python, "-I", "-c", probe], text=True).strip()
    shutil.copy2(ffmpeg, folder / "ffmpeg.exe")
    shutil.copy2(Path(__file__).with_name("host.py"), folder / "host.py")
    (folder / "runtime.json").write_text(json.dumps({"node": node}), encoding="utf-8")
    launcher = folder / "host.cmd"
    launcher.write_bytes(b'@echo off\r\n"%~dp0env\\Scripts\\python.exe" -I "%~dp0host.py"\r\n')
    manifest.write_text(json.dumps({
        "name": NAME, "description": "YouTube video download", "type": "stdio",
        "path": str(launcher), "allowed_origins": [f"chrome-extension://{extension}/"]
    }), encoding="utf-8")
    winreg.SetValue(winreg.HKEY_CURRENT_USER, key, winreg.REG_SZ, str(manifest))
    print("Registered for", extension, "at", folder)


if __name__ == "__main__":
    if sys.version_info < (3, 10):
        sys.exit("Python 3.10+ required.")
    target = input("Browser [1 Chrome / 2 Edge]: ").strip()
    browser = {"1": r"Google\Chrome", "2": r"Microsoft\Edge"}.get(target)
    if not browser:
        sys.exit("Unknown browser.")
    remove = "--remove" in sys.argv
    install(browser, "" if remove else input("Extension ID: ").strip(), remove)

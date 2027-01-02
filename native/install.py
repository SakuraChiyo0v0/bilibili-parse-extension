"""Interactive Windows setup for the unpacked extension."""
from pathlib import Path
import runpy
import sys


def main():
    if sys.version_info < (3, 10):
        sys.exit("请安装 Python 3.10 或更高版本。")
    root = Path(__file__).resolve().parents[1]
    print("视频解析助手安装向导")
    print("请先将整个 ZIP 解压到固定目录，安装后不要移动或删除该目录。")
    print("如果已经加载过扩展，请从原目录运行本程序。")
    choice = input("请选择浏览器 [1] Chrome  [2] Edge：").strip()
    browser = {"1": "chrome", "2": "edge"}.get(choice)
    if not browser:
        sys.exit("请选择 1 或 2。已取消安装。")

    # Isolated Python (-I) excludes the script directory from module lookup.
    try:
        setup = runpy.run_path(str(root / "native" / "setup_update.py"))
        setup["register"](browser, False)
    except (OSError, ValueError, SystemExit) as exc:
        sys.exit(f"更新助手注册失败，请确认已完整解压并使用原安装目录。\n{exc}")

    print("\n更新助手已注册。请在所选浏览器中完成以下步骤：")
    print(f"1. 在地址栏输入 {browser}://extensions/ 并打开「开发者模式」。")
    print("2. 首次安装请选择「加载已解压的扩展程序」，选择以下文件夹：")
    print(f"   {root / 'extension'}")
    print("   已有用户请直接在「视频解析助手」卡片上点「重新加载」，再刷新视频页。")
    print("3. 打开「视频解析助手」的扩展设置，开启「自动安装新版」。")


if __name__ == "__main__":
    main()

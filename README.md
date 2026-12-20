# B站视频解析助手（Chrome / Edge 扩展）

在 B 站视频下方工具栏加一个「解析」按钮：

- **单击**：直接复制链接（默认复制「完整视频直链 MP4，含声音」，可在扩展弹窗里改成视频流 / 音频流 / 页面链接 / 封面）。
- **右键 或 双击**：弹出详细菜单，可复制页面链接、标题+链接、封面图片链接、各清晰度/编码的视频流（无声）、各码率纯音频流、MP4 合并直链。

## 安装

1. 打开 `chrome://extensions`（Edge 为 `edge://extensions`），开启右上角「开发者模式」。
2. 点「加载已解压的扩展程序」，选择本目录下的 `extension` 文件夹。
3. 打开任意 B 站视频页（`https://www.bilibili.com/video/BV...`）或番剧播放页（`.../bangumi/play/ep...`），视频下方工具栏右侧（举报 / 记笔记旁边）出现「解析」按钮。

如果已经装过旧版，在扩展管理页点一下「刷新」按钮，或删除后重新加载。

## 设置

点击浏览器工具栏里的扩展图标：

- 单击复制的链接类型（默认 MP4 直链）
- 视频流编码偏好（自动 / H.264 / HEVC / AV1）
- 是否显示复制提示

## 使用提示

- 复制到的直链**有效期约 2 小时**，过期后需要重新解析。
- 直链下载需要带请求头 `Referer: https://www.bilibili.com`，否则会 403。用 `curl` 下载示例：

  ```bash
  curl -H "Referer: https://www.bilibili.com" -H "User-Agent: Mozilla/5.0" -o video.mp4 "<粘贴的直链>"
  ```

  或用 IDM / NDM / Motrix 等下载工具，并在其「Referer」里填 `https://www.bilibili.com`。
## 为什么「合并直链」只有 720P

菜单里的「音视频合并直链」用的是 B 站的 `durl` 老接口（`fnval=1&platform=html5`），**这个接口的清晰度上限就是 720P**，即使登录且开了大会员也不会更高——实测同一视频、已登录大会员账号下，DASH 能拿到 1080P 高码率，而 `durl` 仍然只返回 720P。把 `qn` 改成 80 / 112 / 127 结果一样，`accept_quality` 里压根只有 64 和 16。

这是 B 站对老接口的限制，不是插件的 bug，也不是账号问题。要更高清晰度只有两条路：

1. **用「视频流」+「纯音频流」自己合并**（菜单里已经分好组），画质和码率都更高：

  ```bash
  curl -H "Referer: https://www.bilibili.com" -o video.m4s "<视频流直链>"
  curl -H "Referer: https://www.bilibili.com" -o audio.m4s "<音频流直链>"
  ffmpeg -i video.m4s -i audio.m4s -c copy out.mp4
  ```

2. 或者接受 720P 的合并直链，直接能播能听，省事。

## 清晰度与账号的关系

- 未登录：DASH 只给到 480P / 360P。
- 已登录：1080P 高清；开通大会员后才有 1080P 高码率、4K、HDR、杜比等。
- 合并直链不受此影响，永远最高 720P。
- 付费、试看、地区限制的视频无法解析。

## 文件结构

```
extension/
  manifest.json   MV3 配置
  content.js      页面按钮、解析逻辑、详细菜单
  content.css     按钮与菜单样式
  background.js   请求 B 站 API 的兜底通道
  popup.html/js   设置面板
  icons/          16/32/48/128 图标
```

## 原理

直接调用 B 站自己的接口，不需要任何第三方服务，账号数据也不会外传：

- `x/web-interface/view`：视频信息、封面、分 P
- `x/player/playurl?fnval=4048`：DASH 视频流 / 音频流
- `x/player/playurl?fnval=1&platform=html5`：带声音的 MP4 直链
- `pgc/view/web/season` + `pgc/player/web/playurl`：番剧 / 影视

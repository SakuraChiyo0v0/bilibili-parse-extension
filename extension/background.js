importScripts('media.js');
async function handle(msg, sender) {
  const page = new URL(sender.url);
  const site = ({ 'www.bilibili.com': 'bili', 'www.youtube.com': 'youtube', 'www.douyin.com': 'douyin' })[page.hostname];
  if (!site || !sender.tab || sender.frameId !== 0 || page.protocol !== 'https:') throw new Error('无效页面');
  if (msg.type === 'biliFetch' && site === 'bili' && new URL(msg.url).origin === 'https://api.bilibili.com') {
    const res = await fetch(msg.url, { credentials: 'include', signal: AbortSignal.timeout(12000), headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.json();
  }
  if (msg.type === 'player' && site !== 'bili') {
    const [frame] = await chrome.scripting.executeScript({
      target: { tabId: sender.tab.id }, world: 'MAIN',
      func: Media.readPlayer, args: [site, msg.id || '', msg.index ?? -1, msg.src || '']
    });
    if (!frame?.result) throw new Error('播放器正在切换，请稍后重试');
    if (site === 'youtube') {
      frame.result.localEnabled = await chrome.permissions.contains({ permissions: ['nativeMessaging'] });
    }
    return frame.result;
  }
  if (msg.type === 'localDownload' && site === 'youtube') {
    const tab = await chrome.tabs.get(sender.tab.id);
    if (!tab.url || new URL(tab.url).origin !== page.origin || !msg.id || Media.youtubeId(new URL(tab.url)) !== msg.id) {
      throw new Error('当前视频已切换，请重新解析');
    }
    if (!await chrome.permissions.contains({ permissions: ['nativeMessaging'] })) {
      throw new Error('请先在扩展设置中启用本机下载');
    }
    let reply;
    try {
      reply = await chrome.runtime.sendNativeMessage('com.sakurachiyo.video_download', { id: msg.id });
    } catch (err) {
      if (/native messaging host not found/i.test(err.message)) {
        throw new Error('找不到本机组件。请运行 native/setup.cmd，并填入扩展设置里的 ID');
      }
      if (/access to the specified native messaging host is forbidden/i.test(err.message)) {
        throw new Error('本机组件与扩展 ID 不匹配，请用当前 ID 重新运行 native/setup.cmd');
      }
      throw err;
    }
    if (!reply?.ok) throw new Error(reply?.error || '本机下载失败');
    return reply.name;
  }
  if (msg.type === 'download' && site !== 'bili') {
    const url = Media.safeMedia(site, msg.url);
    if (!url || !['mp4', 'webm', 'm4a'].includes(msg.ext)) throw new Error('不支持此媒体地址');
    return chrome.downloads.download({
      url, filename: Media.filename(msg.title, msg.label, msg.ext), conflictAction: 'uniquify'
    });
  }
  throw new Error('不支持的操作');
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  handle(msg, sender)
    .then(data => sendResponse({ ok: true, data }))
    .catch(err => sendResponse({ ok: false, error: err.message }));
  return true;
});

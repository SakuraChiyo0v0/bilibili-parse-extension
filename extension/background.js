importScripts('media.js');
chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.get({ singleClickMode: 'mp4', preferCodec: 'auto', showToast: true }, (cur) => {
    chrome.storage.local.set(cur);
  });
});

async function handle(msg, sender) {
  const page = new URL(sender.url);
  const site = ({ 'www.bilibili.com': 'bili', 'www.youtube.com': 'youtube', 'www.douyin.com': 'douyin' })[page.hostname];
  if (!site || !sender.tab || sender.frameId !== 0 || page.protocol !== 'https:') throw new Error('无效页面');
  if (msg.type === 'biliFetch' && site === 'bili' && new URL(msg.url).origin === 'https://api.bilibili.com') {
    const res = await fetch(msg.url, { credentials: 'include', headers: { Accept: 'application/json' } });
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
    const reply = await chrome.runtime.sendNativeMessage('com.sakurachiyo.video_download', { id: msg.id });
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

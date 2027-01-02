importScripts('media.js', 'segments.js', 'updates.js');
let nativeDownloads = 0;
Updates.start(() => nativeDownloads > 0);

async function localDownloadEnabled() {
  const { nativeDownload = true } = await chrome.storage.local.get('nativeDownload');
  return nativeDownload && await chrome.permissions.contains({ permissions: ['nativeMessaging'] });
}
// Progress is scoped to the initiating document and request. Never send a
// media URL, download history or native command output back as progress.
function notifyProgress(sender, token, progress) {
  if (!token) return;
  return chrome.tabs.sendMessage(sender.tab.id, { type: 'saveProgress', token, ...progress },
    { documentId: sender.documentId, frameId: 0 }).catch(() => false);
}

async function followBrowserDownload(id, sender, token) {
  if (!token) return id;
  for (;;) {
    const [file] = await chrome.downloads.search({ id });
    if (!file) throw new Error('下载记录已移除');
    if (file.state === 'complete') return {name:file.filename?.split(/[\\/]/).pop()};
    if (file.state === 'interrupted') {
      if (file.error === 'USER_CANCELED') return { cancelled: true };
      throw new Error('浏览器下载中断（' + (file.error || '请查看下载列表') + '）');
    }
    const attached = await notifyProgress(sender, token, { stage: file.paused ? 'paused' : 'browser',
      bytes: file.bytesReceived, total: file.totalBytes });
    if (!attached) return id; // The initiating page closed. Chrome owns the download.
    await new Promise(resolve => setTimeout(resolve, 600));
  }
}

function nativeDownload(msg, sender) {
  return new Promise((resolve, reject) => {
    const port = chrome.runtime.connectNative('com.sakurachiyo.video_download');
    port.onDisconnect.addListener(() => {
      const error = chrome.runtime.lastError;
      reject(new Error(error?.message || '本机下载组件提前退出，请检查安装'));
    });
    port.onMessage.addListener(reply => {
      if (reply?.type === 'progress') {
        notifyProgress(sender, msg.token, { stage: reply.stage, bytes: reply.bytes, total: reply.total });
        return;
      }
      resolve(reply);
      port.disconnect();
    });
    port.postMessage({ id: msg.id, progress: true });
  });
}

// The library and our adapter may have loaded independently. Probe the
// target document's isolated world again after navigation or worker restart.
const remuxLoads = new Map();

async function loadMissingRemuxScripts(target) {
  const [frame] = await chrome.scripting.executeScript({
    target, world: 'ISOLATED',
    func: () => ({
      library: typeof globalThis.Mediabunny !== 'undefined',
      adapter: typeof globalThis.mergeSegments === 'function'
    })
  });
  if (!frame?.result) throw new Error('无法确认合并组件状态，请刷新视频页');
  const files = [];
  if (!frame.result.library) files.push('vendor/mediabunny.min.js');
  if (!frame.result.adapter) files.push('remux.js');
  if (files.length) await chrome.scripting.executeScript({ target, world: 'ISOLATED', files });
}

function ensureRemux(target) {
  const [documentId] = target.documentIds;
  if (!remuxLoads.has(documentId)) {
    const loading = loadMissingRemuxScripts(target).finally(() => remuxLoads.delete(documentId));
    remuxLoads.set(documentId, loading);
  }
  return remuxLoads.get(documentId);
}

async function handle(msg, sender) {
  if (msg?.type === 'updates') {
    if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL('popup.html')) {
      throw new Error('只允许从扩展弹窗管理更新');
    }
    return Updates.handle(msg);
  }
  const page = new URL(sender.url);
  const site = ({ 'www.bilibili.com': 'bili', 'www.youtube.com': 'youtube', 'www.douyin.com': 'douyin' })[page.hostname];
  if (!site || !sender.tab || sender.frameId !== 0 || page.protocol !== 'https:') throw new Error('无效页面');
  if (msg.type === 'beginSave') {
    if (Updates.isInstalling()) throw new Error('扩展正在更新，请稍后刷新页面');
    return true;
  }
  if (msg.type === 'biliFetch' && site === 'bili' && new URL(msg.url).origin === 'https://api.bilibili.com') {
    const timeout = msg.deadline ? Math.min(12000, msg.deadline - Date.now()) : 12000;
    if (timeout <= 0) throw new DOMException('请求超时', 'TimeoutError');
    const res = await fetch(msg.url, { credentials: 'include', signal: AbortSignal.timeout(timeout), headers: { Accept: 'application/json' } });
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
      frame.result.localEnabled = await localDownloadEnabled();
    }
    return frame.result;
  }
  // YouTube replaces the URL without replacing the document. sender.url
  // can still refer to the first video opened in this tab.
  if (site === 'youtube' && ['segments', 'savePrepared', 'localDownload'].includes(msg.type)) {
    const tab = await chrome.tabs.get(sender.tab.id);
    const current = tab.url && new URL(tab.url);
    if (!msg.id || current?.origin !== page.origin || Media.youtubeId(current) !== msg.id) {
      throw new Error('当前视频已切换，请重新解析');
    }
  }
  if (msg.type === 'segments' && site === 'youtube') {
    const target = { tabId:sender.tab.id, documentIds:[sender.documentId] };
    const [frame] = await chrome.scripting.executeScript({
      target, world:'MAIN', func:readSegments, args:[msg.id, msg.token]
    });
    if (!frame?.result) throw new Error('播放器未返回原始分段');
    if (frame.result.tracks) {
      try {
        await ensureRemux(target);
      } catch {
        // Return the track handles so the content script can revoke them.
        frame.result.error = '合并组件加载失败，请重试或刷新视频页';
      }
    }
    return frame.result;
  }
  if (msg.type === 'localDownload' && site === 'youtube') {
    if (!await localDownloadEnabled()) {
      throw new Error('请先在扩展设置中启用本机下载');
    }
    if (Updates.isInstalling()) throw new Error('扩展正在更新，请稍后刷新页面');
    let reply;
    nativeDownloads++;
    try {
      reply = await nativeDownload(msg, sender);
    } catch (err) {
      if (/native messaging host not found/i.test(err.message)) {
        throw new Error('找不到本机组件。请运行 native/setup.cmd，并填入扩展设置里的 ID');
      }
      if (/access to the specified native messaging host is forbidden/i.test(err.message)) {
        throw new Error('本机组件与扩展 ID 不匹配，请用当前 ID 重新运行 native/setup.cmd');
      }
      throw err;
    } finally {
      nativeDownloads--;
    }
    if (!reply?.ok) throw new Error(reply?.error || '本机下载失败');
    return reply.name;
  }
  if (msg.type === 'savePrepared' && (site === 'youtube' || site === 'douyin')) {
    const prefix = 'blob:' + page.origin + '/';
    const allowed = site === 'douyin' ? ['mp4'] : ['mp4', 'webm', 'm4a'];
    if (!msg.token || !allowed.includes(msg.ext) || typeof msg.url !== 'string' ||
        !msg.url.startsWith(prefix) || !/^[\da-f-]{36}$/.test(msg.url.slice(prefix.length))) {
      throw new Error('无效的临时视频文件');
    }
    const id = await chrome.downloads.download({
      url: msg.url, filename: Media.filename(msg.title, msg.label, msg.ext), conflictAction: 'uniquify'
    });
    return followBrowserDownload(id, sender, msg.token);
  }
  throw new Error('不支持的操作');
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  handle(msg, sender)
    .then(data => sendResponse({ ok: true, data }))
    .catch(err => sendResponse({ ok: false, error: err.message }));
  return true;
});

// 后台服务进程：仅作为内容脚本请求 B 站 API 失败（例如页面来源导致 CORS 被拒）时的兜底通道。
chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.get({ singleClickMode: 'mp4', preferCodec: 'auto', showToast: true }, (cur) => {
    chrome.storage.local.set(cur);
  });
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.type !== 'biliFetch') return false;
  fetch(msg.url, {
    method: 'GET',
    credentials: 'include',
    headers: { Accept: 'application/json' }
  })
    .then(async (res) => {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    })
    .then((data) => sendResponse({ ok: true, data }))
    .catch((err) => sendResponse({ ok: false, error: String((err && err.message) || err) }));
  return true;
});

const DEFAULTS = { singleClickMode: 'mp4', preferCodec: 'auto', showToast: true };
const ids = Object.keys(DEFAULTS);

function load() {
  chrome.storage.local.get(DEFAULTS, (v) => {
    if (v.singleClickMode === 'menu') v.singleClickMode = 'mp4';
    for (const id of ids) {
      const node = document.getElementById(id);
      if (node.type === 'checkbox') node.checked = !!v[id];
      else node.value = v[id];
    }
  });
}

function save() {
  const next = {};
  for (const id of ids) {
    const node = document.getElementById(id);
    next[id] = node.type === 'checkbox' ? node.checked : node.value;
  }
  chrome.storage.local.set(next, () => {
    const saved = document.getElementById('saved');
    saved.textContent = '已保存';
    setTimeout(() => (saved.textContent = ''), 1200);
  });
}

document.addEventListener('DOMContentLoaded', () => {
  document.getElementById('version').textContent = 'v' + chrome.runtime.getManifest().version;
  load();
  const current = document.getElementById('currentVideo');
  async function videoAction(type) {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) return false;
    try {
      return await chrome.tabs.sendMessage(tab.id, { type }, { frameId: 0 });
    } catch {
      // Unmatched tabs and pages open before the extension was reloaded have no receiver.
      return false;
    }
  }
  videoAction('hasVideo').then(available => { current.hidden = !available; });
  current.addEventListener('click', async () => {
    if (await videoAction('openVideoMenu')) window.close();
    else document.getElementById('saved').textContent = '请刷新视频页后再试';
  });
  document.getElementById('extensionId').textContent = chrome.runtime.id;
  const native = document.getElementById('native');
  const permission = { permissions: ['nativeMessaging'] };
  function showNative(enabled) {
    native.textContent = enabled ? '关闭本机下载' : '启用本机下载';
    native.setAttribute('aria-pressed', String(enabled));
  }
  chrome.permissions.contains(permission).then(showNative);
  native.addEventListener('click', async () => {
    try {
      if (native.getAttribute('aria-pressed') === 'true') await chrome.permissions.remove(permission);
      else await chrome.permissions.request(permission);
      showNative(await chrome.permissions.contains(permission));
    } catch (err) {
      document.getElementById('saved').textContent = err.message;
    }
  });
  for (const id of ids) document.getElementById(id).addEventListener('change', save);
});

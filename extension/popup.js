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

async function setupUpdates() {
  const byId = id => document.getElementById(id);
  const check = byId('checkUpdate'), install = byId('installUpdate'), auto = byId('autoUpdate');
  const automatic = byId('autoInstall');
  const helper = byId('updater'), native = byId('native');
  const permission = { permissions: ['nativeMessaging'] };
  const releases = 'https://github.com/SakuraChiyo0v0/bilibili-parse-extension/releases/';
  let state, downloadEnabled = false, pending = false;

  async function request(action, extra) {
    const response = await chrome.runtime.sendMessage({ type: 'updates', action, ...extra });
    if (!response?.ok) throw new Error(response?.error || '无法获取更新状态');
    return response.data;
  }

  function message(text) {
    byId('updateMessage').textContent = text;
    byId('updates').hidden = !state?.available && !text;
  }

  function render(info, manual = false) {
    state = info;
    auto.checked = info.auto;
    automatic.checked = info.autoInstall;
    byId('updateSchedule').hidden = !info.auto;
    const tag = 'v' + info.available;
    byId('availableUpdate').hidden = !info.available;
    if (info.available) {
      byId('nextVersion').textContent = '发现新版 ' + tag;
      byId('releaseLink').href = releases + 'tag/' + tag;
      byId('zipLink').href = releases + 'download/' + tag + '/bilibili-parse-extension-' + tag + '.zip';
    }
    install.textContent = info.installing ? '更新中…' : info.helper ? '立即更新' : '设置一键更新';
    helper.textContent = info.helper ? '关闭一键更新' : '启用一键更新';
    helper.setAttribute('aria-pressed', String(info.helper));
    byId('updateHelp').hidden = info.helper;
    native.textContent = downloadEnabled ? '关闭本机下载' : '启用本机下载';
    native.setAttribute('aria-pressed', String(downloadEnabled));
    const result = info.failed ? '检查失败' : info.available ? '发现新版' : '已是最新';
    check.title = info.checked ? '上次检查 ' + new Date(info.checked).toLocaleString() + ' · ' + result : '尚未检查';
    byId('lastCheck').textContent = check.title;
    const notice = info.updated ? '更新成功，请刷新已打开的视频页' : '';
    message(info.installing ? '正在校验并安装，请稍候' : notice || info.error ||
      (manual && !info.available ? '当前已是最新版本' : ''));
  }

  function busy(value) {
    pending = value;
    automatic.disabled = value || !state?.auto || !!state?.installing;
    check.disabled = auto.disabled = helper.disabled = native.disabled = install.disabled = value || !!state?.installing;
  }

  async function act(operation) {
    if (pending) return;
    busy(true);
    try {
      await operation();
    } catch (error) {
      if (state) {
        auto.checked = state.auto;
        automatic.checked = state.autoInstall;
      }
      message(error.message);
    } finally {
      busy(false);
    }
  }

  // Both hosts use the same optional Chrome permission. Remember their opt-ins
  // independently, including the download preference of users upgrading from 1.3.
  async function toggleNative(update) {
    const enable = !(update ? state.helper : downloadEnabled);
    if (enable && !await chrome.permissions.request(permission)) throw new Error('未授予本机通信权限');
    try {
      if (update) {
        await chrome.storage.local.set({ nativeDownload: downloadEnabled });
        render(await request(enable ? 'enable' : 'disable'));
        if (!state.error && !state.available) message(enable ? '一键更新已启用' : '一键更新已关闭');
      } else {
        await chrome.storage.local.set({ nativeDownload: enable });
        downloadEnabled = enable;
        render(state);
      }
    } finally {
      if (!downloadEnabled && !state.helper) await chrome.permissions.remove(permission);
    }
  }

  await act(async () => {
    const flags = await chrome.storage.local.get('nativeDownload');
    downloadEnabled = flags.nativeDownload !== false && await chrome.permissions.contains(permission);
    render(await request('open'));
    if (state.updated) await request('dismiss');
  });
  check.addEventListener('click', () => act(async () => {
    message('正在检查更新…');
    render(await request('check'), true);
  }));
  auto.addEventListener('change', () => act(async () => render(await request('auto', { value: auto.checked }))));
  automatic.addEventListener('change', () => act(async () => {
    const value = automatic.checked;
    if (value && !state.helper) await toggleNative(true);
    render(await request('autoInstall', { value }));
  }));
  native.addEventListener('click', () => act(() => toggleNative(false)));
  helper.addEventListener('click', () => act(() => toggleNative(true)));
  install.addEventListener('click', () => act(async () => {
    if (!state.helper) {
      byId('updateSettings').open = true;
      (auto.checked ? automatic : helper).focus();
      return;
    }
    message('正在校验并安装，完成后将重载扩展…');
    await request('install', { version: state.available });
  }));
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && (changes.release || changes.installError) && !pending) {
      act(async () => render(await request('status')));
    }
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
  setupUpdates();
  for (const id of ids) document.getElementById(id).addEventListener('change', save);
});

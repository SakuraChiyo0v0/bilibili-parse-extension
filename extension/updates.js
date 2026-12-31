// Only the extension popup can ask the worker to install a release. Scheduled
// checks fetch metadata only, without a GitHub account or website cookies.
const Updates = (() => {
  const repo = 'SakuraChiyo0v0/bilibili-parse-extension';
  const host = 'com.sakurachiyo.video_update';
  const alarm = 'check-release';
  const current = chrome.runtime.getManifest().version;
  const store = chrome.storage.local;
  const hour = 3600000;
  let checking, installing = false;

  function parts(version) {
    if (typeof version !== 'string' || !/^[0-9]{1,5}(\.[0-9]{1,5}){2}$/.test(version)) return;
    const numbers = version.split('.').map(Number);
    if (numbers.join('.') === version && Math.max(...numbers) <= 65535 && numbers.some(Boolean)) return numbers;
  }

  function newer(version) {
    const next = parts(version), installed = parts(current);
    if (!next || !installed) return false;
    const i = next.findIndex((n, index) => n !== installed[index]);
    return i !== -1 && next[i] > installed[i];
  }

  function validate(version, digest) {
    if (!parts(version) || typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest)) {
      throw new Error('正式版校验信息不完整，请稍后重试');
    }
    return { version, digest };
  }

  async function latest() {
    let response;
    try {
      response = await fetch('https://api.github.com/repos/' + repo + '/releases/latest', {
        credentials: 'omit', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(8000)
      });
    } catch { /* The optional helper can also read the public release checksum. */ }
    if (!response?.ok) {
      if (await enabled()) {
        const reply = await native({ op: 'check' });
        return validate(reply.version, reply.digest);
      }
      if ([403, 429].includes(response?.status)) throw new Error('GitHub 暂时限流，稍后再试');
      throw new Error('无法连接 GitHub，请稍后重试');
    }
    const record = await response.json().catch(() => null);
    const tag = record?.tag_name;
    if (record?.draft !== false || record.prerelease !== false || typeof tag !== 'string' ||
        !tag.startsWith('v') || !parts(tag.slice(1)) || !Array.isArray(record.assets)) {
      throw new Error('无法确认最新正式版');
    }
    const name = 'bilibili-parse-extension-' + tag + '.zip';
    const asset = record.assets.find(a => a.name === name && a.state === 'uploaded');
    if (asset?.browser_download_url !== 'https://github.com/' + repo + '/releases/download/' + tag + '/' + name ||
        !record.assets.some(a => a.name === 'SHA256SUMS.txt' && a.state === 'uploaded') ||
        !asset.digest?.startsWith('sha256:')) throw new Error('新版正在发布，请稍后重试');
    return validate(tag.slice(1), asset.digest.slice(7));
  }

  async function enabled() {
    return (await store.get('nativeUpdate')).nativeUpdate === true &&
      await chrome.permissions.contains({ permissions: ['nativeMessaging'] });
  }

  // A native port keeps the service worker alive if the popup closes mid-update.
  function native(message) {
    return new Promise((resolve, reject) => {
      const port = chrome.runtime.connectNative(host);
      port.onDisconnect.addListener(() => {
        void chrome.runtime.lastError;
        reject(new Error('未连接到更新助手，请在原目录运行 native/setup-update.cmd'));
      });
      port.onMessage.addListener(reply => {
        if (reply?.ok === true) resolve(reply);
        else reject(new Error(reply?.error || '更新助手未完成操作'));
        port.disconnect();
      });
      port.postMessage(message);
    });
  }

  async function showBadge(release) {
    const available = newer(release?.version);
    if (available) await chrome.action.setBadgeBackgroundColor({ color: '#086c98' });
    await chrome.action.setBadgeText({ text: available ? '新' : '' });
    await chrome.action.setTitle({ title: '视频解析助手' + (available ? ' · 可更新至 v' + release.version : '') });
  }

  async function status() {
    const { autoUpdate, release, updatedTo, installError } =
      await store.get(['autoUpdate', 'release', 'updatedTo', 'installError']);
    const available = newer(release?.version) ? release.version : '';
    return {
      auto: autoUpdate !== false, helper: await enabled(), installing, available,
      checked: release?.checked || 0, failed: !!release?.error,
      error: (available && installError) || release?.error || '', updated: updatedTo === current
    };
  }

  // A single repeating alarm survives an interrupted check. Bringing it
  // forward also works if the user closes the popup before the request starts.
  function arm(next) {
    return chrome.alarms.create(alarm, { when: Math.max(Date.now() + 1000, next), periodInMinutes: 720 });
  }

  async function schedule() {
    const { autoUpdate, release } = await store.get(['autoUpdate', 'release']);
    await showBadge(release);
    if (autoUpdate === false) return chrome.alarms.clear(alarm);
    await arm((release?.checked || 0) + (release?.error ? hour : 12 * hour));
  }

  async function check(manual) {
    const { autoUpdate, release } = await store.get(['autoUpdate', 'release']);
    if (!manual && autoUpdate === false) return;
    let info;
    try {
      info = await latest();
    } catch (error) {
      info = { ...release, error: error.message };
    }
    const changes = { release: { ...info, checked: Date.now() } };
    if (info.version !== release?.version) changes.installError = '';
    await store.set(changes);
    await schedule();
  }

  function refresh(manual) {
    if (!checking) checking = check(manual).finally(() => { checking = null; });
    return checking;
  }

  async function ensureIdle() {
    const tabs = await chrome.tabs.query({});
    const busy = await Promise.all(tabs.filter(t => t.id >= 0 && !t.discarded).map(t =>
      chrome.tabs.sendMessage(t.id, { type: 'hasActiveSave' }, { frameId: 0 }).catch(() => false)));
    if (busy.some(Boolean)) throw new Error('正在保存视频，完成后再点「立即更新」');
  }

  async function install(version) {
    if (installing) throw new Error('正在更新，请稍候');
    installing = true;
    try {
      await store.remove('installError');
      const { release } = await store.get('release');
      if (!newer(version) || release?.version !== version || !await enabled()) {
        throw new Error('请检查新版本并启用一键更新');
      }
      const { digest } = validate(version, release.digest);
      await ensureIdle();
      const reply = await native({ op: 'install', current, version, digest });
      if (reply.version !== version) throw new Error('安装版本不一致，未重载扩展');
      await ensureIdle();
      await store.set({ updatedTo: version });
      chrome.runtime.reload();
    } catch (error) {
      // A user can close and reopen the popup while the host is working.
      installing = false;
      await store.set({ installError: error.message });
      throw error;
    } finally {
      installing = false;
    }
  }

  async function handle(msg) {
    switch (msg.action) {
      case 'open': {
        const info = await status();
        if (info.auto && !info.installing && !checking && Date.now() - info.checked >= hour) await arm(0);
        return info;
      }
      case 'status': break;
      case 'check':
        await store.remove('installError');
        await refresh(true);
        break;
      case 'auto':
        await store.set({ autoUpdate: msg.value === true });
        await schedule();
        break;
      case 'enable': {
        const reply = await native({ op: 'probe' });
        if (reply.protocol !== 1) throw new Error('请重新安装更新助手');
        await store.set({ nativeUpdate: true });
        await refresh(true);
        break;
      }
      case 'disable':
        await store.remove('installError');
        await store.set({ nativeUpdate: false });
        break;
      case 'dismiss': await store.remove('updatedTo'); break;
      case 'install': await install(msg.version); break;
      default: throw new Error('未知更新操作');
    }
    return status();
  }

  function start() {
    chrome.runtime.onStartup.addListener(schedule);
    chrome.runtime.onInstalled.addListener(schedule);
    chrome.alarms.onAlarm.addListener(a => {
      if (a.name === alarm) return refresh(false);
    });
    chrome.permissions.onRemoved.addListener(p => {
      if (p.permissions?.includes('nativeMessaging')) store.set({ nativeUpdate: false, nativeDownload: false });
    });
  }

  return { start, handle };
})();

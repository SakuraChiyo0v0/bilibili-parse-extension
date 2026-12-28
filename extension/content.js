(() => {
  'use strict';

  const BTN_ID = 'bili-parse-btn';
  const MENU_ID = 'bili-parse-menu';
  const TOAST_ID = 'bili-parse-toast';

  const site = location.hostname === 'www.youtube.com' ? 'youtube'
    : location.hostname === 'www.douyin.com' ? 'douyin' : 'bili';
  const QUALITY_NAME = {
    127: '超高清 8K',
    126: '杜比视界',
    125: '真彩 HDR',
    120: '4K 超清',
    116: '1080P 60帧',
    112: '1080P 高码率',
    80: '1080P 高清',
    74: '720P 60帧',
    64: '720P 准高清',
    32: '480P 标清',
    16: '360P 流畅',
    6: '240P 极速',
    5: '144P 流畅'
  };

  const CODEC_NAME = { avc: 'H.264', hev: 'HEVC', av01: 'AV1', mp4a: 'AAC' };

  const DEFAULTS = { buttonPosition: 'toolbar', singleClickMode: 'mp4', preferCodec: 'auto', showToast: true };
  let settings = { ...DEFAULTS };

  // ---------- 工具 ----------
  const svgNS = 'http://www.w3.org/2000/svg';
  const ICON_LINK =
    '<path d="M12 3v12m-5-5 5 5 5-5M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>';
  const ICON_LOADING =
    '<path d="M12 3a9 9 0 1 0 9 9h-2a7 7 0 1 1-7-7V3Z" fill="currentColor"/>';
  const ICON_OK = '<path d="M9.5 15.6 5.9 12l-1.4 1.4 5 5 10-10-1.4-1.4-8.6 8.6Z" fill="currentColor"/>';

  function el(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else if (k === 'html') node.innerHTML = v;
      else node.setAttribute(k, v);
    }
    for (const c of [].concat(children)) if (c) node.appendChild(c);
    return node;
  }

  function formatSize(bytes) {
    if (!bytes || bytes <= 0) return '';
    const mb = bytes / 1048576;
    return mb >= 1024 ? (mb / 1024).toFixed(2) + ' GB' : mb.toFixed(1) + ' MB';
  }

  function codecKey(codecs) {
    if (!codecs) return '';
    const head = codecs.split('.')[0].toLowerCase();
    return head.startsWith('hev') ? 'hev' : head.startsWith('avc') ? 'avc' : head.startsWith('av01') ? 'av01' : head;
  }

  function codecLabel(codecs) {
    const k = codecKey(codecs);
    return CODEC_NAME[k] || (codecs ? codecs.split('.')[0].toUpperCase() : '');
  }

  let toastTimer = null;
  function toast(text, isError = false) {
    if (!settings.showToast && !isError) return;
    let t = document.getElementById(TOAST_ID);
    if (!t) {
      t = el('div', { id: TOAST_ID });
      document.body.appendChild(t);
    }
    t.textContent = text;
    t.classList.toggle('is-error', !!isError);
    t.classList.add('is-show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('is-show'), 1800);
  }

  async function copyText(text, label) {
    let ok = false;
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch (e) {
      const ta = el('textarea', { style: 'position:fixed;left:-9999px;top:0;opacity:0' });
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      try {
        ok = document.execCommand('copy');
      } catch (e2) {
        ok = false;
      }
      ta.remove();
    }
    if (ok) {
      toast(`已复制：${label || text}`);
      flashButton();
    } else {
      toast('复制失败，请在菜单中手动选择', true);
    }
    return ok;
  }

  let flashTimer = null;
  function flashButton() {
    const btn = document.getElementById(BTN_ID);
    if (!btn) return;
    btn.classList.add('is-done');
    setIcon(btn, ICON_OK);
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => {
      btn.classList.remove('is-done');
      setIcon(btn, ICON_LINK);
    }, 1200);
  }

  function setIcon(btn, pathHtml) {
    const svg = btn.querySelector('.bili-parse-icon');
    if (svg) svg.innerHTML = pathHtml;
  }

  function setLoading(btn, loading) {
    btn.classList.toggle('is-loading', loading);
    setIcon(btn, loading ? ICON_LOADING : ICON_LINK);
  }

  // ---------- 网络 ----------
  async function biliGet(url) {
    try {
      const res = await fetch(url, { credentials: 'include', signal: AbortSignal.timeout(12000), headers: { Accept: 'application/json' } });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return await res.json();
    } catch (err) {
      if (err.name !== 'TypeError') throw err;
      // 页面来源导致 CORS 被拒时，交给后台服务进程请求
      const viaBg = await chrome.runtime.sendMessage({ type: 'biliFetch', url }).catch(() => null);
      if (viaBg && viaBg.ok) return viaBg.data;
      throw err;
    }
  }

  // ---------- 解析 ----------
  function parseLocation() {
    const u = new URL(location.href);
    if (site === 'youtube') {
      const id = Media.youtubeId(u);
      return id ? { kind: site, id, short: u.pathname.startsWith('/shorts/') } : null;
    }
    if (site === 'douyin') {
      const id = u.searchParams.get('modal_id') || u.pathname.match(/^\/video\/(\d+)/)?.[1];
      if (id && !/^\d+$/.test(id)) return null;
      const videos = Array.from(document.querySelectorAll('video'));
      const video = videos.filter(v => !v.ended && !v.paused).concat(videos).find(v => {
        const r = v.getBoundingClientRect();
        const w = Math.min(innerWidth, r.right) - Math.max(0, r.left);
        const h = Math.min(innerHeight, r.bottom) - Math.max(0, r.top);
        return w > 210 && h > 240 && w * h >= r.width * r.height * 0.5 && v.checkVisibility?.() !== false;
      });
      if (!video || (!id && !['/', '/jingxuan', '/recommend', '/follow'].includes(u.pathname))) return null;
      const link = video.closest('[data-e2e="feed-active-video"]')?.querySelector('a[href*="/video/"]');
      return { kind: site, id: id || link?.href.match(/\/video\/(\d+)/)?.[1], video,
        src: video.currentSrc || video.src, index: videos.indexOf(video), short: true };
    }
    const bvid = u.searchParams.get('bvid');
    const aid = u.searchParams.get('aid');
    const p = parseInt(u.searchParams.get('p') || '1', 10) || 1;
    const epMatch = u.pathname.match(/\/bangumi\/play\/ep(\d+)/);
    const ssMatch = u.pathname.match(/\/bangumi\/play\/ss(\d+)/);
    if (epMatch || ssMatch) return { kind: 'pgc', epId: epMatch ? epMatch[1] : null, seasonId: ssMatch ? ssMatch[1] : null };
    if (bvid) return { kind: 'ugc', bvid, p };
    if (aid) return { kind: 'ugc', aid, p };
    const bv = (u.pathname.match(/\/video\/(BV[0-9A-Za-z]+)/) || [])[1];
    if (bv) return { kind: 'ugc', bvid: bv, p };
    const av = (u.pathname.match(/\/video\/av(\d+)/) || [])[1];
    if (av) return { kind: 'ugc', aid: av, p };
    return null;
  }

  function canonicalPageUrl() {
    const loc = parseLocation();
    if (!loc) return location.href;
    if (site === 'youtube') return 'https://www.youtube.com/watch?v=' + loc.id;
    if (site === 'douyin') return loc.id ? 'https://www.douyin.com/video/' + loc.id : '';
    if (loc.kind === 'ugc') {
      const base = loc.bvid
        ? `https://www.bilibili.com/video/${loc.bvid}`
        : `https://www.bilibili.com/video/av${loc.aid}`;
      return loc.p > 1 ? `${base}?p=${loc.p}` : base;
    }
    if (loc.epId) return `https://www.bilibili.com/bangumi/play/ep${loc.epId}`;
    return location.href;
  }

  async function request(message) {
    const result = await chrome.runtime.sendMessage(message);
    if (!result?.ok) throw new Error(result?.error || '扩展未响应，请刷新页面');
    return result.data;
  }

  async function resolvePlayer(loc) {
    const info = { pageUrl: canonicalPageUrl(), videos: [], audios: [],
      title: document.title.replace(/ - (YouTube|抖音)$/, '') };
    const data = await request({ type: 'player', id: loc.id, index: loc.index, src: loc.src });
    if (site === 'youtube') {
      info.localEnabled = data.localEnabled;
      info.pic = 'https://i.ytimg.com/vi/' + loc.id + '/hqdefault.jpg';
      return Media.youtube(info, data);
    }
    if (/^\d+$/.test(data.id)) info.pageUrl = 'https://www.douyin.com/video/' + data.id;
    info.title = data.title || loc.video.closest('[data-e2e="feed-active-video"]')
      ?.querySelector('[data-e2e="video-desc"]')?.textContent || info.title;
    info.pic = /^https:\/\//.test(data.pic) ? data.pic : '';
    info.owner = data.owner;
    info.durationSec = Number.isFinite(data.durationSec) ? data.durationSec : 0;
    const url = data.sources.map(v => Media.safeMedia(site, v)).find(Boolean);
    if (url) info.mp4 = { name: '当前视频', url };
    else info.notice = '未找到可用的文件地址，请播放当前视频后重试。';
    return info;
  }

  let cache = {};

  async function resolveVideo() {
    const loc = parseLocation();
    if (!loc) throw new Error('当前页面不是视频页');
    if (site !== 'bili') return resolvePlayer(loc);
    const key = currentKey(loc);
    if (cache.key === key && Date.now() < cache.until) return cache.promise;

    const promise = (async () => {
      const info = { kind: loc.kind, pageUrl: canonicalPageUrl(), title: document.title.replace(/_哔哩哔哩_bilibili$/, '').trim() };

      if (loc.kind === 'ugc') {
        const qs = loc.bvid ? `bvid=${loc.bvid}` : `aid=${loc.aid}`;
        const view = await biliGet(`https://api.bilibili.com/x/web-interface/view?${qs}`);
        if (view.code !== 0 || !view.data) throw new Error(view.message || '获取视频信息失败');
        const pages = view.data.pages || [];
        const page = pages[loc.p - 1];
        if (!page && (pages.length || loc.p !== 1)) throw new Error('未找到当前分 P，请重新选择视频');
        info.title = view.data.title || info.title;
        info.bvid = view.data.bvid;
        info.aid = view.data.aid;
        info.cid = page ? page.cid : view.data.cid;
        info.part = page && pages.length > 1 ? page.part : '';
        info.pic = (view.data.pic || '').replace(/^http:/, 'https:');
        info.owner = view.data.owner ? view.data.owner.name : '';
        info.duration = view.data.duration;
        info.playUrl = `https://api.bilibili.com/x/player/playurl?bvid=${info.bvid}&cid=${info.cid}&qn=127&fnval=4048&fourk=1`;
        info.mp4Url = `https://api.bilibili.com/x/player/playurl?bvid=${info.bvid}&cid=${info.cid}&qn=127&fnval=1&platform=html5&high_quality=1`;
      } else {
        if (!loc.epId) throw new Error('请先进入具体的某一集（ep 页面）');
        const season = await biliGet(`https://api.bilibili.com/pgc/view/web/season?ep_id=${loc.epId}`);
        if (season.code !== 0 || !season.result) throw new Error(season.message || '获取番剧信息失败');
        const eps = season.result.episodes || [];
        const ep = eps.find((e) => String(e.ep_id ?? e.id) === String(loc.epId));
        if (!ep) throw new Error('未找到当前剧集');
        info.epId = loc.epId;
        info.bvid = ep.bvid;
        info.cid = ep.cid;
        info.aid = ep.aid;
        info.pic = (ep.cover || season.result.cover || '').replace(/^http:/, 'https:');
        info.title = (season.result.season_title || '') + (ep.long_title ? ` - ${ep.long_title}` : '');
        info.owner = (season.result.actors || '').slice(0, 40);
        info.playUrl = `https://api.bilibili.com/pgc/player/web/playurl?ep_id=${loc.epId}&qn=127&fnval=4048&fourk=1`;
        info.mp4Url = `https://api.bilibili.com/pgc/player/web/playurl?ep_id=${loc.epId}&qn=127&fnval=1&platform=html5&high_quality=1`;
      }

      // DASH 流
      // Both endpoints are independent. Some videos only expose one of them.
      const [play, mp4] = await Promise.all([info.playUrl, info.mp4Url].map(url =>
        biliGet(url).catch(err => ({ message: err.name === 'TimeoutError' ? '请求超时，请重新解析' : err.message }))
      ));
      const body = play.data || play.result || {};
      const dash = body.dash || {};
      info.durationSec = dash.duration ? Number(dash.duration) : (body.timelength || 0) / 1000;
      const dur = info.durationSec;
      info.videos = (dash.video || []).map((v) => ({
        quality: v.id,
        name: QUALITY_NAME[v.id] || `${v.id}P`,
        codecs: v.codecs,
        codec: codecLabel(v.codecs),
        codecKey: codecKey(v.codecs),
        bandwidth: v.bandwidth,
        size: v.bandwidth && dur ? (v.bandwidth * dur) / 8 : 0,
        url: v.baseUrl || v.base_url,
        backups: v.backupUrl || v.backup_url || []
      }));
      info.audios = (dash.audio || []).map((a) => ({
        quality: a.id,
        name: audioName(a.id),
        codecs: a.codecs,
        codec: codecLabel(a.codecs),
        bandwidth: a.bandwidth,
        size: a.bandwidth && dur ? (a.bandwidth * dur) / 8 : 0,
        url: a.baseUrl || a.base_url,
        backups: a.backupUrl || a.backup_url || []
      }));
      const hi = dash.flac?.audio || (Array.isArray(dash.dolby?.audio) ? dash.dolby.audio[0] : dash.dolby?.audio);
      if (hi) {
        info.audios.unshift({
          quality: hi.id || 30251,
          name: dash.flac && dash.flac.audio ? 'Hi-Res 无损' : '杜比全景声',
          codecs: hi.codecs,
          codec: codecLabel(hi.codecs),
          bandwidth: hi.bandwidth,
          size: hi.bandwidth && dur ? (hi.bandwidth * dur) / 8 : 0,
          url: hi.baseUrl || hi.base_url,
          backups: hi.backupUrl || hi.backup_url || []
        });
      }

      // 多段 durl 不能把第一段当作整部视频，也不能误标为无声音轨。
      const single = data => data?.durl?.length === 1 && !/flv/i.test(data.format || '') &&
        Media.safeMedia(site, data.durl[0].url);
      const combined = [mp4.data || mp4.result, body].find(single);
      if (!info.videos.length && !info.audios.length && !combined) {
        const reason = [play.message, mp4.message].find(msg => msg && msg !== '0');
        throw new Error(reason || '没有可用的完整视频或独立音视频流');
      }
      if (combined) {
        const file = combined.durl[0];
        info.mp4 = {
          quality: combined.quality,
          name: QUALITY_NAME[combined.quality] || '完整视频',
          size: file.size || 0,
          url: file.url.replace(/^http:/, 'https:'),
          backups: file.backup_url || []
        };
      } else {
        info.notice = '没有可用的完整 MP4，可展开下方选项单独保存音视频流。';
      }
      return info;
    })();

    cache = { key, until: Date.now() + 5 * 60 * 1000, promise };
    const expire = () => {
      if (cache.promise === promise) cache = {};
    };
    promise.then(info => { if (!info.mp4) expire(); }, expire);
    return promise;
  }

  function audioName(id) {
    if (id === 30280) return 'AAC 192K';
    if (id === 30232) return 'AAC 132K';
    if (id === 30216) return 'AAC 64K';
    return `音频 ${id}`;
  }

  function pickVideo(videos) {
    if (!videos || !videos.length) return null;
    const pref = settings.preferCodec || 'auto';
    const pool = pref === 'auto' ? videos : videos.filter((v) => v.codecKey === pref);
    const list = pool.length ? pool : videos;
    return [...list].sort((a, b) => b.quality - a.quality || b.bandwidth - a.bandwidth)[0];
  }

  function pickAudio(audios) {
    if (!audios || !audios.length) return null;
    return [...audios].sort((a, b) => b.bandwidth - a.bandwidth)[0];
  }

  // Preserve the previous copy preference, now bound to right-click.
  async function handleCopy(btn) {
    if (btn.classList.contains('is-loading')) return;
    setLoading(btn, true);
    try {
      const mode = settings.singleClickMode === 'menu' ? 'mp4' : settings.singleClickMode;
      if (mode === 'page' && canonicalPageUrl()) {
        await copyText(canonicalPageUrl(), '视频页面链接');
        return;
      }
      const info = await resolveVideo();
      if (!btn.isConnected || currentKey() !== lastKey) return;
      if (mode === 'page' && info.pageUrl) return await copyText(info.pageUrl, '视频页面链接');
      if (mode === 'mp4' && info.mp4) {
        await copyText(info.mp4.url, `MP4 直链（${info.mp4.name}）`);
        return;
      }
      if (mode === 'mp4' && info.pageUrl) {
        await copyText(info.pageUrl, '页面链接（无完整 MP4 直链）');
        return;
      }
      if (mode === 'video') {
        const v = pickVideo(info.videos);
        if (v) {
          await copyText(v.url, `视频流（${v.name} · ${v.codec}）`);
          return;
        }
      }
      if (mode === 'audio') {
        const a = pickAudio(info.audios);
        if (a) {
          await copyText(a.url, `音频流（${a.name}）`);
          return;
        }
      }
      if (mode === 'cover' && info.pic) {
        await copyText(info.pic, '封面图片链接');
        return;
      }
      await openMenu(btn, info);
    } catch (err) {
      if (!btn.isConnected || currentKey() !== lastKey) return;
      if (['mp4', 'menu'].includes(settings.singleClickMode) && canonicalPageUrl()) {
        await copyText(canonicalPageUrl(), '页面链接（直链解析失败）');
      } else {
        toast('解析失败：' + (err.message || err), true);
      }
    } finally {
      btn.classList.remove('is-loading');
      if (!btn.classList.contains('is-done')) setIcon(btn, ICON_LINK);
    }
  }

  // ---------- 详细菜单 ----------
  let menuOpen = false;

  function closeMenu(restoreFocus = false) {
    const m = document.getElementById(MENU_ID);
    if (m) m.remove();
    menuOpen = false;
    const btn = document.getElementById(BTN_ID);
    if (btn) btn.classList.remove('is-open');
    if (m && restoreFocus) btn?.focus({ preventScroll: true });
  }

  // 行内小按钮：用于同一清晰度下的多种编码、多种音频码率，避免铺成长列表
  function chip(label, title, onClick) {
    const c = el('button', { type: 'button', class: 'bpm-chip', text: label });
    if (title) c.title = title;
    c.addEventListener('click', (e) => {
      e.stopPropagation();
      if (e.isTrusted && currentKey() === lastKey) onClick();
    });
    return c;
  }

  function rowGroup(label, chips) {
    return el('div', { class: 'bpm-row' }, [
      el('span', { class: 'bpm-row-label', text: label }),
      el('span', { class: 'bpm-row-chips' }, chips)
    ]);
  }

  // 紧凑体积：>=100MB 取整，避免小按钮文字过长
  function compactSize(bytes) {
    if (!bytes || bytes <= 0) return '';
    const mb = bytes / 1048576;
    if (mb >= 1024) return (mb / 1024).toFixed(1) + 'G';
    return (mb >= 100 ? Math.round(mb) : mb.toFixed(1)) + 'M';
  }

  // 编码排序：H.264 兼容性最好排最前，其次 HEVC、AV1
  const CODEC_ORDER = { avc: 0, hev: 1, av01: 2 };

  function section(title) {
    return el('div', { class: 'bpm-section', text: title });
  }

  function positionMenu(menu, anchor) {
    const r = anchor?.getBoundingClientRect() || { right: innerWidth - 12, top: 0, bottom: 0 };
    const mw = menu.offsetWidth || 340;
    const mh = menu.offsetHeight || 300;
    let left = r.right - mw;
    let top = r.top - mh - 12;
    if (top < 8) top = r.bottom + 12;
    left = Math.max(8, Math.min(left, window.innerWidth - mw - 8));
    top = Math.max(8, Math.min(top, window.innerHeight - mh - 8));
    menu.style.left = left + 'px';
    menu.style.top = top + 'px';
  }

  // One active save per page. The status survives closing and reopening the menu.
  let activeSave;
  let lastSave;
  function showSave() {
    const status = document.querySelector('#' + MENU_ID + ' .bpm-status');
    if (!status) return;
    const job = activeSave || (lastSave?.key === lastKey && lastSave);
    status.hidden = !job;
    status.classList.toggle('bpm-error', !!job?.error);
    status.replaceChildren();
    if (job) {
      status.append(el('span', { text: job.text }));
      if (job.cancel) status.append(chip('取消', '停止保存', job.cancel));
    }
    const select = status.parentNode.querySelector('.bpm-quality');
    if (select && activeSave?.key === lastKey && activeSave?.option) {
      const option = [...select.options].find(o => o.dataset.source === activeSave.option);
      if (option && !option.selected) {
        option.selected = true;
        select.dispatchEvent(new Event('change'));
      }
    }
    for (const btn of status.parentNode.querySelectorAll('.bpm-save, .bpm-quality')) btn.disabled = !!activeSave;
  }

  async function fetchStream(stream, signal) {
    let failure;
    for (const value of [stream.url, ...(stream.backups || [])]) {
      const url = Media.safeMedia(site, value);
      if (!url) continue;
      try {
        // Chrome applies the current tab's cookie policy. Never read cookies
        // or forward account data to the native host.
        const res = await fetch(url, { signal, credentials: site === 'youtube' ? 'include' : 'same-origin' });
        if (res.status !== 200 || !res.body || /text\/|json|html/i.test(res.headers.get('content-type') || '')) {
          await res.body?.cancel();
          if (res.status === 403) throw new Error('下载地址被拒绝 (403)，请重新解析或换个画质');
          throw new Error('媒体响应异常 (' + res.status + ')');
        }
        if (site === 'youtube') {
          const size = Number(res.headers.get('Content-Length'));
          if (!Media.safeMedia(site, res.url) || (stream.size && size && size !== stream.size)) {
            await res.body.cancel();
            throw new Error('未收到完整的 YouTube 媒体文件');
          }
        }
        return res;
      } catch (err) {
        if (signal.aborted) throw err;
        failure = err;
      }
    }
    throw failure || new Error('无可用下载地址');
  }

  // Each attempt has its own response readers and file transaction. A failed
  // attempt must leave the selected file uncommitted before another starts.
  async function writeMedia(job, file, stream) {
    const controller = new AbortController();
    const { signal } = controller;
    job.text = site === 'youtube' ? '正在通过当前 YouTube 网页下载…' : '正在连接，请保持页面打开';
    job.cancel = () => controller.abort();
    showSave();
    let writable;
    try {
      const streams = stream.audio ? [stream, stream.audio] : [stream];
      const responses = await Promise.all(streams.map(s => fetchStream(s, signal)));
      const lengths = responses.map(r => Number(r.headers.get('Content-Length')));
      const total = lengths.every(n => n > 0) ? lengths.reduce((a, b) => a + b) : 0;
      let received = 0, lastUpdate = -Infinity;
      const bodies = responses.map((r, index) => {
        let bytes = 0;
        const expected = lengths[index] || (site === 'youtube' && streams[index].size);
        return r.body.pipeThrough(new TransformStream({
          transform(chunk, output) {
            bytes += chunk.length;
            received += chunk.length;
            if (performance.now() - lastUpdate > 250) {
              lastUpdate = performance.now();
              const progress = total ? Math.min(99, Math.floor(received * 100 / total)) + '%' : formatSize(received);
              job.text = (stream.audio ? '合并中 ' : '保存中 ') + progress + ' · 请保持页面打开';
              const label = document.querySelector('#' + MENU_ID + ' .bpm-status span');
              if (label) label.textContent = job.text;
            }
            output.enqueue(chunk);
          },
          flush() {
            if (!bytes || (expected && expected !== bytes)) throw new Error('文件不完整');
          }
        }), { signal });
      });
      writable = await file.createWritable();
      if (stream.audio) await Mux.merge(bodies[0], bodies[1], writable);
      else await bodies[0].pipeTo(writable, { preventClose: true, preventAbort: true, signal });
      signal.throwIfAborted();
      delete job.cancel;
      job.text = '正在写入文件…';
      showSave();
      await writable.close();
      const method = site === 'youtube' ? (stream.audio ? '网页合并' : '网页直下') : '';
      job.text = (method ? method + ' · ' : '') + '已保存 ' + file.name;
    } catch (err) {
      const cancelled = signal.aborted;
      controller.abort();
      await writable?.abort().catch(() => {});
      if (cancelled) signal.throwIfAborted();
      throw err;
    } finally {
      delete job.cancel;
    }
  }

  async function saveStream(info, stream, ext, alternatives = []) {
    if (activeSave || currentKey() !== lastKey) return;
    const job = activeSave = { key: lastKey, text: '准备下载…' };
    showSave();
    try {
      if (site === 'douyin' || (site === 'youtube' && !stream.local && !stream.audio && !info.files?.includes(stream))) {
        await request({ type: 'download', title: info.title, label: stream.name, url: stream.url, ext });
        job.text = '已提交下载，可在浏览器下载列表查看进度';
      } else {
        let file;
        if (!stream.local) {
          const title = [info.title, info.part].filter(Boolean).join(' ');
          const suggestedName = Media.filename(title, alternatives.length ? '' : stream.name, ext);
          file = await window.showSaveFilePicker({ suggestedName });
        }
        for (const candidate of [stream, ...alternatives]) {
          if (job.key !== currentKey()) throw new Error('视频已切换，请重新解析');
          job.option = fileKey(candidate);
          if (candidate.local) {
            job.text = '本机下载中，不使用网页登录状态…';
            showSave();
            const name = await request({ type: 'localDownload', id: job.key });
            job.text = '本机下载 · 已保存到 Downloads：' + name;
            break;
          }
          try {
            await writeMedia(job, file, candidate);
            break;
          } catch (err) {
            // Never restart after user cancellation, a disk error or a manual choice.
            if (err instanceof DOMException || !alternatives.length || candidate === alternatives.at(-1)) throw err;
          }
        }
      }
      if (!menuOpen || job.key !== lastKey) toast(job.text);
    } catch (err) {
      if (err.name === 'AbortError') job.text = '已取消保存';
      else {
        cache = {};
        job.error = true;
        job.text = '下载失败：' + err.message;
        if (!alternatives.length && stream.audio && info.mp4) job.text += '。可改选 ' + info.mp4.name + ' 完整 MP4';
        if (!menuOpen || job.key !== lastKey) toast(job.text, true);
      }
    } finally {
      delete job.cancel;
      lastSave = job;
      activeSave = null;
      showSave();
    }
  }

  function downloadButton(info, stream, ext) {
    const label = '下载 ' + stream.name + (stream.codec ? ' ' + stream.codec : '');
    const button = chip('下载', label, () => saveStream(info, stream, ext));
    button.setAttribute('aria-label', label);
    button.classList.add('bpm-save');
    return button;
  }

  function fileKey(stream) {
    return [stream.quality, stream.codecKey, stream.audio ? 'merge' : 'direct'].join('/');
  }

  function filePicker(info, files) {
    const select = el('select', { class: 'bpm-quality', 'aria-label': '完整视频画质' });
    files.forEach((file, index) => {
      const size = file.size ? (file.audio ? '约 ' : '') + formatSize(file.size) : '';
      const label = [file.name, file.audio ? file.codec + ' 合并' : 'MP4', size].filter(Boolean).join(' · ');
      select.append(el('option', { value: index, 'data-source': fileKey(file), text: label }));
    });
    const selected = () => files[select.selectedIndex] || files[0];
    const save = chip('下载视频', '保存完整 MP4', () => saveStream(info, selected(), 'mp4'));
    save.classList.add('bpm-save');
    const copy = chip('复制直链', '复制完整 MP4 地址', () => {
      if (!selected().audio) copyText(selected().url, 'MP4 直链');
    });
    const hint = el('span');
    if (activeSave?.key === lastKey || lastSave?.key === lastKey) {
      const previous = (activeSave || lastSave).option;
      const index = files.findIndex(f => fileKey(f) === previous);
      if (index >= 0) select.selectedIndex = index;
    }
    const update = () => {
      copy.hidden = !!selected().audio;
      const method = selected().audio ? '视频和音频会自动合并为 MP4' : '完整 MP4 · 含音频';
      hint.textContent = site === 'youtube' ? '当前网页 · ' + method : method;
    };
    select.addEventListener('change', update);
    update();
    return el('div', { class: 'bpm-files' }, [
      el('div', { class: 'bpm-pick' }, [select, save]),
      el('div', { class: 'bpm-hint' }, [hint, copy])
    ]);
  }

  async function openMenu(anchor, resolved, download = false) {
    closeMenu();
    menuOpen = true;
    anchor?.classList.add('is-open');
    const menu = el('div', { id: MENU_ID, 'data-site': site, role: 'dialog', 'aria-label': '视频下载', tabindex: '-1' });
    const refresh = chip('重新解析', '更新画质和下载地址', () => {
      cache = {};
      lastSave = null;
      openMenu(anchor);
    });
    const close = chip('×', '关闭', () => closeMenu(true));
    close.setAttribute('aria-label', '关闭下载菜单');
    close.classList.add('bpm-close');
    menu.addEventListener('contextmenu', (e) => e.preventDefault());
    document.body.appendChild(menu);

    menu.append(el('div', { class: 'bpm-head' }, [
      el('div', { class: 'bpm-title', text: '正在获取画质…' }), close
    ]));
    positionMenu(menu, anchor);
    menu.focus({ preventScroll: true });

    try {
      const info = resolved || await resolveVideo();
      if (!menu.isConnected) return;
      if (currentKey() !== lastKey) return closeMenu();
      menu.replaceChildren();
      const seconds = Math.round(info.durationSec);
      const duration = seconds ? [Math.floor(seconds / 3600) || '', Math.floor(seconds / 60) % 60, seconds % 60]
        .filter(n => n !== '').map((n, i) => i ? String(n).padStart(2, '0') : n).join(':') : '';
      const sub = [info.owner, info.part, duration].filter(Boolean).join(' · ');
      const title = info.title || '当前视频';
      menu.append(el('div', { class: 'bpm-head' }, [
        el('div', { class: 'bpm-caption' }, [
          el('div', { class: 'bpm-title', text: title, title }),
          sub ? el('div', { class: 'bpm-sub', text: sub }) : null
        ]), close
      ]));
      const files = Media.completeFiles(info, settings.preferCodec);
      if (files.length) menu.append(filePicker(info, files));
      else if (info.notice) menu.append(el('div', { class: 'bpm-empty', text: info.notice }));
      menu.append(el('div', { class: 'bpm-status', role: 'status', hidden: '' }));
      const localStream = info.allowLocal && info.localEnabled ? { local: true } : null;
      if (localStream) {
        const local = chip('本机下载', '由本机 yt-dlp 和 FFmpeg 保存到下载目录',
          () => saveStream(info, localStream));
        local.classList.add('bpm-save');
        menu.appendChild(rowGroup('本机组件 · 不使用网页登录', [local]));
      }
      if (info.allowLocal && !info.localEnabled && !files.length) {
        menu.appendChild(el('div', { class: 'bpm-empty', text: '可在扩展设置中启用 Windows 本机下载，自动合并音画。' }));
      }
      const links = [];
      if (info.pageUrl) {
        links.push(chip('页面链接', '', () => copyText(info.pageUrl, '视频页面链接')));
        links.push(chip('标题 + 链接', '', () => copyText(info.title + '\n' + info.pageUrl, '标题 + 链接')));
      }
      if (info.pic) links.push(chip('封面', '', () => copyText(info.pic, '封面图片链接')));
      if (links.length) menu.appendChild(rowGroup('复制', links));
      const details = el('details', { class: 'bpm-streams' }, [
        el('summary', { text: '单独下载视频流或音频' })
      ]);
      details.addEventListener('toggle', () => positionMenu(menu, anchor));
      if (info.videos.length) details.appendChild(section('视频流 · 无声'));
      if (info.videos.length) {
        // 按清晰度分组，每档一行，编码做成行内小按钮
        const groups = new Map();
        for (const v of info.videos) {
          if (!groups.has(v.quality)) groups.set(v.quality, []);
          groups.get(v.quality).push(v);
        }
        const qualities = [...groups.keys()].sort((a, b) => b - a);
        for (const q of qualities) {
          const list = groups.get(q).sort(
            (a, b) => (CODEC_ORDER[a.codecKey] ?? 9) - (CODEC_ORDER[b.codecKey] ?? 9) || b.bandwidth - a.bandwidth
          );
          const chips = list.map(v => el('span', { class: 'bpm-pair' }, [
            chip((v.codec + ' ' + compactSize(v.size)).trim(), '复制视频流直链', () => copyText(v.url, v.name)),
            downloadButton(info, v, v.ext || 'm4s')
          ]));
          details.appendChild(rowGroup(list[0].name, chips));
        }
      }
      if (info.audios.length) {
        details.appendChild(section('纯音频'));
        const sorted = [...info.audios].sort((a, b) => b.bandwidth - a.bandwidth);
        for (const a of sorted) {
          details.appendChild(rowGroup(a.name + (a.ext ? ' · ' + a.codec : ''), [
            chip(compactSize(a.size) || '复制', '复制音频流直链', () => copyText(a.url, a.name)),
            downloadButton(info, a, a.ext || 'm4s')
          ]));
        }
      }
      if (info.videos.length || info.audios.length) {
        details.append(el('div', { class: 'bpm-empty', text: '点编码或大小复制直链。单独下载的视频流没有声音。' }));
        menu.append(details);
      }
      menu.append(el('div', { class: 'bpm-footer' }, [refresh]));
      showSave();
      positionMenu(menu, anchor);
      if (download && !activeSave) {
        const best = files[0] || localStream;
        if (best && (best.local || site === 'douyin' || navigator.userActivation.isActive)) {
          const alternatives = site === 'youtube' && !best.local
            ? [!best.audio && files.find(f => f.audio), localStream].filter(Boolean) : [];
          void saveStream(info, best, 'mp4', alternatives);
        } else if (best) {
          toast('画质已就绪，请点「下载视频」选择保存位置');
        }
      }
    } catch (err) {
      if (!menu.isConnected) return;
      menu.replaceChildren();
      menu.appendChild(el('div', { class: 'bpm-head' }, [el('div', { class: 'bpm-title', text: '解析失败' }), close]));
      menu.appendChild(el('div', { class: 'bpm-error', text: (err && err.message) || String(err) }));
      const actions = [refresh];
      if (canonicalPageUrl()) actions.push(chip('复制页面链接', '', () => copyText(canonicalPageUrl(), '视频页面链接')));
      menu.append(el('div', { class: 'bpm-footer' }, actions));
      positionMenu(menu, anchor);
    }
  }

  // 用捕获阶段的 mousedown，避免 B 站播放器等元素拦截冒泡导致点外部关不掉菜单
  document.addEventListener(
    'mousedown',
    (e) => {
      if (!menuOpen) return;
      const t = e.target instanceof Element ? e.target : null;
      if (t && (t.closest('#' + MENU_ID) || t.closest('#' + BTN_ID))) return;
      closeMenu();
    },
    true
  );
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeMenu(true);
  });
  window.addEventListener(
    'scroll',
    (e) => {
      // 菜单内部滚动不关闭菜单
      const t = e.target;
      if (menuOpen && !activeSave && !(t instanceof Node && t instanceof Element && t.closest('#' + MENU_ID))) closeMenu();
    },
    true
  );
  window.addEventListener('resize', () => {
    if (!menuOpen) return;
    if (activeSave) positionMenu(document.getElementById(MENU_ID), document.getElementById(BTN_ID));
    else closeMenu();
  });

  // 独立挂载，避免干扰 B 站的 Vue 水合和其他站点的原生操作栏。
  function currentPlayer(loc) {
    if (loc.video) return loc.video;
    if (site === 'bili') return document.querySelector('#bilibili-player, .bpx-player-container, .bpx-player-video-wrap video');
    if (loc.short) return document.querySelector('ytd-reel-video-renderer[is-active] video') || document.querySelector('ytd-shorts video');
    return document.querySelector('ytd-watch-flexy #movie_player, #movie_player');
  }

  function place(btn, loc) {
    const hide = () => {
      btn.style.display = 'none';
      if (btn.classList.contains('is-open') && (!activeSave || document.fullscreenElement)) closeMenu();
    };
    if (!loc || document.fullscreenElement) return hide();
    const rect = selector => document.querySelector(selector)?.getBoundingClientRect();
    const player = currentPlayer(loc);
    const video = player?.getBoundingClientRect();
    const floating = ['hover', 'always'].includes(settings.buttonPosition);
    let x, y, compact = false, round = false;
    btn.style.display = 'inline-flex';
    if (floating) {
      if (!video || video.width < 100 || video.height < 120) return hide();
      if (settings.buttonPosition === 'hover' && !menuOpen && !btn.matches(':hover')
        && !player.matches(':hover') && !player.parentElement?.matches('xgplayer:hover, [data-e2e="player-container"]:hover')) return hide();
      compact = round = true;
      x = video.right - 56;
      y = video.top + 16;
    } else if (loc.short) {
      const share = site === 'douyin' && rect('[data-e2e="detail-video-info"] [data-e2e="video-share-icon-container"]');
      const published = share?.width && rect('[data-e2e="detail-video-publish-time"]');
      if (published && published.left - share.right > 204) {
        x = share.right + 28;
        y = share.top + share.height / 2 - 12;
      } else {
        if (!video?.width || video.bottom <= 80 || video.top >= innerHeight) return hide();
        const rail = site === 'youtube' ? rect('ytd-reel-video-renderer[is-active] #actions')
          : player.closest('[data-e2e="feed-active-video"]')?.querySelector('[data-e2e="video-like"], [data-e2e="video-player-digg"]')?.getBoundingClientRect();
        compact = round = true;
        if (rail?.width > 0 && rail.width < 96 && rail.left >= video.right && rail.top > Math.max(video.top, 56) + 60) {
          x = rail.left + (rail.width - 40) / 2;
          y = rail.top - 54;
        } else {
          // 仅使用画面外的空白边距，不覆盖视频或已有控件。
          x = video.right + 8;
          y = Math.max(video.top, 56) + 16;
          if (x + 40 > innerWidth) x = video.left - 48;
          const hit = document.elementsFromPoint(x + 20, y + 20)
            .find(el => !el.closest('#' + BTN_ID + ', #' + MENU_ID));
          if (!hit?.contains(player)) return hide();
        }
        if (y + 40 > video.bottom) return hide();
      }
    } else {
      const bili = site === 'bili';
      const regular = bili && rect('.video-toolbar-right');
      const right = bili ? regular || rect('.toolbar-right')
        : rect('ytd-watch-metadata #top-level-buttons-computed') || rect('ytd-watch-metadata #actions-inner > *');
      const left = rect(bili ? (regular ? '.video-toolbar-left' : '.toolbar-left') : 'ytd-watch-metadata #owner');
      if (!right?.width || !right.height || right.bottom < 0 || right.top > innerHeight) return hide();
      btn.classList.toggle('is-ogv', bili && !regular);
      const minX = (left?.right || 0) + (bili ? 10 : 12);
      const gap = bili ? (regular ? 24 : 12) : 8;
      compact = right.left - gap - minX < (bili ? 60 : 82);
      btn.classList.toggle('is-compact', compact);
      btn.classList.remove('is-short');
      x = right.left - (compact ? 6 : gap) - btn.offsetWidth;
      y = right.top + (right.height - btn.offsetHeight) / 2;
      // 最窄时由扩展弹窗提供入口，绝不把按钮挪到视频画面里。
      if (x < minX) return hide();
    }
    btn.classList.toggle('is-compact', compact);
    btn.classList.toggle('is-short', round);
    btn.title = '左键下载 · 右键复制 · Shift + 左键选画质';
    x = Math.round(x);
    y = Math.round(y);
    const w = btn.offsetWidth, h = btn.offsetHeight;
    if (x < 0 || x + w > innerWidth || y < 0 || y + h > innerHeight) return hide();
    if (!floating && video?.width && x < video.right && x + w > video.left && y < video.bottom && y + h > video.top) return hide();
    if (site === 'douyin') {
      const underneath = document.elementsFromPoint(x + w / 2, y + h / 2)
        .find(el => !el.closest('#' + BTN_ID + ', #' + MENU_ID));
      if (underneath && !underneath.closest('[data-e2e="video-detail"], [data-e2e="feed-active-video"], [data-e2e="player-container"], xgplayer')
        && underneath !== loc.video && !underneath.contains(loc.video) && underneath.getBoundingClientRect().width > innerWidth * .8) return hide();
    }
    btn.style.left = x + 'px';
    btn.style.top = y + 'px';
  }

  function mount(loc) {
    let btn = document.getElementById(BTN_ID);
    if (!btn) {
      btn = el('button', { id: BTN_ID, type: 'button', 'data-site': site,
        'aria-label': '下载视频，右键复制，Shift 加左键选画质', 'aria-haspopup': 'dialog' });
      const svg = document.createElementNS(svgNS, 'svg');
      svg.setAttribute('class', 'bili-parse-icon');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('width', '24');
      svg.setAttribute('height', '24');
      svg.innerHTML = ICON_LINK;
      btn.appendChild(svg);
      btn.appendChild(el('span', { class: 'bili-parse-text', text: '下载' }));
      btn.addEventListener('click', (e) => {
        if (!e.isTrusted || e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        if (e.detail > 1 || currentKey() !== lastKey) return;
        if (e.shiftKey && menuOpen) closeMenu(true);
        else if (!activeSave || !menuOpen) {
          if (!e.shiftKey && !activeSave) lastSave = null;
          openMenu(btn, null, !e.shiftKey && !activeSave);
        }
      });
      btn.addEventListener('contextmenu', (e) => {
        if (!e.isTrusted) return;
        e.preventDefault();
        e.stopPropagation();
        if (currentKey() === lastKey) handleCopy(btn);
      });

      document.body.appendChild(btn);
    }
    place(btn, loc);
  }

  function unmount() {
    closeMenu();
    const btn = document.getElementById(BTN_ID);
    if (btn) btn.remove();
  }

  // 操作栏无空位时，仍可从浏览器的扩展弹窗主动打开菜单。
  chrome.runtime.onMessage.addListener((msg, sender, respond) => {
    if (sender.id !== chrome.runtime.id || !['hasVideo', 'openVideoMenu'].includes(msg?.type)) return;
    const available = !!parseLocation() && !document.fullscreenElement;
    if (available && msg.type === 'openVideoMenu') {
      tick();
      openMenu(null);
    }
    respond(available);
  });

  // 设置
  chrome.storage.local.get(DEFAULTS, (v) => {
    settings = { ...DEFAULTS, ...(v || {}) };
    schedule();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    for (const [k, c] of Object.entries(changes)) if (k in settings) settings[k] = c.newValue ?? DEFAULTS[k];
    if (changes.buttonPosition) {
      closeMenu();
      schedule();
    }
  });

  function currentKey(loc = parseLocation()) {
    if (!loc) return '';
    if (site === 'youtube') return loc.id;
    if (site === 'douyin') return loc.id || loc.src || 'feed';
    // Bilibili can localize the same URL or add tracking parameters mid-save.
    if (loc.kind === 'pgc') return loc.epId ? 'ep' + loc.epId : 'ss' + loc.seasonId;
    return (loc.bvid || 'av' + loc.aid) + ':p' + loc.p;
  }
  let lastKey;
  function tick() {
    const loc = parseLocation();
    const key = currentKey(loc);
    if (key !== lastKey) {
      lastSave = null;
      lastKey = key;
      cache = {};
      unmount();
    }
    if (key) mount(loc);
  }
  let frame;
  function schedule() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      tick();
    });
  }
  new MutationObserver(schedule).observe(document.documentElement, { childList: true, subtree: true });
  for (const event of ['resize', 'scroll', 'popstate', 'yt-navigate-finish', 'loadedmetadata', 'play', 'fullscreenchange']) {
    window.addEventListener(event, schedule, { capture: true, passive: true });
  }
  for (const event of ['pointerover', 'pointerout']) {
    document.addEventListener(event, () => {
      if (settings.buttonPosition === 'hover') schedule();
    }, { capture: true, passive: true });
  }
  setInterval(schedule, 1500);
  tick();
})();

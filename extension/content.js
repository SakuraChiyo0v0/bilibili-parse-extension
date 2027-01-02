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

  const DEFAULTS = { singleClickMode: 'mp4', preferCodec: 'auto', showToast: true };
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
    return head.startsWith('hev') || head === 'hvc1' ? 'hev' : head.startsWith('avc') ? 'avc' : head.startsWith('av01') ? 'av01' : head;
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
    if (!btn || activeSave) return;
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
  async function biliGet(url, timeout = 12000) {
    const deadline = Date.now() + timeout;
    try {
      const res = await fetch(url, { credentials: 'include', signal: AbortSignal.timeout(timeout), headers: { Accept: 'application/json' } });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return await res.json();
    } catch (err) {
      if (err.name !== 'TypeError') throw err;
      // 页面来源导致 CORS 被拒时，交给后台服务进程请求
      const viaBg = await chrome.runtime.sendMessage({ type: 'biliFetch', url, deadline }).catch(() => null);
      if (viaBg && viaBg.ok) return viaBg.data;
      if (viaBg?.error && /^HTTP \d{3}$/.test(viaBg.error)) throw new Error(viaBg.error);
      if (Date.now() >= deadline) throw new DOMException('请求超时', 'TimeoutError');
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
    const read = current => request({ type: 'player', id: current.id, index: current.index, src: current.src });
    let data = await read(loc);
    if (site === 'youtube') {
      info.localEnabled = data.localEnabled;
      info.pic = 'https://i.ytimg.com/vi/' + loc.id + '/hqdefault.jpg';
      return Media.youtube(info, data);
    }
    // A newly opened modal can expose its title before its MP4 addresses.
    const links = () => data.sources.map(v => Media.safeMedia(site, v)).filter(Boolean);
    for (const delay of [350, 850]) {
      if (data.blocked || links().length || !loc.id) break;
      await new Promise(resolve => setTimeout(resolve, delay));
      const current = parseLocation();
      if (current?.id !== loc.id || current.video !== loc.video) throw new Error('视频已切换，请重新解析');
      data = await read(current);
    }
    if (/^\d+$/.test(data.id)) info.pageUrl = 'https://www.douyin.com/video/' + data.id;
    info.title = data.title || loc.video.closest('[data-e2e="feed-active-video"]')
      ?.querySelector('[data-e2e="video-desc"]')?.textContent || info.title;
    info.pic = /^https:\/\//.test(data.pic) ? data.pic : '';
    info.owner = data.owner;
    info.durationSec = Number.isFinite(data.durationSec) ? data.durationSec : 0;
    const [url, ...backups] = links();
    if (url) info.mp4 = { name: '当前视频', url, backups: backups.slice(0, 2) };
    else if (data.blocked) info.notice = '当前视频受保护，无法直接保存。';
    else if (loc.video.readyState < 1) info.notice = '视频还未加载，请在开始播放后点「重新解析」。';
    else info.notice = '当前视频没有可直接保存的完整文件。可以复制页面链接。';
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
      }

      const base = loc.kind === 'ugc'
        ? `https://api.bilibili.com/x/player/playurl?bvid=${info.bvid}&cid=${info.cid}`
        : `https://api.bilibili.com/pgc/player/web/playurl?ep_id=${loc.epId}`;
      const ensureCurrent = () => {
        if (currentKey() !== key || cache.promise !== promise) throw new DOMException('视频已切换', 'AbortError');
      };
      const { body, playError, mp4, mp4Error } = await Media.biliPlayback((query, timeout) => {
        ensureCurrent();
        return biliGet(base + '&' + query, timeout);
      });
      ensureCurrent();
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
        ...Media.biliSources(v)
      })).filter(v => v.url);
      info.audios = (dash.audio || []).map((a) => ({
        quality: a.id,
        name: audioName(a.id),
        codecs: a.codecs,
        codec: codecLabel(a.codecs),
        bandwidth: a.bandwidth,
        size: a.bandwidth && dur ? (a.bandwidth * dur) / 8 : 0,
        ...Media.biliSources(a)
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
          ...Media.biliSources(hi)
        });
      }
      info.audios = info.audios.filter(a => a.url);

      if (mp4) {
        info.mp4 = { ...mp4, name: QUALITY_NAME[mp4.quality] || '完整视频' };
      } else if (!info.videos.length && !info.audios.length) {
        const reason = mp4Error || playError;
        if (reason) throw new Error(`获取播放地址失败（${reason}）`);
        info.notice = '没有可用的完整视频或独立音视频流。';
      } else {
        info.mp4Error = mp4Error;
        info.notice = mp4Error ? `无法获取 MP4 直链（${mp4Error}），请稍后重新解析。`
          : '没有可用的完整 MP4，可展开下方选项单独保存音视频流。';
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
        const reason = info.mp4Error ? '直链解析失败，' + info.mp4Error : '无完整 MP4 直链';
        await copyText(info.pageUrl, `页面链接（${reason}）`);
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
      if (info.pageUrl) await copyText(info.pageUrl, '页面链接（所选内容不可用）');
      else toast('没有可复制的内容', true);
    } catch (err) {
      if (err.name === 'AbortError' || !btn.isConnected || currentKey() !== lastKey) return;
      if (canonicalPageUrl()) {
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
  let menuResize;

  function closeMenu(restoreFocus = false) {
    menuResize?.disconnect();
    const m = document.getElementById(MENU_ID);
    if (m) m.remove();
    menuOpen = false;
    const btn = document.getElementById(BTN_ID);
    if (btn) {
      btn.classList.remove('is-open');
      btn.setAttribute('aria-expanded', 'false');
    }
    if (m && restoreFocus) btn?.focus({ preventScroll: true });
  }

  // Chrome can leave old buttons on open pages after the extension reloads.
  function canInteract() {
    if (chrome.runtime?.id) return currentKey() === lastKey;
    closeMenu();
    toast('扩展已重载，请刷新视频页后再试', true);
    return false;
  }

  // 行内小按钮：用于同一清晰度下的多种编码、多种音频码率，避免铺成长列表
  function chip(label, title, onClick) {
    const c = el('button', { type: 'button', class: 'bpm-chip', text: label });
    if (title) c.title = title;
    c.addEventListener('click', (e) => {
      e.stopPropagation();
      if (e.isTrusted && canInteract()) onClick();
    });
    return c;
  }

  // 编码排序：H.264 兼容性最好排最前，其次 HEVC、AV1
  const CODEC_ORDER = { avc: 0, hev: 1, av01: 2 };

  function positionMenu(menu, anchor) {
    if (!menu?.isConnected) return;
    const r = anchor?.getBoundingClientRect() || { right: innerWidth - 12, top: 0, bottom: 0 };
    const mw = menu.offsetWidth || 340;
    const mh = menu.offsetHeight || 300;
    let left = r.right - mw;
    let top = r.top - mh - 12;
    if (anchor?.classList.contains('is-short') && r.left > mw + 20) {
      left = r.left - mw - 12;
      top = r.top;
    } else if (top < 8) top = r.bottom + 12;
    left = Math.max(8, Math.min(left, window.innerWidth - mw - 8));
    top = Math.max(8, Math.min(top, window.innerHeight - mh - 8));
    menu.style.left = left + 'px';
    menu.style.top = top + 'px';
  }

  // One active save per page. The status survives closing and reopening the menu.
  let activeSave;
  let lastSave;
  const BUTTON_HINT = '左键选择下载方式 · 右键复制';
  let ringTimer;
  function renderProgress(btn = document.getElementById(BTN_ID)) {
    if (!btn) return;
    const job = activeSave || lastSave;
    const current = job && job.key === lastKey && (activeSave || job.until > Date.now());
    let state = '';
    if (current && !job.cancelled) {
      if (activeSave) state = Number.isFinite(job.percent) ? 'progress' : 'waiting';
      else state = job.error ? 'error' : 'done';
    }
    const title = state ? job.text : BUTTON_HINT;
    if (btn.title !== title) {
      btn.title = title;
      btn.setAttribute('aria-label', title);
    }
    const label = btn.querySelector('.bili-parse-text');
    const text = state === 'progress' ? job.percent + '%' : state === 'error' ? '失败' : state === 'done' ? '完成' : '下载';
    if (label.textContent !== text) label.textContent = text;
    if (!state) {
      delete btn.dataset.transfer;
      btn.querySelector('.bili-parse-ring')?.remove();
      return;
    }
    btn.dataset.transfer = state;
    let svg = btn.querySelector('.bili-parse-ring');
    if (!svg) {
      svg = document.createElementNS(svgNS, 'svg');
      svg.classList.add('bili-parse-ring');
      svg.setAttribute('aria-hidden', 'true');
      for (let i = 0; i < 2; i++) {
        const path = document.createElementNS(svgNS, 'path');
        path.setAttribute('pathLength', '100');
        svg.append(path);
      }
      btn.append(svg);
    }
    // Draw clockwise from top centre, keeping a constant gap around both
    // toolbar pills and the circular player button. No stretching at the ends.
    const w = btn.offsetWidth, h = btn.offsetHeight;
    if (w && h && svg.dataset.size !== w + ':' + h) {
      svg.dataset.size = w + ':' + h;
      const r = h / 2 + 2, pad = btn.classList.contains('is-compact') || site === 'youtube' ? 2 : 6;
      const right = w + pad - r, left = r - pad;
      const arc = 'a' + r + ' ' + r + ' 0 0 1 0 ';
      const d = 'M' + w/2 + ' -2 H' + right + arc + (2*r) + 'H' + left + arc + (-2*r) + 'Z';
      for (const path of svg.children) path.setAttribute('d', d);
    }
    svg.lastElementChild.style.strokeDasharray = (state === 'progress' ? job.percent : state === 'waiting' ? 24 : 100) + ' 100';
  }

  function updateProgress(job, stage, bytes, total) {
    if (job !== activeSave) return;
    job.percent = total > 0 ? Math.min(99, Math.floor(100 * bytes / total)) : null;
    const amount = job.percent === null ? formatSize(bytes) : job.percent + '%';
    job.text = stage + (amount ? ' ' + amount : '') + ' · 请保持页面打开';
    const status = document.querySelector('#' + MENU_ID + ' .bpm-status');
    const label = status?.querySelector('span');
    if (label) label.textContent = job.text;
    const progress = status?.querySelector('progress');
    if (progress && job.percent !== null) progress.value = job.percent;
    renderProgress();
  }

  function showSave() {
    renderProgress();
    const status = document.querySelector('#' + MENU_ID + ' .bpm-status');
    if (!status) return;
    const job = activeSave || (lastSave?.key === lastKey && lastSave);
    const menu = status.closest('#' + MENU_ID);
    status.hidden = !job;
    status.classList.toggle('bpm-error', !!job?.error);
    status.replaceChildren();
    if (job) {
      const line = el('div', { class: 'bpm-line' }, [el('span', { text: job.text })]);
      if (job.cancel) line.append(chip('取消', '停止保存', job.cancel));
      status.append(line);
      if (activeSave) {
        const bar = el('progress', { max: 100, 'aria-label': '下载进度' });
        if (Number.isFinite(job.percent)) bar.value = job.percent;
        status.append(bar);
      }
    }
    let current;
    for (const row of menu.querySelectorAll('.bpm-media')) {
      const match = job?.option === row.dataset.source;
      row.classList.toggle('bpm-current', match);
      if (match && !row.closest('[hidden]')) current = row;
    }
    const body = menu.querySelector('.bpm-body');
    if (current && current.nextElementSibling !== status) current.after(status);
    if (job?.option && !current && !activeSave) status.hidden = true;
    if (!current && status.parentElement !== body) body.prepend(status);
    if (activeSave && !status.hidden) {
      const overflow = status.getBoundingClientRect().bottom - body.getBoundingClientRect().bottom;
      if (overflow > 0) body.scrollTop += overflow;
    }
    for (const btn of menu.querySelectorAll('.bpm-save')) btn.disabled = !!activeSave;
  }

  async function fetchStream(stream, signal) {
    let failure;
    for (const value of [stream.url, ...(stream.backups || [])]) {
      const url = Media.safeMedia(site, value);
      if (!url) continue;
      try {
        // Chrome applies the current tab's cookie policy. Never read cookies
        // or forward account data to the native host.
        const res = await fetch(url, { signal, credentials: site === 'youtube' ? 'include' : 'same-origin',
          headers: site === 'bili' ? {} : { Range: 'bytes=0-' } });
        const fullRange = site !== 'bili' && res.status === 206 &&
          /^bytes 0-(\d+)\/(\d+)$/.exec(res.headers.get('Content-Range') || '');
        if ((res.status !== 200 && !(fullRange && +fullRange[1] + 1 === +fullRange[2])) || !res.body || /text\/|json|html/i.test(res.headers.get('content-type') || '')) {
          await res.body?.cancel();
          if (res.status === 403) throw new Error('下载地址被拒绝 (403)，请重新解析或换个画质');
          throw new Error('媒体响应异常 (' + res.status + ')');
        }
        if (site !== 'bili') {
          const size = Number(res.headers.get('Content-Length'));
          if (fullRange) {
            if (size && size !== +fullRange[2]) {
              await res.body.cancel();
              throw new Error('媒体长度不一致');
            }
            stream.size ||= +fullRange[2];
          }
          if (!Media.safeMedia(site, res.url) || (stream.size && size && size !== stream.size)) {
            await res.body.cancel();
            throw new Error('未收到完整的媒体文件');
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

  // Chrome can spool a streamed Blob to disk. Do not create a destination
  // file until both the response and any merge have completed successfully.
  async function publishVideo(job, blob, title, label, ext) {
    if (!blob.size) throw new Error('未收到媒体数据');
    if (site === 'douyin' && await blob.slice(4, 8).text() !== 'ftyp') throw new Error('未收到有效的 MP4 文件');
    if (job.key !== currentKey()) throw new Error('视频已切换，请重新解析');
    // A streamed Response has no MIME type by default. Chrome may otherwise
    // replace the requested extension with .txt when it saves the blob.
    const mime = { mp4: 'video/mp4', webm: 'video/webm', m4a: 'audio/mp4' }[ext];
    const url = URL.createObjectURL(blob.type || !mime ? blob : blob.slice(0, blob.size, mime));
    try {
      const result = await request({ type: 'savePrepared', id: job.key, url, title, label, ext, token: job.token });
      if (result?.cancelled) throw new DOMException('取消', 'AbortError');
      return result?.name || Media.filename(title, label, ext);
    } catch (err) {
      if (err.name === 'AbortError') throw err;
      throw new DOMException(err.message, 'OperationError');
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  async function writeMedia(job, file, stream) {
    const controller = new AbortController();
    const { signal } = controller;
    job.percent = null;
    job.text = site === 'youtube' ? '正在通过当前 YouTube 网页下载…' : '正在连接，请保持页面打开';
    job.cancel = () => controller.abort();
    showSave();
    let writable, pending;
    try {
      const streams = stream.audio ? [stream.video, stream.audio] : [stream];
      const responses = await Promise.all(streams.map(s => fetchStream(s, signal)));
      const lengths = responses.map((r, i) => Number(r.headers.get('Content-Length')) ||
        (site === 'bili' ? 0 : streams[i].size));
      const total = lengths.every(n => n > 0) ? lengths.reduce((a, b) => a + b) : 0;
      let received = 0, lastUpdate = -Infinity;
      const bodies = responses.map((r, index) => {
        let bytes = 0;
        const expected = lengths[index];
        return r.body.pipeThrough(new TransformStream({
          transform(chunk, output) {
            bytes += chunk.length;
            received += chunk.length;
            if (performance.now() - lastUpdate > 250) {
              lastUpdate = performance.now();
              updateProgress(job, stream.audio ? '合并中' : '保存中', received, total);
            }
            output.enqueue(chunk);
          },
          flush() {
            if (!bytes || (expected && expected !== bytes)) throw new Error('文件不完整');
          }
        }), { signal });
      });
      if (site !== 'bili') {
        const pipe = new TransformStream();
        writable = stream.audio ? pipe.writable.getWriter() : pipe.writable;
        pending = new Response(pipe.readable).blob();
        pending.catch(() => {}); // observed below, even if the writer fails first
      } else writable = await file.createWritable();
      if (stream.audio) await Mux.merge(bodies[0], bodies[1], writable);
      else await bodies[0].pipeTo(writable, { preventClose: true, preventAbort: true, signal });
      signal.throwIfAborted();
      delete job.cancel;
      job.percent = 99;
      job.text = '正在写入文件…';
      showSave();
      await writable.close();
      if (pending) {
        const name = await publishVideo(job, await pending, file.title, file.label, file.ext);
        job.text = (stream.audio ? '网页合并' : '网页直下') + ' · 已保存 ' + name;
      } else job.text = '已保存 ' + file.name;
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

  async function saveSegments(job, info) {
    const controller = new AbortController();
    const { signal } = controller;
    job.cancel = () => {
      controller.abort();
      document.dispatchEvent(new Event(job.token));
    };
    job.percent = null;
    job.text = '正在加载播放器原始分段…';
    showSave();
    const progress = e => {
      if (Number.isFinite(e.detail) && e.detail >= 0 && e.detail <= 1) {
        updateProgress(job, '加载原始分段', e.detail, 1);
      }
    };
    document.addEventListener(job.token + '-progress', progress);
    let data;
    try {
      data = await request({ type: 'segments', id: job.key, token: job.token });
      signal.throwIfAborted();
      if (data.error) throw new Error(data.error);
      job.text = '正在合并原始音视频…';
      showSave();
      const blob = await mergeSegments(data.tracks, data.duration, signal);
      signal.throwIfAborted();
      delete job.cancel;
      const name = await publishVideo(job, blob, info.title, '', 'mp4');
      job.text = '原始分段 · 已保存 ' + name;
    } finally {
      delete job.cancel;
      document.removeEventListener(job.token + '-progress', progress);
      for (const t of data?.tracks || []) {
        if (t.url.startsWith('blob:' + location.origin + '/')) URL.revokeObjectURL(t.url);
      }
    }
  }

  async function saveStream(info, stream, ext, option) {
    if (activeSave || currentKey() !== lastKey) return;
    clearTimeout(ringTimer);
    clearTimeout(flashTimer);
    const btn = document.getElementById(BTN_ID);
    if (btn?.classList.contains('is-done')) {
      btn.classList.remove('is-done');
      setIcon(btn, ICON_LINK);
    }
    const job = activeSave = { key: lastKey, token: crypto.randomUUID(), info, option, text: '准备下载…' };
    showSave();
    try {
      // Mark the tab busy before checking the worker lock, closing the race with auto-update.
      await request({ type: 'beginSave' });
      if (stream.local) {
        job.text = '本机下载中，不使用网页登录状态…';
        showSave();
        const name = await request({ type: 'localDownload', id: job.key, token: job.token });
        job.text = '本机下载 · 已保存到 Downloads：' + name;
      } else if (stream.segments) {
        await saveSegments(job, info);
      } else {
        const title = site === 'douyin' ? info.title.split(/\s+#/)[0].trim() || info.title
          : [info.title, info.part].filter(Boolean).join(' ');
        const file = site !== 'bili' ? { title, label: stream.name, ext }
          : await window.showSaveFilePicker({ suggestedName: Media.filename(title, stream.name, ext) });
        await writeMedia(job, file, stream);
      }
      if (!menuOpen || job.key !== lastKey) toast(job.text);
    } catch (err) {
      if (err.name === 'AbortError') {
        job.text = '已取消保存';
        job.cancelled = true;
      } else {
        cache = {};
        job.error = true;
        job.text = '下载失败：' + (err.message === 'Failed to fetch' ? '媒体请求失败' : err.message);
        if (info.canBuffer && location.pathname === '/watch' && err.message.includes('403')) {
          job.text = '直链被拒绝 (403)，请点「合并下载」使用播放器分段。';
        } else if (stream.audio && info.mp4) job.text += '。可改选 ' + info.mp4.name + ' 完整 MP4';
        if (!menuOpen || job.key !== lastKey) toast(job.text, true);
      }
    } finally {
      delete job.cancel;
      delete job.info;
      lastSave = job;
      job.until = Date.now() + (job.error ? 5000 : 1800);
      ringTimer = setTimeout(() => renderProgress(), job.until - Date.now() + 25);
      activeSave = null;
      showSave();
    }
  }

  const icons = {
    download: 'M12 3v12m-5-5 5 5 5-5M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4',
    link: 'M9 15l6-6M7 12l-2 2a4 4 0 0 0 6 6l3-3M17 12l2-2a4 4 0 0 0-6-6l-3 3',
    refresh: 'M20 10a8 8 0 0 0-14-3L4 10m0-6v6h6M4 14a8 8 0 0 0 14 3l2-3m0 6v-6h-6',
    more: 'M4 12h.1M12 12h.1M20 12h.1',
    arrow: 'M6 9l6 6 6-6',
    close: 'M5 5l14 14M5 19 19 5'
  };

  function icon(name) {
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(svgNS, 'path');
    path.setAttribute('d', icons[name]);
    path.setAttribute('stroke-width', name === 'more' ? 4 : 1.7);
    svg.append(path);
    return svg;
  }

  function iconAction(name, label, action) {
    const button = chip('', label, action);
    button.setAttribute('aria-label', label);
    button.append(icon(name));
    return button;
  }

  function mediaRow(info, stream, kind, label) {
    const full = kind === 'full';
    const method = stream.audio ? '音画合并为 MP4' : full ? 'MP4' : stream.codec;
    const methodKey = stream.audio ? 'merge' : 'direct';
    const track = kind === 'video' ? info.videos.indexOf(stream) : info.audios.indexOf(stream);
    const source = [kind, stream.quality, stream.codecKey, full ? methodKey : track].join('/');
    const title = ['下载 ' + stream.name, method, !stream.audio && '右键复制直链'].filter(Boolean).join(' · ');
    const row = chip('', title, () => saveStream(info, stream, full ? 'mp4' : stream.ext || 'm4s', source));
    row.classList.add('bpm-save', 'bpm-media');
    row.dataset.source = source;
    row.dataset.method = methodKey;
    row.append(el('span', { class: 'bpm-name', text: label }));
    if (site === 'youtube' && full) row.append(el('span', { class: 'bpm-method', text: stream.audio ? '音画合并' : '直链下载' }));
    const size = formatSize(stream.size).replace(/\.0+ |(\.\d)0 /, '$1 ');
    row.append(el('span', { class: 'bpm-size', text: size }), icon('download'));
    if (!stream.audio) {
      row.dataset.copy = '';
      row.addEventListener('contextmenu', e => {
        e.preventDefault();
        if (e.isTrusted && canInteract()) copyText(stream.url, full ? 'MP4 直链' : stream.name);
      });
    }
    return row;
  }

  function mediaTabs(menu, info, complete) {
    const tabs = el('div', { class: 'bpm-tabs', role: 'group', 'aria-label': '下载类型' });
    const body = el('div', { class: 'bpm-body' });
    const video = el('div', { class: 'bpm-video-grid' });
    const audio = el('div', { class: 'bpm-audio-grid' });
    const panels = [
      ['完整视频', complete, 'full'],
      ['仅视频', video, 'video'],
      ['仅音频', audio, 'audio']
    ];
    const status = el('div', { class: 'bpm-status', role: 'status', hidden: '' });
    const job = activeSave || lastSave;
    const previous = job?.key === lastKey ? job.option : null;
    const groups = new Map();
    for (const v of info.videos) {
      if (!groups.has(v.quality)) groups.set(v.quality, []);
      groups.get(v.quality).push(v);
    }
    const codec = chip('编码', '', () => {
      body.prepend(status);
      renderVideo(codec.getAttribute('aria-expanded') !== 'true');
      showSave();
    });
    codec.append(icon('arrow'));
    codec.classList.add('bpm-codec');
    function renderVideo(expanded) {
      codec.setAttribute('aria-expanded', String(expanded));
      codec.setAttribute('aria-label', expanded ? '隐藏编码' : '显示编码');
      video.replaceChildren();
      for (const [, list] of [...groups].sort(([a], [b]) => b - a)) {
        list.sort((a, b) => (CODEC_ORDER[a.codecKey] ?? 9) - (CODEC_ORDER[b.codecKey] ?? 9) || b.bandwidth - a.bandwidth);
        if (expanded) video.append(el('strong', { text: list[0].name }));
        for (const v of expanded ? list : [pickVideo(list)]) {
          video.append(mediaRow(info, v, 'video', expanded && v.codec ? v.codec : v.name));
        }
      }
    }
    renderVideo(false);
    if (previous?.startsWith('video/') && ![...video.children].some(b => b.dataset.source === previous)) renderVideo(true);
    for (const a of [...info.audios].sort((a, b) => b.bandwidth - a.bandwidth)) {
      audio.append(mediaRow(info, a, 'audio', a.ext ? a.name + ' · ' + a.codec : a.name));
    }
    function select(panel) {
      for (const [, target] of panels) {
        target.hidden = target !== panel;
        target.button.setAttribute('aria-pressed', String(!target.hidden));
      }
      codec.hidden = panel !== video;
      body.scrollTop = 0;
      showSave();
    }
    for (const [name, panel] of panels) {
      panel.button = chip(name, '', () => select(panel));
      panel.button.disabled = !panel.childElementCount;
      tabs.append(panel.button);
      body.append(panel);
    }
    tabs.append(codec);
    body.prepend(status);
    menu.append(tabs, body);
    const initial = panels.find(([, , key]) => previous?.startsWith(key + '/')) ||
      panels.find(([, target]) => target.childElementCount) || panels[0];
    select(initial[1]);
  }

  async function openMenu(anchor) {
    closeMenu();
    // A previous toolbar copy confirmation can overlap the new list.
    const previousToast = document.getElementById(TOAST_ID);
    if (!previousToast?.classList.contains('is-error')) previousToast?.classList.remove('is-show');
    menuOpen = true;
    anchor?.classList.add('is-open');
    anchor?.setAttribute('aria-expanded', 'true');
    const menu = el('div', { id: MENU_ID, 'data-site': site, role: 'dialog', 'aria-label': '视频下载', tabindex: '-1' });
    const refresh = iconAction('refresh', '重新解析', () => {
      cache = {};
      lastSave = null;
      openMenu(anchor);
    });
    const close = iconAction('close', '关闭下载菜单', () => closeMenu(true));
    close.title = '收起菜单，不影响下载';
    close.classList.add('bpm-close');
    menu.addEventListener('contextmenu', (e) => e.preventDefault());
    menu.addEventListener('keydown', e => {
      if (e.key !== 'Escape') e.stopPropagation();
    });
    document.body.appendChild(menu);
    menuResize = new ResizeObserver(() => positionMenu(menu, anchor));
    menuResize.observe(menu);

    menu.append(el('div', { class: 'bpm-head' }, [
      el('div', { class: 'bpm-title', text: '正在获取画质…' }), close
    ]));
    positionMenu(menu, anchor);
    menu.focus({ preventScroll: true });

    try {
      const info = activeSave?.key === lastKey ? activeSave.info : await resolveVideo();
      if (!menu.isConnected) return;
      if (currentKey() !== lastKey) return closeMenu();
      menu.replaceChildren();
      const seconds = Math.round(info.durationSec);
      const duration = seconds ? [Math.floor(seconds / 3600) || '', Math.floor(seconds / 60) % 60, seconds % 60]
        .filter(n => n !== '').map((n, i) => i ? String(n).padStart(2, '0') : n).join(':') : '';
      const sub = [info.owner, info.part, duration].filter(Boolean).join(' · ');
      const title = info.title || '当前视频';
      const cover = /^https:\/\//.test(info.pic) && el('img', {
        class: 'bpm-cover', alt: '', referrerpolicy: 'no-referrer', src: info.pic
      });
      if (cover) cover.addEventListener('error', () => cover.remove(), { once: true });
      menu.append(el('div', { class: 'bpm-head' }, [
        cover, el('div', { class: 'bpm-caption' }, [
          el('div', { class: 'bpm-title', text: title, title }),
          sub ? el('div', { class: 'bpm-sub', text: sub }) : null
        ]), close
      ]));
      const files = Media.completeFiles(info, settings.preferCodec);
      const complete = el('div', { class: 'bpm-complete' });
      const details = el('div', { class: 'bpm-extra', id: 'bpm-extra-actions', hidden: '' });
      const segments = info.canBuffer && location.pathname === '/watch';
      if (segments) {
        const button = chip('合并下载', '将播放器的原始音视频分段合并为 MP4', () => saveStream(info, { segments: true }, 'mp4'));
        button.classList.add('bpm-save');
        complete.append(el('div', { class: 'bpm-pick bpm-segments' }, [
          el('div', {}, [
            el('strong', { text: '当前播放画质' }),
            el('div', { class: 'bpm-sub', text: '沿用网页登录状态，会重新加载视频' })
          ]), button
        ]));
      }
      if (files.length) complete.append(el('div', { class: 'bpm-files' },
        files.map(f => mediaRow(info, f, 'full', site === 'douyin' && files.length === 1 ? '当前视频' : f.name))));
      if (info.notice && (info.mp4Error || (!files.length && !segments))) {
        complete.append(el('div', { class: 'bpm-empty', text: info.notice }));
      }
      if (info.allowLocal && info.localEnabled) {
        const local = chip('本机下载', '由本机 yt-dlp 和 FFmpeg 保存到下载目录',
          () => saveStream(info, { local: true }));
        local.classList.add('bpm-save');
        const extra = files.length || segments;
        (extra ? details : complete).append(el('div', { class: extra ? 'bpm-pick' : 'bpm-files bpm-pick' }, [
          el('div', {}, [
            el('strong', { text: 'Windows 本机组件' }),
            el('div', { class: 'bpm-sub', text: '仅支持公开视频，不使用网页登录' })
          ]), local
        ]));
      } else if (info.allowLocal && !files.length && !segments) {
        complete.append(el('div', { class: 'bpm-empty', text: '可在扩展设置中启用 Windows 本机下载。' }));
      }
      mediaTabs(menu, info, complete);
      if (info.pageUrl) details.append(chip('标题 + 链接', '', () => copyText(title + '\n' + info.pageUrl, '标题 + 链接')));
      if (info.pic) details.append(chip('封面链接', '', () => copyText(info.pic, '封面图片链接')));
      const footer = el('div', { class: 'bpm-footer' });
      if (info.pageUrl) {
        const copy = chip('复制链接', '复制视频页面链接', () => copyText(info.pageUrl, '页面链接'));
        copy.prepend(icon('link'));
        footer.append(copy);
      }
      footer.append(refresh);
      if (details.childElementCount) {
        const more = iconAction('more', '更多操作', () => {
          details.hidden = !details.hidden;
          more.setAttribute('aria-expanded', String(!details.hidden));
        });
        more.setAttribute('aria-expanded', 'false');
        more.setAttribute('aria-controls', details.id);
        footer.append(more);
      }
      menu.append(details, footer);
      showSave();
      positionMenu(menu, anchor);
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
      if (menuOpen && !(t instanceof Element && t.closest('#' + MENU_ID))) closeMenu();
    },
    true
  );
  window.addEventListener('resize', () => {
    if (!menuOpen) return;
    if (activeSave) positionMenu(document.getElementById(MENU_ID), document.getElementById(BTN_ID));
    else closeMenu();
  });

  // Mount as an ordinary sibling of the site's controls. Never add children
  // inside a like/share button or fall back to coordinates over the player.
  function biliSlot() {
    const regular = document.querySelector('.video-toolbar-right');
    const right = regular || document.querySelector('.toolbar-right');
    const left = document.querySelector(regular ? '.video-toolbar-left' : '.toolbar-left');
    const row = right?.parentElement;
    if (!row || !left || left.parentElement !== row || !getComputedStyle(row).display.includes('flex')) return;
    // Vue 接管服务端渲染的页面前，插入额外子节点会导致整页重新挂载。
    if (row.closest('#app[data-server-rendered]')) return;
    const space = row.clientWidth - Math.max(left.offsetWidth, left.scrollWidth)
      - Math.max(right.offsetWidth, right.scrollWidth);
    return { parent: row, before: right, ogv: !regular, compact: space < 96, hidden: space < 52 || !right.offsetHeight };
  }

  function youtubeSlot(loc) {
    if (loc.short) {
      const active = document.querySelector('ytd-reel-video-renderer[is-active]');
      const rail = active?.querySelector('reel-action-bar-view-model, #actions') ||
        [...document.querySelectorAll('ytd-shorts reel-action-bar-view-model')]
          .find(el => !el.closest('ytd-reel-video-renderer') && el.checkVisibility());
      if (!rail) return;
      return { parent: rail, before: rail.querySelector(':scope > like-button-view-model, :scope > #like-button'), rail: true };
    }
    const tools = document.querySelector('ytd-watch-metadata #top-level-buttons-computed') ||
      document.querySelector('ytd-watch-metadata #actions-inner ytd-menu-renderer');
    if (!tools) return;
    const row = tools.parentElement;
    // Keep the native overflow menu and dynamically sized action list intact.
    if (getComputedStyle(row).flexDirection === 'column') return;
    return { parent: row, before: tools, compact: row.clientWidth < 460 };
  }

  function douyinSlot(loc) {
    const feed = loc.video.closest('[data-e2e="feed-active-video"]');
    const detailPage = location.pathname.startsWith('/video/') || new URL(location.href).searchParams.has('modal_id');
    const detail = detailPage && (loc.video.closest('[data-e2e="video-detail"]') || document)
      .querySelector('[data-e2e="detail-video-info"]');
    const root = detail || feed || loc.video.closest('[data-e2e="video-detail"]');
    if (!root) return;
    const share = root.querySelector('[data-e2e="video-share-icon-container"]');
    const like = root.querySelector('[data-e2e="video-like"], [data-e2e="video-player-digg"]');
    // Douyin wraps each action in one or more interactive nodes. Locate the
    // action group, not the icon's inner flex box or an adjacent feed item.
    for (let item = share || like; item && item !== root; item = item.parentElement) {
      const row = item.parentElement;
      if (row.matches('button, a, [role="button"]')) continue;
      const style = getComputedStyle(row);
      if (!style.display.includes('flex') || row.querySelectorAll(':scope > :not(#bili-parse-btn)').length < 2) continue;
      if (share && like && (!row.contains(like) || item.contains(like))) continue;
      const rail = style.flexDirection.startsWith('column');
      if (rail && !like) continue;
      if (!rail && !share) continue;
      return { parent: row, before: rail ? row.querySelector(':scope > :not(#bili-parse-btn)') : item,
        rail, compact: !rail && row.clientWidth < 480 };
    }
  }

  function mount(loc) {
    const slot = site === 'bili' ? biliSlot() : site === 'youtube' ? youtubeSlot(loc) : douyinSlot(loc);
    let btn = document.getElementById(BTN_ID);
    if (!slot) {
      btn?.remove();
      return;
    }
    if (!btn) {
      btn = el('button', { id: BTN_ID, type: 'button', 'data-site': site,
        'aria-label': BUTTON_HINT, 'aria-haspopup': 'dialog', 'aria-expanded': 'false' });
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
        if (e.detail > 1 || !canInteract()) return;
        if (menuOpen) return closeMenu(true);
        if (!activeSave) lastSave = null;
        openMenu(btn);
      });
      btn.addEventListener('contextmenu', (e) => {
        if (!e.isTrusted) return;
        e.preventDefault();
        e.stopPropagation();
        if (canInteract()) handleCopy(btn);
      });
    }
    const { parent, before, compact, rail, ogv, hidden } = slot;
    btn.classList.toggle('is-compact', !!(compact || rail));
    btn.classList.toggle('is-short', !!rail);
    btn.classList.toggle('is-ogv', !!ogv);
    btn.hidden = !!(hidden || document.fullscreenElement);
    if (btn.parentElement !== parent || (before && btn.nextElementSibling !== before)) {
      parent.insertBefore(btn, before || null);
    }
    renderProgress(btn);
  }

  function unmount() {
    closeMenu();
    document.getElementById(BTN_ID)?.remove();
  }

  // 操作栏无空位时，仍可从浏览器的扩展弹窗主动打开菜单。
  chrome.runtime.onMessage.addListener((msg, sender, respond) => {
    if (sender.id !== chrome.runtime.id) return;
    if (msg?.type === 'hasActiveSave') {
      respond(!!activeSave);
      return;
    }
    if (msg?.type === 'saveProgress') {
      if (activeSave && msg.token === activeSave.token) {
        const stage = { video: '本机下载视频轨', audio: '本机下载音轨', file: '本机下载',
          merge: '本机正在处理文件', browser: '浏览器下载', paused: '浏览器已暂停' }[msg.stage];
        if (stage) updateProgress(activeSave, stage, msg.bytes, msg.total);
        respond(true);
      }
      return;
    }
    if (!['hasVideo', 'openVideoMenu'].includes(msg?.type)) return;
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
    if (document.fullscreenElement) closeMenu();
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
  const observer = new MutationObserver(schedule);
  observer.observe(document.documentElement, {
    childList: true, subtree: true,
    ...(site === 'bili' ? { attributeFilter: ['data-server-rendered'] } : {})
  });
  // Only the Douyin feed uses viewport visibility to identify the active item.
  if (site === 'douyin') window.addEventListener('scroll', schedule, { capture: true, passive: true });
  for (const event of ['resize', 'popstate', 'yt-navigate-finish', 'loadedmetadata', 'play', 'fullscreenchange']) {
    window.addEventListener(event, schedule, { capture: true, passive: true });
  }
  setInterval(schedule, 1500);
  tick();
})();

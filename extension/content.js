(() => {
  'use strict';

  const BTN_ID = 'bili-parse-btn';
  const MENU_ID = 'bili-parse-menu';
  const TOAST_ID = 'bili-parse-toast';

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
    '<path d="M10.6 13.4a1 1 0 0 0 1.4 1.4l4.6-4.6a3 3 0 0 0 0-4.2l-1.5-1.5a1 1 0 0 0-1.4 1.4l1.5 1.5a1 1 0 0 1 0 1.4l-4.6 4.6Zm2.8-2.8a1 1 0 0 0-1.4-1.4l-4.6 4.6a3 3 0 0 0 0 4.2l1.5 1.5a1 1 0 0 0 1.4-1.4l-1.5-1.5a1 1 0 0 1 0-1.4l4.6-4.6Z" fill="currentColor"/>';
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
      const res = await fetch(url, { credentials: 'include', headers: { Accept: 'application/json' } });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return await res.json();
    } catch (err) {
      // 页面来源导致 CORS 被拒时，交给后台服务进程请求
      const viaBg = await chrome.runtime.sendMessage({ type: 'biliFetch', url }).catch(() => null);
      if (viaBg && viaBg.ok) return viaBg.data;
      throw err;
    }
  }

  // ---------- 解析 ----------
  function parseLocation() {
    const u = new URL(location.href);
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
    if (loc.kind === 'ugc') {
      const base = loc.bvid
        ? `https://www.bilibili.com/video/${loc.bvid}`
        : `https://www.bilibili.com/video/av${loc.aid}`;
      return loc.p > 1 ? `${base}?p=${loc.p}` : base;
    }
    if (loc.epId) return `https://www.bilibili.com/bangumi/play/ep${loc.epId}`;
    return location.href;
  }

  let cache = { key: '', data: null, promise: null };

  async function resolveVideo() {
    const loc = parseLocation();
    if (!loc) throw new Error('当前页面不是视频页');
    const key = location.pathname + location.search;
    if (cache.key === key && cache.promise) return cache.promise;

    const promise = (async () => {
      const info = { kind: loc.kind, pageUrl: canonicalPageUrl(), title: document.title.replace(/_哔哩哔哩_bilibili$/, '').trim() };

      if (loc.kind === 'ugc') {
        const qs = loc.bvid ? `bvid=${loc.bvid}` : `aid=${loc.aid}`;
        const view = await biliGet(`https://api.bilibili.com/x/web-interface/view?${qs}`);
        if (view.code !== 0 || !view.data) throw new Error(view.message || '获取视频信息失败');
        const pages = view.data.pages || [];
        const page = pages[Math.min(Math.max(loc.p, 1), pages.length || 1) - 1];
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
        const ep = eps.find((e) => String(e.ep_id) === String(loc.epId)) || eps[0];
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
      const play = await biliGet(info.playUrl);
      const body = play.data || play.result;
      if (!body) throw new Error(play.message || '获取播放地址失败');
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
      const hi = dash.flac && dash.flac.audio ? dash.flac.audio : dash.dolby && dash.dolby.audio ? dash.dolby.audio : null;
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

      // 兜底：durl 直链（老接口 / DASH 不可用）
      if (!info.videos.length && body.durl && body.durl.length) {
        const d = body.durl[0];
        info.videos.push({
          quality: body.quality,
          name: QUALITY_NAME[body.quality] || 'MP4 直链',
          codecs: '',
          codec: 'MP4',
          codecKey: 'avc',
          bandwidth: 0,
          size: d.size || 0,
          url: d.url,
          backups: d.backup_url || []
        });
      }

      // 合并音视频的 MP4 直链（durl 老接口，清晰度上限比 DASH 低）
      try {
        const mp4 = await biliGet(info.mp4Url);
        const mb = mp4.data || mp4.result;
        if (mb && mb.durl && mb.durl.length) {
          info.mp4 = {
            quality: mb.quality,
            name: QUALITY_NAME[mb.quality] || 'MP4',
            size: mb.durl[0].size || 0,
            url: mb.durl[0].url
          };
          info.mp4.maxQuality = Math.max(...(mb.accept_quality || [mb.quality]));
        }
      } catch (e) {
        info.mp4 = null;
      }

      // 登录 / 大会员状态：决定能拿到多高的清晰度
      try {
        const nav = await biliGet('https://api.bilibili.com/x/web-interface/nav');
        const nd = nav && nav.data;
        info.login = !!(nd && nd.isLogin);
        info.vip = !!(nd && nd.vipStatus);
      } catch (e) {
        info.login = false;
        info.vip = false;
      }
      const bestDash = info.videos.length ? Math.max(...info.videos.map((v) => v.quality)) : 0;
      info.bestDash = bestDash;
      // 该清晰度下实际拿到的最高码率视频流是否高于合并直链
      info.hdLocked = bestDash > (info.mp4 ? info.mp4.quality : 0);

      return info;
    })();

    cache = { key, data: null, promise };
    promise.catch(() => {
      cache = { key: '', data: null, promise: null };
    });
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

  // ---------- 单击 ----------
  async function handleSingleClick(btn) {
    setLoading(btn, true);
    try {
      const mode = settings.singleClickMode || 'page';
      if (mode === 'page') {
        await copyText(canonicalPageUrl(), '视频页面链接');
        return;
      }
      const info = await resolveVideo();
      if (mode === 'mp4' && info.mp4) {
        await copyText(info.mp4.url, `MP4 直链（${info.mp4.name}）`);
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
      await copyText(canonicalPageUrl(), '视频页面链接');
    } catch (err) {
      toast('解析失败：' + ((err && err.message) || err), true);
    } finally {
      setLoading(btn, false);
    }
  }

  // ---------- 详细菜单 ----------
  let menuOpen = false;

  function closeMenu() {
    const m = document.getElementById(MENU_ID);
    if (m) m.remove();
    menuOpen = false;
    const btn = document.getElementById(BTN_ID);
    if (btn) btn.classList.remove('is-open');
  }

  function item(label, meta, onClick) {
    const row = el('div', { class: 'bpm-item' }, [
      el('span', { class: 'bpm-item-label', text: label }),
      meta ? el('span', { class: 'bpm-item-meta', text: meta }) : null
    ]);
    row.addEventListener('click', (e) => {
      e.stopPropagation();
      onClick();
    });
    return row;
  }

  // 行内小按钮：用于同一清晰度下的多种编码、多种音频码率，避免铺成长列表
  function chip(label, title, onClick) {
    const c = el('span', { class: 'bpm-chip', text: label });
    if (title) c.title = title;
    c.addEventListener('click', (e) => {
      e.stopPropagation();
      onClick();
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
    const r = anchor.getBoundingClientRect();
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

  async function openMenu(anchor) {
    closeMenu();
    menuOpen = true;
    anchor.classList.add('is-open');
    const menu = el('div', { id: MENU_ID });
    menu.addEventListener('contextmenu', (e) => e.preventDefault());
    document.body.appendChild(menu);

    const head = el('div', { class: 'bpm-head' }, [
      el('div', { class: 'bpm-title', text: '解析中…' }),
      el('div', { class: 'bpm-sub', text: canonicalPageUrl() })
    ]);
    menu.appendChild(head);
    positionMenu(menu, anchor);

    try {
      const info = await resolveVideo();
      if (!document.getElementById(MENU_ID)) return; // 菜单已被关闭
      menu.innerHTML = '';
      const sub = [info.owner, info.part, info.durationSec ? Math.round(info.durationSec) + ' 秒' : '']
        .filter(Boolean)
        .join(' · ');
      menu.appendChild(
        el('div', { class: 'bpm-head' }, [
          el('div', { class: 'bpm-title', text: info.title || 'B站视频' }),
          el('div', { class: 'bpm-sub', text: sub || info.pageUrl })
        ])
      );

      menu.appendChild(section('基本信息'));
      menu.appendChild(item('复制视频页面链接', '', () => copyText(info.pageUrl, '视频页面链接')));
      menu.appendChild(item('复制标题 + 链接', '', () => copyText(`${info.title}\n${info.pageUrl}`, '标题 + 链接')));
      if (info.pic) menu.appendChild(item('复制封面图片链接', '', () => copyText(info.pic, '封面图片链接')));

      menu.appendChild(el('div', { class: 'bpm-divider' }));
      menu.appendChild(section('视频流（DASH，无声）'));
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
          const chips = list.map((v) =>
            chip(
              `${v.codec} ${compactSize(v.size)}`.trim(),
              `${v.name} · ${v.codec} · ${formatSize(v.size)}，点击复制`,
              () => copyText(v.url, `视频流（${v.name} · ${v.codec}）`)
            )
          );
          menu.appendChild(
            rowGroup(
              list[0].name,
              chips.length > 1 ? chips : [el('span', { class: 'bpm-chip is-static', text: compactSize(list[0].size) })]
            )
          );
        }
        menu.appendChild(
          el('div', { class: 'bpm-empty', text: '点击编码复制该流直链；体积为估算值。' })
        );
      } else {
        menu.appendChild(el('div', { class: 'bpm-empty', text: '未获取到视频流' }));
      }

      menu.appendChild(el('div', { class: 'bpm-divider' }));
      menu.appendChild(section('纯音频流'));
      if (info.audios.length) {
        const sorted = [...info.audios].sort((a, b) => b.bandwidth - a.bandwidth);
        const chips = sorted.map((a) =>
          chip(
            `${a.name.replace(/^AAC\s*/, '') || a.name} ${compactSize(a.size)}`.trim(),
            `${a.name} · ${formatSize(a.size)}，点击复制`,
            () => copyText(a.url, `音频流（${a.name}）`)
          )
        );
        menu.appendChild(rowGroup('音频', chips));
        menu.appendChild(el('div', { class: 'bpm-empty', text: '点击码率复制该流直链。' }));
      } else {
        menu.appendChild(el('div', { class: 'bpm-empty', text: '未获取到音频流' }));
      }

      if (info.mp4) {
        menu.appendChild(el('div', { class: 'bpm-divider' }));
        menu.appendChild(section('音视频合并直链'));
        menu.appendChild(
          item(`MP4（${info.mp4.name}，含声音）`, formatSize(info.mp4.size), () =>
            copyText(info.mp4.url, `MP4 直链（${info.mp4.name}）`)
          )
        );
        if (info.hdLocked) {
          const reason = !info.login
            ? '未登录：合并直链最高只到 ' + info.mp4.name + '。登录 B 站后重新打开菜单可拿更高清晰度。'
            : '合并直链只到 ' + info.mp4.name + '（该接口上限）。更高清晰度请用上方「视频流」+「纯音频流」自行合并。';
          menu.appendChild(el('div', { class: 'bpm-empty', text: reason }));
        }
      }

      menu.appendChild(el('div', { class: 'bpm-divider' }));
      menu.appendChild(
        el('div', {
          class: 'bpm-empty',
          text: '提示：直链需带 Referer: https://www.bilibili.com 才能下载，有效期约 2 小时。视频流无声，需与音频流一起下载后用 ffmpeg 合并。'
        })
      );
      positionMenu(menu, anchor);
    } catch (err) {
      if (!document.getElementById(MENU_ID)) return;
      menu.innerHTML = '';
      menu.appendChild(el('div', { class: 'bpm-head' }, [el('div', { class: 'bpm-title', text: '解析失败' })]));
      menu.appendChild(el('div', { class: 'bpm-error', text: (err && err.message) || String(err) }));
      menu.appendChild(item('复制视频页面链接', '', () => copyText(canonicalPageUrl(), '视频页面链接')));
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
    if (e.key === 'Escape') closeMenu();
  });
  window.addEventListener(
    'scroll',
    (e) => {
      // 菜单内部滚动不关闭菜单
      const t = e.target;
      if (menuOpen && !(t instanceof Node && t instanceof Element && t.closest('#' + MENU_ID))) closeMenu();
    },
    true
  );
  window.addEventListener('resize', () => menuOpen && closeMenu());

  // ---------- 按钮挂载 ----------
  // ---------- 按钮挂载 ----------
  // 按钮挂在 document.body 上，用 fixed 定位跟随工具栏位置。
  // 不往 .video-toolbar-right / .toolbar-right 里插节点：那是 B 站 SSR + Vue 水合的容器，
  // 插入外部节点会让水合错位，导致「稿件举报 / 记笔记」等原生按钮无法渲染。
  function findAnchor() {
    const right = document.querySelector('.video-toolbar-right');
    if (right) return { node: right, ogv: false, gap: 24 };
    const ogv = document.querySelector('.toolbar-right');
    if (ogv) return { node: ogv, ogv: true, gap: 12 };
    return null;
  }

  function place() {
    const btn = document.getElementById(BTN_ID);
    if (!btn) return;
    const anchor = findAnchor();
    if (!anchor || !parseLocation()) {
      btn.style.display = 'none';
      return;
    }
    const r = anchor.node.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) {
      btn.style.display = 'none';
      return;
    }
    btn.style.display = 'inline-flex';
    btn.classList.toggle('is-ogv', anchor.ogv);
    const w = btn.offsetWidth;
    const h = btn.offsetHeight;
    let left = r.left - anchor.gap - w;
    if (left < 8) left = Math.max(8, r.right - w);
    btn.style.left = Math.round(left) + 'px';
    btn.style.top = Math.round(r.top + (r.height - h) / 2) + 'px';
  }

  function mount() {
    let btn = document.getElementById(BTN_ID);
    if (!btn) {
      if (!parseLocation()) return;
      btn = el('div', { id: BTN_ID, title: '单击：复制视频链接｜右键 / 双击：更多复制选项' });
      const svg = document.createElementNS(svgNS, 'svg');
      svg.setAttribute('class', 'bili-parse-icon');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('width', '24');
      svg.setAttribute('height', '24');
      svg.innerHTML = ICON_LINK;
      btn.appendChild(svg);
      btn.appendChild(el('span', { class: 'bili-parse-text', text: '解析' }));

      // 单击延迟执行：若紧接着发生双击，则取消复制、只打开菜单
      let clickTimer = null;
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        clearTimeout(clickTimer);
        clickTimer = setTimeout(() => {
          clickTimer = null;
          handleSingleClick(btn);
        }, 240);
      });
      btn.addEventListener('dblclick', (e) => {
        e.preventDefault();
        e.stopPropagation();
        clearTimeout(clickTimer);
        clickTimer = null;
        openMenu(btn);
      });
      btn.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        clearTimeout(clickTimer);
        clickTimer = null;
        openMenu(btn);
      });

      document.body.appendChild(btn);
    }
    place();
  }

  function unmount() {
    closeMenu();
    const btn = document.getElementById(BTN_ID);
    if (btn) btn.remove();
  }

  // 设置
  chrome.storage.local.get(DEFAULTS, (v) => {
    settings = { ...DEFAULTS, ...(v || {}) };
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    for (const [k, c] of Object.entries(changes)) if (k in settings) settings[k] = c.newValue;
  });

  // SPA 路由变化：重新挂载并清空缓存
  let lastHref = location.href;
  function tick() {
    if (location.href !== lastHref) {
      lastHref = location.href;
      cache = { key: '', data: null, promise: null };
      unmount();
    }
    mount();
  }
  const observer = new MutationObserver(tick);
  observer.observe(document.documentElement, { childList: true, subtree: true });
  let placeRaf = 0;
  const schedulePlace = () => {
    if (placeRaf) return;
    placeRaf = requestAnimationFrame(() => {
      placeRaf = 0;
      place();
    });
  };
  window.addEventListener('scroll', schedulePlace, { capture: true, passive: true });
  window.addEventListener('resize', schedulePlace);
  setInterval(tick, 1500);
  tick();
})();

// Shared by the isolated content script and the extension service worker.
const Media = (() => {
  function youtubeId(url) {
    const id = url.pathname === '/watch' ? url.searchParams.get('v')
      : url.pathname.match(/^\/shorts\/([^/]+)/)?.[1];
    return /^[\w-]{11}$/.test(id || '') ? id : null;
  }

  const domains = {
    bili: ['bilivideo.com', 'bilivideo.cn', 'bilibili.com'],
    youtube: ['googlevideo.com'],
    douyin: ['douyinvod.com', 'douyin.com', 'douyinpic.com', 'bytecdn.cn', 'bytevcloud.com', 'zjcdn.com', 'ixigua.com', 'byteimg.com', 'douyincdn.com']
  };

  function safeMedia(site, value) {
    if (!value || typeof value !== 'string') return '';
    try {
      const url = new URL(value.replace(/^http:\/\//, 'https://'));
      if (url.protocol !== 'https:' || url.username || url.password || url.port) return '';
      const biliMirror = site === 'bili' && url.hostname === 'upos-hz-mirrorakam.akamaized.net';
      if (!biliMirror && !domains[site]?.some(d => url.hostname === d || url.hostname.endsWith('.' + d))) return '';
      if (/\.(?:m3u8|mpd)$/i.test(url.pathname) || url.searchParams.has('range')) return '';
      return url.href;
    } catch {
      return '';
    }
  }

  // Choose a usable primary before the menu, clipboard and merge logic see a
  // track. Bilibili uses both naming conventions, even in a single response.
  function biliSources(file, complete = false) {
    const candidates = complete ? [file.url, file.backup_url, file.backupUrl]
      : [file.baseUrl, file.base_url, file.backupUrl, file.backup_url];
    const urls = new Set();
    for (const value of candidates.flat()) {
      const url = safeMedia('bili', value);
      if (url && !(complete && /\.(?:flv|m4s|m4a|mp3)$/i.test(new URL(url).pathname))) urls.add(url);
    }
    const [url, ...backups] = urls;
    return { url, backups };
  }

  function biliMp4(data) {
    // The first segment of a multi-part durl is not a complete video.
    if (!Array.isArray(data?.durl) || data.durl.length !== 1 || /flv/i.test(data.format)) return;
    const file = data.durl[0];
    if (!file) return;
    const source = biliSources(file, true);
    if (source.url) return { quality: data.quality, size: file.size || 0, ...source };
  }

  async function biliPlayback(get) {
    async function load(query, timeout) {
      try {
        const res = await get(query, timeout);
        if (res?.code !== 0) {
          const code = res?.code;
          if (!Number.isInteger(code)) return { error: '接口响应异常' };
          // Do not repeat verification, account, rate-limit or permission failures.
          return { error: '接口错误 ' + code, stop: ![-400, -500, -503].includes(code) };
        }
        const data = res.data || res.result;
        return data && typeof data === 'object' && !Array.isArray(data) ? { data } : { error: '接口响应异常' };
      } catch (err) {
        if (err.name === 'AbortError') throw err;
        if (err.name === 'TimeoutError') return { error: '请求超时' };
        const status = /^HTTP (\d{3})$/.exec(err.message)?.[1];
        if (status) return { error: err.message, stop: status.startsWith('4') && !['400', '408'].includes(status) };
        return { error: '请求失败' };
      }
    }

    const html5 = qn => 'qn=' + qn + '&fnval=1&platform=html5&high_quality=1';
    const [play, first] = await Promise.all([load('qn=127&fnval=4048&fourk=1'), load(html5(127))]);
    let mp4 = biliMp4(first.data) || biliMp4(play.data);
    let mp4Error = first.error;
    // Preserve the two-request fast path. Only a missing file warrants a bounded 720P retry.
    if (!mp4 && !first.stop && !play.stop) {
      for (const query of [html5(64), 'qn=64&fourk=1&fnver=0&fnval=0&otype=json&platform=html5']) {
        const attempt = await load(query, 2000);
        mp4 = biliMp4(attempt.data);
        if (attempt.error) mp4Error = attempt.error;
        if (mp4 || attempt.stop) break;
      }
    }
    return { body: play.data || {}, playError: play.error, mp4, mp4Error: mp4 ? undefined : mp4Error };
  }

  function filename(title, label, ext) {
    const name = Array.from([title, label].filter(Boolean).join(' - ')
      .normalize('NFC').replace(/[\u0000-\u001f\\/:*?"<>|\u202a-\u202e\u2066-\u2069]/g, '_'))
      .slice(0, 72).join('').replace(/^[ .]+|[ .]+$/g, '') || 'video';
    return (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name) ? '_' : '') + name + '.' + ext;
  }

  // This function runs in the page's MAIN world on demand. Only return selected fields.
  function readPlayer(site, id, index, src) {
    if (site === 'youtube') {
      const player = document.querySelector('ytd-reel-video-renderer[is-active] #movie_player') || document.querySelector('#movie_player');
      const current = player?.getPlayerResponse?.();
      const initial = window.ytInitialPlayerResponse;
      const data = [current, initial].find(d => d?.videoDetails?.videoId === id);
      if (!data) {
        const status = current?.playabilityStatus?.status || initial?.playabilityStatus?.status;
        return { status: status === 'OK' ? 'LOADING' : status };
      }
      const details = data.videoDetails;
      const formats = [];
      let indirect = false;
      // The live player sometimes omits formats present in the same video's
      // initial response. Never reuse them across navigation or a denied state.
      if (!details.isLive && data.playabilityStatus?.status === 'OK') {
        const seen = new Set();
        for (const response of new Set([data, initial])) {
          if (response?.videoDetails?.videoId !== id || response.videoDetails.isLive ||
              response.playabilityStatus?.status !== 'OK') continue;
          const sd = response.streamingData || {};
          if (sd.serverAbrStreamingUrl || sd.dashManifestUrl || sd.hlsManifestUrl) indirect = true;
          for (const f of [...(sd.formats || []), ...(sd.adaptiveFormats || [])]) {
            if (f.signatureCipher || f.cipher || f.drmFamilies) indirect = true;
            if (!f.url || seen.has(f.url) || f.drmFamilies || f.signatureCipher || f.cipher || f.targetDurationSec) continue;
            seen.add(f.url);
            const { url, mimeType, height, qualityLabel, bitrate, contentLength, audioQuality, audioChannels } = f;
            formats.push({ url, mimeType, height, qualityLabel, bitrate, contentLength, audioQuality, audioChannels,
              defaultAudio: f.audioTrack?.audioIsDefault === true });
          }
        }
      }
      return { title: details.title, owner: details.author, durationSec: Number(details.lengthSeconds),
        canBuffer: !!player?.querySelector?.('video.html5-main-video')?.currentSrc.startsWith('blob:') &&
          !!player.loadVideoById && !data.streamingData?.licenseInfos?.length,
        status: details.isLive ? 'LIVE' : data.playabilityStatus?.status, formats, indirect };
    }

    const video = document.querySelectorAll('video')[index];
    if (!video || (video.currentSrc || video.src) !== src) throw new Error('视频已切换，请重新解析');
    // Only follow the current player's component chain. Never enumerate
    // response payloads or lists of other feed items.
    function itemsFrom(props) {
      return [props?.xgplayerConfig?.awemeInfo, props?.awemeInfo, props?.originAwemeInfo,
        props?.aweme, props?.videoInfo, props?.videoDetail,
        props?.data?.awemeInfo, props?.data?.videoDetail, props?.item, props?.data, props]
        .filter(value => value?.video && (value.awemeId || value.aweme_id));
    }
    const protectedMedia = x => x?.isDrm || x?.is_drm || x?.drmInfo || x?.drm_info;
    const visited = new Set();
    // The modal can mount an incomplete item before player data arrives.
    // Only consult adjacent controls inside the same active feed card.
    const card = video.closest?.('[data-e2e="feed-active-video"]');
    const roots = [video];
    if (id && card) roots.push(card.querySelector('[data-e2e="video-desc"]'), card.querySelector('[data-e2e="video-player-digg"]'));
    let item, itemId = '', blocked = !!video.mediaKeys;
    const sources = [];
    function inspect(props) {
      const candidates = itemsFrom(props);
      for (const candidate of candidates) {
        const key = String(candidate.awemeId || candidate.aweme_id);
        if ((id && key !== id) || (itemId && itemId !== key)) continue;
        itemId = key;
        item ||= candidate;
        const v = candidate.video;
        blocked ||= !!protectedMedia(v);
        if (blocked || sources.length) continue;
        const rates = v.bitRateList || v.bit_rate;
        sources.push(...direct(v));
        if (Array.isArray(rates)) sources.push(...rates.slice(0, 32).flatMap(direct));
        if (sources.length) item = candidate;
      }
      if (id && candidates.length && !item) throw new Error('视频正在切换，请稍后重试');
    }
    for (const root of roots) {
      for (let node = root; node && !blocked && !sources.length; node = node.parentElement) {
        const keys = Object.keys(node);
        inspect(node[keys.find(k => k.startsWith('__reactProps$'))]);
        let fiber = node[keys.find(k => k.startsWith('__reactFiber$'))];
        while (!blocked && !sources.length && fiber && !visited.has(fiber) && visited.size < 120) {
          visited.add(fiber);
          inspect(fiber.memoizedProps);
          fiber = fiber.return;
        }
      }
    }
    const v = item?.video;
    // Web payloads use [{src}], older ones use {url_list:[...]}. Keep
    // URLs intact and let the isolated script apply the host allowlist.
    function urls(value, depth = 0) {
      if (!value || depth > 4) return [];
      if (typeof value === 'string') return [value.startsWith('//') ? 'https:' + value : value];
      if (Array.isArray(value)) return value.slice(0, 32).flatMap(entry => urls(entry, depth + 1));
      return urls(value.src || value.url || value.urlList || value.url_list || value.srcList, depth + 1);
    }
    function direct(x) {
      if (!x || protectedMedia(x) || [x.format, x.videoFormat].some(f => /dash|hls/i.test(f))) return [];
      return [x.playAddr, x.play_addr, x.playApi, x.playAddrH265].flatMap(value => urls(value));
    }
    sources.push(...urls(src), ...Array.from(video.querySelectorAll('source'), s => s.src));
    return { id: itemId, title: item?.desc, owner: item?.author?.nickname, blocked,
      pic: urls(v?.cover)[0] || urls(v?.coverUrlList)[0] || video.poster, durationSec: video.duration,
      sources: blocked ? [] : [...new Set(sources)] };
  }

  function youtube(info, data) {
    info.kind = 'youtube';
    info.title = data.title || info.title;
    info.owner = data.owner;
    info.allowLocal = data.status === 'OK';
    info.canBuffer = info.allowLocal && data.canBuffer;
    info.durationSec = data.durationSec;
    for (const f of info.allowLocal ? data.formats || [] : []) {
      const url = safeMedia('youtube', f.url);
      const mime = /^(audio|video)\/(mp4|webm)\b/.exec(f.mimeType);
      if (!url || !mime) continue;
      const audio = mime[1] === 'audio';
      const codec = f.mimeType.match(/codecs="(\w+)/)?.[1] || '';
      const codecKey = ({ avc1: 'avc', vp09: 'vp9', hev1: 'hev', hvc1: 'hev' })[codec] || codec;
      const stream = {
        url, ext: mime[2] === 'mp4' && audio ? 'm4a' : mime[2],
        name: audio ? Math.round(f.bitrate / 1000) + 'K' : f.qualityLabel || f.height + 'p',
        size: Number(f.contentLength), quality: f.height, bandwidth: f.bitrate,
        codecKey, defaultAudio: f.defaultAudio,
        codec: ({ avc: 'H.264', av01: 'AV1', vp9: 'VP9', hev: 'HEVC', mp4a: 'AAC', opus: 'Opus' })[codecKey] || mime[2]
      };
      if (audio) info.audios.push(stream);
      else if (f.audioQuality || f.audioChannels || /,\s*(mp4a|opus|vorbis)/i.test(f.mimeType)) {
        if (stream.ext === 'mp4') {
          info.files ??= [];
          if (!info.files.some(s => s.quality === stream.quality && s.codecKey === stream.codecKey)) info.files.push(stream);
          if (!info.mp4 || stream.quality > info.mp4.quality) info.mp4 = stream;
        }
      } else info.videos.push(stream);
    }
    if (!info.mp4) info.notice = ({
      LOGIN_REQUIRED: '请在 YouTube 登录并完成验证，再重新解析。',
      LIVE: '暂不支持直播下载。',
      LOADING: '播放器正在切换，请稍后重新解析。',
      ERROR: '当前视频不可播放。',
      UNPLAYABLE: '当前视频不可播放。'
    })[data.status] || formatsNotice(data, info);
    return info;
  }

  function formatsNotice(data, info) {
    if (!info.videos.length && !info.audios.length && data.indirect) {
      return '网页仅提供分段播放或受限制的地址，没有可直接保存的文件。';
    }
    return '网页没有可用的完整 MP4 或兼容的音画组合。';
  }

  // Keep the original single-file option even when a higher DASH quality exists.
  function completeFiles(info, preferred) {
    const files = info.files ? [...info.files] : info.mp4 ? [info.mp4] : [];
    const youtube = info.kind === 'youtube';
    if (youtube || info.kind === 'ugc' || info.kind === 'pgc') {
      const safe = s => safeMedia(youtube ? 'youtube' : 'bili', s.url);
      const audio = info.audios.filter(a => safe(a) && (youtube
        ? a.ext === 'm4a' && a.codecKey === 'mp4a' : /^mp4a/i.test(a.codecs)))
        .sort((a, b) => Number(!!b.defaultAudio) - Number(!!a.defaultAudio) || b.bandwidth - a.bandwidth)[0];
      if (audio) {
        const order = [preferred, 'avc', 'hev', 'av01'];
        const streams = info.videos.filter(v => (!youtube || v.ext === 'mp4') &&
          ['avc', 'hev', 'av01'].includes(v.codecKey) && safe(v));
        streams.sort((a, b) => order.indexOf(a.codecKey) - order.indexOf(b.codecKey) || b.bandwidth - a.bandwidth);
        for (const video of streams) {
          if (files.some(f => f.quality === video.quality && (!youtube || f.audio))) continue;
          files.push({ ...video, video, audio, size: video.size && audio.size ? video.size + audio.size : 0 });
        }
      }
    }
    // On YouTube, prefer a complete file before attempting a two-track merge.
    return files.sort((a, b) => (youtube && Number(!!a.audio) - Number(!!b.audio)) || b.quality - a.quality);
  }

  return { youtubeId, safeMedia, biliSources, biliPlayback, filename, readPlayer, youtube, completeFiles };
})();
if (typeof module !== 'undefined') module.exports = Media;

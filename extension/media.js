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
      // The live player sometimes omits formats present in the same video's
      // initial response. Never reuse them across navigation or a denied state.
      if (!details.isLive && data.playabilityStatus?.status === 'OK') {
        const seen = new Set();
        for (const response of new Set([data, initial])) {
          if (response?.videoDetails?.videoId !== id || response.videoDetails.isLive ||
              response.playabilityStatus?.status !== 'OK') continue;
          const sd = response.streamingData || {};
          for (const f of [...(sd.formats || []), ...(sd.adaptiveFormats || [])]) {
            if (!f.url || seen.has(f.url) || f.drmFamilies || f.signatureCipher || f.cipher || f.targetDurationSec) continue;
            seen.add(f.url);
            const { url, mimeType, height, qualityLabel, bitrate, contentLength, audioQuality, audioChannels } = f;
            formats.push({ url, mimeType, height, qualityLabel, bitrate, contentLength, audioQuality, audioChannels,
              defaultAudio: f.audioTrack?.audioIsDefault === true });
          }
        }
      }
      return { title: details.title, owner: details.author, durationSec: Number(details.lengthSeconds),
        status: details.isLive ? 'LIVE' : data.playabilityStatus?.status, formats };
    }

    const video = document.querySelectorAll('video')[index];
    if (!video || (!id && (video.currentSrc || video.src) !== src)) throw new Error('视频已切换，请重新解析');
    // Look only at the current player's React ancestors, never the preload queue.
    let item;
    for (let node = video; node && !item; node = node.parentElement) {
      const key = Object.keys(node).find(k => k.startsWith('__reactFiber$'));
      let fiber = node[key];
      for (let i = 0; fiber && i < 32; i++, fiber = fiber.return) {
        const props = fiber.memoizedProps;
        const candidate = [props?.awemeInfo, props?.videoInfo, props?.item, props?.data, props]
          .find(v => v?.video && (v.awemeId || v.aweme_id));
        if (candidate) { item = candidate; break; }
      }
      if (key) break;
    }
    const itemId = String(item?.awemeId || item?.aweme_id || '');
    if (id && itemId && itemId !== id) throw new Error('视频正在切换，请稍后重试');
    const v = item?.video;
    const urls = obj => Array.isArray(obj) ? obj : obj?.urlList || obj?.url_list || obj?.srcList || [];
    const sources = [...urls(v?.playAddr || v?.play_addr), src, ...Array.from(video.querySelectorAll('source'), s => s.src)];
    return { id: itemId, title: item?.desc, owner: item?.author?.nickname,
      pic: urls(v?.cover)[0] || video.poster, durationSec: video.duration, sources };
  }

  function youtube(info, data) {
    info.kind = 'youtube';
    info.title = data.title || info.title;
    info.owner = data.owner;
    info.allowLocal = data.status === 'OK';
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
    })[data.status] || '当前网页没有可直接保存或合并的音视频地址。';
    return info;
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
          files.push({ ...video, audio, size: video.size && audio.size ? video.size + audio.size : 0 });
        }
      }
    }
    // On YouTube, prefer a complete file before attempting a two-track merge.
    return files.sort((a, b) => (youtube && Number(!!a.audio) - Number(!!b.audio)) || b.quality - a.quality);
  }

  return { youtubeId, safeMedia, filename, readPlayer, youtube, completeFiles };
})();
if (typeof module !== 'undefined') module.exports = Media;

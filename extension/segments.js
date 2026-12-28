// Runs only for an explicit download in the active YouTube player. Keep the
// original, unencrypted media packets. No screen capture or decoding.
async function readSegments(id, token) {
  const player = document.querySelector('#movie_player');
  const video = player?.querySelector('video.html5-main-video');
  const current = () => player?.getPlayerResponse?.();
  const allowed = () => {
    const response = current();
    return new URL(location.href).searchParams.get('v') === id &&
      response?.videoDetails?.videoId === id && !response.videoDetails.isLive &&
      response.playabilityStatus?.status === 'OK' && !response.streamingData?.licenseInfos?.length &&
      !player.classList.contains('ad-showing') && !video.mediaKeys;
  };
  if (!video || !allowed() || !video.currentSrc.startsWith('blob:') ||
      !window.MediaSource || !player.loadVideoById || !Number.isFinite(video.duration)) {
    return {error:'当前播放器不支持原始分段'};
  }

  const duration = video.duration;
  const start = video.currentTime;
  const paused = video.paused;
  const muted = video.muted;
  const sources = new Map();
  const tracks = [];
  let size = 0, error = '', loaded = false;
  const fail = () => { error = '播放器已停止或媒体受保护'; };
  const cancel = () => { error = '取消'; };
  const create = URL.createObjectURL;
  const add = MediaSource.prototype.addSourceBuffer;
  function makeUrl(object) {
    const url = create.call(this, object);
    if (object instanceof MediaSource) sources.set(object, url);
    return url;
  }
  function addBuffer(type) {
    const buffer = add.call(this, type);
    if (!sources.has(this)) return buffer;
    const track = { url:sources.get(this), buffer, parts:[], type };
    tracks.push(track);
    const append = buffer.appendBuffer;
    track.wrapper = buffer.appendBuffer = function(data) {
      if (error || video.currentSrc !== track.url || !allowed()) return append.call(this, data);
      const part = new Blob([data]);
      const result = append.call(this, data);
      size += part.size;
      if (size > 256 * 1024 * 1024) error = '分段超过临时缓存限制';
      else track.parts.push(part);
      return result;
    };
    return buffer;
  }
  document.addEventListener(token, cancel);
  video.addEventListener('encrypted', fail);
  URL.createObjectURL = makeUrl;
  MediaSource.prototype.addSourceBuffer = addBuffer;
  try {
    video.muted = true;
    player.loadVideoById(id, 0);
    const since = performance.now();
    let lastChange = since, buffered = 0, lastSeek = 0;
    while (performance.now() - lastChange < 15000) {
      await new Promise(resolve => setTimeout(resolve, 100));
      // During a same-video reload YouTube briefly clears the player response.
      // On cancellation stop collecting immediately, then restore playback once
      // the player can seek again.
      if (error && error !== '取消') return {error};
      if (new URL(location.href).searchParams.get('v') !== id) return {error:'视频已切换'};
      if (!allowed()) {
        if (video.mediaKeys || current()?.streamingData?.licenseInfos?.length) return {error:'媒体受保护'};
        if (player.classList.contains('ad-showing')) return {error:'请等待广告结束'};
        if (performance.now() - since < 6000 && !loaded) continue;
        return {error:'播放器未就绪'};
      }
      if (error) {
        if (video.readyState < 1 && performance.now() - since < 3500) continue;
        return {error};
      }
      const active = tracks.filter(t => t.url === video.currentSrc);
      if (!active.length) continue;
      if (!loaded && video.readyState >= 1) {
        loaded = true;
        video.pause();
      }
      if (!active.some(t=>t.type.startsWith('audio/')) || !active.some(t=>t.type.startsWith('video/'))) continue;
      // A paused player fetches only a window ahead. Advance within the
      // already-buffered range so it can request the next original packets.
      // Require continuous coverage even if the player evicts older ranges.
      let end = duration;
      for (const {buffer, parts} of active) {
        const b = buffer.buffered;
        if (!parts.length || buffer.updating || b.length !== 1 || b.start(0) > buffered + 0.1) {
          end = 0;
          break;
        }
        end = Math.min(end, b.end(0));
      }
      if (end > buffered) {
        buffered = end;
        lastChange = performance.now();
        document.dispatchEvent(new CustomEvent(token + '-progress', {detail:buffered / duration}));
      }
      const ready = end >= duration - Math.min(0.15, duration * 0.02);
      if (!ready && end > lastSeek + 2 && performance.now() - lastChange > 900 && video.paused) {
        lastSeek = end - 0.5;
        video.currentTime = lastSeek;
      }
      if (ready) return {duration, tracks:active.map(t=>({
        type:t.type, url:create.call(URL, new Blob(t.parts, {type:t.type}))
      }))};
    }
    return {error:size ? '分段不完整，已停止保存' : '播放器没有提供原始分段'};
  } catch {
    return {error:'分段加载失败'};
  } finally {
    if (URL.createObjectURL === makeUrl) URL.createObjectURL = create;
    if (MediaSource.prototype.addSourceBuffer === addBuffer) MediaSource.prototype.addSourceBuffer = add;
    for (const t of tracks) {
      if (t.buffer.appendBuffer === t.wrapper) delete t.buffer.appendBuffer;
    }
    document.removeEventListener(token, cancel);
    video.removeEventListener('encrypted', fail);
    video.muted = muted;
    if (video.isConnected && allowed() && video.readyState >= 1) {
      if (paused) video.pause();
      if (Math.abs(video.currentTime - start) > 0.2) video.currentTime = start;
      if (!paused) video.play().catch(()=>{});
    }
  }
}

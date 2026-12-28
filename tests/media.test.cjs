const test = require('node:test');
const assert = require('node:assert/strict');
const Media = require('../extension/media.js');

test('standard videos and Shorts use exactly one video ID', () => {
  for (const path of ['/watch?v=abcdef12-34&list=123', '/shorts/abcdef12-34?ref=home']) {
    assert.equal(Media.youtubeId(new URL('https://www.youtube.com' + path)), 'abcdef12-34');
  }
  assert.equal(Media.youtubeId(new URL('https://www.youtube.com/watch?v=bad')), null);
});

test('only supported, complete, platform-specific HTTPS addresses are offered', () => {
  assert.equal(Media.safeMedia('douyin', 'https://a.douyinvod.com/foo'), 'https://a.douyinvod.com/foo');
  for (const url of ['blob:https://www.youtube.com/id', 'https://googlevideo.com.evil.test/video',
    'https://fakegooglevideo.com/x', 'https://a.googlevideo.com/video?range=0-5',
    'https://a.googlevideo.com/x.m3u8', 'https://a.douyinvod.com/x', 'https://user@googlevideo.com/']) {
    assert.equal(Media.safeMedia('youtube', url), '');
  }
});

test('single video stream and audio stream are not mistaken for a complete MP4', () => {
  const info = { videos: [], audios: [] };
  Media.youtube(info, { status: 'OK', formats: [
    { url: 'https://a.googlevideo.com/v', mimeType: 'video/mp4; codecs="avc1.640028"', height: 1080 },
    { url: 'https://a.googlevideo.com/a', mimeType: 'audio/webm; codecs="opus"', bitrate: 128000 }
  ] });
  assert.equal(info.mp4, undefined);
  assert.equal(info.videos[0].codec, 'H.264');
  assert.equal(info.audios[0].ext, 'webm');
  assert.ok(info.notice);
});

test('download names avoid path components and device names', () => {
  assert.equal(Media.filename('CON', '', 'mp4'), '_CON.mp4');
  assert.equal(Media.filename('影片/示例', '720p', 'mp4'), '影片_示例 - 720p.mp4');
});

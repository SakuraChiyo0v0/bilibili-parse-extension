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
  const mirror = 'https://upos-hz-mirrorakam.akamaized.net/media.mp4';
  assert.equal(Media.safeMedia('bili', mirror), mirror);
  assert.equal(Media.safeMedia('youtube', mirror), '');
  assert.equal(Media.safeMedia('bili', 'https://other.akamaized.net/media.mp4'), '');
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

const biliRoot = 'https://sample.bilivideo.com/';
const direct = { quality: 64, format: 'mp4720', durl: [{ url: biliRoot + '720.mp4', size: 123 }] };
const dash = { dash: { video: [{ id: 80 }], audio: [{ id: 30280 }] } };
const ok = data => ({ code: 0, data });

// Only the two initial calls may run unconditionally. Each fallback consumes one reply.
async function bili(replies, play = ok(dash)) {
  const calls = [];
  const result = await Media.biliPlayback(async (query, timeout) => {
    const params = new URLSearchParams(query);
    if (params.get('fnval') === '4048') return play;
    calls.push([params.get('qn'), params.get('fnval'), params.get('platform'), timeout]);
    const reply = replies[calls.length - 1];
    if (reply instanceof Error) throw reply;
    return reply;
  });
  return { ...result, calls };
}

test('Bilibili accepts a single complete file, promotes only safe backups and skips retries', async () => {
  const spare = biliRoot + 'spare.mp4?x=1';
  const urls = ['https://sample.bilivideo.com:4483/a.mp4', biliRoot + 'a.mp4?range=1-2',
    'https://bilivideo.com.example.org/x.mp4', 'http://sample.bilivideo.com/720.mp4', direct.durl[0].url, spare];
  for (const field of ['backup_url', 'backupUrl']) {
    const file = { url: 'https://invalid.example/a.mp4', [field]: urls, size: 123 };
    const result = await bili([{ code: 0, result: { ...direct, durl: [file] } }]);
    assert.deepEqual(result.mp4, { ...direct.durl[0], quality: 64, backups: [spare] });
    assert.equal(result.calls.length, 1);
  }
  const fast = await bili([ok(direct)]);
  assert.equal(fast.mp4.url, direct.durl[0].url);
  assert.equal(fast.calls.length, 1);
  assert.equal((await bili([ok({})], ok(direct))).calls.length, 1);
});

test('Bilibili DASH promotes safe backups before copying or choosing tracks to merge', () => {
  const video = Media.biliSources({
    baseUrl:'https://invalid.example/v.m4s', backupUrl:['http://sample.bilivideo.com/v.m4s',biliRoot+'v.m4s'],
    backup_url:[biliRoot+'v.m4s?range=0-10',biliRoot+'v2.m4s']
  });
  assert.deepEqual(video, {url:biliRoot+'v.m4s',backups:[biliRoot+'v2.m4s']});
  const audio = Media.biliSources({base_url:'',backup_url:biliRoot+'a.m4s'});
  assert.deepEqual(audio, {url:biliRoot+'a.m4s',backups:[]});
  const info = {kind:'ugc',videos:[{...video,quality:80,codecKey:'avc'}],audios:[{...audio,codecs:'mp4a.40.2'}]};
  assert.equal(Media.completeFiles(info,'auto')[0].audio.url,audio.url);
  assert.equal(Media.biliSources({baseUrl:'https://invalid.example/only'}).url,undefined);
});

test('Bilibili retries at 720P then uses the other HTML5 format, preserving the actual quality', async () => {
  const exact = await bili([new DOMException('timeout', 'TimeoutError'), ok(direct)]);
  assert.equal(exact.calls.length, 2);
  assert.equal(exact.mp4.quality, 64);
  assert.ok(!exact.mp4Error);
  const result = await bili([ok({}), ok({ durl: [null] }), ok({ ...direct, quality: 32 })]);
  assert.deepEqual(result.calls.map(c => c.slice(0, 3)), [
    ['127', '1', 'html5'], ['64', '1', 'html5'], ['64', '0', 'html5']
  ]);
  assert.ok(result.calls.slice(1).every(c => c[3] > 0 && c[3] <= 2500));
  assert.equal(result.mp4.quality, 32);
  assert.equal(result.body, dash);
  assert.ok(!result.mp4Error);
});

test('Bilibili rejects partial files, FLV, playlists and video-only tracks without losing DASH', async () => {
  for (const data of [{ durl: [...direct.durl, ...direct.durl] }, { ...direct, format: 'flv720' },
    { durl: [{ url: biliRoot + 'stream.m3u8' }] }, { durl: [{ url: biliRoot + 'video.m4s' }] }]) {
    const result = await bili([ok(data), ok(data), ok(data)]);
    assert.ok(!result.mp4);
    assert.ok(!result.mp4Error);
    assert.equal(result.body, dash);
    assert.equal(result.calls.length, 3);
  }
});

test('Bilibili distinguishes unavailable files from request errors and stops on denials', async () => {
  const failed = await bili([ok({}), new Error('HTTP 502'), ok({})]);
  assert.ok(!failed.mp4);
  assert.match(failed.mp4Error, /502/);
  assert.equal(failed.body, dash);
  for (const reply of [new Error('HTTP 403'), new Error('HTTP 429'), { code: -352, data: direct }]) {
    const denied = await bili([reply, ok(direct)]);
    assert.equal(denied.calls.length, 1);
    assert.ok(denied.mp4Error);
    assert.ok(!denied.mp4);
  }
  await assert.rejects(bili([new DOMException('cancel', 'AbortError')]), { name: 'AbortError' });
});

test('complete files prefer direct downloads, respect codec choice and require AAC', () => {
  const url = 'https://example.bilivideo.com/media';
  const mp4 = { url, quality: 64 };
  const aac = { url, codecs: 'mp4a.40.2', bandwidth: 192000, size: 4 };
  const info = { kind: 'ugc', mp4, audios: [{ url, codecs: 'flac' }], videos: [
    { url, quality: 64, codecKey: 'avc' },
    { url, quality: 80, codecKey: 'av01', size: 6 },
    { url, quality: 80, codecKey: 'avc', size: 7 },
    { url: 'https://example.invalid/v', quality: 120, codecKey: 'avc' }
  ] };
  assert.deepEqual(Media.completeFiles(info, 'auto'), [mp4]);
  info.audios.push(aac, { ...aac, bandwidth: 64000 });
  const files = Media.completeFiles(info, 'auto');
  assert.equal(files.length, 2);
  assert.equal(files[0].codecKey, 'avc');
  assert.equal(files[0].audio, aac);
  assert.equal(files[0].size, 11);
  assert.equal(files[1], mp4);
  assert.equal(Media.completeFiles(info, 'av01')[0].codecKey, 'av01');
  info.audios = [{ ...aac, url: 'https://example.invalid/a' }];
  assert.deepEqual(Media.completeFiles(info, 'auto'), [mp4]);
});

test('all complete YouTube MP4 qualities remain available, without mixing in video-only tracks', () => {
  const info = { videos: [], audios: [] };
  const stream = { url: 'https://sample.googlevideo.com/v', mimeType: 'video/mp4' };
  Media.youtube(info, { status: 'OK', formats: [
    { ...stream, height: 360, audioChannels: 2 },
    { ...stream, height: 1080 },
    { ...stream, height: 720, audioQuality: 'high' }
  ] });
  assert.deepEqual(Media.completeFiles(info).map(f => f.quality), [720, 360]);
  assert.equal(info.mp4.quality, 720);
  assert.equal(info.videos[0].quality, 1080);
});

test('YouTube prefers a complete file, pairs MP4 with default AAC, excludes WebM and denied playback', () => {
  const url = 'https://sample.googlevideo.com/';
  const formats = [
    { url: url+'v', mimeType: 'video/mp4; codecs="avc1.640028"', height: 1080 },
    { url: url+'a', mimeType: 'audio/mp4; codecs="mp4a.40.2"', bitrate: 192000 },
    { url: url+'default', mimeType: 'audio/mp4; codecs="mp4a.40.2"', bitrate: 96000, defaultAudio: true },
    { url: url+'vp9', mimeType: 'video/webm; codecs="vp09"', height: 2160 },
    { url: url+'direct', mimeType: 'video/mp4', height: 360, audioChannels: 2 }
  ];
  const options = status => Media.completeFiles(Media.youtube({videos:[], audios:[]}, {status,formats}));
  const files = options('OK');
  assert.deepEqual(files.map(f => f.quality), [360,1080]);
  assert.equal(files[1].audio.url, url+'default');
  assert.deepEqual(options('LOGIN_REQUIRED'), []);
  assert.deepEqual(options('LIVE'), []);
});

function douyinPlayer(props, source = 'blob:https://www.douyin.com/test') {
  const video = {
    currentSrc: source, duration: 2436, querySelectorAll: () => [],
    __reactFiber$test: {memoizedProps: props}
  };
  return require('node:vm').runInNewContext('('+Media.readPlayer.toString()+')("douyin","123",0,src)', {
    src:source, document:{querySelectorAll:()=>[video]}
  });
}

test('Douyin unwraps current video playAddr objects and alternate bitrate URLs', () => {
  const base = 'https://v3-web.douyinvod.com/';
  const info = douyinPlayer({awemeInfo:{awemeId:'123',video:{
    playAddr:[{src:base+'current.mp4'},{src:base+'current.mp4'}],
    cover:[{src:'https://example.douyinpic.com/cover.jpg'}],
    bitRateList:[
      {format:'dash',playAddr:[{src:base+'fragment'}]},
      {format:'mp4',playApi:base+'backup.mp4'},
      {play_addr:{url_list:[base+'alternate.mp4']}}
    ]
  }}});
  assert.deepEqual(Array.from(info.sources).filter(x=>Media.safeMedia('douyin',x)),
    [base+'current.mp4',base+'backup.mp4',base+'alternate.mp4']);
  assert.equal(info.pic,'https://example.douyinpic.com/cover.jpg');
});

test('Douyin handles nested detail data and never selects preloaded or stale video items', () => {
  const url = 'https://sample.douyinvod.com/direct.mp4';
  const next = {aweme_id:'456',video:{playApi:url+'-next'}};
  const data = {videoDetail:{aweme_id:'123',video:{playApi:url}},recommendations:[next]};
  assert.ok(douyinPlayer({data}).sources.includes(url));
  assert.ok(!douyinPlayer({data}).sources.includes(url+'-next'));
  assert.throws(()=>douyinPlayer({awemeInfo:next}),/视频正在切换/);
  assert.ok(!douyinPlayer({awemeInfo:{awemeId:'123',video:{playAddr:[{src:url}],isDrm:true}}}).sources.includes(url));
});

test('Douyin modal resolves the current player config and skips video-only representations', () => {
  const base = 'https://v3-web.douyinvod.com/';
  const item = {awemeId:'123',video:{}};
  const active = { ...item, video:{bitRateList:[
    {videoFormat:'dash',playAddr:[{src:base+'track'}]},
    {videoFormat:'mp4',playAddr:[{src:base+'one'},{src:base+'two'}]}
  ]}};
  const props = {item, xgplayerConfig:{awemeInfo:active}, nextAwemeInfo:{...item,awemeId:'456'}};
  assert.deepEqual(Array.from(douyinPlayer(props).sources).filter(u=>Media.safeMedia('douyin',u)),
    [base+'one',base+'two']);
  assert.ok(douyinPlayer({item,originAwemeInfo:active}).sources.includes(base+'one'));
  assert.throws(()=>douyinPlayer({xgplayerConfig:{awemeInfo:{...active,awemeId:'456'}}}),/视频正在切换/);
  item.video.isDrm = true;
  assert.equal(douyinPlayer(props).sources.length,0);
});

test('live YouTube player governs playback and only admits matching unprotected direct formats', () => {
  const id = 'abc12345678';
  const url = 'https://sample.googlevideo.com/video';
  const live = {videoDetails:{videoId:id},playabilityStatus:{status:'OK'}};
  const initial = {videoDetails:{videoId:id},playabilityStatus:{status:'OK'}, streamingData:{
    formats:[{url},{url},{url:url+'1',signatureCipher:'data'},{url:url+'2',drmFamilies:['drm']}]
  }};
  const read = () => require('node:vm').runInNewContext('('+Media.readPlayer.toString()+')("youtube",id)', {
    id, document:{querySelector:()=>({getPlayerResponse:()=>live})}, window:{ytInitialPlayerResponse:initial}
  });
  assert.equal(read().formats.length,1);
  initial.videoDetails.videoId='other123456';
  assert.equal(read().formats.length,0);
  initial.videoDetails.videoId=id;
  live.playabilityStatus.status='LOGIN_REQUIRED';
  assert.equal(read().formats.length,0);
});

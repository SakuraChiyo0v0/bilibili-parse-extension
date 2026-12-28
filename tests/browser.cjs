// Run with Node and playwright-core on a machine with Chrome installed.
// No site traffic, real clipboard writes, user profile or browser permissions needed.
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const dir = path.resolve('work/ui-test');
fs.mkdirSync(dir, { recursive: true });
const fixture = name => path.join(dir, name);
const ffmpeg = process.env.FFMPEG || 'ffmpeg';
const ffprobe = process.env.FFPROBE || 'ffprobe';
function makeSample(input, options, name) {
  execFileSync(ffmpeg, ['-v','error','-y','-f','lavfi','-i',input,'-t','5',...options,
    '-movflags','+dash+empty_moov','-frag_duration','1000000','-f','mp4',fixture(name)]);
}
makeSample('testsrc2=size=320x180:rate=24', ['-an','-c:v','libx264','-g','48'], 'v.m4s');
makeSample('sine=frequency=440:sample_rate=44100', ['-vn','-c:a','aac'], 'a.m4s');

(async () => {
  const ctx = await chromium.launchPersistentContext('', {
    channel:'chrome', headless:true, ignoreDefaultArgs:['--disable-extensions'],
    args:['--enable-unsafe-extension-debugging','--mute-audio'], locale:'zh-CN',
    viewport:{width:960,height:680}
  });
  try {
    const cdp = await ctx.browser().newBrowserCDPSession();
    const {id} = await cdp.send('Extensions.loadUnpacked',{path:path.resolve('extension')});
    const p = await ctx.newPage();
    p.setDefaultTimeout(5000);
    const session = await ctx.newCDPSession(p);
    let world;
    session.on('Runtime.executionContextCreated', ({context}) => {
      if (context.origin.includes(id)) world = context.id;
    });
    await session.send('Runtime.enable');
    const inExtension = async expression => {
      const res = await session.send('Runtime.evaluate',{contextId:world, expression, awaitPromise:true, returnByValue:true});
      if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception.description);
      return res.result.value;
    };
    const root = 'https://sample.bilivideo.com/';
    let fail = true, delay = false, invalid = false;
    let rejectDirect = false;
    const youtubeRequests = [];
    const headers = {'access-control-allow-origin':'https://www.bilibili.com','access-control-allow-credentials':'true'};
    await ctx.route(/^https?:/,async r => {
      const u = new URL(r.request().url());
      if (r.request().resourceType() === 'document') return r.fulfill({
        contentType:'text/html; charset=utf-8',
        body:'<!doctype html><title>测试页</title><style>body{margin:0}#bilibili-player, #movie_player,video{display:block;width:100%;height:420px;background:#222}.row{display:flex;align-items:center;justify-content:space-between;height:56px}</style>' +
          '<div data-e2e="feed-active-video"><div id="bilibili-player"><div id="movie_player"><video></video></div></div></div>' +
          '<ytd-watch-metadata class="row"><span class="video-toolbar-left" id="owner">赞</span><span class="video-toolbar-right" id="top-level-buttons-computed">分享</span></ytd-watch-metadata>'
      });
      if (u.hostname === 'api.bilibili.com') {
        const json = data => r.fulfill({headers,json:{code:0,data}});
        if (fail) return r.fulfill({headers,json:{code:-1,message:'暂时无法获取视频信息'}});
        if (u.pathname.endsWith('/view')) return json({title:'城市漫游｜沿着海岸线，去看冬天的日落',owner:{name:'旅行手记'},
          bvid:'BV1234567890',pic:'https://sample.bilibili.com/a.jpg',pages:[{cid:1,part:'海边散步'},{cid:2,part:'第二段'}]});
        if (u.searchParams.get('fnval') === '1') return json({quality:64,durl:[{url:root+'direct.mp4',size:67108864}]});
        return json({dash:{duration:320,
          video:[{id:80,codecs:'avc1.6432',baseUrl:root+'v.m4s',bandwidth:4500000}],
          audio:[{id:30280,codecs:'mp4a.40.2',baseUrl:root+'a.m4s',bandwidth:192000}]}});
      }
      if (u.hostname === 'sample.googlevideo.com') {
        youtubeRequests.push(u.pathname);
        const cors = {...headers,'access-control-allow-origin':'https://www.youtube.com'};
        if (rejectDirect && u.pathname === '/720') return r.fulfill({status:403,headers:cors});
        const name = u.pathname === '/720' ? 'direct.mp4' : u.pathname.slice(1);
        return r.fulfill({headers:cors,contentType:'video/mp4',body:fs.readFileSync(fixture(name))});
      }
      if (u.href.startsWith(root)) {
        if (delay) await new Promise(resolve => setTimeout(resolve,800));
        return r.fulfill({headers,contentType:'video/mp4',body:invalid ? Buffer.from('bad') :
          fs.readFileSync(fixture(u.pathname.slice(1)))}).catch(()=>{});
      }
      return r.abort();
    });
    const btn = p.locator('#bili-parse-btn');
    const menu = p.locator('#bili-parse-menu');
    const pick = menu.locator('select');
    const status = menu.locator('.bpm-status');
    const save = menu.getByText('下载视频',{exact:true});
    const shot = name => menu.screenshot({path:fixture(name+'.png')});
    await p.goto('https://www.bilibili.com/video/BV1234567890');
    await btn.click();
    await menu.getByText('解析失败').waitFor();
    await shot('retry');
    fail = false;
    await menu.getByText('重新解析').click();
    await pick.waitFor();
    assert.equal(await pick.locator('option').count(),2);
    await shot('quality');
    await pick.selectOption('1');
    assert.ok(await menu.getByText('复制直链',{exact:true}).isVisible());
    await pick.selectOption('0');
    assert.ok(await menu.getByText('复制直链',{exact:true}).isHidden());
    assert.ok(world, 'isolated extension world');
    // Replace just the native dialog with a file handle in this disposable origin.
    await inExtension(`window.showSaveFilePicker = async () =>
      (await navigator.storage.getDirectory()).getFileHandle('test.mp4',{create:true}); true`);
    delay = true;
    await save.click();
    await menu.getByText('取消',{exact:true}).click();
    await status.getByText('已取消保存').waitFor();
    delay = false;
    invalid = true;
    await save.click();
    await status.getByText(/下载失败/).waitFor();
    invalid = false;
    await save.click();
    await status.getByText(/已保存/).waitFor();
    const output = await p.evaluate(async () => {
      const file = await (await (await navigator.storage.getDirectory()).getFileHandle('test.mp4')).getFile();
      return Array.from(new Uint8Array(await file.arrayBuffer()));
    });
    const file = fixture('merged.mp4');
    fs.writeFileSync(file, Buffer.from(output));
    const probe = JSON.parse(execFileSync(ffprobe,['-v','error','-show_entries','stream=codec_name,duration','-of','json',file]));
    assert.deepEqual(probe.streams.map(s=>s.codec_name),['h264','aac']);
    for (const s of probe.streams) assert.ok(Math.abs(+s.duration - 5) < 0.1);
    execFileSync(ffmpeg,['-v','error','-xerror','-i',file,'-f','null','-']);
    fs.copyFileSync(file, fixture('direct.mp4'));
    await pick.selectOption('1');
    delay = true;
    await save.click();
    await menu.getByText('取消',{exact:true}).waitFor();
    await p.keyboard.press('Escape');
    await btn.click();
    await pick.waitFor();
    assert.equal(await pick.inputValue(),'1');
    await p.evaluate(()=> {
      history.replaceState({},'', '/zh-Hans/video/BV1234567890/?from=feed');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await status.getByText(/已保存/).waitFor();
    const direct = await p.evaluate(async () => {
      const file = await (await (await navigator.storage.getDirectory()).getFileHandle('test.mp4')).getFile();
      return Array.from(new Uint8Array(await file.arrayBuffer()));
    });
    assert.deepEqual(Buffer.from(direct),Buffer.from(output));
    delay = false;
    await menu.locator('summary').click();
    await shot('streams');
    await p.keyboard.press('Escape');
    assert.ok(await btn.evaluate(b => document.activeElement === b));
    await p.setViewportSize({width:320,height:510});
    await btn.click({modifiers:['Shift']});
    await pick.waitFor();
    await shot('narrow');
    assert.ok(await menu.evaluate(m=>m.scrollWidth <= m.clientWidth && m.getBoundingClientRect().right <= innerWidth));
    await p.evaluate(()=>history.pushState({},'', '?p=2'));
    await menu.waitFor({state:'detached'});
    await btn.click();
    await menu.getByText(/第二段/).waitFor();
    await status.getByText(/已保存/).waitFor();
    await p.keyboard.press('Escape');
    await inExtension('navigator.clipboard.writeText = async value => {globalThis.testCopy = value}; true');
    await btn.click({button:'right'});
    await p.locator('#bili-parse-toast.is-show').waitFor();
    assert.equal(await inExtension('globalThis.testCopy'),root+'direct.mp4');
    assert.equal(await menu.count(),0);
    await p.setViewportSize({width:960,height:680});
    await p.goto('https://www.youtube.com/watch?v=abc12345678');
    await p.evaluate(()=>{
      document.documentElement.setAttribute('dark','');
      window.ytInitialPlayerResponse = {videoDetails:{videoId:'abc12345678',title:'夜间街景',author:'漫游频道',lengthSeconds:75},
        playabilityStatus:{status:'OK'},streamingData:{formats:[360,720].map(height=>({
          url:'https://sample.googlevideo.com/'+height,mimeType:'video/mp4',height,audioChannels:2
        }))}};
    });
    await btn.click({modifiers:['Shift']});
    await pick.waitFor();
    assert.equal(await pick.locator('option').count(),2);
    await shot('youtube');
    await p.keyboard.press('Escape');
    await p.evaluate(()=>{
      window.ytInitialPlayerResponse.streamingData.adaptiveFormats = [
        {url:'https://sample.googlevideo.com/v.m4s',mimeType:'video/mp4; codecs="avc1.640028"',height:1080},
        {url:'https://sample.googlevideo.com/a.m4s',mimeType:'audio/mp4; codecs="mp4a.40.2"',bitrate:128000}
      ];
    });
    await inExtension(`globalThis.testFetches = [];
      const originalFetch = window.fetch.bind(window);
      window.fetch = (url, opts) => { testFetches.push(opts.credentials); return originalFetch(url, opts) };
      window.showSaveFilePicker = async () => (await navigator.storage.getDirectory()).getFileHandle('test.mp4',{create:true}); true`);
    await btn.click();
    await status.getByText(/网页直下.*已保存/).waitFor();
    assert.deepEqual(youtubeRequests.splice(0),['/720']);
    await p.keyboard.press('Escape');
    rejectDirect = true;
    await btn.click();
    await status.getByText(/网页合并.*已保存/).waitFor();
    assert.equal(youtubeRequests.shift(),'/720');
    assert.deepEqual(youtubeRequests.splice(0).sort(),['/a.m4s','/v.m4s']);
    const merged = await p.evaluate(async () => {
      const file = await (await (await navigator.storage.getDirectory()).getFileHandle('test.mp4')).getFile();
      return Array.from(new Uint8Array(await file.arrayBuffer()));
    });
    assert.deepEqual(Buffer.from(merged),Buffer.from(output));
    assert.match(await pick.locator('option:checked').innerText(),/1080p.*合并/);
    assert.ok(await menu.getByText('复制直链',{exact:true}).isHidden());
    await shot('youtube-merged');
    await p.keyboard.press('Escape');
    await p.evaluate(()=>{window.ytInitialPlayerResponse.streamingData.formats=[];});
    await btn.click();
    await status.getByText(/网页合并.*已保存/).waitFor();
    assert.deepEqual(youtubeRequests.splice(0).sort(),['/a.m4s','/v.m4s']);
    assert.deepEqual(await inExtension('testFetches'),Array(6).fill('include'));
    await p.keyboard.press('Escape');
    await inExtension(`window.showSaveFilePicker = async () => { throw new DOMException('cancel', 'AbortError') }; true`);
    await btn.click();
    await status.getByText('已取消保存').waitFor();
    assert.deepEqual(youtubeRequests,[]);
    await p.keyboard.press('Escape');
    await p.evaluate(()=>{window.ytInitialPlayerResponse.streamingData.adaptiveFormats=[];});
    await inExtension('navigator.clipboard.writeText = async value => {globalThis.testCopy = value}; true');
    await btn.click({button:'right'});
    await p.locator('#bili-parse-toast.is-show').waitFor();
    assert.equal(await inExtension('globalThis.testCopy'),'https://www.youtube.com/watch?v=abc12345678');
    assert.equal(await menu.count(),0);
    await p.goto('https://www.douyin.com/video/123456789');
    await p.evaluate(()=>{
      document.querySelector('video').__reactFiber$test = {memoizedProps:{item:{
        awemeId:'123456789',desc:'街角的咖啡店',video:{playAddr:{urlList:['https://sample.douyinvod.com/a.mp4']}}
      }}};
    });
    const worker = ctx.serviceWorkers().find(w=>w.url().includes(id));
    await worker.evaluate(async ()=>{
      const [tab]=await chrome.tabs.query({active:true,currentWindow:true});
      return chrome.tabs.sendMessage(tab.id,{type:'openVideoMenu'});
    });
    await pick.waitFor();
    await shot('douyin');
    const popup = await ctx.newPage();
    popup.setDefaultTimeout(4500);
    await popup.goto('chrome-extension://'+id+'/popup.html');
    await popup.locator('#singleClickMode').selectOption('page');
    await popup.locator('#saved').filter({hasText:'已保存'}).waitFor();
    await popup.locator('body').screenshot({path:fixture('popup.png')});
    await popup.close();
    await p.goto('https://www.bilibili.com/video/BV1234567890');
    await btn.getByText('下载',{exact:true}).waitFor();
    await inExtension('navigator.clipboard.writeText = async value => {globalThis.testCopy = value}; true');
    await btn.click({button:'right'});
    await p.locator('#bili-parse-toast.is-show').waitFor();
    assert.equal(await inExtension('globalThis.testCopy'),'https://www.bilibili.com/video/BV1234567890');
    assert.equal(await menu.count(),0);
    await btn.locator('svg').first().click({modifiers:['Shift']});
    await pick.waitFor();
    assert.ok(await status.isHidden());
    console.log('Chrome UI, retry, cancellation, recovery, merged MP4, navigation, 3 sites and settings passed');
  } finally { await ctx.close(); }
})().catch(err=>{console.error(err);process.exitCode=1});

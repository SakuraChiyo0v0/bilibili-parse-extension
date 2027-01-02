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
    args:['--enable-unsafe-extension-debugging','--mute-audio','--host-resolver-rules=MAP api.github.com ~NOTFOUND'], locale:'zh-CN',
    acceptDownloads:true, downloadsPath:dir, viewport:{width:960,height:680}
  });
  try {
    const cdp = await ctx.browser().newBrowserCDPSession();
    const {id} = await cdp.send('Extensions.loadUnpacked',{path:path.resolve('extension')});
    const p = await ctx.newPage();
    const duplicateLoads = [];
    p.on('console', msg => {
      if (msg.text().includes('Mediabunny was loaded twice')) duplicateLoads.push(msg.type());
    });
    p.setDefaultTimeout(5000);
    const session = await ctx.newCDPSession(p);
    let world;
    session.on('Runtime.consoleAPICalled', ({args, type}) => {
      if (args.some(arg=>String(arg.value).includes('Mediabunny was loaded twice'))) duplicateLoads.push(type);
    });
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
    let mp4Reply, longList = false;
    const mp4Requests = [];
    let rejectDirect = false;
    const youtubeRequests = [];
    const douyinRequests = [];
    const headers = {'access-control-allow-origin':'https://www.bilibili.com','access-control-allow-credentials':'true'};
    await ctx.route(/^https?:/,async r => {
      const u = new URL(r.request().url());
      if (r.request().resourceType() === 'document') return r.fulfill({
        contentType:'text/html; charset=utf-8',
        body:'<!doctype html><title>测试页</title><style>body{margin:0}#bilibili-player, #movie_player,video{display:block;width:100%;height:420px;background:#222}.row{display:flex;align-items:center;justify-content:space-between;height:56px}</style>' +
          '<div data-e2e="feed-active-video"><div id="bilibili-player"><div id="movie_player"><video></video></div></div></div>' +
          '<div id="app"' + (u.searchParams.has('ssr') ? ' data-server-rendered="true"' : '') + '>' +
          '<ytd-watch-metadata class="row"><span class="video-toolbar-left" id="owner">赞</span><span class="video-toolbar-right" id="top-level-buttons-computed">分享</span></ytd-watch-metadata></div>'
      });
      if (u.hostname === 'api.bilibili.com') {
        const json = data => r.fulfill({headers,json:{code:0,data}});
        if (fail) return r.fulfill({headers,json:{code:-1,message:'暂时无法获取视频信息'}});
        if (u.pathname.endsWith('/view')) return json({title:'城市漫游｜沿着海岸线，去看冬天的日落',owner:{name:'旅行手记'},
          bvid:'BV1234567890',pic:'https://sample.bilibili.com/a.jpg',pages:[{cid:1,part:'海边散步'},{cid:2,part:'第二段'}]});
        if (u.pathname.endsWith('/season')) return r.fulfill({headers,json:{code:0,result:{
          season_title:'测试剧集',episodes:[{id:42,cid:3,long_title:'第三集'}]}}});
        const param = name => u.searchParams.get(name);
        if (param('fnval') !== '4048') {
          mp4Requests.push([param('cid') || param('ep_id'),param('qn'),param('fnval')]);
          if (mp4Reply) return mp4Reply(r,json,param);
          return json({quality:64,durl:[{url:root+'direct.mp4',size:67108864}]});
        }
        const backups = param('cid') === '2';
        return json({dash:{duration:320,
          video:longList ? [120,116,80,64,32,16].flatMap((id,i) =>
            ['avc1.6432','hvc1.1','av01.0'].map((codecs,j) => ({
              id, codecs, bandwidth:8000000 / ((i+1)*(j+1)), baseUrl:root+'v.m4s'
            }))) : [{id:80,codecs:'avc1.6432',bandwidth:4500000,...(backups
            ? {baseUrl:'https://invalid.example/v.m4s',backupUrl:[root+'v.m4s']} : {baseUrl:root+'v.m4s'})},
            {id:80,codecs:'av01.0',bandwidth:1200000,baseUrl:root+'v.m4s?av1'}],
          audio:[{id:30280,codecs:'mp4a.40.2',bandwidth:192000,...(backups
            ? {backup_url:[root+'a.m4s']} : {baseUrl:root+'a.m4s'})}]}});
      }
      if (u.hostname === 'sample.douyinvod.com') {
        douyinRequests.push([u.pathname, r.request().headers().range]);
        const cors = {'access-control-allow-origin':'https://www.douyin.com',
          'access-control-expose-headers':'Content-Range'};
        if (u.pathname === '/denied') return r.fulfill({status:403,headers:cors});
        const body = u.pathname === '/invalid' ? Buffer.from('not a video') : fs.readFileSync(fixture('direct.mp4'));
        const size = body.length + Number(u.pathname === '/truncated');
        return r.fulfill({status:206,contentType:'video/mp4',body,
          headers:{...cors,'content-range':'bytes 0-'+(body.length-1)+'/'+size}});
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
    const isExtension = w => w.url().startsWith('chrome-extension://' + id + '/');
    const worker = ctx.serviceWorkers().find(isExtension) ||
      await ctx.waitForEvent('serviceworker',{predicate:isExtension,timeout:5000});
    await worker.evaluate(() => {
      const fetchOriginal = self.fetch.bind(self);
      self.fetch = async (url, opts) => {
        if (!String(url).startsWith('https://api.github.com/')) return fetchOriginal(url, opts);
        const tag = 'v999.0.1', name = 'bilibili-parse-extension-' + tag + '.zip';
        return Response.json({ tag_name:tag, draft:false, prerelease:false, assets:[
          { name, state:'uploaded', digest:'sha256:' + 'b'.repeat(64),
            browser_download_url:'https://github.com/SakuraChiyo0v0/bilibili-parse-extension/releases/download/'+tag+'/'+name },
          { name:'SHA256SUMS.txt', state:'uploaded' }
        ] });
      };
    });
    const btn = p.locator('#bili-parse-btn');
    const menu = p.locator('#bili-parse-menu');
    const refresh = menu.locator('[aria-label="重新解析"]');
    const status = menu.locator('.bpm-status');
    const files = menu.locator('.bpm-files .bpm-save');
    const merge = menu.locator('.bpm-files .bpm-save[data-method="merge"]');
    const direct = menu.locator('.bpm-files .bpm-save[data-method="direct"]');
    const tabByText = text => menu.getByText(text,{exact:true});
    const checkSaving = async row => {
      assert.ok(await row.evaluate(b=>b.matches('.bpm-current:disabled')));
      assert.deepEqual(await files.evaluateAll(rows=>rows.map(b=>b.disabled && b.getClientRects().length>0)),[true,true]);
    };
    const ringShot = async name => {
      await p.waitForTimeout(280);
      const {x,y,width,height} = await btn.boundingBox();
      await p.screenshot({path:fixture(name+'.png'),clip:{x:x-16,y:y-12,width:width+32,height:height+24}});
    };
    const shot = name => menu.screenshot({path:fixture(name+'.png')});
    await p.goto('https://www.bilibili.com/video/BV1234567890?ssr');
    // Delayed Vue hydration expects the original server-rendered children.
    await p.waitForFunction(() => document.querySelector('#app[data-server-rendered]'));
    await p.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    assert.equal(await btn.count(), 0);
    await p.evaluate(() => document.querySelector('#app').removeAttribute('data-server-rendered'));
    // Read the toolbar and button together BEFORE the next animation frame.
    // A viewport overlay that catches up on scroll will fail this check.
    await btn.waitFor();
    await p.evaluate(()=>{document.body.style.minHeight='2400px'});
    const checkScroll = async () => {
      const offsets = await p.evaluate(async () => {
        const deltas = [];
        for (const y of [0,312,48,370,60,231,730,130,0]) {
          window.scrollTo({top:y,behavior:'instant'});
          const r = document.querySelector('.video-toolbar-right,.toolbar-right,#top-level-buttons-computed').getBoundingClientRect();
          const b = document.querySelector('#bili-parse-btn').getBoundingClientRect();
          deltas.push(b.width ? Math.abs((r.top+r.bottom-b.top-b.bottom)/2) : 1000);
          await new Promise(resolve=>requestAnimationFrame(resolve));
        }
        return deltas;
      });
      assert.ok(Math.max(...offsets)<1, 'Vertical drift in pixels: '+offsets);
      assert.equal(await btn.count(),1);
    };
    await checkScroll();
    await p.evaluate(()=>{
      const old = document.querySelector('.video-toolbar-right');
      const fresh = document.createElement('div');
      fresh.className='video-toolbar-right';
      fresh.textContent='稿件举报　记笔记';
      old.replaceWith(fresh);
    });
    await p.locator('#bili-parse-btn + .video-toolbar-right').waitFor();
    assert.ok(await btn.evaluate(b=>b.parentNode.classList.contains('row') && !b.style.left && !b.style.top));
    assert.equal(await p.locator('.video-toolbar-right').innerText(),'稿件举报　记笔记');
    await checkScroll();
    await p.mouse.move(350,280);
    await p.mouse.wheel(0,750);
    await p.waitForFunction(()=>window.scrollY>500);
    assert.ok((await btn.boundingBox()).y<0);
    await p.mouse.wheel(0,-750);
    await p.waitForFunction(()=>window.scrollY===0);
    await p.locator('.row').screenshot({path:fixture('bili-toolbar.png')});
    await btn.click();
    await menu.getByText('解析失败').waitFor();
    await shot('retry');
    fail = false;
    await refresh.click();
    await files.first().waitFor();
    assert.equal(await files.count(),2);
    await shot('quality');
    assert.equal(await menu.locator('select').count(),0);
    assert.match(await merge.getAttribute('title'),/音画合并/);
    assert.match(await direct.getAttribute('title'),/MP4/);
    assert.equal(await merge.getAttribute('data-copy'),null);
    assert.ok(await direct.evaluate(b=>b.hasAttribute('data-copy')));
    const directKey = await direct.getAttribute('data-source');
    assert.match(directKey,/\/direct$/);
    assert.match(await merge.getAttribute('data-source'),/\/merge$/);
    assert.ok(world, 'isolated extension world');
    // Replace just the native dialog with a file handle in this disposable origin.
    await inExtension(`window.showSaveFilePicker = async () =>
      (await navigator.storage.getDirectory()).getFileHandle('test.mp4',{create:true}); true`);
    delay = true;
    await merge.click();
    await menu.getByText('取消',{exact:true}).click();
    await status.getByText('已取消保存').waitFor();
    assert.equal(await btn.getAttribute('data-transfer'),null);
    delay = false;
    invalid = true;
    await merge.click();
    await status.getByText(/下载失败/).waitFor();
    invalid = false;
    await merge.click();
    await status.getByText(/已保存/).waitFor();
    const readSavedFile = () => p.evaluate(async () => {
      const file = await (await (await navigator.storage.getDirectory()).getFileHandle('test.mp4')).getFile();
      return Array.from(new Uint8Array(await file.arrayBuffer()));
    }).then(bytes=>Buffer.from(bytes));
    const output = await readSavedFile();
    const file = fixture('merged.mp4');
    fs.writeFileSync(file, output);
    const probe = JSON.parse(execFileSync(ffprobe,['-v','error','-show_entries','stream=codec_name,duration','-of','json',file]));
    assert.deepEqual(probe.streams.map(s=>s.codec_name),['h264','aac']);
    for (const s of probe.streams) assert.ok(Math.abs(+s.duration - 5) < 0.1);
    execFileSync(ffmpeg,['-v','error','-xerror','-i',file,'-f','null','-']);
    fs.copyFileSync(file, fixture('direct.mp4'));
    delay = true;
    await direct.click();
    await menu.getByText('取消',{exact:true}).waitFor();
    await checkSaving(direct);
    await tabByText('仅音频').click();
    assert.ok(await status.isVisible());
    assert.ok(await menu.locator('.bpm-audio-grid button').isDisabled());
    await tabByText('完整视频').click();
    assert.ok(await direct.evaluate(row=>row.nextElementSibling.matches('.bpm-status')));
    await p.keyboard.press('Escape');
    await btn.click();
    await menu.getByText('取消',{exact:true}).waitFor();
    await checkSaving(direct);
    assert.equal(await direct.getAttribute('data-source'),directKey);
    await p.evaluate(()=> {
      history.replaceState({},'', '/zh-Hans/video/BV1234567890/?from=feed');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await status.getByText(/已保存/).waitFor();
    assert.deepEqual(await readSavedFile(),output);
    delay = false;
    await tabByText('仅视频').click();
    const videoOptions = menu.locator('.bpm-video-grid button');
    assert.equal(await videoOptions.count(),1);
    const videoLabels = await videoOptions.locator('span').allInnerTexts();
    assert.match(videoLabels[0],/^1080P/);
    assert.match(videoLabels.at(-1),/^[0-9.]+ MB$/);
    await shot('streams');
    await menu.locator('[aria-label="显示编码"]').click();
    assert.equal(await videoOptions.count(),2);
    for (const row of await videoOptions.all()) assert.match(await row.innerText(),/[0-9.]+ MB/);
    await shot('streams-codecs');
    const av1Request = p.waitForRequest(root+'v.m4s?av1');
    await videoOptions.filter({hasText:'AV1'}).click();
    await av1Request;
    await status.getByText(/已保存/).waitFor();
    assert.deepEqual(Buffer.from(await readSavedFile()),fs.readFileSync(fixture('v.m4s')));
    await menu.locator('[aria-label="隐藏编码"]').click();
    assert.equal(await videoOptions.count(),1);
    await tabByText('完整视频').click();
    await files.first().waitFor();
    await p.keyboard.press('Escape');
    assert.ok(await btn.evaluate(b => document.activeElement === b));
    await p.setViewportSize({width:320,height:510});
    await btn.click({modifiers:['Shift']});
    await files.first().waitFor();
    await shot('narrow');
    assert.ok(await menu.evaluate(m=>m.scrollWidth <= m.clientWidth && m.getBoundingClientRect().right <= innerWidth));
    await menu.locator('[aria-label="更多操作"]').click();
    await p.evaluate(()=>history.pushState({},'', '?p=2'));
    await menu.waitFor({state:'detached'});
    await btn.click();
    await menu.getByText(/第二段/).waitFor();
    assert.equal(await btn.count(),1);
    assert.equal(await p.locator('#bili-parse-btn + .video-toolbar-right').count(),1);
    assert.ok(await status.isHidden());
    // Part 2 has only safe backup URLs. Copy and merge the same two tracks.
    assert.match(await merge.getAttribute('title'),/音画合并/);
    await merge.click();
    await status.getByText(/已保存/).waitFor();
    assert.deepEqual(await readSavedFile(),output);
    await inExtension('navigator.clipboard.writeText = async value => {globalThis.testCopy = value}; true');
    await tabByText('仅视频').click();
    await videoOptions.click({button:'right'});
    assert.equal(await inExtension('globalThis.testCopy'),root+'v.m4s');
    await tabByText('仅音频').click();
    const audioOption = menu.locator('.bpm-audio-grid button');
    assert.equal(await audioOption.count(),1);
    await audioOption.click({button:'right'});
    assert.equal(await inExtension('globalThis.testCopy'),root+'a.m4s');
    await audioOption.click();
    await status.getByText(/已保存/).waitFor();
    assert.deepEqual(Buffer.from(await readSavedFile()),fs.readFileSync(fixture('a.m4s')));
    await p.keyboard.press('Escape');
    await btn.click({button:'right'});
    await p.locator('#bili-parse-toast.is-show').waitFor();
    assert.equal(await inExtension('globalThis.testCopy'),root+'direct.mp4');
    assert.equal(await menu.count(),0);
    await p.setViewportSize({width:960,height:680});
    // Reparse part 2. The first two replies lack a file and only the last backup is safe.
    assert.deepEqual(mp4Requests.filter(q=>q[0]==='2'),[['2','127','1']]);
    mp4Requests.length = 0;
    mp4Reply = (r,json,param) => param('fnval') === '0'
      ? json({quality:64,durl:[{url:root+'v.m4s',backup_url:['https://invalid.example/x',root+'backup.mp4']}]})
      : json({durl:[]});
    await btn.click();
    await refresh.click();
    await files.first().waitFor();
    assert.deepEqual(mp4Requests.splice(0),[['2','127','1'],['2','64','1'],['2','64','0']]);
    await direct.click({button:'right'});
    assert.equal(await inExtension('globalThis.testCopy'),root+'backup.mp4');
    // Denied MP4 requests leave the merge option usable and must not trigger retries.
    mp4Reply = r => r.fulfill({status:403,headers,json:{}});
    await refresh.click();
    await menu.getByText(/无法获取 MP4 直链.*HTTP 403/).waitFor();
    assert.deepEqual(mp4Requests.splice(0),[['2','127','1']]);
    assert.match(await merge.innerText(),/1080P/);
    assert.match(await merge.getAttribute('title'),/音画合并/);
    assert.equal(await direct.count(),0);
    assert.equal(await merge.getAttribute('data-copy'),null);
    await shot('bili-direct-error');
    await p.keyboard.press('Escape');
    await btn.click({button:'right'});
    await p.locator('#bili-parse-toast').filter({hasText:/直链解析失败.*HTTP 403/}).waitFor();
    assert.equal(await inExtension('globalThis.testCopy'),'https://www.bilibili.com/video/BV1234567890?p=2');
    mp4Reply = (r,json) => json({durl:[]});
    await btn.click({button:'right'});
    await p.locator('#bili-parse-toast').filter({hasText:'无完整 MP4 直链'}).waitFor();
    // Switch parts while the first 720P retry is pending. Do not issue the next stale request.
    mp4Requests.length = 0;
    const pending = p.waitForRequest(req=>new URL(req.url()).searchParams.get('qn')==='64');
    const release = Promise.withResolvers();
    mp4Reply = async (r,json,param) => {
      if (param('cid') === '1') return json({quality:64,durl:[{url:root+'direct.mp4'}]});
      if (param('qn') === '64') await release.promise;
      return json({durl:[]});
    };
    await btn.click();
    await pending;
    await p.evaluate(()=>{
      history.replaceState({},'', '?p=1');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await menu.waitFor({state:'detached'});
    release.resolve();
    await btn.click();
    await menu.getByText(/海边散步/).waitFor();
    await files.first().waitFor();
    assert.deepEqual(mp4Requests.splice(0),[['2','127','1'],['2','64','1'],['1','127','1']]);
    // Episode lookups use result instead of data and retain ep_id on fallback.
    mp4Reply = (r,json,param) => param('qn') === '127' ? json({durl:[]})
      : r.fulfill({headers,json:{code:0,result:{quality:64,durl:[{url:root+'episode.mp4'}]}}});
    await p.goto('https://www.bilibili.com/bangumi/play/ep42');
    await btn.click();
    await files.first().waitFor();
    assert.deepEqual(mp4Requests.splice(0),[['42','127','1'],['42','64','1']]);
    assert.match(await direct.innerText(),/720P/);
    assert.match(await direct.getAttribute('title'),/MP4/);
    mp4Reply = null;
    const downloads = () => worker.evaluate(async () => (await chrome.downloads.search({
      state:'complete',orderBy:['-startTime']
    })).map(f=>f.filename));
    await p.goto('https://www.youtube.com/watch?v=abc12345678');
    await btn.waitFor();
    await p.evaluate(()=>{document.body.style.minHeight='2400px'});
    await checkScroll();
    await p.evaluate(()=>{
      document.documentElement.setAttribute('dark','');
      window.ytInitialPlayerResponse = {videoDetails:{videoId:'abc12345678',title:'夜间街景',author:'漫游频道',lengthSeconds:75},
        playabilityStatus:{status:'OK'},streamingData:{formats:[360,720].map(height=>({
          url:'https://sample.googlevideo.com/'+height,mimeType:'video/mp4',height,audioChannels:2
        }))}};
    });
    await btn.click({modifiers:['Shift']});
    await files.first().waitFor();
    assert.equal(await files.count(),2);
    await shot('youtube');
    await p.keyboard.press('Escape');
    await p.evaluate(([videoBytes, audioBytes])=>{
      window.ytInitialPlayerResponse.streamingData.adaptiveFormats = [
        {url:'https://sample.googlevideo.com/v.m4s',mimeType:'video/mp4; codecs="avc1.640028"',height:1080,contentLength:String(videoBytes)},
        {url:'https://sample.googlevideo.com/a.m4s',mimeType:'audio/mp4; codecs="mp4a.40.2"',bitrate:128000,contentLength:String(audioBytes)}
      ];
    }, ['v.m4s','a.m4s'].map(name=>fs.statSync(fixture(name)).size));
    await inExtension(`globalThis.testFetches = [];
      const originalFetch = window.fetch.bind(window);
      window.fetch = async (url, opts) => {
        testFetches.push(opts.credentials);
        const res = await originalFetch(url, opts);
        if (testFetches.length === 1 || globalThis.hold) {
          const data = new Uint8Array(await res.arrayBuffer());
          const split = Math.ceil(data.length * .62);
          Object.defineProperty(res,'body',{value:new ReadableStream({start(c) {
            c.enqueue(data.slice(0,split));
            globalThis.finishTest = () => { c.enqueue(data.slice(split)); c.close() };
          }})});
        }
        return res;
      };
      window.showSaveFilePicker = async () => {throw new Error('unexpected empty file')}; true`);
    await btn.click();
    await files.first().waitFor();
    assert.equal(await btn.getAttribute('aria-expanded'),'true');
    assert.match(await direct.first().getAttribute('title'),/MP4/);
    assert.deepEqual(youtubeRequests,[]);
    await btn.click();
    await menu.waitFor({state:'detached'});
    assert.equal(await btn.getAttribute('aria-expanded'),'false');
    await btn.click();
    await direct.first().click();
    await status.getByText(/62%/).waitFor();
    assert.equal(await menu.locator('progress').getAttribute('value'),'62');
    await shot('youtube-saving');
    await p.keyboard.press('Escape');
    assert.equal(await btn.getAttribute('data-transfer'),'progress');
    assert.equal(await btn.innerText(),'62%');
    await ringShot('youtube-progress');
    await btn.click();
    await status.getByText(/62%/).waitFor();
    await inExtension('finishTest(); true');
    await status.getByText(/网页直下.*已保存/).waitFor();
    assert.equal(await btn.getAttribute('data-transfer'),'done');
    assert.deepEqual(youtubeRequests.splice(0),['/720']);
    await p.keyboard.press('Escape');
    rejectDirect = true;
    await btn.click();
    await direct.first().click();
    await status.getByText(/403/).waitFor();
    assert.deepEqual(youtubeRequests,['/720']);
    assert.match(await merge.getAttribute('title'),/音画合并/);
    await merge.click();
    await status.getByText(/网页合并.*已保存|下载失败/).waitFor();
    assert.match(await status.innerText(),/网页合并.*已保存/);
    assert.equal(youtubeRequests.shift(),'/720');
    assert.deepEqual(youtubeRequests.splice(0).sort(),['/a.m4s','/v.m4s']);
    assert.deepEqual(fs.readFileSync((await downloads())[0]),Buffer.from(output));
    assert.match(await merge.innerText(),/1080p/i);
    assert.equal(await merge.getAttribute('data-copy'),null);
    await shot('youtube-merged');
    await p.keyboard.press('Escape');
    await p.evaluate(()=>{window.ytInitialPlayerResponse.streamingData.formats=[];});
    await btn.click();
    await merge.click();
    await status.getByText(/网页合并.*已保存/).waitFor();
    assert.deepEqual(youtubeRequests.splice(0).sort(),['/a.m4s','/v.m4s']);
    assert.deepEqual(await inExtension('testFetches'),Array(6).fill('include'));
    await p.keyboard.press('Escape');
    const beforeFailure = await downloads();
    await inExtension('globalThis.hold = true');
    await btn.click();
    await merge.click();
    await menu.getByText('取消',{exact:true}).click();
    await status.getByText('已取消保存').waitFor();
    await inExtension('globalThis.hold = false');
    assert.deepEqual(await downloads(),beforeFailure);
    await p.keyboard.press('Escape');
    await p.evaluate(()=>{window.ytInitialPlayerResponse.streamingData.adaptiveFormats=[];});
    await inExtension('navigator.clipboard.writeText = async value => {globalThis.testCopy = value}; true');
    await btn.click({button:'right'});
    await p.locator('#bili-parse-toast.is-show').waitFor();
    assert.equal(await inExtension('globalThis.testCopy'),'https://www.youtube.com/watch?v=abc12345678');
    assert.equal(await menu.count(),0);
    // Simulated native port: no real permissions, account or native download.
    await worker.evaluate(()=>{
      const contains = chrome.permissions.contains;
      chrome.permissions.contains = async () => true;
      const connect = chrome.runtime.connectNative;
      chrome.runtime.connectNative = () => {
        let reply;
        return {
          onMessage:{addListener(fn){reply=fn}}, onDisconnect:{addListener(){}},
          postMessage(msg) {
            globalThis.nativePayload = msg;
            globalThis.report = reply;
          }, disconnect(){}
        };
      };
      globalThis.restoreNative = () => {
        chrome.permissions.contains = contains;
        chrome.runtime.connectNative = connect;
      };
    });
    await btn.click();
    const nativeSave = menu.getByText('本机下载',{exact:true});
    await nativeSave.waitFor();
    assert.equal(await worker.evaluate(()=>self.nativePayload),undefined);
    await nativeSave.click();
    await status.getByText(/本机下载中/).waitFor();
    assert.equal(await worker.evaluate(async () => {
      const [tab] = await chrome.tabs.query({active:true,currentWindow:true});
      return chrome.tabs.sendMessage(tab.id, {type:'hasActiveSave'}, {frameId:0});
    }),true);
    assert.equal(await btn.getAttribute('data-transfer'),'waiting');
    assert.deepEqual(await worker.evaluate(()=>self.nativePayload),{id:'abc12345678',progress:true});
    await worker.evaluate(()=>self.report({type:'progress',stage:'video',bytes:350,total:1000}));
    await status.getByText(/视频轨 35%/).waitFor();
    await p.keyboard.press('Escape');
    // An old preference may still exist in an upgraded browser profile.
    await worker.evaluate(()=>chrome.storage.local.set({buttonPosition:'always'}));
    await p.locator('ytd-watch-metadata > #bili-parse-btn').waitFor();
    await ringShot('native-inline');
    await btn.click();
    await status.getByText(/35%/).waitFor();
    await worker.evaluate(()=>self.report({ok:false,error:'YouTube 要求单独验证，组件无法使用网页登录状态'}));
    await status.getByText(/单独验证/).waitFor();
    assert.equal(await btn.getAttribute('data-transfer'),'error');
    await shot('native-error');
    await ringShot('native-error-ring');
    assert.equal(await btn.locator('.bili-parse-ring').evaluate(el=>getComputedStyle(el).stroke),'rgb(238, 73, 93)');
    await p.keyboard.press('Escape');
    await p.evaluate(()=>{window.ytInitialPlayerResponse.streamingData={
      formats:[{url:'https://sample.googlevideo.com/720',mimeType:'video/mp4',height:720,audioChannels:2}],
      adaptiveFormats:[
        {url:'https://sample.googlevideo.com/v.m4s',mimeType:'video/mp4; codecs="avc1.640028"',height:1080,contentLength:'2'},
        {url:'https://sample.googlevideo.com/a.m4s',mimeType:'audio/mp4; codecs="mp4a.40.2"',bitrate:128000}
      ]
    }});
    await worker.evaluate(()=>{delete self.nativePayload});
    await btn.click();
    await direct.first().click();
    await status.getByText(/403/).waitFor();
    await merge.click();
    await status.getByText(/未收到完整/).waitFor();
    assert.equal(await worker.evaluate(()=>self.nativePayload),undefined);
    assert.deepEqual(await downloads(),beforeFailure);
    await shot('youtube-errors');
    await worker.evaluate(()=>self.restoreNative());
    // The real MSE/Blob/MP4 pipeline, using generated tracks in place of a site player.
    await p.keyboard.press('Escape');
    await p.evaluate(async tracks => {
      const player = document.querySelector('#movie_player');
      const video = player.querySelector('video');
      video.className = 'html5-main-video';
      player.getPlayerResponse = () => window.loading ? null : window.ytInitialPlayerResponse;
      window.ytInitialPlayerResponse.streamingData.adaptiveFormats = [];
      player.loadVideoById = async () => {
        window.loading = true;
        await new Promise(resolve => setTimeout(resolve, 280));
        window.loading = false;
        if (window.holdSegments) return;
        return new Promise(resolve => {
          const media = new MediaSource();
          video.src = URL.createObjectURL(media);
          media.addEventListener('sourceopen',async () => {
            await Promise.all(tracks.map(([type, data])=>new Promise(done=>{
              const sb = media.addSourceBuffer(type);
              sb.onupdateend = done;
              sb.appendBuffer(Uint8Array.from(atob(data),c=>c.charCodeAt(0)));
            })));
            media.endOfStream();
            resolve();
          },{once:true});
        });
      };
      await player.loadVideoById();
    }, [['video/mp4; codecs="avc1.64001e"','v.m4s'],['audio/mp4; codecs="mp4a.40.2"','a.m4s']]
      .map(([type,file])=>[type,fs.readFileSync(fixture(file)).toString('base64')]));
    const segmentSave = menu.getByText('合并下载',{exact:true});
    await btn.click();
    await segmentSave.waitFor();
    const originalSrc = await p.evaluate(()=>document.querySelector('video').currentSrc);
    assert.ok(await status.isHidden());
    await shot('youtube-options');
    await p.setViewportSize({width:320,height:510});
    await btn.click();
    await segmentSave.waitFor();
    await shot('youtube-narrow');
    assert.ok(await menu.evaluate(m=>m.scrollWidth <= m.clientWidth));
    await p.setViewportSize({width:960,height:680});
    await btn.click();
    await segmentSave.waitFor();
    await direct.first().click();
    await status.getByText(/403.*合并下载/).waitFor();
    assert.equal(await p.evaluate(()=>document.querySelector('video').currentSrc),originalSrc);
    assert.deepEqual(await downloads(),beforeFailure);
    await segmentSave.click();
    await status.getByText(/原始分段.*已保存|下载失败/).waitFor({timeout:16000});
    assert.match(await status.innerText(), /原始分段.*已保存/);
    const segments = (await downloads())[0];
    assert.equal((await downloads()).length, beforeFailure.length + 1);
    const parsed = JSON.parse(execFileSync(ffprobe,['-v','error','-show_entries','stream=codec_name,duration','-of','json',segments]));
    assert.deepEqual(parsed.streams.map(s=>s.codec_name).sort(),['aac','h264']);
    for (const s of parsed.streams) assert.ok(Math.abs(+s.duration - 5) < 0.12);
    execFileSync(ffmpeg,['-v','error','-xerror','-i',segments,'-f','null','-']);
    await shot('youtube-segments');
    assert.equal(await inExtension('typeof globalThis.Mediabunny?.Input'), 'function');
    await inExtension('globalThis.firstMuxLibrary = globalThis.Mediabunny; true');
    await p.evaluate(()=>{window.holdSegments=true});
    await segmentSave.click();
    await menu.getByText('取消',{exact:true}).click();
    await status.getByText('已取消保存').waitFor();
    assert.equal((await downloads()).length, beforeFailure.length + 1);
    await p.evaluate(()=>{window.holdSegments=false});
    await segmentSave.click();
    await status.getByText(/原始分段.*已保存|下载失败/).waitFor({timeout:17500});
    assert.match(await status.innerText(), /原始分段.*已保存/);
    assert.equal((await downloads()).length, beforeFailure.length + 2);
    assert.deepEqual(duplicateLoads,[]);
    await p.keyboard.press('Escape');
    const srcBeforeCopy = await p.evaluate(()=>document.querySelector('video').currentSrc);
    await btn.click({button:'right'});
    await p.waitForFunction(()=>document.querySelector('#bili-parse-toast.is-show'));
    assert.equal(await inExtension('globalThis.testCopy'),'https://sample.googlevideo.com/720');
    assert.equal(await menu.count(),0);
    assert.equal(await p.evaluate(()=>document.querySelector('video').currentSrc),srcBeforeCopy);
    assert.equal((await downloads()).length, beforeFailure.length + 2);
    assert.equal(await inExtension('globalThis.firstMuxLibrary === globalThis.Mediabunny'),true);
    // Simulate a partially completed injection: only the library survived.
    await inExtension('globalThis.mergeSegments = undefined; true');
    await btn.click();
    await segmentSave.click();
    await status.getByText(/原始分段.*已保存|下载失败/).waitFor({timeout:17500});
    assert.match(await status.innerText(), /原始分段.*已保存/);
    assert.deepEqual(duplicateLoads,[]);
    assert.equal(await inExtension('globalThis.firstMuxLibrary === globalThis.Mediabunny'),true);
    await p.keyboard.press('Escape');
    await p.evaluate(()=>{
      window.ytInitialPlayerResponse.videoDetails.videoId = 'abc12345679';
      history.pushState({},'', '/watch?v=abc12345679');
      window.dispatchEvent(new Event('yt-navigate-finish'));
    });
    await btn.click();
    await segmentSave.click();
    await status.getByText(/原始分段.*已保存|下载失败/).waitFor({timeout:17500});
    assert.match(await status.innerText(), /原始分段.*已保存/);
    assert.deepEqual(duplicateLoads,[]);
    assert.equal(await inExtension('globalThis.firstMuxLibrary === globalThis.Mediabunny'),true);
    assert.equal((await downloads()).length, beforeFailure.length + 4);
    const stale = await inExtension("chrome.runtime.sendMessage({type:'segments',id:'abc12345678',token:'stale-video'})");
    assert.equal(stale.ok,false);
    assert.match(stale.error,/已切换/);
    await p.goto('https://www.youtube.com/shorts/abc12345678');
    // A new document needs its own instance. Concurrent requests for that
    // document must share the same in-flight load, even after a failed attempt.
    const injections = await worker.evaluate(async () => {
      const [tab] = await chrome.tabs.query({active:true,currentWindow:true});
      const execute = chrome.scripting.executeScript;
      const [{documentId}] = await execute({target:{tabId:tab.id},func:()=>true});
      const target = {tabId:tab.id,documentIds:[documentId]};
      const files = [];
      let fail = true;
      chrome.scripting.executeScript = async options => {
        if (options.files && fail) {
          fail = false;
          throw new Error('test interruption');
        }
        if (options.files) files.push(...options.files);
        return execute(options);
      };
      try {
        const failed = await ensureRemux(target).then(()=>false,()=>true);
        await Promise.all([ensureRemux(target),ensureRemux(target),ensureRemux(target)]);
        await ensureRemux(target);
        return {failed,files};
      } finally {
        chrome.scripting.executeScript = execute;
      }
    });
    assert.deepEqual(injections,{failed:true,files:['vendor/mediabunny.min.js','remux.js']});
    assert.deepEqual(duplicateLoads,[]);
    await p.evaluate(()=>{
      document.body.innerHTML = '<ytd-shorts><ytd-reel-video-renderer is-active style="display:flex;justify-content:center;padding:60px"><reel-action-bar-view-model style="display:flex;flex-direction:column;gap:12px"><like-button-view-model>点赞</like-button-view-model><button>分享</button></reel-action-bar-view-model></ytd-reel-video-renderer></ytd-shorts>';
      window.ytInitialPlayerResponse = {videoDetails:{videoId:'abc12345678',title:'短视频'},playabilityStatus:{status:'OK'}};
    });
    await p.locator('reel-action-bar-view-model > #bili-parse-btn.is-short').waitFor();
    assert.equal(await btn.evaluate(b=>getComputedStyle(b).position),'relative');
    await btn.click();
    await menu.getByText('短视频',{exact:true}).waitFor();
    await p.keyboard.press('Escape');
    await p.evaluate(()=>{
      const old=document.querySelector('ytd-reel-video-renderer');
      old.removeAttribute('is-active');
      const next=document.createElement('ytd-reel-video-renderer');
      next.setAttribute('is-active','');
      next.innerHTML='<div id="actions"><button id="like-button">点赞</button></div>';
      old.after(next);
      history.pushState({},'', '/shorts/abc12345679');
    });
    await p.locator('[is-active] #actions > #bili-parse-btn').waitFor();
    assert.equal(await btn.count(),1);
    await p.goto('https://www.douyin.com/video/123456789');
    await p.evaluate(()=>{
      document.querySelector('video').__reactFiber$test = {memoizedProps:{item:{
        awemeId:'123456789',desc:'街角的咖啡店',video:{playAddr:{urlList:['https://sample.douyinvod.com/a.mp4']}}
      }}};
    });
    await worker.evaluate(async ()=>{
      const [tab]=await chrome.tabs.query({active:true,currentWindow:true});
      return chrome.tabs.sendMessage(tab.id,{type:'openVideoMenu'});
    });
    await direct.first().waitFor();
    assert.equal(await menu.locator('select').count(),0);
    assert.equal(await direct.count(),1);
    await shot('douyin');
    await p.keyboard.press('Escape');
    assert.equal(await btn.count(),0);
    await p.evaluate(()=>{
      const detail=document.createElement('div');
      detail.dataset.e2e = 'detail-video-info';
      detail.innerHTML='<div style="display:flex;align-items:center;background:#27272a;padding:12px;gap:12px;color:white"><div data-e2e="video-like">点赞</div><div data-e2e="video-share-icon-container">分享</div></div>';
      document.body.appendChild(detail);
    });
    await p.locator('[data-e2e="detail-video-info"] #bili-parse-btn + [data-e2e="video-share-icon-container"]').waitFor();
    assert.equal(await btn.evaluate(b=>getComputedStyle(b).position),'relative');
    await p.locator('[data-e2e="detail-video-info"]').screenshot({path:fixture('douyin-inline.png')});
    await btn.click();
    await direct.first().waitFor();
    assert.ok(await status.isHidden());
    await worker.evaluate(()=>{
      const {download, search} = chrome.downloads;
      chrome.downloads.download = async () => 42;
      chrome.downloads.search = async ({id}) => id === 42 ? [{state:self.finished?'complete':'in_progress',bytesReceived:7,totalBytes:10}] : [];
      globalThis.restoreDownloads = () => Object.assign(chrome.downloads,{download,search});
    });
    await direct.first().click();
    await status.getByText(/浏览器下载 70%/).waitFor();
    await worker.evaluate(()=>{self.finished=true});
    await status.getByText(/网页直下 · 已保存/).waitFor();
    await worker.evaluate(()=>self.restoreDownloads());
    await p.evaluate(()=>{
      document.querySelector('[data-e2e="detail-video-info"]').remove();
      const feed=document.querySelector('[data-e2e="feed-active-video"]');
      feed.insertAdjacentHTML('beforeend','<div id="rail" style="display:flex;flex-direction:column;align-items:center;background:#191919;color:white"><div><button data-e2e="video-player-digg">点赞</button></div><button>评论</button><div data-e2e="video-share-icon-container">分享</div></div>');
      history.pushState({},'', '/recommend');
    });
    await p.evaluate(()=>{
      const video=document.querySelector('video');
      video.__reactFiber$test={memoizedProps:{data:{videoDetail:{
        awemeId:'234567890', desc:'推荐流样片', video:{
          playAddr:[{src:'https://example.invalid/rejected.mp4'}],
          bitRateList:[
            {format:'dash',playApi:'https://sample.douyinvod.com/partial.m4s'},
            {format:'mp4',playAddr:[{src:'https://sample.douyinvod.com/feed.mp4'}]}
          ]
        }
      }}}};
    });
    await p.locator('#rail > #bili-parse-btn.is-short').waitFor();
    assert.equal(await btn.count(),1);
    assert.equal(await btn.evaluate(b=>getComputedStyle(b).position),'relative');
    await btn.click();
    await direct.first().waitFor();
    await menu.getByText('推荐流样片').waitFor();
    await shot('douyin-feed');
    // Observe the actual object URL handed to Chrome. An untyped Blob can
    // be saved as .txt even when the requested name ends in .mp4.
    await inExtension(`const createUrl = URL.createObjectURL.bind(URL);
      URL.createObjectURL = blob => { globalThis.savedType = blob.type; return createUrl(blob); }; true`);
    await direct.first().click();
    await status.getByText(/已保存|下载失败/).waitFor();
    assert.match(await status.innerText(),/已保存/);
    assert.equal(await inExtension('globalThis.savedType'),'video/mp4');
    assert.deepEqual(douyinRequests,[['/a.mp4','bytes=0-'],['/feed.mp4','bytes=0-']]);
    assert.deepEqual(fs.readFileSync((await downloads())[0]),fs.readFileSync(fixture('direct.mp4')));
    await p.keyboard.press('Escape');
    const feedButton = await btn.elementHandle();
    await p.evaluate(()=>{
      history.pushState({},'', '/jingxuan?modal_id=345678901');
      document.querySelector('video').dispatchEvent(new Event('loadedmetadata'));
      const props = {item:{awemeId:'345678901',desc:'精选弹层',video:{}}};
      document.querySelector('video').__reactFiber$test = {memoizedProps:props};
      globalThis.showModalSources = (...paths)=>{
        props.xgplayerConfig = {awemeInfo:{...props.item,video:{
          playAddr:paths.map(path=>({src:'https://sample.douyinvod.com/'+path}))
        }}};
      };
    });
    await p.waitForFunction(old=>!old.isConnected,feedButton);
    await btn.click();
    await menu.getByText('正在获取画质…').waitFor();
    await p.evaluate(()=>showModalSources('denied','modal.mp4'));
    await menu.getByText('精选弹层').waitFor();
    await direct.first().click();
    await status.getByText(/已保存|下载失败/).waitFor();
    assert.match(await status.innerText(),/已保存/);
    assert.deepEqual(douyinRequests.slice(-2),[['/denied','bytes=0-'],['/modal.mp4','bytes=0-']]);
    assert.deepEqual(fs.readFileSync((await downloads())[0]),fs.readFileSync(fixture('direct.mp4')));
    const beforeBadMedia = await downloads();
    for (const path of ['truncated','invalid','denied']) {
      await p.evaluate(path=>showModalSources(path),path);
      await refresh.click();
      await direct.first().click();
      await status.getByText(/下载失败/).waitFor();
      assert.deepEqual(await downloads(),beforeBadMedia);
    }
    const wrongOrigin = await inExtension("chrome.runtime.sendMessage({type:'savePrepared',token:'test',ext:'mp4',url:'blob:https://www.youtube.com/'+crypto.randomUUID()})");
    assert.equal(wrongOrigin.ok,false);
    const fromPage = await inExtension("chrome.runtime.sendMessage({type:'updates',action:'install',version:'999.0.1'})");
    assert.equal(fromPage.ok,false);
    assert.match(fromPage.error,/只允许从扩展弹窗/);
    await p.keyboard.press('Escape');
    // No periodic check is due for hours. Opening the popup should surface
    // a new release without clicking the manual check button.
    await worker.evaluate(async()=>{
      await chrome.storage.local.set({release:{version:chrome.runtime.getManifest().version,
        checked:Date.now()-3601000,digest:'a'.repeat(64)}});
      await chrome.action.setBadgeText({text:''});
      await chrome.alarms.create('check-release',{delayInMinutes:660,periodInMinutes:720});
    });
    const popup = await ctx.newPage();
    popup.setDefaultTimeout(4500);
    await popup.goto('chrome-extension://'+id+'/popup.html');
    assert.equal(await popup.locator('#version').innerText(),'v'+require('../extension/manifest.json').version);
    await popup.locator('#nextVersion').filter({hasText:'v999.0.1'}).waitFor();
    assert.equal(await worker.evaluate(()=>chrome.action.getBadgeText({})),'新');
    assert.equal(await popup.locator('#installUpdate').innerText(),'设置一键更新');
    assert.match(await popup.locator('#zipLink').getAttribute('href'),/\/v999\.0\.1\/bilibili-parse-extension-v999\.0\.1\.zip$/);
    await popup.locator('#installUpdate').click();
    await popup.locator('#updater').waitFor();
    assert.match(await popup.locator('#lastCheck').innerText(),/上次检查.*发现新版/);
    await popup.locator('#checkUpdate').click();
    await popup.locator('#checkUpdate:enabled').waitFor();
    await popup.locator('#autoUpdate').uncheck();
    await popup.locator('#autoUpdate:enabled').waitFor();
    assert.ok(await popup.locator('#updateSchedule').isHidden());
    assert.ok(await popup.locator('#autoInstall').isDisabled());
    assert.equal(await worker.evaluate(async()=>!!await chrome.alarms.get('check-release')),false);
    await popup.locator('#autoUpdate').check();
    await popup.locator('#autoUpdate:enabled').waitFor();
    assert.equal(await worker.evaluate(async()=>(await chrome.alarms.get('check-release')).periodInMinutes),720);
    assert.ok(await popup.locator('#autoInstall').isEnabled());
    assert.equal(await popup.locator('#autoInstall').isChecked(),false);
    await popup.locator('body').screenshot({path:fixture('update.png')});
    // Simulate only the permission dialog and native port. The real alarm,
    // popup, worker, tab checks and downloads search must all run.
    await popup.evaluate(()=>{chrome.permissions.request = async () => true});
    await worker.evaluate(()=>{
      const contains = chrome.permissions.contains, connect = chrome.runtime.connectNative;
      chrome.permissions.contains = async () => true;
      self.updateCalls = [];
      chrome.runtime.connectNative = () => {
        let reply;
        return {
          onMessage:{addListener(fn){reply=fn}}, onDisconnect:{addListener(){}}, disconnect(){},
          postMessage(msg) {
            self.updateCalls.push(msg.op);
            reply(msg.op === 'probe' ? {ok:true,protocol:1} : {ok:false,error:'模拟校验失败'});
          }
        };
      };
      self.restoreUpdater = () => {
        chrome.permissions.contains = contains;
        chrome.runtime.connectNative = connect;
      };
    });
    await popup.locator('#autoInstall').check();
    await popup.locator('#updateMessage').filter({hasText:'模拟校验失败'}).waitFor({timeout:8000});
    assert.deepEqual(await worker.evaluate(()=>self.updateCalls),['probe','install']);
    await popup.locator('#autoInstall:enabled').waitFor();
    await popup.locator('#autoInstall').uncheck();
    await popup.locator('#autoInstall:enabled').waitFor();
    assert.equal(await worker.evaluate(async()=>(await chrome.storage.local.get('autoInstall')).autoInstall),false);
    await worker.evaluate(async()=>{
      self.restoreUpdater();
      await chrome.storage.local.remove(['nativeUpdate','nativeDownload']);
    });
    await popup.locator('#updateSettings summary').click();
    assert.equal(await popup.locator('#buttonPosition').count(),0);
    await popup.locator('#singleClickMode').selectOption('page');
    await popup.locator('#saved').filter({hasText:'已保存'}).waitFor();
    await popup.locator('body').screenshot({path:fixture('popup.png')});
    await popup.close();
    longList = true;
    await p.goto('https://www.bilibili.com/video/BV1234567890');
    await btn.getByText('下载',{exact:true}).waitFor();
    await inExtension('navigator.clipboard.writeText = async value => {globalThis.testCopy = value}; true');
    await btn.click({button:'right'});
    await p.locator('#bili-parse-toast.is-show').waitFor();
    assert.equal(await inExtension('globalThis.testCopy'),'https://www.bilibili.com/video/BV1234567890');
    assert.equal(await menu.count(),0);
    await btn.locator('svg').first().click({modifiers:['Shift']});
    await files.first().waitFor();
    assert.ok(await status.isHidden());
    assert.equal(await files.count(),6);
    await p.waitForFunction(()=>getComputedStyle(document.querySelector('#bili-parse-toast')).opacity === '0');
    await shot('bili-list');
    await tabByText('仅视频').click();
    await menu.locator('[aria-label="显示编码"]').click();
    assert.equal(await videoOptions.count(),18);
    await videoOptions.last().scrollIntoViewIfNeeded();
    assert.ok(await menu.evaluate(m => {
      const body = m.querySelector('.bpm-body');
      return body.scrollTop > 0 && m.scrollTop === 0 && m.scrollWidth <= m.clientWidth &&
        m.querySelector('.bpm-footer').getBoundingClientRect().bottom <= m.getBoundingClientRect().bottom;
    }));
    await shot('bili-list-end');
    // Chrome leaves the old page UI behind when the extension is reloaded.
    const stopped = worker.waitForEvent('close',{timeout:5000});
    await worker.evaluate(()=>{setTimeout(()=>chrome.runtime.reload(),100)});
    await stopped;
    await refresh.click();
    await p.locator('#bili-parse-toast.is-show').filter({hasText:'请刷新视频页'}).waitFor();
    await btn.click();
    assert.equal(await menu.count(),0);
    console.log('Chrome UI, retry, cancellation, recovery, merged MP4, navigation, 3 sites and settings passed');
  } finally { await ctx.close(); }
})().catch(err=>{console.error(err);process.exitCode=1});

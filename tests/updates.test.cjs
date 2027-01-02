const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const code = fs.readFileSync(path.join(__dirname, '../extension/updates.js'), 'utf8');
const repo = 'SakuraChiyo0v0/bilibili-parse-extension';
const digest = 'a'.repeat(64);
function metadata(version) {
  const tag = 'v' + version, name = 'bilibili-parse-extension-' + tag + '.zip';
  return { tag_name:tag, draft:false, prerelease:false, assets:[
    {name, state:'uploaded', digest:'sha256:' + digest,
      browser_download_url:'https://github.com/' + repo + '/releases/download/' + tag + '/' + name},
    {name:'SHA256SUMS.txt',state:'uploaded'}
  ]};
}

function fixture() {
  const events = {}, store = {}, ports = [];
  const state = { store, ports, info:metadata('1.10.0'), checks:0, reloads:0 };
  const listener = name => ({ addListener(fn) { events[name] = fn; } });
  const chrome = {
    downloads:{search:async()=>state.downloads || []},
    runtime: {
      id:'test-id',
      getManifest:()=>({version:'1.9.9'}), onStartup:listener('startup'), onInstalled:listener('loaded'),
      reload() { state.reloads++; },
      connectNative(name) {
        assert.equal(name,'com.sakurachiyo.video_update');
        return {
          onDisconnect:listener('disconnect'), onMessage:listener('reply'), disconnect(){},
          postMessage(data) {
            ports.push({...data});
            events.reply(state.reply || {ok:true,protocol:1,version:'1.10.0',digest});
          }
        };
      }
    },
    storage:{ local: {
      get:async()=>({...store}), set:async next=>Object.assign(store,next), remove:key=>delete store[key]
    }},
    permissions:{ contains:async()=>!!state.granted, onRemoved:listener('removed') },
    action:{
      setBadgeText({text}){ state.badge = text; }, setBadgeBackgroundColor(){}, setTitle(){}
    },
    tabs:{query:async()=>[{id:1}],sendMessage:async()=>!!state.busy},
    alarms:{onAlarm:listener('alarm'), create(name,config){ state.alarm = {name,...config}; },clear(){ delete state.alarm; }}
  };
  const fetch = async (url, options) => {
    state.checks++;
    assert.equal(url,'https://api.github.com/repos/' + repo + '/releases/latest');
    assert.equal(options.credentials,'omit');
    return { ok:!state.failure, status:state.failure, json:async()=>state.info };
  };
  const updates = vm.runInNewContext(code + '\nUpdates;', {chrome, fetch, AbortSignal});
  updates.start(()=>!!state.nativeBusy);
  state.events = events;
  state.call = (action, extra) => updates.handle({action,...extra});
  return state;
}

test('numeric version comparison, no downgrade and no badge for the current version',async()=>{
  const f=fixture();
  for (const version of ['1.9.8','1.9.9','1.2.11','1.10.0','2.0.0']) {
    f.info=metadata(version);
    const result=await f.call('check');
    const newer=['1.10.0','2.0.0'].includes(version);
    assert.equal(result.available,newer?version:'');
    assert.equal(f.badge,newer?'新':'');
  }
  assert.equal(f.ports.length,0);
});

test('reject drafts, prereleases, malformed versions and switched download locations',async()=>{
  for (const entry of [{draft:true},{prerelease:true},{tag_name:'v1.01.0'},{tag_name:'v4.0.65536'},
    {tag_name:'v1.10.0-beta'},{assets:[]}]) {
    const f=fixture();
    Object.assign(f.info,entry);
    assert.ok((await f.call('check')).error);
    assert.equal(f.badge,'');
  }
  const f=fixture();
  f.info.assets[0].browser_download_url='https://example.org/bad.zip';
  assert.equal((await f.call('check')).available,'');
});

test('concurrent checks share one request, errors retain the badge and opt-out cancels the alarm',async()=>{
  const f=fixture();
  await Promise.all([f.call('check'),f.call('check')]);
  assert.equal(f.checks,1);
  assert.equal(f.alarm.periodInMinutes,720);
  f.failure=403;
  const result=await f.call('check');
  assert.match(result.error,/限流/);
  assert.equal(f.badge,'新');
  assert.equal(f.ports.length,0);
  assert.ok(f.alarm.when-Date.now()<=3600000);
  await f.call('auto',{value:false});
  await f.events.startup();
  assert.equal(f.alarm,undefined);
  await f.call('auto',{value:true});
  assert.ok(f.alarm);
});

test('opening the popup brings a stale check forward without blocking, polling or installing',async()=>{
  const f=fixture(), hour=3600000;
  f.info=metadata('1.9.9');
  await f.call('check');
  const next=f.alarm.when;
  await f.call('open');
  assert.equal(f.alarm.when,next);
  f.store.release.checked-=hour;
  f.info=metadata('1.10.0');
  await f.events.startup();
  assert.ok(f.alarm.when>Date.now()+10*hour);
  assert.equal((await f.call('open')).available,'');
  assert.ok(f.alarm.when<=Date.now()+1000);
  assert.equal(f.checks,1);
  await f.events.alarm({name:'check-release'});
  assert.equal(f.badge,'新');
  assert.equal((await f.call('open')).available,'1.10.0');
  assert.ok(f.alarm.when>Date.now()+11*hour);
  assert.equal(f.checks,2);
  assert.deepEqual(f.ports,[]);
  assert.equal(f.reloads,0);
});

test('popup checks respect opt-out and the one-hour retry after a failed attempt',async()=>{
  const f=fixture();
  await f.call('auto',{value:false});
  await f.call('open');
  assert.equal(f.alarm,undefined);
  assert.equal(f.checks,0);
  await f.call('auto',{value:true});
  f.failure=429;
  await f.events.alarm({name:'check-release'});
  const info=await f.call('open');
  assert.equal(info.failed,true);
  assert.match(info.error,/限流/);
  assert.ok(f.alarm.when>Date.now()+3500000);
  assert.equal(f.checks,1);
});

test('an old installation error cannot mask a different release or a successful update',async()=>{
  const f=fixture();
  await f.call('check');
  f.store.installError='上次安装失败';
  await f.events.alarm({name:'check-release'});
  assert.equal((await f.call('status')).error,'上次安装失败');
  f.info=metadata('1.10.1');
  await f.events.alarm({name:'check-release'});
  assert.equal((await f.call('status')).error,'');
  f.store.release.version=f.store.updatedTo='1.9.9';
  f.store.installError='上次安装失败';
  const info=await f.call('open');
  assert.equal(info.error,'');
  assert.equal(info.updated,true);
});

test('API fallback reads checksums only, installing requires opt-in, exact release and idle tabs',async()=>{
  const f=fixture();
  const install=()=>f.call('install',{version:'1.10.0'});
  await f.call('check');
  await assert.rejects(install,/启用/);
  f.failure=429;
  f.granted=true;
  await f.call('enable');
  assert.deepEqual(f.ports,[{op:'probe'},{op:'check'}]);
  await assert.rejects(f.call('install',{version:'3.0.0'}),/检查/);
  f.busy=true;
  await assert.rejects(install,/正在保存/);
  assert.equal(f.ports.length,2);
  f.busy=false;
  f.reply={ok:false,error:'校验失败'};
  await assert.rejects(install,/校验失败/);
  assert.equal((await f.call('status')).error,'校验失败');
  assert.equal((await f.call('status')).installing,false);
  f.reply={ok:true,version:'2.0.0'};
  await assert.rejects(install,/不一致/);
  assert.equal(f.reloads,0);
  f.reply=undefined;
  await install();
  assert.deepEqual(f.ports.at(-1),{op:'install',current:'1.9.9',version:'1.10.0',digest});
  assert.equal(f.reloads,1);
  f.events.removed({permissions:['nativeMessaging']});
  assert.equal(f.store.nativeUpdate,false);
  assert.equal(f.store.nativeDownload,false);
});

const tick = f => f.events.alarm({name:'check-release'});
const optIn = f => f.call('autoInstall',{value:true});

async function withHelper() {
  const f=fixture();
  f.granted=true;
  await f.call('enable');
  return f;
}

test('auto-install requires automatic checks, an enabled helper and native permission',async()=>{
  for (const missing of ['auto','helper','permission']) {
    const f=fixture();
    f.granted=true;
    if (missing!=='helper') await f.call('enable');
    if (missing==='auto') await f.call('auto',{value:false});
    if (missing==='permission') f.granted=false;
    await assert.rejects(optIn(f),missing);
    assert.equal((await f.call('status')).autoInstall,false,missing);
    assert.notEqual(f.store.autoInstall,true,missing);
  }
});

test('opting in only schedules a check and only a release alarm installs the fresh result',async()=>{
  const f=await withHelper();
  assert.equal((await f.call('status')).autoInstall,false);
  const checks=f.checks;
  delete f.alarm;
  assert.equal((await optIn(f)).autoInstall,true);
  assert.equal(f.store.autoInstall,true);
  assert.equal(f.alarm.name,'check-release');
  assert.equal(f.checks,checks);
  await f.call('check');
  await f.events.alarm({name:'unrelated'});
  assert.equal(f.checks,checks+1);
  assert.deepEqual(f.ports,[{op:'probe'}]);
  assert.equal(f.reloads,0);
  f.info=metadata('1.11.0');
  f.reply={ok:true,version:'1.11.0'};
  await tick(f);
  assert.equal(f.checks,checks+2);
  assert.deepEqual(f.ports.slice(1),[{op:'install',current:'1.9.9',version:'1.11.0',digest}]);
  assert.equal(f.reloads,1);
});

test('active saves and extension downloads defer installation on the same alarm for five minutes',async()=>{
  for (const busy of [true,false]) {
    const f=await withHelper();
    await optIn(f);
    f.busy=busy;
    if (!busy) f.downloads=[{state:'in_progress',byExtensionId:'test-id'}];
    const start=Date.now();
    await tick(f);
    assert.deepEqual(f.ports,[{op:'probe'}]);
    assert.equal(f.reloads,0);
    assert.equal(f.alarm.name,'check-release');
    assert.ok(f.alarm.when>=start+300000 && f.alarm.when<=Date.now()+300000);
    f.busy=false;
    f.downloads=[];
    await tick(f);
    assert.equal(f.ports.at(-1).op,'install');
    assert.equal(f.reloads,1);
  }
});

test('failed checks never install cached releases and failed automatic installs never reload',async()=>{
  const f=await withHelper();
  await optIn(f);
  f.failure=429;
  f.reply={ok:false,error:'校验失败'};
  await tick(f);
  assert.ok((await f.call('status')).failed);
  assert.ok(!f.ports.some(p=>p.op==='install'));
  assert.equal(f.reloads,0);
  f.failure=undefined;
  await tick(f);
  assert.equal(f.ports.at(-1).op,'install');
  assert.equal(f.reloads,0);
});

test('turning off automatic checks or disabling the helper clears auto-install',async()=>{
  for (const action of ['auto','disable']) {
    const f=await withHelper();
    await optIn(f);
    await f.call(action,{value:false});
    assert.equal((await f.call('status')).autoInstall,false);
    assert.notEqual(f.store.autoInstall,true);
    await tick(f);
    assert.deepEqual(f.ports,[{op:'probe'}]);
    assert.equal(f.reloads,0);
  }
});

test('a detached native download defers installation and a failed retry backs off',async()=>{
  const f=await withHelper();
  await optIn(f);
  f.nativeBusy=true;
  await tick(f);
  assert.equal(f.reloads,0);
  assert.ok(f.store.release.retryAt);
  f.nativeBusy=false;
  f.failure=429;
  f.reply={ok:false,error:'网络不可用'};
  await tick(f);
  assert.equal(f.reloads,0);
  assert.ok(f.alarm.when>Date.now()+3500000);
  assert.match((await f.call('status')).error,/网络不可用/);
});

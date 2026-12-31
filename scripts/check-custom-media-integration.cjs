const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), os = require('node:os'), vm = require('node:vm');
const { createRequire } = require('node:module'), { EventEmitter } = require('node:events');
const { Readable } = require('node:stream');
const source = path.resolve(__dirname,'../main.js'), req = createRequire(source), root=fs.mkdtempSync(path.join(os.tmpdir(),'hongguo-custom-main-'));
const id='a066a170-46e7-47aa-9c87-6364d8483e87', sid=`custom:${id}:1`, vid=`${sid}:0:0`;
const settings={root,custom_sources:[{id,name:'Fixture',url:'https://fixture.example/api',enabled:true}]};
let failSave=false, remuxes=0, directRemuxes=0, cancelled=0, dialogOpenResult={canceled:true}, dialogSaveResult={canceled:true};
const handlers={},protocols={}, app=new EventEmitter();
Object.assign(app,{getVersion:()=> 'test',getPath:()=>root,requestSingleInstanceLock:()=>true,commandLine:{appendSwitch(){}},whenReady:()=>({then(){}})});
const custom={validateSource:d=>({...d}),assertEnabled:()=>{if(!settings.custom_sources.some(s=>s.id===id&&s.enabled))throw new Error('播放源已禁用');},cancelRequests:()=>cancelled++,testCustomSource:async()=>({success:true,count:1}),fetchCatalog:async()=>({success:true,results:[]}),searchSeries:async()=>({success:true,results:[]})};
const native={fetchPlayUrlSingle:async()=>{custom.assertEnabled();return{url:'https://fixture.example/media.m3u8',source:'custom',format:'hls',vid};}};
const context=vm.createContext({require:n=>n==='electron'?{app,dialog:{showOpenDialog:async()=>dialogOpenResult,showSaveDialog:async()=>dialogSaveResult},BrowserWindow:{getAllWindows:()=>[]},ipcMain:{handle:(n,f)=>handlers[n]=f},protocol:{registerSchemesAsPrivileged(){},handle:(n,f)=>protocols[n]=f}}:n==='./src/store'?{getSettings:()=>settings,saveTasks(){},saveSettings:next=>{if(failSave)throw new Error('disk full');Object.assign(settings,next);}}:n==='./src/native/custom-source'?custom:n==='./src/native/hongguo'?native:n==='./src/native/hls-media'?{remuxHls:async({url,output,checkAccess,onProgress})=>{checkAccess();if(url.includes('/bad'))throw new Error('bad HLS candidate');remuxes++;onProgress?.(200000);fs.writeFileSync(output,Buffer.alloc(200000,7));},remuxDirectMedia:async({url,output,extension,checkAccess,onProgress})=>{checkAccess();assert.equal(extension,'flv');directRemuxes++;onProgress?.(200000);fs.writeFileSync(output,Buffer.alloc(200000,9));}}:req(n),__dirname:path.dirname(source),process,Buffer,URL,Response,Request,Headers,AbortController,setTimeout,clearTimeout,console:{log(){},warn(){},error(){}}});
vm.runInContext(fs.readFileSync(source,'utf8'),context);const run=s=>vm.runInContext(s,context); const realRequestMedia=context.requestMedia;
require('./fixtures/trusted-ipc.cjs')(context, handlers);
(async()=>{
  assert.equal(typeof handlers['get-custom-sources'],'function','custom source IPC must exist');
  assert.equal((await handlers['get-media-sources']()).sources.at(-1).id,`custom:${id}`);
  failSave=true; assert.equal((await handlers['save-custom-source']({}, {...settings.custom_sources[0],enabled:false})).success,false); assert.equal(settings.custom_sources[0].enabled,true); assert.equal(cancelled,0); failSave=false;
  // Synthetic HLS bytes; real decoding is covered by check-download-quality-integration.cjs.
  run("resolveFfmpeg=()=>'/fixture/ffmpeg'; probeVideoInfo=async()=>({w:1080,h:1920,duration:2}); verifyDownloadDecode=async()=>{};");
  context.events=[];context.sendToRenderer=(name,payload)=>context.events.push({name,payload});
  context.registerStreamProtocol();
  const result=await handlers['prepare-online-play']({}, {vid,seriesId:sid,prefetch:false});
  assert.equal(result.success,true,result.error);assert.equal(result.stream,true);assert.equal(result.extension,'m3u8');assert.equal(remuxes,0,'online HLS must start without full remux');
  context.requestMedia=async (info,options={})=>{
    if(/\.m3u8(?:\?|$)/.test(info.url))return{status:200,headers:{'content-type':'application/vnd.apple.mpegurl'},data:Readable.from([Buffer.from('#EXTM3U\n#EXTINF:1,\nsegment.ts\n#EXT-X-ENDLIST\n')]),config:{url:info.url}};
    assert.equal(options.headers.Range,'bytes=0-3');
    return{status:206,headers:{'content-type':'video/mp2t','content-length':'4','content-range':'bytes 0-3/4','accept-ranges':'bytes'},data:Readable.from([Buffer.from('data')])};
  };
  const playlist=await protocols['hongguo-stream'](new Request(result.url));assert.equal(playlist.status,200);
  const rewritten=await playlist.text(),segmentUrl=rewritten.match(/hongguo-stream:\/\/source\/[^\s]+/)?.[0];
  assert.ok(segmentUrl);assert.equal(run(`onlineCache.has('${vid}')`),false);
  const denied=await protocols['hongguo-stream'](new Request(`hongguo-stream://source/${result.streamId}/${Buffer.from('https://fixture.example/private.ts').toString('base64url')}`));assert.equal(denied.status,403);
  const response=await protocols['hongguo-stream'](new Request(segmentUrl,{headers:{Range:'bytes=0-3'}}));assert.equal(response.status,206);assert.equal(await response.text(),'data');
  context.requestMedia=async info=>({status:416,headers:{'content-range':'bytes */4'},data:Readable.from([]),config:{url:info.url}});
  const unsatisfiable=await protocols['hongguo-stream'](new Request(result.url,{headers:{Range:'bytes=9-12'}}));assert.equal(unsatisfiable.status,416);
  context.testTask={id:'download',type:'hongguo',filename:'saved.mp4',customDir:root,hongguoInfo:{vid,series_id:sid}};
  run('downloadTasks=[testTask]');
  await context.executeHongguoDownload(context.testTask);assert.equal(context.testTask.status,'completed',context.testTask.error);assert.equal(remuxes,1,'download still publishes a complete MP4');
  const local=context.testTask.savePath;
  let candidatesTried=[];
  const candidateResult=await context.withMediaRecovery(vid,sid,{playInfo:{url:'https://fixture.example/bad.m3u8',candidates:[{url:'https://fixture.example/good.m3u8'}]}},async candidate=>{candidatesTried.push(candidate.url);if(candidate.url.includes('/bad'))throw Object.assign(new Error('bad candidate'),{mediaRetryable:true});return 'fallback';});
  assert.equal(candidateResult,'fallback');assert.equal(candidatesTried.length,2);

  await handlers['clear-online-cache']();
  native.fetchPlayUrlSingle=async()=>{custom.assertEnabled();return{url:'https://fixture.example/bad.m3u8',source:'custom',format:'hls',vid,candidates:[{url:'https://fixture.example/good.m3u8',source:'custom',format:'hls',vid}]};};
  const fallback=await handlers['prepare-online-play']({}, {vid,seriesId:sid});assert.equal(fallback.success,true,fallback.error);
  context.requestMedia=async info=>{if(info.url.includes('/bad'))throw Object.assign(new Error('bad candidate'),{mediaRetryable:true});return{status:200,headers:{'content-type':'application/vnd.apple.mpegurl'},data:Readable.from([Buffer.from('#EXTM3U\n#EXTINF:1,\ngood.ts\n#EXT-X-ENDLIST\n')]),config:{url:info.url}};};
  const fallbackPlaylist=await protocols['hongguo-stream'](new Request(fallback.url));assert.equal(fallbackPlaylist.status,200);
  const fallbackLine=(await fallbackPlaylist.text()).split('\n').find(line=>line.startsWith('hongguo-stream://'));
  assert.match(Buffer.from(fallbackLine.split('/').pop(),'base64url').toString(),/good\.ts$/);
  await handlers['clear-online-cache']();
  native.fetchPlayUrlSingle=async()=>({url:'https://fixture.example/play',source:'custom',format:'flv',vid});
  context.requestMedia=async info=>({status:200,headers:{'content-type':'application/octet-stream'},data:Readable.from([Buffer.from('#EXTM3U\n#EXTINF:1,\nredirect.ts\n#EXT-X-ENDLIST\n')]),config:{url:info.url},request:{res:{responseUrl:'https://fixture.example/redirected.m3u8'}}});
  const redirected=await handlers['prepare-online-play']({}, {vid,seriesId:sid});
  const redirectedPlaylist=await protocols['hongguo-stream'](new Request(redirected.url));
  assert.equal(redirectedPlaylist.status,200);
  assert.match(await redirectedPlaylist.text(),/hongguo-stream:\/\/source\//);
  for (const prefetch of [false,true]) {
    await handlers['clear-online-cache']();
    native.fetchPlayUrlSingle=async()=>({url:'https://fixture.example/bad.mp4',source:'custom',format:'mp4',vid,candidates:[{url:'https://fixture.example/good.m3u8',source:'custom',format:'hls',vid}]});
    context.requestMedia=async info=>{if(info.format==='hls')throw new Error('must not transfer HLS as MP4');throw Object.assign(new Error('bad MP4 candidate'),{mediaRetryable:true});};
    const mixed=await handlers['prepare-online-play']({}, {vid,seriesId:sid,prefetch});assert.equal(mixed.success,true,mixed.error);
    const range=await protocols['hongguo-stream'](new Request(mixed.url,{headers:{Range:'bytes=2-5'}}));assert.equal(range.status,206,`mixed candidate prefetch=${prefetch}`);assert.equal((await range.arrayBuffer()).byteLength,4);
    assert.equal(run(`onlineSessions.get('${mixed.streamId}').entry.buffer`),undefined,'HLS remains on disk');
  }
  await handlers['clear-online-cache']();
  native.fetchPlayUrlSingle=async()=>({url:'https://fixture.example/stream.flv',source:'custom',format:'flv',vid});
  const flvPrepared=await handlers['prepare-online-play']({}, {vid,seriesId:sid,prefetch:false});
  assert.equal(flvPrepared.success,true,flvPrepared.error);assert.equal(flvPrepared.stream,true);assert.equal(flvPrepared.extension,'flv');
  assert.equal(directRemuxes,0,'online non-MP4 streams start through the source proxy');
  run(`downloadTasks=[{id:'waiting',status:'pending',hongguoInfo:{vid:'${vid}'}}];downloadQueue=[downloadTasks[0]];testAbort=false;compatPreparing.set('active',{sourceVid:'${vid}',controller:{abort(){testAbort=true;}},requests:new Map()});`);
  const disabled=await handlers['save-custom-source']({}, {...settings.custom_sources[0],enabled:false});assert.equal(disabled.success,true);assert.equal(cancelled,1);assert.equal(run('downloadTasks[0].status'),'stopped');assert.equal(run('testAbort'),true);assert.equal(run('onlineCache.size'),0);assert.equal(run('onlineSessions.size'),0);
  assert.equal(fs.existsSync(local),true,'disable must preserve downloaded files');
  assert.equal((await handlers['prepare-online-play']({}, {vid,seriesId:sid})).success,false);
  await assert.rejects(realRequestMedia({source:'custom',vid,url:'http://127.0.0.1/private'}),/禁用|公网|安全/);

  // Batch import & export IPC wiring (preview, file dialog, dedup, rollback, export round-trip).
  const importFile=path.join(root,'sources.txt');
  fs.writeFileSync(importFile,'重复源,https://fixture.example/api\n新片库A,https://batch-a.example/api.php/provide/vod/\n内网坏源,http://127.0.0.1/api\n','utf8');
  dialogOpenResult={canceled:false,filePaths:[importFile]};
  const picked=await handlers['pick-custom-sources-import-file']({});
  assert.equal(picked.success,true,picked.error);
  assert.equal(picked.fileName,'sources.txt');
  assert.equal(picked.preview.items.length,1);
  assert.equal(picked.preview.duplicateCount,1);
  assert.equal(picked.preview.invalidCount,1);

  const pasted=await handlers['preview-custom-sources-import']({},'粘贴源B|https://batch-b.example/api.php/provide/vod/');
  assert.equal(pasted.success,true,pasted.error);
  assert.equal(pasted.preview.items.length,1);

  failSave=true;
  const failedImport=await handlers['import-custom-sources']({},{items:picked.preview.items,enableImported:true});
  assert.equal(failedImport.success,false);
  assert.equal(settings.custom_sources.length,1,'failed import must not mutate persisted sources');
  failSave=false;

  const imported=await handlers['import-custom-sources']({},{items:[...picked.preview.items,...pasted.preview.items],enableImported:true});
  assert.equal(imported.success,true,imported.error);
  assert.equal(imported.addedCount,2);
  assert.equal(settings.custom_sources.length,3);
  assert.equal(settings.custom_sources[0].id,id,'existing source UUID preserved after batch import');

  const exportFile=path.join(root,'exported-sources.json');
  dialogSaveResult={canceled:false,filePath:exportFile};
  const exported=await handlers['export-custom-sources']({});
  assert.equal(exported.success,true,exported.error);
  assert.equal(exported.count,3);
  assert.ok(fs.existsSync(exportFile));
  const exportedJson=JSON.parse(fs.readFileSync(exportFile,'utf8'));
  assert.equal(exportedJson.sources.length,3);
  assert.equal(exportedJson.sources.every(item=>!item.id),true,'export omits internal UUIDs');

  console.log('PASS custom IPC persistence rollback, progressive HLS/non-MP4 online playback, complete downloads, disabled cleanup, batch import/export and local preservation');
})().catch(e=>{console.error(e.stack);process.exitCode=1;}).finally(()=>{context.clearOnlineCache();fs.rmSync(root,{recursive:true,force:true});});

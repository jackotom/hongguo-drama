import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { formatMessage } from '../../i18n/translator.mjs';
const i18n = { t: formatMessage, useLanguage: () => 'zh-CN:zh-CN', getLanguage: () => 'zh-CN' };
import {transformSync} from 'esbuild';

const code=transformSync(fs.readFileSync(new URL('../DownloadManager.jsx',import.meta.url),'utf8'),{loader:'jsx',format:'cjs'}).code;
const tick=()=>new Promise(resolve=>setImmediate(resolve));

function harness(api,{tasks=[],mergeTasks=[],active=false}={}){
 let cursor=0, tree;const slots=[],effects=[],timers=[];
 const react={createElement:(type,props,...children)=>({type,props:props||{},children:children.flat(Infinity)}),useState(initial){const at=cursor++;if(!(at in slots))slots[at]=typeof initial==='function'?initial():initial;return[slots[at],value=>slots[at]=typeof value==='function'?value(slots[at]):value];},useRef(initial){const at=cursor++;return slots[at]||=( {current:initial} );},useEffect(effect,deps){const at=cursor++,previous=slots[at];if(!previous||deps.some((value,index)=>value!==previous.deps[index])){previous?.cleanup?.();slots[at]={deps};effects.push(()=>slots[at].cleanup=effect());}},useCallback:fn=>fn,useMemo:fn=>fn()};
 const icon=props=>({type:'icon',props:props||{},children:[]});
 const module={exports:{}};
 const require=id=>id==='../i18n'?i18n:id==='react'?react:id==='./useDialogKeyboard'?()=>{}:id==='./DownloadManager.css'?{}:id==='./downloadCompletionModel.mjs'?{playDownloadCompletionChime:()=>true}:id==='./icons'?new Proxy({},{get:()=>icon}):undefined;
 const tracked=(fn,delay,interval=false)=>{const id=(interval?setInterval:setTimeout)(fn,delay);timers.push({id,fn,delay,interval});return id;};
 const untrack=id=>{timers.splice(timers.findIndex(timer=>timer.id===id)>>>0,1);clearTimeout(id);clearInterval(id);};
 vm.runInNewContext(code,{module,exports:module.exports,require,window:{electronAPI:api,addEventListener(){},removeEventListener(){}},document:{addEventListener(){},removeEventListener(){}},setTimeout:(fn,delay)=>tracked(fn,delay),clearTimeout:untrack,setInterval:(fn,delay)=>tracked(fn,delay,true),clearInterval:untrack});
 slots[0]=tasks;slots[8]=mergeTasks;
 const render=()=>{cursor=0;tree=module.exports.default({active});while(effects.length)effects.shift()();};
 const find=(predicate,root=tree)=>{let match;const visit=node=>{if(!node||typeof node!=='object'||match)return;if(predicate(node))match=node;node.children?.forEach(visit);};visit(root);return match;};
 const findAll=(predicate,root=tree)=>{const matches=[];const visit=node=>{if(!node||typeof node!=='object')return;if(predicate(node))matches.push(node);node.children?.forEach(visit);};visit(root);return matches;};
 const findButton=label=>find(node=>node.type==='button'&&node.children.includes(label));
 const findTitled=(title,scopeClass)=>find(node=>node.props?.className?.includes?.(scopeClass)&&node.type==='button'&&node.props.title===title)||(()=>{
  const scope=find(node=>node.props?.className?.includes?.(scopeClass));
  return scope&&find(node=>node.type==='button'&&node.props.title===title,scope);
 })();
 const toast=()=>find(node=>node.props?.className?.startsWith?.('dm-toast '));
 return{render,find,findAll,findButton,findTitled,toast,slots,timers,unmount:()=>timers.splice(0).forEach(timer=>{clearTimeout(timer.id);clearInterval(timer.id);})};
}

test('folder actions surface backend failures and rejected IPC calls',async()=>{
 const calls=[];
 const api={
  showInFolder:async path=>{calls.push(['merge',path]);return{success:false,error:'合并目录不可用'};},
  openFolder:async id=>{calls.push(['task',id]);return{success:false,error:'任务目录不可用'};},
 };
 const ui=harness(api,{tasks:[{id:'task-1',title:'Fixture',status:'completed'}],mergeTasks:[{id:'merge-1',status:'completed',seriesTitle:'Fixture',output:'/tmp/merged.mp4',total:1}]});
 ui.render();
 await ui.findTitled('打开所在文件夹','merge-actions').props.onClick();await tick();ui.render();
 assert.deepEqual(calls.at(-1),['merge','/tmp/merged.mp4']);
 assert.ok(ui.toast().children.includes('合并目录不可用'));
 await ui.findTitled('打开文件夹','dm-task-actions').props.onClick();await tick();ui.render();
 assert.deepEqual(calls.at(-1),['task','task-1']);
 assert.ok(ui.toast().children.includes('任务目录不可用'));
 api.showInFolder=async()=>{throw new Error('合并 IPC 失败');};
 await ui.findTitled('打开所在文件夹','merge-actions').props.onClick();await tick();ui.render();
 assert.ok(ui.toast().children.includes('合并 IPC 失败'));
 api.openFolder=async()=>{throw new Error('任务 IPC 失败');};
 await ui.findTitled('打开文件夹','dm-task-actions').props.onClick();await tick();ui.render();
 assert.ok(ui.toast().children.includes('任务 IPC 失败'));
});

test('bulk pause and resume catch rejected IPC calls and show their errors',async()=>{
 const api={
  getDownloadTasks:async()=>[],
  getQueueStatus:async()=>({active:0,queued:0,maxConcurrent:3}),
  pauseAll:async()=>{throw new Error('暂停 IPC 失败');},
  resumeAll:async()=>{throw new Error('启动 IPC 失败');},
 };
 const ui=harness(api,{tasks:[{id:'task-1',title:'Fixture',status:'stopped'}]});
 ui.render();
 await assert.doesNotReject(()=>ui.findButton('全部暂停').props.onClick());await tick();ui.render();
 assert.ok(ui.toast().children.includes('暂停 IPC 失败'));
 await assert.doesNotReject(()=>ui.findButton('全部开始').props.onClick());await tick();ui.render();
 assert.ok(ui.toast().children.includes('启动 IPC 失败'));
});

test('periodic refresh does not stack slow task scans',async()=>{
 let calls=0,finish;
 const api={
  getDownloadTasks:async()=>{calls++;if(calls===1)return[];return new Promise(resolve=>{finish=resolve;});},
  getQueueStatus:async()=>({active:0,queued:0,maxConcurrent:3}),
 };
 for(const name of ['onDownloadProgress','onDownloadTaskAdded','onDownloadCompleted','onDownloadFailed','onDownloadStopped','onDownloadQueueChanged','onMergeTaskAdded','onMergeProgress','onMergeCompleted','onMergeFailed'])api[name]=()=>()=>{};
 const ui=harness(api,{active:true});
 ui.render();
 await tick();
 const interval=ui.timers.find(timer=>timer.interval);
 assert.ok(interval);
 interval.fn();await tick();interval.fn();
 assert.equal(calls,2);
 finish?.([]);await tick();
 ui.unmount();
});

test('resolution filter groups tasks by measured quality and composes with series filter',()=>{
 const tasks=[
  {id:'a1',title:'剧A 第1集',status:'completed',actualQuality:'1080p',hongguoInfo:{series_id:'1',series_title:'剧A',vid_index:1}},
  {id:'a2',title:'剧A 第2集',status:'completed',actualQuality:'720p',hongguoInfo:{series_id:'1',series_title:'剧A',vid_index:2}},
  {id:'a3',title:'剧A 第3集',status:'failed',hongguoInfo:{series_id:'1',series_title:'剧A',vid_index:3}},
  {id:'b1',title:'剧B 第1集',status:'completed',actualQuality:'540p',hongguoInfo:{series_id:'2',series_title:'剧B',vid_index:1}},
 ];
 const ui=harness({},{tasks});
 ui.render();

 const qualitySelect=ui.find(node=>node.type==='select'&&node.props.id==='dm-quality-select');
 assert.ok(qualitySelect);
 const optionValues=qualitySelect.children.filter(child=>child?.type==='option').map(child=>child.props.value);
 assert.deepEqual(optionValues,['','1080p','720p','540p','__unknown__']);
 const badges=ui.findAll(node=>node.type==='span'&&node.props.className?.includes?.('dm-quality-tag')).map(node=>node.children.join(''));
 assert.deepEqual(badges,['1080P','720P','540P']);

 qualitySelect.props.onChange({target:{value:'720p'}});
 ui.render();
 let titles=ui.findAll(node=>node.props?.className==='dm-task-title').map(node=>node.children.join(''));
 assert.deepEqual(titles,['剧A 第2集']);

 const seriesSelect=ui.find(node=>node.type==='select'&&node.props.id==='dm-series-select');
 seriesSelect.props.onChange({target:{value:'series:2'}});
 ui.render();
 // 720p does not exist in series 2, so the resolution filter resets to all resolutions of series 2.
 titles=ui.findAll(node=>node.props?.className==='dm-task-title').map(node=>node.children.join(''));
 assert.deepEqual(titles,['剧B 第1集']);
 const scopedQualitySelect=ui.find(node=>node.type==='select'&&node.props.id==='dm-quality-select');
 assert.equal(scopedQualitySelect.props.value,'');

 const noQualityUi=harness({},{tasks:[{id:'u1',title:'待下载',status:'pending',hongguoInfo:{series_id:'9',series_title:'剧C',vid_index:1}}]});
 noQualityUi.render();
 assert.equal(noQualityUi.find(node=>node.type==='select'&&node.props.id==='dm-quality-select'),undefined);
});

test('queueOnly download-queue-changed skips full task refresh and progress updates merge into visible rows', async () => {
 let taskCalls = 0, queueCalls = 0, onQueueChanged, onProgress;
 const tasks = [{ id: 'dl-1', title: '测试剧 第1集', status: 'downloading', progress: 10, hongguoInfo: { series_id: '10', series_title: '测试剧', vid_index: 1 } }];
 const api = {
  getDownloadTasks: async () => { taskCalls++; return tasks; },
  getQueueStatus: async () => { queueCalls++; return { active: 1, queued: 2, maxConcurrent: 3 }; },
  onDownloadProgress: fn => { onProgress = fn; return () => {}; },
  onDownloadQueueChanged: fn => { onQueueChanged = fn; return () => {}; },
 };
 for (const name of ['onDownloadTaskAdded','onDownloadCompleted','onDownloadFailed','onDownloadStopped','onMergeTaskAdded','onMergeProgress','onMergeCompleted','onMergeFailed']) api[name] = () => () => {};
 const ui = harness(api, { tasks, active: true });
 try {
  ui.render();
  await tick();
  const baseTaskCalls = taskCalls;
  const baseQueueCalls = queueCalls;

  onQueueChanged({ queueOnly: true });
  await new Promise(resolve => setTimeout(resolve, 260));
  assert.equal(taskCalls, baseTaskCalls, 'queueOnly event must not trigger full getDownloadTasks refresh');
  assert.equal(queueCalls, baseQueueCalls + 1, 'queueOnly event must still refresh queue status');

  onProgress({ id: 'dl-1', progress: 65, receivedBytes: 650, totalBytes: 1000 });
  await new Promise(resolve => setTimeout(resolve, 260));
  ui.render();
  const pctNode = ui.find(node => node.props?.className === 'dm-pct');
  assert.ok(pctNode, 'progress percentage node should render');
  assert.ok(pctNode.children.join('').includes('65%'), `expected 65% in ${pctNode.children.join('')}`);
 } finally {
  ui.unmount();
 }
});

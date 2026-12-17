import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { setImmediate as next } from 'node:timers/promises';
import { documentSummary,webosDocuments } from '../src/lib/utils/webosDocuments.js';
import { mount } from './app.mjs';

const thread='44444444-1111-4222-8333-123456789abc';
const file=(name,id,extra={})=>({name,id,type:'file',status:'uploaded',...extra});
const data={files:[],chatFiles:[],history:{currentId:null,messages:{}},chatId:thread,canAdd:true};
test('Only active-branch document names and states leave WebUI',()=>{
  const previous=file('Prior.txt','private-id',{file:{data:{content:'never disclose'}}});
  const other=file('Excluded.txt','private-other');
  const saved={currentId:'reply', messages:{
    reply:{role:'assistant',files:[other],parentId:'user'},
    user:{role:'user',files:[previous],parentId:null},
    sibling:{role:'user',files:[other],parentId:null}
  }};
  const files=[file('First.Docx','secret-id'),file('Paper.pdf','pdf'),file('Photo.txt','image',{type:'image'}),
    file('Pending.md',null,{status:'uploading'}),file('Failed.md','failed',{file:{data:{status:'failed'}}}),
    file('Rejected.txt','reject',{file:{error:'private error'}}),file('/private/path.txt','path')];
  const result=documentSummary({...data,files,chatFiles:[previous,previous,other],history:saved});
  assert.deepEqual(result,{rows:[
    {name:'First.Docx',state:'draft'},{name:'Paper.pdf',state:'unsupported'},
    {name:'Photo.txt',state:'unsupported'},{name:'Pending.md',state:'uploading'},
    {name:'Failed.md',state:'extraction'},{name:'Rejected.txt',state:'extraction'},
    {name:'Attachment',state:'unavailable'},{name:'Prior.txt',state:'previous'}
  ],canAdd:true});
  assert.deepEqual(documentSummary({...data,history:saved}),{
    rows:[{name:'Prior.txt',state:'previous'}],canAdd:true
  });
  assert.equal(documentSummary({...data,files:Array.from({length:101},(_,i)=>file('Overflow.txt','a'+i))}),null);
  saved.messages.user.parentId='reply';
  assert.equal(documentSummary({...data,history:saved}),null);
});
function globals(t,values){
  for(const [key,value] of Object.entries(values)){
    const old=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{value,configurable:true});
    t.after(()=>old?Object.defineProperty(globalThis,key,old):delete globalThis[key]);
  }
}
const origin='https://desktop.invalid';
function dispatch(window,source,data,ports=[],from=origin){
  window.dispatchEvent(Object.assign(new Event('message'),{source,origin:from,data,ports}));
}
test('Native picker requires a current, exact parent port, a deliberate input change and the original chat',async t=>{
  const notices=[],uploads=[],parent={postMessage:(value,to)=>notices.push([value,to])};
  const window=Object.assign(new EventTarget(),{parent});
  const path={pathname:'/c/'+thread};
  globals(t,{window,sessionStorage:{webosParent:origin},location:path});
  const input=Object.assign(new EventTarget(),{files:[{name:'Budget.md'}],focus(){}});
  const dialog=Object.assign(new EventTarget(),{open:false,querySelector:()=>input,showModal(){this.open=true;},close(){this.open=false;}});
  const state={...data,upload:files=>uploads.push(files),unsupported:()=>assert.fail('unexpected upload')};
  const action=webosDocuments(dialog,state);

  assert.deepEqual(notices,[['webos:documents-changed',origin]]);
  const connect=()=>{
    const {port1,port2}=new MessageChannel();
    t.after(()=>{port1.close();port2.close();});
    dispatch(window,parent,'webos:documents',[port2]);
    return port1;
  };
  const wrong={postMessage(){assert.fail('foreign bridge accepted')}};
  dispatch(window,{},'webos:documents',[wrong]);
  dispatch(window,parent,'webos:documents',[wrong],'https://other.invalid');
  const first=connect();
  assert.deepEqual((await once(first,'message'))[0],{rows:[],canAdd:true});
  first.postMessage('choose');await next();assert.ok(dialog.open);
  assert.equal(uploads.length,0);
  dialog.close();input.dispatchEvent(new Event('change'));assert.equal(uploads.length,0);
  first.postMessage('choose');await next();path.pathname='/';
  input.dispatchEvent(new Event('change'));assert.equal(uploads.length,0);
  action.update({...state,chatId:''});
  assert.equal(dialog.open,false);
  first.postMessage('choose');await next();assert.equal(dialog.open,false);
  const fresh=connect();await once(fresh,'message');
  fresh.postMessage('choose');await next();assert.ok(dialog.open);
  input.dispatchEvent(new Event('change'));assert.deepEqual(uploads,[input.files]);
  action.update({...state,chatId:'',canAdd:false});
  const denied=connect();await once(denied,'message');
  denied.postMessage('choose');await next();assert.equal(dialog.open,false);
  action.destroy();
});
class Node extends EventTarget {
  style={};children=[];textContent='';
  setAttribute(){}
  prepend(...nodes){this.children.unshift(...nodes);}
  replaceChildren(...nodes){this.children=nodes;}
  append(...nodes){this.children.push(...nodes);}
  get text(){return this.textContent+this.children.map(n=>n.text).join('');}
}
test('App menu clears stale replies and does not read selected text on a settings refresh',async t=>{
  const frame=new Node(),win=new EventTarget(),session={public:{name:'test'}},ctrl=new AbortController();
  globals(t,{location:{hostname:'desktop.invalid'},window:win,document:{createElement:tag=>tag==='iframe'?frame:new Node()}});
  const frameOrigin='https://frame.invalid';
  const ports=[],requests=[],counts=[],bar=new Node();let select,ready=0,closed=0;
  frame.contentWindow={postMessage(message,to,transfers){
    assert.equal(to,frameOrigin);
    if(message.ticket)return;
    requests.push(message);
    const [port]=transfers;
    t.after(()=>port.close());
    if(message==='webos:documents')ports.push(port);
    else port.postMessage({thread,selection:'private selection'});
  }};
  Object.assign(bar,{sources:new Node(),setSourceCount:n=>{counts.push(n);if(n!==null)bar.dispatchEvent(new Event("count"));},clearContext(){},closeMenu(){closed++;},
    contextReady(){ready++;},attachLayout(el,child){assert.equal(child,frame);assert.deepEqual(el.children,[bar,frame]);}});
  const app=mount({signal:ctrl.signal,w:{ownerSub:'s'},session:()=>session,storage:{signedInSubject:()=>'s',
    accountFileContext:async()=>({valid:()=>true,files:{request:async()=>({ticket:'x'.repeat(43),origin:frameOrigin})}})},
    chatAssistantBar(h,c,v,a,s){select=s;return bar;}});
  t.after(()=>{ctrl.abort();app.dispose();});
  await app.ready;
  const post=value=>dispatch(win,frame.contentWindow,value,[],frameOrigin);
  post('open-webui-ready');
  assert.deepEqual(await select({settingsOnly:true}),{thread});
  assert.equal(requests.at(-1),'webos:assistant-thread');
  assert.deepEqual(await select(),{thread,selection:'private selection'});
  assert.equal(requests.at(-1),'webos:assistant-selection');
  post('webos:documents-changed');
  post('webos:thread-changed');
  const [obsolete,current]=ports;

  const snapshot={rows:[{name:'Current.md',state:'draft'}],canAdd:true};
  obsolete.postMessage({rows:[{name:'Wrong.md',state:'draft'}],canAdd:true});
  current.postMessage(snapshot);await once(bar,"count");
  assert.match(bar.sources.text,/Current.md/);
  assert.doesNotMatch(bar.sources.text,/Wrong.md/);
  assert.equal(counts.at(-1),1);
  const [button]=bar.sources.children;
  button.dispatchEvent(new Event('click'));
  assert.equal((await once(current,'message'))[0],'choose');
  assert.equal(closed,1);
  bar.sources.dispatchEvent(new Event('webos:sources-refresh'));
  ports.at(-1).postMessage({rows:[],canAdd:false});await once(bar,"count");
  assert.equal(ready,1);assert.equal(button.disabled,true);assert.equal(counts.at(-1),0);
  post('webos:thread-changed');assert.equal(counts.at(-1),null);
  ports.at(-1).postMessage(snapshot);await once(bar,"count");
  assert.equal(ready,2);assert.match(bar.sources.text,/Current.md/);
  post('webos:thread-changed');
  // A healthy route can answer settings even without native attachment support.
  for(let n=0; n<8 && ready<3; n++)await next();
  assert.equal(ready,3);
  ports.at(-1).postMessage(null);await next();await next();
  assert.match(bar.sources.text,/unavailable/);
  bar.sources.dispatchEvent(new Event('webos:sources-refresh'));
  ports.at(-1).postMessage({rows:[{name:'Failed.md',state:'extraction'}],canAdd:true});
  await once(bar,'count');
  assert.equal(ready,3);assert.match(bar.sources.text,/Text extraction problem/);
  assert.equal(counts.at(-1),1);assert.equal(button.disabled,false);
  ports.at(-1).postMessage({rows:[{name:'Notes.pdf',state:'unsupported'},
    {name:'Draft.txt',state:'uploading'}],canAdd:true});
  await once(bar,'count');
  assert.equal(counts.at(-1),2);
  ctrl.abort();assert.equal(bar.sources.text,'');assert.equal(counts.at(-1),null);
});

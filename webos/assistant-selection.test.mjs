import assert from 'node:assert/strict';
import test from 'node:test';
import {mount} from './app.mjs';

test('Assistant can distinguish an explicit new chat from an unavailable conversation', async t => {
  const origin = 'https://frame.invalid';
  const session = {public:{name:'fixture'}};
  const controller = new AbortController();
  const frame = {style:{}};
  const body = {style:{},replaceChildren(){},prepend(){}};
  let listener, selected, response, requests = 0, cleared = 0;
  frame.contentWindow = {
    postMessage(message,target,ports) {
      assert.equal(target,origin);
      if (message !== 'webos:assistant-selection') return;
      requests++;
      if (response) ports[0].postMessage(response);
      ports[0].close();
    }
  };
  for (const [key,value] of Object.entries({
    location:{hostname:'desktop.invalid'},
    window:{addEventListener(type,callback) { if (type === 'message') listener = callback; }},
    document:{createElement:tag=>tag === 'iframe' ? frame : body}
  })) {
    const old = Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{configurable:true,value});
    t.after(()=>old ? Object.defineProperty(globalThis,key,old) : delete globalThis[key]);
  }
  let captured, finish, entered;
  const started=new Promise(resolve=>{entered=resolve;});
  const view = mount({
    assistantCommands(scope) {
      return async (action,request,context)=>{
        captured=context;
        const settings=await scope(context);
        if(!settings?.calculator)return null;
        if(action==='list')return settings.key;
        return new Promise(resolve=>{finish=resolve;entered();});
      };
    },
    session:()=>session, signal:controller.signal, w:{ownerSub:'fixture'},
    storage:{signedInSubject:()=>'fixture',accountFileContext:async()=>({
      valid:()=>true,files:{request:async(op)=>op==='assistant-tools'?
        {revision:'r1',calculator:true}:{origin,ticket:'x'.repeat(43)}}
    })},
    chatAssistantBar(_host,_ctx,_valid,_app,read) {selected=read;return {clearContext(){cleared++;}};}
  });
  t.after(()=>{controller.abort();view.dispose();});
  await view.ready;
  const ready = {source:frame.contentWindow,origin,data:'open-webui-ready'};
  listener({...ready,source:{}});
  await assert.rejects(selected());
  assert.equal(requests,0);
  listener(ready);
  response=undefined;
  await assert.rejects(selected());
  response={};
  await assert.rejects(selected());
  response={thread:'not a chat',selection:'example'};
  await assert.rejects(selected());
  response={thread:undefined,selection:''};
  assert.deepEqual(await selected(),response);
  response={thread:'aaaaaaaa-1111-4222-8333-123456789abc',selection:'A selected sentence'};
  assert.deepEqual(await selected(),response);
  const rpc=(action,thread=response.thread)=>new Promise(resolve=>{
    listener({...ready,data:{type:'webos:commands',thread,action,request:{turn:'a'.repeat(32)}},ports:[{postMessage:resolve,close(){}}]});
  });
  assert.equal(await rpc('list','bbbbbbbb-1111-4222-8333-123456789abc'),null);
  assert.equal(await rpc('list'),JSON.stringify([response.thread,0,'r1','a'.repeat(32)]));
  const running=rpc('execute');
  await started;
  const stale=assert.rejects(selected());
  listener({...ready,data:'webos:thread-changed'});
  assert.equal(cleared,1);
  assert.equal(captured.signal.aborted,true);
  finish('private');
  assert.equal(await running,null);
  assert.equal(await rpc('list'),JSON.stringify([response.thread,1,'r1','a'.repeat(32)]));
  assert.equal(captured.signal.aborted,false);
  await stale;
  for (const thread of ['00000000-0000-0000-0000-000000000000', '-'.repeat(36)]) {
    response={thread};
    await assert.rejects(selected());
  }
  const pending=selected();
  controller.abort();
  assert.equal(captured.signal.aborted,true);
  await assert.rejects(pending);
});

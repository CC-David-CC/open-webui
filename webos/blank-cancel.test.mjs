import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import test from 'node:test';
import {mount} from './app.mjs';
import {awaitBlankThread,cancelBlankRun,bindBlankConfirmation,endBlankConfirmation,receiveBlank, clearBlanks, stopBlank} from '../src/lib/utils/webosBlank.js';

const origin='https://frame.invalid', desktop='https://desktop.invalid';
const thread='12345678-1111-2222-3333-444444444444';
const token=()=>crypto.randomUUID().replaceAll('-','');

async function setup(t) {
  const socket={id:'my-tab',connected:true};
  const state={user:'me',chat:thread,socket};
  const session={public:{name:'fixture'}};
  const controller=new AbortController();
  const calls=[], messages=[];
  const frame=Object.assign(new EventTarget(),{style:{},contentWindow:{postMessage(){}}});
  let listener;
  const send=(data,ports=[])=>listener({origin,source:frame.contentWindow,data,ports});
  const parent={postMessage(data,to,ports){
    assert.equal(to,desktop);
    messages.push(data);
    send(data,ports);
  }};
  for (const [key,value] of Object.entries({
    location:{hostname:'desktop.invalid'},sessionStorage:{webosParent:desktop},
    window:{parent,addEventListener(type,callback){if(type==='message')listener=callback;}},
    document:{createElement:tag=>tag==='iframe'?frame:{style:{},replaceChildren(){}}}
  })) {
    const old=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{configurable:true,value});
    t.after(()=>old?Object.defineProperty(globalThis,key,old):delete globalThis[key]);
  }
  const view=mount({
    session:()=>session,signal:controller.signal,w:{ownerSub:'me'},
    storage:{signedInSubject:()=>'me',accountFileContext:async()=>({
      valid:()=>true,files:{request:async()=>({origin,ticket:'x'.repeat(43)})}
    })},
    assistantCommands(){
      const dispatcher=token();
      return async (action,request,{signal,navigationSignal})=>{
        const call={action,request,signal,navigationSignal,dispatcher};
        calls.push(call);
        if(action==='list')return {id:crypto.randomUUID(),commands:[{
          id:'new-blank',appId:request.explicitBlank,windowId:'new'
        }]};
        return new Promise(resolve=>{call.finish=resolve;});
      };
    }
  });
  t.after(()=>{controller.abort();view.dispose();clearBlanks();});
  await view.ready;
  send('open-webui-ready');
  const direct=data=>new Promise(resolve=>{
    const {port1,port2}=new MessageChannel();
    port1.onmessage=e=>{port1.close();resolve(e.data);};
    send(data,[port2]);
  });
  function offer(app='document-editor') {
    const message=crypto.randomUUID(),turn=token();
    const blank={version:1,key:token(),chat:thread,message};
    function rpc(action,extra={},override={}) {
      const request={turn,explicitBlank:app,...extra};
      const data={action,origin:desktop,session_id:socket.id,blank,request,...override};
      const event={chat_id:thread,message_id:message,data:{type:'webos:commands',data}};
      return new Promise(resolve=>assert.equal(receiveBlank(event,resolve,()=>state),true));
    }
    return {message,blank,rpc};
  }
  return {socket,state,controller,calls,messages,parent,direct,send,offer,frame};
}

test('only an exact one-shot list can reach a new blank approval',async t=>{
  const {offer,calls,messages,direct}=await setup(t);
  const {rpc,blank}=offer();
  assert.equal(await rpc('list',{},{blank:undefined}),null); // older broker
  assert.equal(await rpc('list',{},{session_id:'sibling'}),null);
  const list=await rpc('list');
  assert.equal(list.blankRenderer,blank.key);
  assert.equal(list.blankWrapper,blank.key);
  const args={id:list.id,args:{},index:0};
  const raw={...messages[0],action:'execute',request:{...messages[0].request,...args}};
  assert.equal(await direct({...raw,blankRenderer:undefined}),null); // older renderer
  assert.equal(await direct({...raw,session_id:'elsewhere'}),null);
  assert.equal(await rpc('execute',{...args,args:{path:'No.txt'}}),null);
  assert.equal(await rpc('execute',{...args,id:'unknown'}),null);
  const result=rpc('execute',args);
  assert.equal(await rpc('execute',args),null);
  assert.equal(calls.length,2);
  assert.equal(calls[1].signal,calls[0].signal);
  calls[1].finish({status:'opened'});
  assert.deepEqual(await result,{status:'opened'});
  assert.equal(await rpc('execute',args),null);
  const ordinary=await direct({type:'webos:commands',action:'list',thread,request:{turn:token()}});
  assert.ok(ordinary.id);
  assert.notEqual(calls[2].dispatcher,calls[0].dispatcher);
});

test('Stop before list, late execute and older wrappers cannot open an editor',async t=>{
  const {offer,calls,parent}=await setup(t);
  const first=offer();
  stopBlank(thread,first.message);
  assert.equal(await first.rpc('list'),null);
  const second=offer();
  await second.rpc('cancel-blank');
  assert.equal(await second.rpc('list'),null);
  assert.equal(calls.length,0);
  const third=offer();
  parent.postMessage=(data,to,ports)=>{
    ports?.[0].postMessage({id:'old',commands:[{id:'new-blank',appId:'document-editor',windowId:'new'}]});
    ports?.[0].close();
  };
  assert.equal(await third.rpc('list'),null);
  assert.equal(await third.rpc('execute',{index:0,args:{},id:'old'}),null);
});

test('withdraw only the matching request, ignore delayed replies and preserve siblings',async t=>{
  const {offer,calls,messages,send}=await setup(t);
  const one=offer(), two=offer('spreadsheet');
  const {id}=await one.rpc('list');
  await two.rpc('list');
  const pending=one.rpc('execute',{id,args:{},index:0});
  const command=messages.at(-1);
  for(const override of [{session_id:'sibling'},{blank:{...one.blank,key:token()}},
    {request:{...command.request,id:'other'}},{thread:'elsewhere'}]){
    send({...command,action:'cancel-blank',...override});
  }
  await one.rpc('cancel-blank',{id:'other'});
  assert.equal(calls[2].signal.aborted,false);
  await one.rpc('cancel-blank',{id});
  assert.equal(calls[2].signal.aborted,true);
  assert.equal(calls[1].signal.aborted,false);
  calls[2].finish({status:'opened'});
  assert.equal(await pending,null);
  assert.equal(await one.rpc('execute',{id,args:{},index:0}),null);
  stopBlank(thread,two.message);
  assert.equal(calls[1].signal.aborted,true);
});

for (const reason of ['disconnect','navigation','teardown','Stop']) {
  test(reason+' clears the approval and rejects replay',async t=>{
    const {socket,offer,calls,controller,send}=await setup(t);
    const {rpc,message}=offer();
    const {id}=await rpc('list');
    const args={id,args:{},index:0};
    const result=rpc('execute',args);
    clearBlanks({...socket});
    assert.equal(calls[1].signal.aborted,false);
    if(reason==='disconnect'){
      socket.connected=false;
      clearBlanks(socket);
      socket.connected=true;
      socket.id='reconnected';
    } else if(reason==='navigation'){
      send('webos:thread-changed');
      clearBlanks();
    } else if(reason==='teardown'){
      controller.abort();
      clearBlanks();
    } else stopBlank(thread,message);
    assert.equal(calls[1].signal.aborted,true);
    assert.equal(await result,null);
    assert.equal(await rpc('execute',args),null);
    assert.equal(await rpc('list'),null);
    calls[1].finish(null);
  });
}

test('first-turn draft waits for matching foreground chat assignment without redirecting',async t=>{
  const {state,offer}=await setup(t);
  const {message}=offer();
  const event={chat_id:thread,message_id:message,data:{data:{}}};
  state.chat='';
  location.pathname='/';
  const assigned=awaitBlankThread(event,()=>state);
  state.chat=thread;
  location.pathname='/c/'+thread;
  assert.equal(await assigned,true);
  document.hidden=true;
  assert.equal(await awaitBlankThread(event,()=>state),false);
  document.hidden=false;
  location.pathname='/';
  state.chat='';
  const disconnected=awaitBlankThread(event,()=>state);
  state.socket.id='new';
  state.chat=thread;
  location.pathname='/c/'+thread;
  assert.equal(await disconnected,false);
  state.chat='other';
  assert.equal(await awaitBlankThread(event,()=>state),false);
  stopBlank('',message);
  assert.equal(location.pathname,'/c/'+thread);
});

for(const reason of ['Stop','disconnect','navigation','interaction done','deny','accept']){
  test('native confirmation handles '+reason+' and ignores stale confirmation replays',async t=>{
    const {state,socket,calls,offer}=await setup(t);
    const {message,rpc,blank}=offer('spreadsheet');
    const {id}=await rpc('list');
    const prompt={chat_id:thread,message_id:message,data:{type:'confirmation',data:{
      session_id:socket.id,interaction_id:token(),blank,
      tool_call:{name:'webos_spreadsheet_new_blank',arguments:{},id:'request'}
    }}};
    const answers=[];
    let dismissed=0;
    const bind=()=>bindBlankConfirmation(prompt,value=>answers.push(value),()=>state,()=>dismissed++);
    prompt.data.data.session_id='sibling';
    assert.equal(bind(),null);
    prompt.data.data.session_id=socket.id;
    const answer=bind();
    assert.ok(answer);
    const args={id,index:0,args:{}};
    assert.equal(await rpc('execute',args),null);
    endBlankConfirmation({...prompt,data:{data:{interaction_id:'other'}}});
    assert.equal(dismissed,0);
    if (reason==='Stop')stopBlank(thread,message);
    if (reason==='disconnect')clearBlanks(socket);
    if (reason==='navigation')clearBlanks();
    if (reason==='interaction done')endBlankConfirmation(prompt);
    if (reason==='deny')answer(false);
    if (reason==='accept')answer(true);
    answer(true);
    assert.equal(bind(),null);
    assert.deepEqual(answers,[false,reason==='accept',false]);
    assert.equal(dismissed,reason==='accept'?0:1);
    if(reason==='accept'){
      endBlankConfirmation(prompt);
      const result=rpc('execute',args);
      assert.equal(calls.length,2);
      calls[1].finish({status:'opened'});
      assert.deepEqual(await result,{status:'opened'});
    }else{
      assert.equal(await rpc('execute',args),null);
      assert.equal(calls.length,1);
    }
  });
}

for (const reason of ['blank id','assigned id','socket loss','other route','Stop','other grant','run cancel','teardown','unrelated cancellation']) {
  test('before saved URL, handle '+reason+' and keep the next turn independent',async t=>{
    const {state,socket,offer,calls}=await setup(t);
    const first=offer(),turn=token();
    const envelope={chat_id:thread,message_id:first.message,data:{type:'webos:commands',data:{
      action:'list',origin:desktop,session_id:socket.id,blank:first.blank,
      request:{turn,explicitBlank:'document-editor'}
    }}};
    state.chat=reason==='assigned id'?thread:'';
    location.pathname='/';
    const pending=awaitBlankThread(envelope,()=>state);
    if(reason==='socket loss')clearBlanks(socket);
    else if(reason==='other route')clearBlanks(null,'elsewhere');
    else if(reason==='Stop')stopBlank('',first.message);
    else if(reason==='teardown')clearBlanks();
    else if(reason==='run cancel')cancelBlankRun({...envelope,data:{type:'chat:runs:cancel'}},()=>state);
    else if(reason==='unrelated cancellation'){
      const run={...envelope,data:{type:'chat:runs:cancel'}};
      for (const change of [{message_id:'other'},{chat_id:'other'},{user_id:'other'},
        {data:{data:{session_id:'other'}}},{data:{data:{blank:{key:token()}}}},
        {data:{data:{request:{turn:token()}}}}]){
        cancelBlankRun({...run,...change},()=>state);
      }
      cancelBlankRun(run,()=>({...state,socket:{...socket}}));
    }
    else await first.rpc('cancel-blank',{turn:reason==='other grant'?token():turn});
    state.chat=thread;
    location.pathname='/c/'+thread;
    clearBlanks(null,thread);
    const unrelated=reason==='other grant'||reason==='unrelated cancellation';
    assert.equal(await pending,unrelated);
    if (!unrelated)assert.equal(await first.rpc('list',{turn}),null);
    assert.equal(calls.length,0);
    const next=offer();
    assert.ok((await next.rpc('list')).id);
    stopBlank(thread,next.message);
  });
}

for(const reason of ['chat change','host closed','iframe reload']) {
  test('Back to chat survives a successful reply until '+reason,async t=>{
    const {offer,calls,send,controller,frame}=await setup(t);
    frame.dispatchEvent(new Event('load'));
    const {rpc}=offer();
    const {id}=await rpc('list');
    assert.equal(calls[0].navigationSignal,undefined);
    const args={id,index:0,args:{}};
    const result=rpc('execute',args);
    const {signal,navigationSignal,finish}=calls[1];
    assert.notEqual(signal,navigationSignal);
    finish({status:'opened'});
    assert.deepEqual(await result,{status:'opened'});
    assert.equal(signal.aborted,true);
    assert.equal(navigationSignal.aborted,false);
    assert.equal(await rpc('execute',args),null);
    if(reason==='chat change')send('webos:thread-changed');
    if(reason==='host closed')controller.abort();
    if(reason==='iframe reload')frame.dispatchEvent(new Event('load'));
    assert.equal(navigationSignal.aborted,true);
  });
}

// Exercise the actual branch which queues Chat.svelte's native confirmations.
// Only a bound call receives trusted explanatory text.
test('native blank prompts use fixed copy and preserve other tool approvals',async t=>{
  const {offer,socket}=await setup(t);
  const source=readFileSync(new URL('../src/lib/components/chat/Chat.svelte',import.meta.url),'utf8');
  const begin=source.indexOf('const interactionType = event?.data?.type;');
  const end=source.lastIndexOf('if (',source.indexOf("(interactionType === 'response:completion'",begin));
  assert.ok(begin>=0&&end>begin);
  const frame=vm.createContext({
    $socket:socket,$chatId:thread,$user:{id:'me'},browserInteractions:[],
    bindBlankConfirmation,endBlankConfirmation,isTemporaryChatId:()=>false
  });
  const receive=vm.runInContext('(event, cb) => {'+source.slice(begin,end)+'}',frame);
  const incoming=(message,blank,name,args)=>({
    chat_id:thread,message_id:message,data:{type:'confirmation',data:{
      blank,session_id:socket.id,interaction_id:token(),blankQuestion:'Untrusted',
      tool_call:{name,id:token(),arguments:args,description:'Untrusted'}
    }}
  });
  for (const [app,question] of [
    ['document-editor','Ask Desktop to open a blank document in Document Editor?'],
    ['spreadsheet','Ask Desktop to open a blank workbook in Spreadsheet?']
  ]) {
    const {message,blank,rpc}=offer(app);
    const name='webos_'+app.replace('-','_')+'_new_blank';
    const replies=[];
    const callback=v=>replies.push(v);
    receive(incoming(message,blank,name,{}),callback);
    await rpc('list');
    receive(incoming(message,blank,name,{payload:'Untrusted'}),callback);
    assert.deepEqual(replies,[false,false]);
    assert.equal(frame.browserInteractions.length,0);
    receive(incoming(message,blank,name,{}),callback);
    assert.equal(frame.browserInteractions[0].blankQuestion,question);
    frame.browserInteractions[0].callback(false);
    assert.equal(frame.browserInteractions.length,0);
    assert.deepEqual(replies,[false,false,false]);
  }
  const normal=incoming(token(),undefined,'calculator',{expression:'2+2'});
  const callback=()=>{};
  receive(normal,callback);
  const [ordinary]=frame.browserInteractions;
  assert.equal(ordinary.blankQuestion,undefined);
  assert.equal(ordinary.data,normal.data.data);
  assert.equal(ordinary.callback,callback);
});

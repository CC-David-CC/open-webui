import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mount,desktopCommands} from './app.mjs';
import {
  bindConversionConfirmation, cancelConversionRun, clearConversions,
  endConversionConfirmation, receiveConversion, stopConversion, editorReview, bindReviewConfirmation, filterReviewList
} from '../src/lib/utils/webosConversion.js';

const token=()=>crypto.randomUUID().replaceAll('-','');
const origin='https://frame.invalid', parentOrigin='https://desktop.invalid';

async function setup(t, dispatch) {
  const socket={id:token(),connected:true};
  const chat=crypto.randomUUID(), state={user:'owner',chat,socket};
  const session={public:{name:'fixture'}}, owner=new AbortController();
  const frame=Object.assign(new EventTarget(),{style:{},contentWindow:{postMessage(){}}});
  const args={path:'memo.wav',revision:3,format:'flac'};
  const requests=[],messages=[];
  let receive;
  const parent={postMessage(data,to,ports=[]){
    assert.equal(to,parentOrigin);
    messages.push(data);
    receive({origin,source:frame.contentWindow,data,ports});
  }};
  for (const [k,v] of Object.entries({
    location:{hostname:'desktop.invalid',pathname:'/c/'+chat},sessionStorage:{webosParent:parentOrigin},
    window:{parent,addEventListener(type,cb){if(type==='message')receive=cb;}},
    document:{createElement:tag=>tag==='iframe'?frame:{style:{},replaceChildren(){}}}
  })) {
    const old=Object.getOwnPropertyDescriptor(globalThis,k);
    Object.defineProperty(globalThis,k,{configurable:true,value:v});
    t.after(()=>old?Object.defineProperty(globalThis,k,old):delete globalThis[k]);
  }
  const view=mount({
    session:()=>session,signal:owner.signal,w:{ownerSub:'owner'},
    storage:{signedInSubject:()=>'owner',accountFileContext:async()=>({
      valid:()=>true, files:{request:async()=>({origin,ticket:'x'.repeat(43)})}
    })},
    assistantCommands(){
      if (dispatch) return dispatch;
      return async (action,request,ctx)=>{
        assert.equal(ctx.conversionConsent,1);
        if (action==='list') {
          const id=crypto.randomUUID();
          const digest=createHash('sha256').update(id+'\0'+args.path).digest('hex');
          return {id,commands:[{id:'review-convert',appId:'files',windowId:'2'}],
            conversionConsent:1,convertOffers:[{index:0,revision:3,digest}]};
        }
        return new Promise(finish=>requests.push({signal:ctx.signal,finish}));
      };
    }
  });
  await view.ready;
  receive({origin,source:frame.contentWindow,data:'open-webui-ready',ports:[]});
  function offer(){
    const turn=token(),message=crypto.randomUUID();
    const conversion={version:1,turn,chat,message};
    const base={chat_id:chat,message_id:message};
    const data={origin:parentOrigin,session_id:socket.id,conversion};
    const rpc=(action,extra={},changes={})=>new Promise(resolve=>{
      const event={...base,data:{type:'webos:commands',data:{...data,action,request:{turn,...extra},...changes}}};
      assert.equal(receiveConversion(event,resolve,()=>state),true);
    });
    const native={...base,data:{type:'confirmation',data:{...data,interaction_id:token(),
      tool_call:{name:'webos_files_review_convert',arguments:args}}}};
    return {turn,message,rpc,native,base};
  }
  return {chat,state,socket,offer,messages,requests,args,owner};
}

test('socket generation, exact snapshot, Stop, navigation, late response and replay',async t=>{
  const {offer,state,chat,socket,messages,requests,args}=await setup(t);
  for(const cause of ['stop','server','withdraw','disconnect','navigate','success']) {
    const {message,turn,rpc,base}=offer();
    assert.equal(await rpc('list',{},{session_id:'other'}),null);
    const list=await rpc('list');
    assert.equal(list.conversionRenderer,turn);
    assert.equal(list.conversionWrapper,1);
    const ref={index:0,id:list.id};
    const request={...ref,args};
    assert.equal(await rpc('execute',{...request,index:1}),null);
    state.socket={...socket};
    assert.equal(await rpc('execute',request),null);
    state.socket=socket;
    const reply=rpc('execute',request);
    assert.equal(await rpc('execute',request),null);
    while(!requests.length)await new Promise(resolve=>setTimeout(resolve,1));
    const {signal,finish}=requests.shift();
    clearConversions({...socket});
    cancelConversionRun({...base,data:{data:{session_id:'other'}}},()=>state);
    assert.equal(signal.aborted,false);
    switch(cause){
      case 'stop':stopConversion(chat,message);break;
      case 'server':cancelConversionRun(base,()=>state);break;
      case 'withdraw':await rpc('cancel-convert',ref);break;
      case 'disconnect':clearConversions(socket);break;
      case 'navigate':clearConversions();break;
      case 'success':break;
    }
    if(cause!=='success') {
      await new Promise(resolve=>setImmediate(resolve));
      assert.equal(signal.aborted,true);
      assert.deepEqual(messages.at(-1).request,{turn,...ref});
      assert.equal(messages.at(-1).action,'cancel-convert');
    }
    finish({status:'prepared'});
    assert.deepEqual(await reply,cause==='success'?{status:'prepared'}:null);
    assert.equal(signal.aborted,true);
    assert.equal(await rpc('list'),null);
    assert.equal(await rpc('execute',request),null);
  }
});

test('native confirmation belongs to one session and closes on withdrawal',async t=>{
  const {offer,chat,socket}=await setup(t);
  for (const action of ['stop','done','socket','allow']) {
    const {native,message,rpc}=offer();
    await rpc('list');
    const answers=[];
    let dismissed=0;
    const bind=()=>bindConversionConfirmation(native,v=>answers.push(v),()=>dismissed++);
    const answer=bind();
    if(action==='stop')stopConversion(chat,message);
    if(action==='done')endConversionConfirmation(native);
    if(action==='socket')clearConversions(socket);
    answer(true);
    assert.equal(dismissed,action==='allow'?0:1);
    assert.deepEqual(answers,[action==='allow']);
    assert.equal(bind(),null);
    assert.deepEqual(answers,[action==='allow',false]);
    clearConversions();
  }
});

test('Stop before list and cancellation while waiting for the first saved URL',async t=>{
  const {offer,state,chat,messages}=await setup(t);
  const first=offer();
  stopConversion(chat,first.message);
  assert.equal(await first.rpc('list'),null);
  state.chat=null;
  const next=offer();
  const waiting=next.rpc('list');
  cancelConversionRun(next.base,()=>state);
  state.chat=chat;
  assert.equal(await waiting,null);
  assert.equal(await next.rpc('list'),null);
  assert.equal(messages.length,0);
  const last=offer();
  assert.equal((await last.rpc('list')).conversionRenderer,last.turn);
  clearConversions();
});

test('guarded editor review survives unrelated Stop, closes on exact Stop, and checks the mounted target before delivery',async t=>{
  const pending=[];
  let live=true;
  const {chat,state,socket,owner}=await setup(t, async(action,request,ctx)=>{
    if(!ctx.guardSignal)return 'unguarded';
    ctx.guardReady=()=>live&&!ctx.guardSignal.aborted;
    if(action==='list')return {id:token(),documentConsent:1,commands:[{appId:'calculator'},{appId:'image-editor',id:'inspect-size-v1'}]};
    return new Promise(resolve=>pending.push({guard:ctx.guardSignal,ordinary:ctx.signal,resolve}));
  });
  t.after(()=>{clearConversions();owner.abort();});
  const previous=crypto.randomUUID();
  for(const mode of ['stop','cancel','socket','navigation','changed','success']){
    const message_id=crypto.randomUUID(), turn=token();
    const rpc=(action,fields={})=>new Promise(resolve=>{
      const request={turn,...fields};
      const data={origin:parentOrigin,session_id:socket.id,action,request,review:turn};
      const event={chat_id:chat,message_id,data:{type:'webos:commands',data}};
      const review=editorReview(event,()=>state);
      const {port1,port2}=new MessageChannel();
      port1.onmessage=({data})=>{
        port1.close();
        resolve(review?review.finish(data):data);
      };
      window.parent.postMessage({type:'webos:commands',request,action,thread:chat,reviewTurn:review?.turn},parentOrigin,[port2]);
    });
    const list=await rpc('list');
    assert.ok(list?.id);assert.equal(list.reviewRenderer,turn);
    assert.equal(await rpc('execute',{id:list.id,index:0,args:{}}),'unguarded');
    const result=rpc('execute',{id:list.id,index:1,args:{}});
    await new Promise(resolve=>setImmediate(resolve));
    const entry=pending.shift();
    assert.ok(entry);
    stopConversion(chat,previous);
    clearConversions({...socket});
    assert.equal(entry.guard.aborted,false);
    if(mode==='stop')stopConversion(chat,message_id);
    if(mode==='cancel')cancelConversionRun({chat_id:chat,message_id},()=>state);
    if(mode==='socket'){clearConversions(socket);socket.id=token();}
    if(mode==='navigation'){clearConversions();state.chat=crypto.randomUUID();state.chat=chat;}
    if(mode==='changed')live=false;
    assert.equal(entry.guard.aborted,!['success','changed'].includes(mode));
    assert.equal(entry.ordinary.aborted,false);
    entry.resolve('size');
    assert.equal(await result,mode==='success'?'size':null);
    live=true;
    clearConversions();
  }
});

test('guarded CAD Ask and Stop bind to one mounted chat, message and native socket',async t=>{
  const {chat,state,socket,owner}=await setup(t);
  t.after(()=>{clearConversions();owner.abort();});
  const commands=[{appId:'replicad',id:'inspect',description:'PRIVATE'},
    {appId:'replicad',id:'inspect-model-v2'}, {appId:'files',id:'inspect-folder'}];
  for(const mode of ['legacy','stop','disconnect','deny','approve','cancel-review']){
    const message_id=crypto.randomUUID(),turn=token(),id=token();
    const data={review:turn,session_id:socket.id,origin:parentOrigin,action:'list',request:{turn}};
    const event={chat_id:chat,message_id,data:{type:'webos:commands',data}};
    const review=editorReview(event,()=>state);
    const list=review.finish({id,commands,documentConsent:1,reviewWrapper:mode==='legacy'?null:turn});
    assert.equal(list.commands[2].id,'inspect-folder');
    assert.ok(!JSON.stringify(list).includes('PRIVATE'));
    assert.equal(filterReviewList(list).commands[1].id,'');
    const ask={...event,data:{type:'confirmation',data:{session_id:socket.id,review:turn,index:1,
      interaction_id:token(),tool_call:{name:'inspect-model-v2'}}}};
    const replies=[];
    const confirm=bindReviewConfirmation(ask,x=>replies.push(x),()=>{});
    if(mode==='legacy'){assert.equal(confirm,null);assert.deepEqual(replies,[false]);continue;}
    assert.match(confirm.question,/dimensions/);
    if(mode==='stop')stopConversion(chat,message_id);
    if(mode==='disconnect'){clearConversions(socket);socket.id=token();}
    if(mode==='cancel-review')editorReview({...event,data:{data:{...data,action:mode}}},()=>state);
    confirm.answer(mode!=='deny');
    confirm.answer(true);
    assert.deepEqual(replies,[mode==='approve']);
    clearConversions();
    assert.equal(editorReview(event,()=>state),undefined);
  }
});

test('withdrawal clears the inspected model and an old generation cannot re-offer it',async t=>{
  let cleared=0;
  const {chat,state,socket,owner}=await setup(t,async(action,request,ctx)=>{
    ctx.guardReady=()=>!ctx.guardSignal.aborted;
    if(action==='list')return {id:token(),documentConsent:1,commands:[
      {appId:'replicad',id:'inspect-model-v2'},{appId:'replicad',id:'set-parameters-v2'}]};
    ctx.clearModelReview=()=>{cleared++};
    return {revision:1,dirty:false};
  });
  t.after(()=>{clearConversions();owner.abort();});
  const message_id=token(),turn=token();
  const packet=(action,request)=>({chat_id:chat,message_id,data:{type:'webos:commands',
    data:{action,review:request.turn,session_id:socket.id,origin:parentOrigin,request}}});
  const rpc=(action,request)=>new Promise(resolve=>{
    const review=editorReview(packet(action,request),()=>state);
    assert.ok(review);
    const {port1,port2}=new MessageChannel();
    review.pending(()=>{port1.close();resolve(null);});
    port1.onmessage=({data})=>{port1.close();resolve(review.finish(data));};
    window.parent.postMessage({type:'webos:commands',request,action,thread:chat,reviewTurn:turn},parentOrigin,[port2]);
  });
  const list=await rpc('list',{turn});
  assert.equal((await rpc('execute',{turn,id:list.id,index:0,args:{}})).revision,1);
  assert.equal(cleared,0);
  clearConversions(socket);
  assert.equal(cleared,1);
  assert.equal(editorReview(packet('execute',{turn,id:list.id,index:1,args:{}}),()=>state),undefined);
  assert.equal(editorReview(packet('list',{turn:token()}),()=>state),undefined);
});

// Exercise the renderer's socket checks and the mounted wrapper together. Only
// the Desktop command registry is synthetic. It never opens a real document.
async function craftFixture(t) {
  t.after(()=>clearConversions());
  const editor={windowId:'42',available:true,executions:[],live:true};
  const mounted=await setup(t,async(action,request,ctx)=>{
    const windowId=editor.windowId;
    if(ctx.guardSignal && !editor.legacy)
      ctx.guardReady=()=>editor.available && editor.windowId===windowId && !ctx.guardSignal.aborted;
    if(action==='list'){
      editor.signal=ctx.guardSignal;
      if(editor.program)return {id:token(),documentConsent:1,craftConsent:1,
        programConsent:editor.permission,...(editor.live&&{craftLive:editor.indices??[0,1]}),
        commands:editor.program.map((id,i)=>({id,appId:editor.app,windowId:i&&editor.second||windowId}))};
      return {id:token(),documentConsent:1,craftConsent:editor.consent??1,
        ...(editor.live && {craftLive:editor.indices??[1,3]}),commands:[
          {appId:'calculator',windowId:'5',id:'calculate'},
          {appId:'pdfcraft',windowId,id:'pdf-go-to-page'},
          {appId:'pdfcraft',windowId,id:'grid-set-cell',description:'hidden legacy command'},
          {appId:'pdfcraft',windowId:editor.secondWindow??windowId,id:'pdf-rotate-page'}
        ]};
    }
    if(!ctx.guardSignal || ctx.guardSignal!==editor.signal || ctx.guardSignal.aborted)return null;
    editor.executions.push(request);
    if(editor.wait)await editor.wait;
    return {page:2,pages:3,rotation:request.index===3?90:0,dirty:request.index===3};
  });
  const {chat,socket,state,owner}=mounted;
  t.after(()=>owner.abort());
  function turnFixture(){
    const turn=token(),message_id=crypto.randomUUID();
    const event=(action,fields={},extra={})=>({chat_id:chat,message_id,user_id:state.user,
      data:{type:'webos:commands',data:{action,session_id:socket.id,origin:parentOrigin,review:turn,request:{turn,...fields},...extra}}});
    // Same one-use MessagePort handshake as +layout.svelte. A rejected list
    // may still discover ordinary tools, but never an unreviewed Craft command.
    const rpc=async(action,fields={},extra={})=>{
      const packet=event(action,fields,extra), data=packet.data.data;
      const handle=editorReview(packet,()=>state);
      if(action==='cancel-review'||(data.review&&!handle&&action!=='list'))return null;
      return new Promise(resolve=>{
        const {port1,port2}=new MessageChannel();
        const finish=result=>{
          port1.close();
          resolve(handle?handle.finish(result):action==='list'?filterReviewList(result):result);
        };
        handle?.pending(()=>finish(null));
        port1.onmessage=e=>finish(e.data);
        window.parent.postMessage({type:'webos:commands',thread:chat,action,request:data.request,
          reviewTurn:handle?.turn},parentOrigin,[port2]);
      });
    };
    const ask=(index,name,reply)=>bindReviewConfirmation({chat_id:chat,message_id,data:{type:'confirmation',
      data:{review:turn,session_id:socket.id,interaction_id:token(),index,tool_call:{name,arguments:{}}}}},reply,()=>{});
    return {turn,message_id,rpc,ask,event};
  }
  return {...mounted,editor,turnFixture};
}

test('program control requires a live selection in the wrapper and renderer',async t=>{
  const {editor,turnFixture}=await craftFixture(t);
  for(const [app,program,field] of [
    ['notebook',['notebook-write','notebook-output'],'source'],
    ['terminal-arm64',['terminal-send','terminal-read'],'text']
  ]){
    for(const change of [{permission:undefined},{permission:true},{indices:[0,0]},{indices:[0,'1']},
                         {second:'77'},{app:'terminal'},{app:'linux-x11-arm64'}]){
      Object.assign(editor,{app,program,permission:1,live:true,indices:undefined,second:undefined},change);
      assert.equal(await turnFixture().rpc('list'),null);
    }
    Object.assign(editor,{app,program,permission:1,live:false,indices:undefined,second:undefined});
    const ordinary=await turnFixture().rpc('list');
    assert.equal(ordinary.craftRenderer,undefined);
    assert.equal(ordinary.commands[0].id,'');
    editor.live=true;
    const {turn,rpc,ask}=turnFixture(),list=await rpc('list');
    assert.equal(list.programConsent,1);
    for(const key of ['craftWrapper','craftRenderer','reviewWrapper','reviewRenderer'])assert.equal(list[key],turn);
    let accepted=true;
    assert.equal(ask(0,program[0],value=>{accepted=value;}),null);
    assert.equal(accepted,false);
    const first={id:list.id,index:0,args:{[field]:'hello'},craftStep:1};
    assert.equal(await rpc('execute',{...first,craftStep:2}),null);
    assert.ok(await rpc('execute',first));
    assert.equal(await rpc('execute',first),null);
    assert.ok(await rpc('execute',{id:list.id,index:1,args:{},craftStep:2}));
  }
  assert.equal(editor.executions.length,4);
});

test('live Craft shares a six-step sequence across commands on the selected window and rejects skipped or repeated steps',async t=>{
  const {editor,turnFixture,state}=await craftFixture(t);
  const {rpc,turn,event}=turnFixture();
  const list=await rpc('list');
  for(const tag of ['reviewWrapper','reviewRenderer','craftWrapper','craftRenderer'])assert.equal(list[tag],turn);
  assert.deepEqual(list.craftLive,[1,3]);
  assert.deepEqual(list.commands.map(c=>[c.id,c.windowId]),[
    ['calculate','5'],['pdf-go-to-page','42'],['',''],['pdf-rotate-page','42']]);
  assert.ok(!JSON.stringify(list).includes('hidden legacy'));
  const request={id:list.id,index:1,args:{page:2},craftStep:1};
  for(const invalid of [{craftStep:undefined},{craftStep:'1'},{craftStep:2},{id:'other'},{index:2},{index:0}])
    assert.equal(await rpc('execute',{...request,...invalid}),null);
  assert.equal(await rpc('execute',request,{session_id:token()}),null);
  assert.equal(editorReview({...event('execute',request),message_id:token()},()=>state),undefined);
  for(let craftStep=1;craftStep<=6;craftStep++){
    const rotate=craftStep%2===0;
    const step={...request,craftStep,index:rotate?3:1,args:rotate?{page:2,direction:'right'}:request.args};
    assert.equal((await rpc('execute',step)).dirty,rotate);
    assert.equal(await rpc('execute',step),null);
  }
  assert.equal(await rpc('execute',{...request,craftStep:7}),null);
  assert.deepEqual(editor.executions.map(c=>[c.index,c.craftStep]),[[1,1],[3,2],[1,3],[3,4],[1,5],[3,6]]);
});

test('ordinary Craft review matches the exact native question and permits no live steps or repeated execution',async t=>{
  const {editor,turnFixture}=await craftFixture(t);
  editor.live=false;
  const {rpc,ask}=turnFixture();
  const list=await rpc('list'), replies=[];
  assert.equal(list.craftLive,undefined);
  assert.equal(ask(3,'pdf-go-to-page',answer=>replies.push(answer)),null);
  const review=ask(3,'pdf-rotate-page',answer=>replies.push(answer));
  assert.match(review.question,/rotation.*PdfCraft/);
  review.answer(true);
  assert.deepEqual(replies,[false,true]);
  const request={id:list.id,index:3,args:{page:2,direction:'left'}};
  assert.equal(await rpc('execute',{...request,craftStep:1}),null);
  assert.equal((await rpc('execute',request)).rotation,90);
  assert.equal(await rpc('execute',request),null);
  assert.equal(editor.executions.length,1);
});

test('Craft commands are redacted on old clients, missing tags and withdrawal before discovery',async t=>{
  const {editor,turnFixture,chat,state}=await craftFixture(t);
  editor.live=false;
  for(const mode of ['old','consent','tag','stop','withdraw','wrapper']){
    const {rpc,message_id,event,turn}=turnFixture();
    editor.legacy=mode==='old';
    editor.consent=mode==='consent'?0:1;
    if(mode==='stop')stopConversion(chat,message_id);
    if(mode==='withdraw')await rpc('cancel-review');
    const list=mode==='wrapper'?editorReview(event('list'),()=>state).finish({
      id:token(),reviewWrapper:turn,documentConsent:1,craftConsent:1,
      commands:[{appId:'calculator',id:'calculate'},{appId:'pdfcraft',id:'pdf-go-to-page',windowId:'42'}]
    }):await rpc('list',{},mode==='tag'?{review:undefined}:{});
    assert.equal(list?.commands[0].id,'calculate',mode);
    assert.equal(list.commands[1].id,'',mode);
    assert.equal(list.craftRenderer,undefined,mode);
    assert.equal(await rpc('execute',{id:list.id,index:1,args:{page:2},craftStep:1}),null);
  }
  assert.deepEqual(editor.executions,[]);
});

test('malformed live selections cannot fall back to an unrelated app',async t=>{
  const {editor,turnFixture}=await craftFixture(t);
  for(const indices of [[],[1,1],[1,0],[2],[3,55],['3'],true]){
    editor.indices=indices;
    assert.equal(await turnFixture().rpc('list'),null);
  }
  editor.indices=[1,3];
  editor.secondWindow='99';
  assert.equal(await turnFixture().rpc('list'),null);
  editor.secondWindow='42';
  editor.consent=0;
  assert.equal(await turnFixture().rpc('list'),null);
  assert.deepEqual(editor.executions,[]);
});

test('Stop, navigation, withdrawal, revocation and replacement suppress an outstanding live Craft response',async t=>{
  const {editor,turnFixture,chat,socket}=await craftFixture(t);
  for(const mode of ['stop','navigate','withdraw','revoke','replace','socket']){
    editor.available=true;
    const {rpc,message_id}=turnFixture();
    const list=await rpc('list');
    const request={id:list.id,index:1,args:{page:2},craftStep:1};
    const pending=Promise.withResolvers();
    editor.wait=pending.promise;
    const reply=rpc('execute',request);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(editor.executions.at(-1).id,list.id);
    assert.equal(await rpc('execute',{...request,craftStep:2}),null);
    if(mode==='stop')stopConversion(chat,message_id);
    if(mode==='navigate')window.parent.postMessage('webos:thread-changed',parentOrigin);
    if(mode==='withdraw')await rpc('cancel-review');
    if(mode==='revoke')editor.available=false;
    if(mode==='replace')editor.windowId='43';
    if(mode==='socket')clearConversions(socket);
    pending.resolve();
    assert.equal(await reply,null,mode);
    assert.equal(await rpc('execute',{...request,craftStep:2}),null,mode);
  }
  assert.equal(editor.executions.length,6);
});

test('the wrapper itself checks live sequence and thread independently of the renderer helper',async t=>{
  const {chat,editor,turnFixture}=await craftFixture(t);
  const {rpc,turn}=turnFixture();
  const list=await rpc('list');
  const send=(changes={},thread=chat)=>new Promise(resolve=>{
    const {port1,port2}=new MessageChannel();
    port1.onmessage=e=>{port1.close();resolve(e.data);};
    window.parent.postMessage({type:'webos:commands',thread,action:'execute',reviewTurn:turn,
      request:{turn,id:list.id,index:1,craftStep:1,args:{page:2},...changes}},parentOrigin,[port2]);
  });
  assert.equal(await send({},crypto.randomUUID()),null);
  for(const invalid of [{index:2},{id:token()},{turn:token()},{craftStep:2}])
    assert.equal(await send(invalid),null);
  assert.equal((await send()).page,2);
  assert.equal(await send(),null);
  assert.equal((await send({craftStep:2})).page,2);
  await rpc('cancel-review');
  assert.equal(await send({craftStep:3}),null);
  assert.equal(editor.executions.length,2);
});

test('legacy Open WebUI dispatcher cannot present Craft commands as generic app tools',async()=>{
  const registry={list:()=>[
    {appId:'wordcraft',windowId:'1',id:'insert-text'},
    {appId:'gridcraft',windowId:'2',id:'grid-set-cell'},
    {appId:'pdfcraft',windowId:'3',id:'pdf-go-to-page'},
    {appId:'calculator',windowId:'4',id:'calculate'}
  ]};
  const dispatch=desktopCommands(registry,()=>true,()=>assert.fail('No confirmation expected'));
  const list=await dispatch('list',{},{});
  assert.deepEqual(list.commands.map(c=>c.appId),['calculator']);
});

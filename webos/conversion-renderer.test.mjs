import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mount} from './app.mjs';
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

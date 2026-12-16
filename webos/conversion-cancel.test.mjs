import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {conversionCommands,desktopCommands} from './app.mjs';

async function fixture() {
  const owner = new AbortController();
  const context = {version:0,thread:crypto.randomUUID(),turn:'a'.repeat(32),conversionRenderer:'a'.repeat(32),signal:owner.signal};
  const id=crypto.randomUUID();
  const args={path:'Music/tone.wav',revision:22,format:'flac'};
  const proof={index:1,revision:22,digest:createHash('sha256').update(id+'\0'+args.path).digest('hex')};
  const snapshot={id,commands:[{id:'inspect-folder',appId:'files',windowId:'3'},
    {id:'review-convert',appId:'files',windowId:'3'}],conversionConsent:1,convertOffers:[proof]};
  const calls=[];
  let finish, entered;
  const started=new Promise(resolve=>{entered=resolve;});
  const dispatch=conversionCommands(async (action,request,ctx)=>{
    if (action==='list') {
      assert.equal(ctx.conversionConsent,1);
      return snapshot;
    }
    calls.push(ctx);
    if(request.index===0)return {ordinary:true};
    entered(ctx);
    return new Promise(resolve=>{finish=resolve;});
  });
  const identity={id,turn:context.turn,index:1};
  const request={...identity,args};
  const listed=await dispatch('list',{turn:context.turn},context);
  assert.deepEqual(listed,{...snapshot,conversionWrapper:1});
  const cancel=(req=identity,ctx=context)=>dispatch('cancel-convert',req,ctx);
  const execute=(req=request,ctx=context)=>dispatch('execute',req,ctx);
  return {started,execute,cancel,context,owner,identity,request,calls,finish:()=>finish({status:'prepared'})};
}

test('withdrawal affects only the live offer and no stale or duplicate execution',async()=>{
  const f=await fixture();
  const pending=f.execute(), ctx=await f.started;
  assert.equal(ctx.conversionConsent,1);
  assert.notEqual(ctx.signal,f.context.signal);
  await f.execute();
  await f.cancel({...f.identity,index:0});
  await f.cancel({...f.identity,turn:'b'.repeat(32)});
  await f.cancel(f.identity,{...f.context,version:1});
  await f.cancel(f.identity,{...f.context,thread:'other'});
  assert.equal(ctx.signal.aborted,false);
  await f.cancel();
  assert.equal(ctx.signal.aborted,true);
  f.finish();
  assert.equal(await pending,null);
  await f.execute();
  assert.equal(f.calls.length,1);
});
test('navigation revokes pending work and a successful handoff aborts its one-shot authority',async()=>{
  for (const stale of [true,false]){
    const f=await fixture();
    const pending=f.execute(), ctx=await f.started;
    if(stale)f.owner.abort();
    f.finish();
    assert.deepEqual(await pending,stale?null:{status:'prepared'});
    assert.equal(ctx.signal.aborted,true);
    assert.equal(f.context.signal.aborted,stale);
  }
});
test('early cancellation, wrong path, revision, extra arguments and stale thread cannot dispatch',async()=>{
  for (const change of [null,{path:'other.wav'},{revision:23},{format:'wav'},{args:[]}]){
    const f=await fixture();
    assert.deepEqual(await f.execute({...f.request,index:0}),{ordinary:true});
    assert.equal(f.calls[0].conversionConsent,undefined);
    if (!change)await f.cancel();
    assert.equal(await f.execute({...f.request,args:{...f.request.args,...change}}),null);
    assert.equal(f.calls.length,1);
  }
});
test('legacy adapter never offers generic conversion',async()=>{
  const dispatch=desktopCommands({list:()=>[{appId:'files',id:'review-convert'}]},()=>true);
  assert.equal(await dispatch('list',{},{}),null);
});

test('only saved lists get consent and other mixed window actions retain their indexes',async()=>{
  const ctx={turn:'c'.repeat(32),version:1,signal:new AbortController().signal};
  const request={turn:ctx.turn};
  const saved=crypto.randomUUID();
  const id=crypto.randomUUID();
  const actions=[];
  const commands=[{id:'inspect-folder',appId:'files'},{id:'review-convert',appId:'files',windowId:'2'},
    {id:'inspect-document',appId:'text'},{id:'calculate',appId:'calculator'}];
  const run=conversionCommands(async(action,req,context)=>{
    if(action==='list') {
      if(context.thread!==saved){
        assert.equal(context.conversionConsent,undefined);
        return {commands:[commands[3]]};
      }
      assert.equal(context.conversionConsent,1);
      return {commands,id,conversionConsent:1,convertOffers:[{index:1,revision:4,digest:'a'.repeat(64)}]};
    }
    assert.equal(context.conversionConsent,undefined);
    actions.push(req.index);
  });
  assert.deepEqual(await run('list',request,{...ctx,thread:'temporary:1'}),{commands:[commands[3]]});
  const owner=new AbortController();
  const session={...ctx,thread:saved,conversionRenderer:ctx.turn,signal:owner.signal};
  assert.equal((await run('list',request,session)).conversionWrapper,1);
  for(const index of [0,2,3]) await run('execute',{...request,id,index,args:{}},session);
  owner.abort();
  assert.deepEqual(actions,[0,2,3]);
});

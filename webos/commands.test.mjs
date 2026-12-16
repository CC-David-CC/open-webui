import assert from 'node:assert/strict';
import test from 'node:test';
import {desktopCommands} from './app.mjs';

test('only open commands execute, with the captured document and session', async () => {
  let valid=true;
  let entries=[], calls=[];
  const item={appId:'text',windowId:'2',id:'inspect',documentToken:'A'};
  const rpc=desktopCommands({
    list:()=>entries,
    execute:async input=>{calls.push(input);return 42;}
  },()=>valid,()=>true);
  assert.equal(await rpc('list'),null);
  entries=[item];
  const snapshot=await rpc('list');
  assert.equal(snapshot.commands[0].documentToken,undefined);
  const call=()=>rpc('execute',{id:snapshot.id,index:0,args:{}});
  assert.equal(await call(),42);
  assert.deepEqual(calls,[{windowId:'2',command:'inspect',expectedDocumentToken:'A',args:{}}]);
  entries=[{...item,documentToken:'B'}];
  assert.match((await call()).error,/changed/);
  entries=[];
  assert.match((await call()).error,/closed/);
  entries=[item];
  valid=false;
  assert.equal(await call(),null);
  assert.equal(calls.length,1);
});

function fixture(confirm) {
  const item = {appId:'calculator',windowId:'2',id:'calculate',documentToken:'private'};
  const calls = [];
  const registry = {
    list:()=>[item],
    execute:async input=>{calls.push(input);return {answer:42};}
  };
  let valid=true;
  const rpc=desktopCommands(registry,()=>valid,confirm);
  return {item,calls,registry,rpc,end:()=>{valid=false;}};
}

test('every invocation requires its own trusted approval from the desktop', async () => {
  const prompts=[];
  const {rpc,calls}=fixture(async (message,options)=>{
    prompts.push({message,options});
    return prompts.length===2;
  });
  const {id}=await rpc('list');
  for (const [i,flag] of [{},{confirm:false},{confirm:true}].entries()) {
    const result=await rpc('execute',{id,index:0,args:{expression:'6*7'},...flag});
    if (i===1) assert.deepEqual(result,{answer:42});
    else assert.match(result.error,/not approved/);
  }
  assert.equal(calls.length,1);
  assert.equal(prompts.length,3);
  for (const {message,options} of prompts) {
    assert.match(message,/calculate.*calculator.*2/);
    assert.doesNotMatch(message,/private/);
    assert.equal(options.requireTrustedClick,true);
    assert.deepEqual(options.items,['{"expression":"6*7"}']);
  }
});

test('missing, failed or non-boolean approval fails closed', async () => {
  for (const confirm of [undefined,()=>Promise.reject(Error('unavailable')),()=>1,()=>false]) {
    const {rpc,calls}=fixture(confirm);
    const {id}=await rpc('list');
    assert.match((await rpc('execute',{id,index:0,args:{}})).error,/not approved/);
    assert.equal(calls.length,0);
  }
});

test('invalid commands, arguments and changed documents never reach the dialog', async () => {
  let dialogs=0;
  const {rpc,item,calls}=fixture(()=>{dialogs++;return true;});
  const {id}=await rpc('list');
  const cyclic={};cyclic.self=cyclic;
  for(const args of [undefined,null,42,'Hi',[],cyclic,{text:'x'.repeat(2001)}]){
    assert.ok((await rpc('execute',{id,index:0,args})).error);
  }
  assert.ok((await rpc('execute',{id,index:3,args:{}})).error);
  item.documentToken='other';
  assert.match((await rpc('execute',{id,index:0,args:{}})).error,/changed/);
  assert.equal(dialogs,0);
  assert.equal(calls.length,0);
});

test('only the displayed arguments are dispatched, and only to a still-current target', async () => {
  for(const change of ['args','target','session']) {
    let approve;
    const {rpc,item,calls,end}=fixture(()=>new Promise(resolve=>{approve=resolve;}));
    const {id}=await rpc('list');
    const args={nested:{text:'shown'}};
    const result=rpc('execute',{id,index:0,args});
    if(change==='args')args.nested.text='different';
    if(change==='target')item.documentToken='replaced';
    if(change==='session')end();
    approve(true);
    const reply=await result;
    if(change==='args'){
      assert.equal(calls.length,1);
      assert.deepEqual(calls[0].args,{nested:{text:'shown'}});
    } else {
      assert.equal(calls.length,0);
      if(change==='session')assert.equal(reply,null);
      else assert.match(reply.error,/changed/);
    }
  }
});

test('a result or failure cannot cross a session change', async () => {
  for (const failure of [true,false]) {
    const {rpc,registry,end}=fixture(()=>true);
    registry.execute=async()=>{end();if(failure)throw Error('private');return {text:'private'};};
    const {id}=await rpc('list');
    assert.equal(await rpc('execute',{id,index:0,args:{}}),null);
  }
});

test('automatic calculator grants expire on thread switch, revocation and during execution', async () => {
  let key='chat-a/1', count=0, calculator=false;
  const rpc=desktopCommands({
    list:()=>[{appId:'calculator',windowId:'1',id:'calculate'},{appId:'files',windowId:'2',id:'inspect-folder'}],
    execute:async()=>{count++; if(count===2)key='chat-b/3';return 42;}
  },()=>true,()=>{throw Error('Unexpected confirmation');},async()=>({key,calculator}));
  assert.equal(await rpc('list'),null);
  calculator=true;
  const list=await rpc('list');
  assert.equal(list.commands.length,1);
  const run=({id})=>rpc('execute',{id,index:0,args:{expression:'6*7'}});
  assert.equal(await run(list),42);
  key='chat-a/2';
  assert.notEqual(await run(list),42);
  key='chat-b/2';
  assert.notEqual(await run(list),42);
  assert.equal(count,1);
  assert.equal(await run(await rpc('list')),null);
});

test('revocation during confirmation prevents dispatch and revocation while running suppresses delivery', async () => {
  for (const stage of ['approval', 'result']) {
    let revision=1, calls=0;
    const revoke=()=>{revision++;};
    const rpc=desktopCommands({
      list:()=>[{appId:'text',windowId:'1',id:'inspect',documentToken:'original'}],
      execute:async()=>{calls++; revoke(); return 'private';}
    },()=>true,async()=>{if(stage==='approval')revoke();return true;},
    async()=>({key:'thread/'+revision,applications:revision===1}));
    const {id}=await rpc('list');
    const result=await rpc('execute',{id,index:0,args:{}});
    assert.equal(calls,stage==='approval'?0:1);
    if(stage==='result')assert.equal(result,null);
    else assert.ok(result.error);
    assert.equal(await rpc('list'),null);
  }
});

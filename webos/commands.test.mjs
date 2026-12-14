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
  },()=>valid);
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

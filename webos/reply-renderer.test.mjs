import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { webosReply } from '../src/lib/utils/webosReply.js';

const part = text => ({ type: 'output_text', text });
const answer = (...segments) => ({ type: 'message', role: 'assistant', content: segments.map(part) });
const text = item => item.content.map(p => p.text).join('');
const view = (content, more = {}) => webosReply({ content, done: true, ...more }, true).content;

test('only WebOS replies or explicit sources opt in, including an empty source array', () => {
  const message = { content: '<think>work</think>A [[memory]]', output: [answer('[[raw]]')] };
  assert.equal(webosReply(message, false), message);
  const explicit = webosReply({ ...message, webosSources: [] }, false);
  assert.equal(explicit.content, 'A (unverified source)');
  assert.equal(text(explicit.output[0]), '(unverified source)');
  assert.deepEqual(webosReply(message, true), explicit);
});

test('parent indicator covers historical replies without source metadata', t => {
  const old = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  t.after(() => old ? Object.defineProperty(globalThis, 'sessionStorage', old) : delete globalThis.sessionStorage);
  Object.defineProperty(globalThis, 'sessionStorage', {configurable:true, value:{webosParent:'https://desktop.invalid'}});
  assert.equal(webosReply({content:'A [[secret.md]]'}).content, 'A (unverified source)');
});

test('mixed reasoning, orphan close, nested and incomplete tags do not leak literal thoughts', () => {
  assert.equal(view('A<think>SECRET\n<THiNk>MORE</think></think>B'), 'AB');
  assert.equal(view('A</think>B'), 'AB');
  assert.equal(view('A<think>SECRET'), 'A');
  assert.equal(view('A<thi', {done:false}), 'A');
  assert.equal(view('A</thin', {done:false}), 'A');
  assert.equal(view('A<think>SECRET</th', {done:false}), 'A');
  assert.equal(view('A [[unverified]', {done:false}), 'A ');
  assert.equal(view('A <thing> examples'), 'A <thing> examples');
});

test('normalizes split segments for display and Copy without editing saved objects', () => {
  const reasoning = { type:'reasoning', content:[part('Provider reasoning')] };
  const tool = { type:'function_call_output', output:[part('[[tool]]')] };
  const image = { type:'input_image', image_url:'fixture' };
  const item = answer('<thi','nk>HIDDEN</th','ink>LABEL [[o','k]] [[memory]]');
  item.content.push(image);
  const message = { done:true, content:'LABEL', webosSources:[{label:'other',line:2},{label:'ok',line:9}],
    output:[reasoning,tool,item] };
  const saved = structuredClone(message);
  const result = webosReply(message);
  assert.equal(text(result.output[2]), 'LABEL (Source 2) (unverified source)');
  assert.equal(result.output[2].content.at(-1), image);
  assert.equal(result.output[0], reasoning);
  assert.equal(result.output[1], tool);
  assert.deepEqual(message, saved);
  const component = readFileSync(new URL('../src/lib/components/chat/Messages/ResponseMessage.svelte', import.meta.url),'utf8');
  assert.match(component, /getOutputText\(replyView.output\) \|\| removeAllDetails\(replyView.content/);
  assert.match(component, /copyToClipboard\(visibleResponseContent\)/);
  const chat = readFileSync(new URL('../src/lib/components/chat/Chat.svelte', import.meta.url),'utf8');
  assert.match(chat, /const visibleContent = visibleMessageText\(message\);/);
  assert.match(chat, /copyToClipboard\(visibleContent\)/);
});

test('alternate reasoning tags never replace visible answer text', () => {
  assert.equal(view('A<thinking>hide</thinking>B<reasoning>hide too</reasoning>C'),'ABC');
  assert.equal(view('Measure: a < b, a > 0.'),'Measure: a < b, a > 0.');
  for (const [open, close] of [
    ['<think >','</think >'], ['<thought>','</thought>'], ['<Reason>','</Reason>'],
    ['<think duration="5">','</think>'], ['<|begin_of_thought|>', '<|end_of_thought|>'],
    ['◁think▷', '◁/think▷']
  ]) {
    const raw = open + 'private' + close + 'Answer';
    for (let i = 1; i <= raw.length; i++) {
      const partial = view(raw.slice(0,i), { done: i === raw.length });
      assert.ok('Answer'.startsWith(partial), 'wrong partial text at '+open+' '+i);
    }
    assert.equal(view(raw), 'Answer');
    assert.equal(view('`unpaired\n'+raw), '`unpaired\nAnswer');
  }
});

test('code examples are preserved while citations outside code must match exact labels', () => {
  const code = ['`<think>secret</think> [[ok]]`','```xml','<think>example</think> [[unknown]]','```',
    '~~~','[[ok]]','~~~','``literal ` [[ok]]``'].join('\n');
  assert.equal(view(code+'\n[[ok]] [[OK]]',{webosSources:[{label:'ok',line:1}]}),
    code+'\n(Source 1) (unverified source)');
});

test('reasoning can continue between separate message items and across output snapshots', () => {
  const raw = ['<thi','nk>HIDDEN','</thi','nk>A [[file',']]'];
  for(let i=1;i<=raw.length;i++){
    const parts=raw.slice(0,i);
    const out=webosReply({content:parts.join(''),output:[answer(...parts)],done:i===raw.length},true);
    assert.equal(out.content,text(out.output[0]));
    assert.doesNotMatch(out.content,/HIDDEN|<\/?thi|\[\[/);
  }
  const result=webosReply({output:[answer('A<think>start'),answer('rest</think>B')]},true);
  assert.deepEqual(result.output.map(text),['A','B']);
});

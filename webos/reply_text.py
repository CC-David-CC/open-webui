"""Run with the Open WebUI backend interpreter. Uses a local provider stub and no accounts."""
import asyncio
import json
import os
import sys
import tempfile
from copy import deepcopy
from pathlib import Path
from types import SimpleNamespace as NS
from unittest.mock import AsyncMock, Mock, patch
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'backend'))
from open_webui.utils.webos import ReplyText


def fragments():
    examples = [
        ('<think>private</think>A [[ok]]', 'A (Source 1)'),
        ('A</think>B', 'AB'),
        ('<THINK>one<think>two</think>three</THINK>茶', '茶'),
        ('Kept<thinking>incomplete', 'Kept'),
        ('X<reasoning>hidden</reasoning>Y', 'XY'),
        ('<think >hidden</think >Answer', 'Answer'),
        ('<think duration="4">hidden</think>Answer', 'Answer'),
        ('`unmatched\n<thought>hidden</thought>A', '`unmatched\nA'),
        ('<Reason>hidden</Reason>A', 'A'),
        ('<|begin_of_thought|>hidden<|end_of_thought|>A', 'A'),
        ('◁think▷hidden◁/think▷A', 'A'),
        ('A [[memo.md]] [[OK]]', 'A (unverified source) (unverified source)'),
        ('Live [[two]]', 'Live (Source 2)'),
        ('a < b and naïve [text](https://example.invalid/) [', None),
        ('`[[ok]]` and `<think>example</think>`', None),
        ('```xml\n<think>sample</think> [[ok]]\n```', None),
        ('~~~json\n[[1, 2]]\n~~~', None),
    ]
    for text, expected in examples:
        expected = expected if expected is not None else text
        for i in range(len(text) + 1):
            reply = ReplyText(['ok', 'two'])
            before = reply.feed(text[:i])
            assert expected.startswith(before), (text, i, before)
            assert before + reply.feed(text[i:], final=True) == expected
        reply = ReplyText(['ok', 'two'])
        assert ''.join(reply.feed(c) for c in text) + reply.feed('', final=True) == expected
    live = ReplyText([])
    assert live.feed('One word ') == 'One word '
    assert live.feed('<thi') == live.feed('nk>withheld') == ''
    assert live.feed('</think>Two') == 'Two'
    assert live.feed(' [[ok]]') == ' (unverified source)'
    assert ReplyText(['ok']).feed('[[ok]]') == '(Source 1)'
    assert len(ReplyText([]).feed('[[' + 'a' * 10000)) == 10002
    for value in ('<think>unfinished', '<think>hidden</think>  '):
        data = dict(choices=[dict(message=dict(content=value))])
        assert ReplyText([]).completion(data)['choices'][0]['message']['content'] == 'The model returned no visible answer.'
        filtered = ReplyText([])
        filtered.completion(dict(choices=[dict(delta=dict(content=value, tool_calls=[dict(index=0)]))]))
        last = dict(choices=[dict(delta={}, finish_reason='tool_calls')])
        assert filtered.completion(last)['choices'][0]['delta'] == {}


async def boundaries():
    async def stream():
        yield b'data: \n'
        yield b'data: {"choices":[{"delta":{"content":"2 <"}}]}\n'
        yield b'data: [DONE]\n'

    chunks = [line async for line in ReplyText([]).stream(stream())]
    assert chunks[0] == b'data: \n' and chunks[-1] == b'data: [DONE]\n'
    assert ''.join(json.loads(line[5:])['choices'][0]['delta']['content'] for line in chunks[1:-1]) == '2 <'


class Provider:
    def __init__(self, streaming, answer=None):
        self.answer = answer
        self.status = 200
        self.headers = {'Content-Type': 'text/event-stream' if streaming else 'application/json'}
        self.content = self
        self.closed = False
        self.usage = dict(prompt_tokens=9, completion_tokens=12, total_tokens=21)

    async def json(self, **kwargs):
        message = dict(role='assistant', content=self.answer or '<think>hidden</think>A [[ok]]', reasoning_content='separate')
        return dict(choices=[dict(index=0, message=message, finish_reason='stop')], usage=self.usage)

    async def iter_chunks(self):
        def event(part, reason=None):
            return dict(choices=[dict(index=0, delta=part, finish_reason=reason)])
        frames = [event(dict(role='assistant', reasoning_content='separate'))]
        frames.extend(event(dict(content=c)) for c in self.answer or '<think>hidden</think>É [[ok]] [[bogus]]')
        if not self.answer:
            frames.append(event(dict(tool_calls=[dict(index=0, function=dict(arguments='[[argument]]'))])))
        frames.extend([event({}, 'stop' if self.answer else 'tool_calls'), dict(choices=[], usage=self.usage)])
        # Split JSON and multibyte characters at arbitrary network boundaries.
        body = b''.join(b'data: ' + json.dumps(e, ensure_ascii=False).encode() + b'\n\n' for e in frames)
        for b in body + b'data: [DONE]\n\n':
            yield bytes([b]), False

    def close(self):
        self.closed = True


async def persisted(response, body, model, request, user):
    from open_webui.utils import middleware as m, subagents

    saved, events = {}, []

    async def save(chat, message, fields, **kwargs):
        saved.update(deepcopy(fields))

    async def emit(event):
        events.append(deepcopy(event))

    ctx = dict(request=request, user=user, model=model, metadata=body['metadata'], form_data=body,
               events=[], event_emitter=emit, event_caller=AsyncMock())
    with (
        patch.object(m, 'ENABLE_FUNCTIONS', False),
        patch.object(m, 'log_model_usage', Mock()),
        patch.object(m, 'get_system_oauth_token', AsyncMock(return_value=None)),
        patch.object(m, 'save_response_stream', AsyncMock(return_value=1)),
        patch.object(m, 'append_response_stream', AsyncMock(return_value=1)),
        patch.object(m, 'clear_response_stream', AsyncMock()),
        patch.object(m, 'publish_chat_finished_event', AsyncMock()),
        patch.object(m, 'background_tasks_handler', AsyncMock()),
        patch.object(m, 'outlet_filter_handler', AsyncMock()),
        patch.object(subagents, 'has_upcoming_reply', AsyncMock(return_value=False)),
        patch.object(m.Chats, 'get_message_by_id_and_message_id', AsyncMock(return_value={})),
        patch.object(m.Chats, 'get_chat_title_by_id', AsyncMock(return_value='Test')),
        patch.object(m.Chats, 'upsert_message_to_chat_by_id_and_message_id', save),
    ):
        await m.process_chat_response(response, ctx)
    assert saved['done'] and saved['usage']['total_tokens'] == 21
    for raw in ['hidden', '[[ok]]', '[[bad]]', '<thought>']:
        assert raw not in str(events) and raw not in str(saved), raw
    return m.get_output_text(saved['output'])


async def routes():
    from open_webui.routers import openai
    from open_webui.models.chats import Chats
    from open_webui.utils import webos_session

    user = NS(id='local', role='user')
    model = dict(id='qwen-test', urlIdx=0, webos=dict(kind='worker_group', schema=1, slots=1))
    request = NS(state=NS(), app=NS(state=NS(OPENAI_MODELS={'qwen-test': model}, redis=None)))

    async def run(*, labels=None, streaming=True, interrupt=False, blank=False, answer=None):
        metadata = dict(chat_id=str(uuid4()), message_id=str(uuid4()), webos_blank=blank,
                        user_id=user.id, session_id='tab', params=dict(function_calling='native'))
        if labels is not None:
            metadata['webos_reply_labels'] = labels
        body = dict(model='qwen-test', metadata=metadata, stream=streaming, messages=[dict(role='user', content='test')])
        provider = Provider(streaming, answer)
        client = NS(request=AsyncMock(return_value=provider))
        with (
            patch.object(openai.Config, 'get', AsyncMock(return_value=True)),
            patch.object(openai.Models, 'get_model_by_id', AsyncMock(return_value=None)),
            patch.object(openai, 'get_tether_model', AsyncMock(return_value=None)),
            patch.object(openai, 'get_openai_connection', AsyncMock(return_value=('https://offline.invalid', '', {'webos': True}))),
            patch.object(openai, 'get_headers_and_cookies', AsyncMock(return_value=({}, {}))),
            patch.object(openai, 'get_session', AsyncMock(return_value=client)),
            patch.object(Chats, 'get_chat_by_id_and_user_id', AsyncMock(return_value=True)),
        ):
            response = await openai.generate_chat_completion(request, body, user)
        client.request.assert_awaited_once()
        sent = json.loads(client.request.await_args.kwargs['data'])
        assert 'metadata' not in sent and 'webos_reply_labels' not in sent
        if answer:
            return await persisted(response, body, model, request, user)
        if not streaming:
            assert response['usage'] == provider.usage and provider.closed
            assert response['choices'][0]['message']['reasoning_content'] == 'separate'
            return response['choices'][0]['message']['content']
        if interrupt:
            first = await anext(response.body_iterator)
            assert b'separate' in first
            await response.body_iterator.aclose()
            assert provider.closed
            return
        packets = [datum async for datum in response.body_iterator if datum.startswith(b'data:')]
        assert packets[-1].strip() == b'data: [DONE]' and provider.closed
        data = [json.loads(item[5:]) for item in packets[:-1]]
        assert data[-1]['usage'] == provider.usage
        deltas = [v['choices'][0]['delta'] for v in data if v['choices']]
        assert deltas[0]['reasoning_content'] == 'separate'
        assert deltas[-2]['tool_calls'][0]['function']['arguments'] == '[[argument]]'
        if labels is not None and not blank:
            assert all('hidden' not in str(delta) and '<think>' not in str(delta) for delta in deltas)
        return ''.join(d.get('content', '') for d in deltas)

    binding = webos_session.current.set(dict(uid=user.id, key='offline'))
    try:
        assert await run(labels=['ok']) == 'É (Source 1) (unverified source)'
        assert await run(labels=[]) == 'É (unverified source) (unverified source)'
        assert await run(labels=['ok'], streaming=False) == 'A (Source 1)'
        assert await run(labels=[], streaming=False) == 'A (unverified source)'
        assert await run() == await run(labels=[], blank=True) == '<think>hidden</think>É [[ok]] [[bogus]]'
        await run(labels=[], interrupt=True)
        for streaming in (True, False):
            value = await run(labels=['ok'], streaming=streaming, answer='<thought>hidden</thought>A [[ok]] [[bad]]')
            assert value == 'A (Source 1) (unverified source)'
            value = await run(labels=[], streaming=streaming, answer='<think>hidden')
            assert value == 'The model returned no visible answer.'
    finally:
        webos_session.current.reset(binding)


if __name__ == '__main__':
    fragments()
    asyncio.run(boundaries())
    with tempfile.TemporaryDirectory() as root, patch.dict(os.environ, clear=True):
        os.chdir(root)
        Path('data').mkdir()
        os.environ.update(
            HOME=root, DATA_DIR=root + '/data', STATIC_DIR=root + '/static', PYTHON_DOTENV_DISABLED='1',
            USE_SLIM_DOCKER='true', OFFLINE_MODE='true', ENABLE_DB_MIGRATIONS='false', GLOBAL_LOG_LEVEL='CRITICAL',
            WEBOS_APP_ORIGIN='https://example.invalid', WEBOS_SESSION_EXCHANGE='https://example.invalid/exchange',
            WEBUI_SECRET_KEY='offline-test-only',
        )
        asyncio.run(routes())
    print('Reply boundaries, router streaming, Stop, JSON, source validation and tool isolation passed.')

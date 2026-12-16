"""Exercise production native stream and JSON conversion through offline browser RPCs."""
import ast
import asyncio
import hashlib
import json
import os
import sys
import time
from textwrap import indent
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch
from uuid import uuid4

from blank_commands import SOURCE, commands, functions, tc


async def exercise(stream, case):
    name = 'webos_files_review_convert'
    path = 'Music/test.FLAC'
    args = dict(path=path, revision=12, format='wav')
    key = str(uuid4())
    digest = hashlib.sha256((key+'\0'+path).encode()).hexdigest()
    command = dict(appId='files', id='review-convert', windowId='1', description='PRIVATE',
                   parameters=commands._conversion_schema())
    listing = dict(id=key, commands=[command], conversionConsent=1, conversionWrapper=1,
                   convertOffers=[dict(index=0, revision=12, digest=digest)])
    message = dict(role='user', id=str(uuid4()), content='Convert Music/test.FLAC to wav.')
    stored = dict(message)
    user = SimpleNamespace(id='sample')
    metadata = dict(params=dict(function_calling='native', tool_approval_mode='full' if case=='full' else 'ask'),
                    user_message=message, user_message_id=message['id'], user_id=user.id,
                    chat_id=str(uuid4()), message_id=str(uuid4()), session_id='tab')
    stored['childrenIds'] = [metadata['message_id']]
    chat = SimpleNamespace(user_id=user.id, meta={}, current_message_id=metadata['message_id'])
    events, receipts, metered, bound = [], [], [], {}

    session = dict(uid=user.id, expires=time.monotonic()+300)
    auth = SimpleNamespace(current=SimpleNamespace(get=Mock(return_value=session)), sessions={'fixture':session})
    socket = SimpleNamespace(get_user_id_from_session_pool=AsyncMock(return_value=user.id))

    async def caller(event):
        data = event['data']
        assert data['conversion']==dict(version=1, message=metadata['message_id'], chat=metadata['chat_id'],
                                        turn=bound.setdefault('turn',data['conversion']['turn']))
        if event['type']=='confirmation':
            assert data['session_id']=='tab'
            assert data['tool_call']['name']==name and data['tool_call']['arguments']==args
            events.append('ask')
            if case=='reply':
                chat.current_message_id='another'
            if case=='stale':
                stored['content']='no'
            if case=='revoke-ask':
                auth.sessions.clear()
            if case=='stop-native':
                raise asyncio.CancelledError()
            return case!='deny'
        action = data['action']
        events.append(action)
        req = data['request']
        assert data['session_id']=='tab' and req['turn']==bound.setdefault('turn',req['turn'])
        if action=='list':
            if case=='revoke-list':
                auth.sessions.clear()
            if case=='old-renderer':
                return listing
            return dict(listing,conversionRenderer=req['turn'],conversionWrapper=None if case=='old' else 1)
        assert req['id']==key and req['index']==0
        if action=='cancel-convert':
            assert set(req)=={'id','index','turn'}
            return None
        assert action=='execute' and req['args']==args
        if case=='stop':
            raise asyncio.CancelledError()
        if case=='lost':
            raise ConnectionError()
        if case=='late':
            metadata['session_id']='other'
        if case=='logout':
            auth.sessions.clear()
        if case=='expiry':
            session['expires']=time.monotonic()-1
        if case=='replaced':
            auth.sessions['fixture']=dict(session)
        if case=='switched':
            auth.current.get.return_value=dict(session)
        if case=='socket':
            socket.get_user_id_from_session_pool.return_value=None
        if case=='foreign':
            socket.get_user_id_from_session_pool.return_value='different'
        if case=='identity':
            session['uid']='different'
        if case=='revoke-during-check':
            async def last_check(sid):
                auth.sessions.clear()
                return user.id
            socket.get_user_id_from_session_pool.side_effect=last_check
        if case=='private':
            return dict(status='prepared',private='PRIVATE')
        return dict(status='prepared')

    def record(label):
        async def callback(*values, **kwargs):
            if label=='published':
                values=values[3:]
            receipts.append(json.dumps((values,kwargs),default=str))
            return 1
        return callback

    async def settings(*fields):
        return dict(zip(fields,(True,True,'')))

    chats=SimpleNamespace(get_message_by_id_and_message_id=AsyncMock(side_effect=lambda chat,mid:dict(stored) if mid==message['id'] else {}),
                          get_chat_metadata_by_id=AsyncMock(return_value=chat),
                          get_chat_title_by_id=AsyncMock(return_value='Example'),
                          upsert_message_to_chat_by_id_and_message_id=record('db'))
    scope=dict(asyncio=asyncio, hashlib=hashlib, Any=object, Callable=object, JSONCodec=json, time=time,
               Config=SimpleNamespace(get_many=settings), ToolApprovalRequired=RuntimeError,
               get_event_emitter_and_caller=AsyncMock(return_value=(record('emit'),caller)),
               is_saved_chat_id=lambda value:True, output_id=lambda _:str(uuid4()), uuid4=uuid4,
               prepare_tool_call=tc.prepare_tool_call, tool_repetition_error=tc.tool_repetition_error,
               set_tool_call_metadata=tc.set_tool_call_metadata, get_last_user_message=lambda _:message['content'],
               ENABLE_FUNCTIONS=False, ENABLE_CHAT_RESPONSE_STREAM_INPLACE_APPEND=False,
               CHAT_RESPONSE_STREAM_DELTA_CHUNK_SIZE=1, CHAT_RESPONSE_MAX_TOOL_CALL_ITERATIONS=4,
               DEFAULT_REASONING_TAGS=[], UserModel=type('UserModel',(),{}), FilterContext=object,
               get_system_oauth_token=AsyncMock(return_value=None), log=Mock(), Chats=chats,
               save_response_stream=record('cache'),append_response_stream=record('append'),
               clear_response_stream=record('clear'), get_response_delta_key=lambda _:None,
               get_source_context=Mock(),log_model_usage=lambda *argv:metered.append(argv[-1]),
               publish_chat_finished_event=record('published'),outlet_filter_handler=AsyncMock(),
               background_tasks_handler=AsyncMock(), HTTPException=ValueError, JSONResponse=type('JSONResponse',(),{}))
    functions(scope,'tool_permissions.py','tool_permission_fingerprint','approval_required_from_call','requires_tool_approval')
    functions(scope,'middleware.py','execute_tool_call','_is_tool_result_error','streaming_chat_response_handler',
              'prepare_conversion_payload','complete_conversion','nonstream_conversion','get_response_data',
              'non_streaming_chat_response_handler','merge_events_into_response','build_response_object')
    functions(scope,'tools.py','get_updated_tool_function')
    functions(scope,'misc.py','get_output_text','get_reasoning_details')
    usage_source=(SOURCE/'response.py').read_text()
    exec(usage_source[usage_source.index('def usage_counter'):usage_source.index('def convert_ollama_response')],scope)
    subagents=SimpleNamespace(has_upcoming_reply=AsyncMock(return_value=False))
    with patch.dict(os.environ,WEBOS_PARENT_ORIGIN='https://host.invalid'), \
         patch.dict(sys.modules,{'open_webui.utils.subagents':subagents, 'open_webui.socket.main':socket}), \
         patch('open_webui.utils.webos_session',auth,create=True):
        prepare=scope['prepare_conversion_payload']
        form=dict(model='offline', stream=stream, messages=[dict(role='assistant',content='PRIVATE')])
        assert not await prepare(metadata,dict(form,tools=[]),user,{})
        stored['childrenIds'].append('another')
        assert not await prepare(metadata,form,user,{})
        stored['childrenIds'].pop()
        if case in ('absent','detached'):
            if case=='absent':
                auth.current.get.return_value=None
            else:
                socket.get_user_id_from_session_pool.return_value=None
            assert not await prepare(metadata,form,user,{}) and not events
            return
        ready=await prepare(metadata,form,user,{})
        assert not await prepare(metadata,form,user,{}) and events==['list']
        if case in ('old','old-renderer','revoke-list'):
            assert not ready
            return
        wire=json.dumps({k:v for k,v in ready.items() if k!='metadata'})
        assert 'PRIVATE' not in wire and digest not in wire and key not in wire and name in wire
        raw=json.dumps(args)
        if case=='reserved':
            raw=json.dumps(dict(args,__approval__={'required':False}))
        elif case=='duplicate':
            raw='{"path":"x",'+raw[1:]
        elif case=='revision':
            raw=json.dumps(dict(args,revision=11))
        call=dict(id='one',type='function',function=dict(name=name,arguments=raw))
        if case=='recovered':
            call['recovered_from_text']=True
        calls=[call,dict(call,id='two')] if case=='two' else [call]
        body=dict(role='assistant',content='PRIVATE saved it!',tool_calls=calls)
        usage=dict(total_tokens=19,provider_secret='PRIVATE')
        finish='length' if case=='length' else 'tool_calls'
        async def lines():
            yield 'data: '+json.dumps(dict(choices=[dict(delta=body,finish_reason=finish)],usage=usage))+'\n\n'
            yield 'data: [DONE]\n\n'
        ctx=dict(metadata=metadata,form_data=ready,user=user,model={},events=[],event_emitter=record('emit'),
                 event_caller=caller,request=SimpleNamespace(state=SimpleNamespace(),
                 app=SimpleNamespace(state=SimpleNamespace(redis=None))))
        try:
            if stream:
                await scope['streaming_chat_response_handler'](SimpleNamespace(body_iterator=lines(),background=None),ctx)
            else:
                data=dict(choices=[dict(message=body,finish_reason=finish)],usage=usage)
                result=await scope['non_streaming_chat_response_handler'](data,ctx)
                receipts.append(json.dumps(result))
        except asyncio.CancelledError:
            assert case in ('stop','stop-native')
        else:
            assert case not in ('stop','stop-native')
            text=ctx['assistant_message']['content']
            assert ('ready in Files' in text)==(case in ('full','ask')), (case,events,text)
            if case not in ('full','ask'):
                assert text==commands.NO_CONVERSION, (case,text)
            assert metered[0]['total_tokens']==19 and 'PRIVATE' not in str(metered)
        assert not any(k in str(receipts) for k in (key,digest,path,name,'PRIVATE',bound['turn'])), (stream,case,[r[:900] for r in receipts if any(k in r for k in (key,digest,path,name,'PRIVATE',bound['turn']))][:1])
        expected=['list']
        if case not in ('reserved','duplicate','two','revision','length','recovered'):
            if case!='full':
                expected.append('ask')
            if case in ('stale','reply','revoke-ask'):
                expected.append('cancel-convert')
            if case not in ('deny','stale','reply','stop-native','revoke-ask'):
                expected.append('execute')
                if case in ('stop','lost','late','logout','expiry','replaced','switched','socket','foreign',
                            'identity','revoke-during-check'):
                    expected.append('cancel-convert')
        assert expected==events,(stream,case,events)


async def check_boundaries():
    from fastapi import HTTPException
    from fastapi.responses import JSONResponse

    def boundary(path, marker):
        node, = (n for n in ast.walk(ast.parse((SOURCE.parent / path).read_text()))
                 if isinstance(n, ast.If) and marker in ast.unparse(n.test))
        exec(compile('async def run():\n' + indent(ast.unparse(node), '    '), path, 'exec'), scope)
        return scope['run']

    state = SimpleNamespace(EXCHANGE=True)
    scope = dict(webos_session=state, HTTPException=HTTPException, queue=False, message_ids=['one'],
                 metadata=dict(user_message=dict(role='user', content='Convert Music/test.FLAC to wav.')))
    guard = boundary('main.py', 'queue or len(message_ids) != 1')
    assert await guard() is None
    for queue, targets in ((True,['one']), (False,['one','two'])):
        scope.update(queue=queue, message_ids=targets)
        try:
            await guard()
        except HTTPException as exc:
            assert exc.status_code==409 and exc.detail==commands.NO_CONVERSION
        else:
            raise AssertionError('Non-foreground conversion request not refused')
    publish = AsyncMock()
    scope.update(metadata=dict(webos_conversion=True), JSONResponse=JSONResponse, r=SimpleNamespace(status=503),
                 request=object(), user=object(), url='https://host.invalid', requested_model='fixture',
                 publish_model_provider_request_failed=publish)
    failure = boundary('routers/openai.py','r.status >= 400 and webos_session.EXCHANGE')
    response=await failure()
    assert response.status_code==503 and json.loads(response.body)['detail']==commands.NO_CONVERSION
    assert 'upstream_error' not in publish.call_args.kwargs
    scope.update(metadata={})
    assert await failure() is None and publish.await_count==1


async def check():
    await check_boundaries()
    for stream in (False,True):
        for case in ('ask','full','old','old-renderer','deny','stale','reply','stop-native','stop','lost','late','private','reserved',
                     'duplicate','two','revision','length','recovered','logout','expiry','replaced','switched',
                     'socket','foreign','identity','revoke-during-check','absent','detached','revoke-ask','revoke-list'):
            await exercise(stream,case)
        print('PASS', 'SSE' if stream else 'JSON', 'conversion approval, Stop, replay, revoked sessions, stale sockets, invalid calls and privacy')


if __name__=='__main__':
    asyncio.run(check())

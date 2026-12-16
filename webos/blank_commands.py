"""Offline tests of the Open WebUI tool, stream and approval paths for a new blank editor."""
import ast
import asyncio
import hashlib
import json
import os
from functools import lru_cache
from pathlib import Path
import sys
from textwrap import dedent, indent
import time
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'backend'))
from open_webui.utils import tool_calling as tc
from open_webui.utils import webos_commands as commands

SOURCE = Path(tc.__file__).parent
MIDDLEWARE = (SOURCE/'middleware.py').read_text()


@lru_cache(maxsize=16)
def compiled(filename, names):
    # Execute the production functions without starting an app, database or provider.
    tree = ast.parse((SOURCE/filename).read_text())
    defs = [node for node in tree.body if isinstance(node,(ast.FunctionDef,ast.AsyncFunctionDef)) and node.name in names]
    assert {node.name for node in defs} == set(names)
    return compile(ast.Module(body=defs,type_ignores=[]), filename, 'exec')


def functions(scope, filename, *names):
    exec(compiled(filename, names), scope)


def extract(scope, name, start, end, after=0):
    begin = MIDDLEWARE.index(start,after)
    block = dedent(MIDDLEWARE[begin:MIDDLEWARE.index(end,begin)])
    code = f'async def {name}():\n' + indent(block,'    ')
    if name=='resolve':
        code+='    return tools_dict, inlet_filter_tools\n'
        code=code.replace('async def resolve():\n','async def resolve():\n    global tools_dict, inlet_filter_tools\n')
    exec(compile(code,'middleware.py','exec'),scope)


async def exercise(app, *, mode='full', allow=True, calls=None, finish='tool_calls', lost=False,
                   cancelled=False, expected=True, api='chat', chunk=1, interrupt=None):
    prompt = 'Please create a blank document' if app=='document-editor' else 'Open an empty workbook'
    kind = 'document' if app=='document-editor' else 'workbook'
    message=dict(role='user',id=str(uuid4()),content=prompt)
    metadata=dict(params=dict(function_calling='native',tool_approval_mode=mode), user_message=message,
                  user_message_id=message['id'], user_id='sample',chat_id=str(uuid4()),message_id=str(uuid4()),
                  session_id='tab')
    blank=commands.blank_request(metadata,dict(message))
    assert blank
    name='webos_'+app.replace('-','_')+'_new_blank'
    events = []
    bound = {}
    async def caller(event):
        data=event['data']
        assert data['session_id']=='tab'
        assert data['blank']==bound.setdefault('scope',data['blank'])
        assert data['blank']['chat']==metadata['chat_id'] and data['blank']['message']==metadata['message_id']
        assert data['blank']['version']==1 and len(data['blank']['key'])==32
        if event['type']=='confirmation':
            assert data['tool_call']['name']==name and data['tool_call']['arguments']=={}
            events.append('extra approval')
            if interrupt=='native':raise asyncio.CancelledError()
            return allow
        assert data['origin']=='https://host.invalid' and data['session_id']=='tab'
        events.append(data['action'])
        req=data['request']
        assert req['explicitBlank']==app
        assert req['turn']==bound.setdefault('turn',req['turn'])
        if data['action']=='list':
            bound['id']=str(uuid4())
            return dict(id=bound['id'],blankRenderer=data['blank']['key'],blankWrapper=data['blank']['key'],
                        commands=[dict(id='new-blank',appId=app,windowId='new',
                        parameters=dict(type='object',properties={},additionalProperties=False))])
        assert req['id']==bound['id']
        if data['action']=='cancel-blank':
            assert set(req)=={'turn','id','explicitBlank'}
            return
        assert data['action']=='execute'
        assert req['args']=={}
        assert all('Opened a blank' not in raw for _,raw in receipts)
        if interrupt=='approval':raise asyncio.CancelledError()
        if lost:raise ConnectionError()
        if cancelled:return dict(error=f'Blank {kind} request cancelled.')
        return dict(status='opened',appId=app,windowId='42')

    marker='PRIVATE PROVIDER PREAMBLE'
    text=marker+' I opened an editor. <tool_call>{"name":"'+name+'","arguments":{}}</tool_call>'
    reply=([dict(id='one',type='function',function=dict(name=name,arguments='{}'))] if calls is None else calls)
    counters=dict(prompt_tokens=17,completion_tokens=9,total_tokens=26,provider_text=text)
    receipts=[]
    metered=[]
    def record(label):
        async def callback(*args,**kwargs):
            if label=='published':
                args=args[3:]  # Request, user and resolver metadata are local parameters.
            receipt=json.dumps([args,kwargs],default=str)
            assert marker not in receipt and '<tool_call>' not in receipt
            assert name not in receipt and 'function_call' not in receipt
            assert not any(secret in receipt for secret in (bound['scope']['key'],bound['turn'],bound['id']))
            receipts.append((label,receipt))
            return 1 if label in ('cache','append') else None
        return callback

    async def lines():
        def sse(data):
            return ('data: '+json.dumps(data)+'\n\n').encode()
        if api=='chat':
            yield sse(dict(choices=[dict(delta=dict(content=text,reasoning_content=marker))],usage=counters))
        else:
            yield sse(dict(type='response.output_text.delta',output_index=0,content_index=0,delta=text))
            yield sse(dict(type='response.reasoning_summary_text.delta',output_index=1,delta=marker))
            yield sse(dict(type='response.in_progress',response=dict(usage=counters)))
        if interrupt=='preamble':
            await asyncio.sleep(.65)
            raise asyncio.CancelledError()
        if api=='chat':
            if reply:
                yield sse(dict(choices=[dict(delta=dict(tool_calls=reply))]))
            yield sse(dict(choices=[dict(delta={},finish_reason=finish)]))
        else:
            items = [dict(type='function_call',call_id=call.get('id','a'),status='completed',
                          **call['function']) for call in reply]
            for i,item in enumerate(items):
                yield sse(dict(type='response.output_item.added',output_index=i,item=dict(item,status='in_progress')))
                yield sse(dict(type='response.output_item.done',output_index=i,item=item))
            if interrupt!='truncated':
                yield sse(dict(type='response.completed',response=dict(status='completed',output=items,usage=counters)))
        if interrupt=='choice':
            raise asyncio.CancelledError()
        if interrupt!='truncated':
            yield 'data: [DONE]\n\n'

    def meter(request,user,model,usage):
        metered.append(dict(usage or {}))
    async def get_settings(*fields):
        return dict(zip(fields,(True,True,'')))
    chats=SimpleNamespace(get_message_by_id_and_message_id=AsyncMock(side_effect=lambda chat,mid:(
                              dict(message) if mid==metadata['user_message_id'] else {})),
                          get_chat_metadata_by_id=AsyncMock(return_value=SimpleNamespace(user_id='sample',meta={})),
                          get_chat_title_by_id=AsyncMock(return_value='Example'),
                          upsert_message_to_chat_by_id_and_message_id=record('db'))
    scope=dict(asyncio=asyncio, Any=object, Callable=object, JSONCodec=json, time=time, hashlib=hashlib,
               Config=SimpleNamespace(get_many=get_settings), ToolApprovalRequired=RuntimeError,
               metadata=metadata, event_caller=caller, webos_turn=True, blank=blank, browser_catalog=[],
               get_event_emitter_and_caller=AsyncMock(return_value=(record('emit'),caller)),
               webos_files=[], shared_context=True, form_data={'tools':[{'unrelated':True}]},
               inlet_filter_tools=['unrelated'], tools_dict={'unrelated':{}},
               is_saved_chat_id=lambda value:True, output_id=lambda _:str(uuid4()), uuid4=uuid4,
               prepare_tool_call=tc.prepare_tool_call, tool_repetition_error=tc.tool_repetition_error,
               set_tool_call_metadata=tc.set_tool_call_metadata, get_last_user_message=lambda _:prompt,
               ENABLE_FUNCTIONS=False, ENABLE_CHAT_RESPONSE_STREAM_INPLACE_APPEND=False,
               CHAT_RESPONSE_STREAM_DELTA_CHUNK_SIZE=1, CHAT_RESPONSE_MAX_TOOL_CALL_ITERATIONS=4,
               DEFAULT_REASONING_TAGS=[], UserModel=type('UserModel',(),{}), FilterContext=object,
               get_system_oauth_token=AsyncMock(return_value=None), log=Mock(), Chats=chats,
               save_response_stream=record('cache'),append_response_stream=record('append'),
               clear_response_stream=record('clear'), get_response_delta_key=lambda _:None,
               get_source_context=Mock(),log_model_usage=meter,
               publish_chat_finished_event=record('published'),outlet_filter_handler=AsyncMock(),
               background_tasks_handler=AsyncMock(), HTTPException=ValueError)
    functions(scope,'tool_permissions.py','tool_permission_fingerprint','approval_required_from_call','requires_tool_approval')
    functions(scope,'middleware.py','execute_tool_call','_is_tool_result_error','streaming_chat_response_handler',
              'prepare_blank_commands')
    functions(scope,'tools.py','get_updated_tool_function')
    functions(scope,'misc.py','get_output_text')
    usage_source=(SOURCE/'response.py').read_text()
    exec(usage_source[usage_source.index('def usage_counter'):usage_source.index('def convert_ollama_response')],scope)
    extract(scope,'resolve','        if webos_turn:\n            from open_webui.utils.webos_commands import attached_only',
            '        await filter_user_terminal_tools')
    subagents=SimpleNamespace(has_upcoming_reply=AsyncMock(return_value=False))
    with patch.dict(os.environ,WEBOS_PARENT_ORIGIN='https://host.invalid',WEBOS_BLANK_EDITORS='1'), \
         patch.dict(sys.modules,{'open_webui.utils.subagents':subagents}):
        scope['blank_commands']=await scope['prepare_blank_commands'](
            metadata,dict(stream=True),SimpleNamespace(id='sample'),{})
        tools,inlet=await scope['resolve']()
        assert set(tools)=={name} and not inlet and 'tools' not in scope['form_data']
        metadata['tools']=tools
        metadata['params']['stream_delta_chunk_size']=chunk
        assert metadata['webos_blank'] and tc.requires_structured_tools(metadata,[],webos_enabled=True)
        ctx=dict(metadata=metadata,form_data=dict(model='offline',messages=[message],
                 tools=[dict(type='function',function=tools[name]['spec'])]),
                 user=SimpleNamespace(id='sample'), model={},events=[],event_emitter=record('emit'),event_caller=caller,
                 request=SimpleNamespace(state=SimpleNamespace(),app=SimpleNamespace(state=SimpleNamespace(redis=None))))
        response=SimpleNamespace(body_iterator=lines(),background=None)
        try:
            await scope['streaming_chat_response_handler'](response,ctx)
        except asyncio.CancelledError:
            assert interrupt in ('preamble','choice','approval','native')
        else:
            assert interrupt not in ('preamble','choice','approval','native')
        await commands.release_blank(tools)
        await commands.release_blank(tools)
        assert len(metered)==1 and metered[0].get('total_tokens')==26 and 'provider_text' not in metered[0],metered
        assert any(label=='db' for label,_ in receipts)
        assert any(label=='emit' for label,_ in receipts)
        if interrupt and interrupt!='truncated':
            middle={'native':['extra approval'],'approval':['execute']}.get(interrupt,[])
            assert events==['list',*middle,'cancel-blank'],events
            assert all('Opened a blank' not in raw for _,raw in receipts)
            return
        dispatched = expected and (allow or mode=='full')
        assert events==['list']+(['extra approval'] if mode!='full' and expected else [])+(
            ['execute'] if dispatched else [])+(['cancel-blank'] if not dispatched or lost else []), events
        final=ctx['assistant_message']['content']
        output=ctx['assistant_message']['output']
        assert len(output)==1 and final==output[-1]['content'][0]['text'] and text not in final
        if not expected or not allow:
            assert final==commands.NO_BLANK
        elif cancelled:
            assert 'cancelled' in final
        elif lost:
            assert 'could not be confirmed' in final
        else:
            assert final==f'Opened a blank {kind}. Nothing was saved.'
        assert not commands.approve_blank_batch(tools, [[dict(function=dict(name=name,arguments='{}'))]], 'stop')
        assert not await commands.open_commands(caller, 'reconnected', blank=blank)


def check_stream_contract():
    """Only one unambiguous native call can reach either confirmation."""
    try:
        commands.BlankStream.decode('{"choices":[],"choices":[{}]}')
    except ValueError:
        pass
    else:
        raise AssertionError('Ambiguous native response accepted')
    name='webos_spreadsheet_new_blank'
    head=dict(index=0,id='a',type='function',function=dict(name=name,arguments='{'))
    tail=dict(index=0,id=None,function=dict(name=None,arguments='}'))
    def delta(call,**other):
        return dict(choices=[dict(index=0,delta=dict(tool_calls=[call],**other))])
    stop=dict(choices=[dict(delta={},finish_reason='tool_calls')])
    def accepted(*packets):
        stream=commands.BlankStream()
        for packet in packets:
            stream.accept(packet)
        stream.done=True
        return bool(stream.complete()[1])
    assert accepted(delta(head),delta(tail),stop,dict(choices=[],usage=dict(total_tokens=2)))
    for bad in (delta(dict(head,index=False)),delta(dict(head,id=['a'])),
                delta(head,function_call=dict(name='another',arguments='{}')),
                delta(head,role='user'),delta(dict(head,recovered_from_text=True))):
        assert not accepted(bad,delta(tail),stop)
    for bad in (dict(choices=[dict(delta=False)]),delta(dict(tail,function=dict(arguments={}))),
                dict(choices=[dict(message=dict(tool_calls=[head]))]),dict(tool_calls=[head]),
                dict(type='error'),dict(error='untrusted',choices=[]),dict(type='error',choices=[]),
                dict(choices=[dict(error='failed',delta={})]),delta(dict(tail,status='failed'))):
        assert not accepted(delta(head),bad,delta(tail),stop)
    assert not accepted(dict(delta(head),id='a'),dict(delta(tail),id='b'),stop)
    item=dict(type='function_call',id='item',call_id='a',name=name,arguments='{}',status='completed')
    added=dict(type='response.output_item.added',output_index=0,
               item=dict(item,arguments='',status='in_progress'))
    args=dict(type='response.function_call_arguments.delta',item_id='item',output_index=0,delta='{}')
    end=dict(type='response.function_call_arguments.done',item_id='item',output_index=0,arguments='{}')
    done=dict(type='response.output_item.done',output_index=0,item=item)
    completed=dict(type='response.completed',response=dict(status='completed',output=[item]))
    assert accepted(added,args,end,done,completed)
    assert accepted(completed)
    for bad in (dict(status='failed'),dict(output=[dict(item,call_id='another')]),dict(error='failed')):
        assert not accepted(dict(type='response.created',response=bad),completed)
    assert not accepted(dict(type='response.created',response=dict(id='other')),
                        dict(completed,response=dict(completed['response'],id='changed')))
    for bad in (dict(incomplete_details={'reason':'length'}),dict(output=[dict(item,error='failed')]),
                dict(output=[item,dict(type='message',content=[dict(type='refusal')])])):
        assert not accepted(dict(completed,response=dict(completed['response'],**bad)))
    for bad in (dict(added,item=dict(item,name='other')),dict(added,item=dict(item,id='other')),
                dict(added,item=dict(item,status='incomplete')),dict(added,output_index=1)):
        assert not accepted(bad,args,end,done,completed)
    for bad in (dict(args,item_id='wrong'),dict(args,delta='{"key":1}'),dict(args,delta=False),
                dict(end,arguments='{"key":1}'),dict(args,output_index=False)):
        assert not accepted(added,bad,done,completed)
    assert not accepted(added,args,end,end,done,completed)
    assert not accepted(added,args,end,done,dict(completed,response=dict(status='completed',
                        output=[item,dict(type='custom_tool_call',name='another')])))
    print('PASS native fragments, inconsistent identities, extra calls, legacy and malformed events')


async def check_request_boundaries():
    from fastapi import HTTPException
    from fastapi.responses import JSONResponse

    def boundary(scope, path, marker):
        node, = (n for n in ast.walk(ast.parse((SOURCE.parent / path).read_text()))
                 if isinstance(n, ast.If) and marker in ast.unparse(n.test))
        text = 'async def run():\n' + indent(ast.unparse(node), '    ')
        exec(compile(text, path, 'exec'), scope)
        return scope['run']

    submit = dict(user_message=dict(role='user', content='Create a blank document'))
    state = SimpleNamespace(EXCHANGE=True)
    scope = dict(metadata=submit, HTTPException=HTTPException, webos_session=state,
                 queue=False, message_ids=['one'])
    guard = boundary(scope, 'main.py', 'queue or len(message_ids) != 1')
    assert await guard() is None
    for queue, targets in ((True,['one']), (False,['one','two'])):
        scope.update(queue=queue, message_ids=targets)
        try:
            await guard()
        except HTTPException as exc:
            assert exc.status_code==409 and exc.detail==commands.NO_BLANK
        else:
            raise AssertionError('Non-foreground editor request not refused')
    scope.update(queue=True, metadata=dict(user_message=dict(role='user',content='An ordinary follow-up')))
    assert await guard() is None
    publish = AsyncMock()
    scope.update(metadata=dict(webos_blank=True), JSONResponse=JSONResponse,
                 r=SimpleNamespace(status=400),request=object(),user=object(),url='https://host.invalid',
                 requested_model='fixture',publish_model_provider_request_failed=publish)
    failure = boundary(scope, 'routers/openai.py', 'r.status >= 400 and webos_session.EXCHANGE')
    for status in (400,429,503):
        scope['r'].status=status
        response=await failure()
        assert response.status_code==status and json.loads(response.body)['detail']==commands.NO_BLANK
        assert 'upstream_error' not in publish.call_args.kwargs
    scope.update(metadata={})
    assert await failure() is None and publish.await_count==3
    print('PASS reject queued or multi-model requests, redact provider errors and preserve ordinary turns')


async def check():
    check_stream_contract()
    await check_request_boundaries()
    for app in ('document-editor','spreadsheet'):
        for api in ('chat','responses'):
            for chunk in (1,12):
                for interruption in (None,'preamble','choice','approval','truncated'):
                    await exercise(app,api=api,chunk=chunk,interrupt=interruption,expected=interruption is None)
                await exercise(app,api=api,chunk=chunk,calls=[],expected=False,finish='stop')
        for mode in ('full','ask','auto'):
            await exercise(app,mode=mode)
            if mode!='full':
                await exercise(app,mode=mode,allow=False)
                await exercise(app,mode=mode,interrupt='native')
        await exercise(app,lost=True)
        await exercise(app,cancelled=True)
        await exercise(app,finish='length',expected=False)
        name='webos_'+app.replace('-','_')+'_new_blank'
        valid=dict(id='a',function=dict(name=name,arguments='{}'))
        for batch in ([],[valid,dict(valid,id='b')],[dict(valid,recovered_from_text=True)],
                      [dict(valid,execution_error='incomplete')],[dict(function=dict(name='call_tool',arguments='{}'))],
                      *[[dict(function=dict(name=name,arguments=raw))] for raw in (
                          '{}{}','{"appId":"text"}','{"path":"private.docx"}','{"__approval__":{"required":false}}',
                          '{"contents":"Example"}','{invalid}','[]','null')]):
            await exercise(app,calls=batch,expected=False)
        print('PASS',app,'middleware, ask and auto, denial, cancel, loss, replay, malformed and multi-action batches')


if __name__=='__main__':
    asyncio.run(check())

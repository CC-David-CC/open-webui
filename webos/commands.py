"""Exercise dynamic schemas with no desktop, a small app, and a large editor."""
import ast
import asyncio
import json
import os
from pathlib import Path
import sys
from textwrap import dedent
from unittest.mock import AsyncMock, Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'backend'))
from open_webui.utils import tool_calling
from open_webui.utils.webos_commands import attached_only, browser_guidance, open_commands


def check_prose_recovery():
    from open_webui.utils.tool_calling import recover_tool_calls
    ordinary = '<tool_call>{"name":"ordinary","arguments":{}}</tool_call>'
    assert not recover_tool_calls(ordinary, set())
    assert not recover_tool_calls(ordinary, None)
    assert recover_tool_calls(ordinary, {'ordinary'})[0]['function']['name']=='ordinary'
    for name in ('webos_files_review_open','webos_files_review_open_w2','webos_commands',
                 'webos_execute','webos_calculator_calculate'):
        allowed = {name,'ordinary'}
        args = dict(name='webos_files_review_open', arguments={'path':'x.txt','revision':7})
        text = '<tool_call>'+json.dumps(dict(name=name,arguments=args))+'</tool_call>'
        assert not recover_tool_calls(text,allowed)
        assert not recover_tool_calls(ordinary+text,allowed)
        assert not recover_tool_calls(f'<function={name}><parameter=revision>7</parameter></function>',allowed)
    print('PASS Desktop direct and paged commands require structured calls')


async def check_stream_boundary():
    """Run the actual final stream dispatch block without importing server/DB startup."""
    path = Path(tool_calling.__file__).with_name('middleware.py')
    source = path.read_text()
    start = source.index('                    incomplete = finish_reason in', source.index('async def stream_body_handler'))
    end = source.index('                    await save_response_output(', start)
    block = compile(dedent(source[start:end]), str(path), 'exec', flags=ast.PyCF_ALLOW_TOP_LEVEL_AWAIT)

    async def finish(names, *, text='', choice='auto', session='s', enabled=True, tools=None,
                     structured=None, items=(), prior=(), expect_parser=False):
        # Streamed content split inside both delimiters must stay verbatim.
        message = dict(type='message', content=[dict(type='output_text', text=text[i:i+4])
                                                for i in range(0, len(text), 4)])
        parser = Mock(wraps=tool_calling.recover_tool_calls)
        snapshot = AsyncMock()
        batch = []
        scope = dict(
            os=os, metadata=dict(session_id=session, tools=tools), finish_reason='stop',
            current_form_data=dict(tools=[dict(type='function', function=dict(name=n)) for n in names],
                                   tool_choice=choice),
            requires_structured_tools=tool_calling.requires_structured_tools, recover_tool_calls=parser,
            split_tool_calls=tool_calling.split_tool_calls, emit_output_snapshot=snapshot,
            response_tool_calls=structured or [], prior_output=list(prior), output=[message, *items],
            content_parts=[text], get_output_text=lambda _: '', full_output=lambda: [],
            output_id=lambda _: 'unused', emit_response_completion_event=AsyncMock(), tool_calls=batch,
        )
        with patch.dict(os.environ, WEBOS_SESSION_EXCHANGE='1' if enabled else ''):
            await eval(block, scope)
        assert parser.call_count == int(expect_parser)
        if not expect_parser:
            snapshot.assert_not_awaited()
            assert scope['output'][0] == message
            assert ''.join(part['text'] for part in message['content']) == text
        return batch

    def wrapper(name):
        return '<tool_call>' + json.dumps(dict(name=name, arguments={})) + '</tool_call>'

    review = 'webos_files_review_open'
    ordinary = wrapper('ordinary')
    for name in (review, 'webos_commands', 'webos_execute', 'view_file', 'display_file', 'ask_user', 'write_todos'):
        text = wrapper(name)
        forced = dict(type='function', function=dict(name=name))
        for sample in (text, 'Example: '+text, '```json\n'+text+'\n```', ordinary+text,
                       json.dumps(dict(name=name, arguments={})), f'<function={name}></function>'):
            assert not await finish([name, 'ordinary'], text=sample)
            assert not await finish([name, 'ordinary'], text=sample, choice=forced)
    assert not await finish(['ordinary'], text=ordinary)
    assert not await finish(['ordinary', review], text=ordinary, enabled=False)
    for alias in ({'type':'webos'}, {'tool_id':'webos:review'}, {'spec':{'name':review}}):
        assert not await finish(['ordinary'], text=ordinary, session=None, tools={'alias':alias})
        assert not await finish(['call_tool'], text=wrapper('call_tool'), enabled=False, tools={'alias':alias})
    for options in [dict(enabled=False), dict(session='automation:job'), dict(session=None)]:
        recovered = await finish(['ordinary'], text=ordinary, expect_parser=True, **options)
        assert recovered[0][0]['function']['name'] == 'ordinary'
    assert not await finish(['ordinary'], text=ordinary, enabled=False, expect_parser=True,
                            choice={'function':{'name':'different'}})

    # Chat Completions and Responses must preserve real calls exactly once.
    call = dict(id='c', type='function', function=dict(name=review, arguments='{}'))
    assert await finish([review], text=wrapper(review), structured=[call]) == [[call]]
    item = dict(type='function_call', call_id='c', status='completed', **call['function'])
    assert (await finish([review], items=[item]))[0][0]['function'] == call['function']
    assert not await finish([review], items=[dict(item, recovered_from_text=True)])
    cancelled = dict(type='function_call_output', call_id='c', output='{"status":"cancelled"}')
    assert not await finish([review], items=[item], prior=[cancelled], text=wrapper(review))
    print('PASS streamed text, mixed and forced tools, aliases, native calls and cancellation replay')


async def check_document_consent():
    ordinary = [('calculator','calculate'),('weather','forecast'),('files','inspect-folder')]
    guarded = [('document-editor','inspect'),('spreadsheet','read-cell'),('text','inspect-document')]
    snapshot, calls = {}, []
    def descriptor(pair, index):
        app, command = pair
        properties = {'query':dict(type='string')} if app == 'files' else {}
        return dict(appId=app,windowId=str(index+1),id=command,description='Action',
                    parameters=dict(type='object',properties=properties))
    async def browser(event):
        data = event['data']
        if data['action']=='list':
            return json.loads(json.dumps(snapshot))
        calls.append(data['request']['index'])
        return {'ok':True}
    for paged in (False, True):
        specs = [*guarded,*ordinary] + ([('drawing',f'action-{i}') for i in range(9)] if paged else [])
        rows = [descriptor(pair,i) for i,pair in enumerate(specs)]
        for marker in ({}, *(dict(documentConsent=x) for x in [True,False,1.0,None,'1',[],{},0,2,-1,1]), {}):
            snapshot = dict(id='listing',commands=rows,**marker)
            value = marker.get('documentConsent')
            eligible = type(value) is int and value==1
            catalog = []
            tools = await open_commands(browser,'session',catalog=catalog)
            expected = specs if eligible else specs[len(guarded):]
            assert [(app,command) for _,app,command,_ in catalog]==expected
            assert 'documentConsent' not in repr(catalog) and 'documentConsent' not in repr(tools)
            if paged:
                assert set(tools)=={'webos_commands','webos_execute'}
                discover,execute = [tools[name]['callable'] for name in ('webos_commands','webos_execute')]
                all_names = set()
                for offset in range(0,len(expected),6):
                    page = json.loads(await discover(offset=offset))
                    assert page['total']==len(expected)
                    all_names.update(entry['name'] for entry in page['commands'])
                assert all_names=={name for name,*_ in catalog}
                if not eligible:
                    count = len(calls)
                    assert 'error' in json.loads(await execute('webos_spreadsheet_read_cell',{}))
                    assert len(calls)==count
                await execute('webos_calculator_calculate',{'expression':'2+2'})
            else:
                assert set(tools)=={name for name,*_ in catalog}
                await tools['webos_calculator_calculate']['callable'](expression='2+2')
            assert calls[-1]==3
    snapshot = dict(id='old',commands=rows[:3])
    assert not await open_commands(browser,'session')
    print('PASS per-turn document consent capability, mixed direct and paged command indexes')


async def test():
    check_prose_recovery()
    await check_stream_boundary()
    os.environ['WEBOS_PARENT_ORIGIN'] = 'http://127.0.0.1:5174'
    await check_document_consent()
    commands = []
    calls = []
    response = dict(ok=True)
    offer = dict(documentConsent=1)

    async def browser(event):
        data = event['data']
        assert data['session_id'] == 'session'
        if data['action'] == 'list':
            return dict(id='token', commands=commands, **offer)
        calls.append(data['request'])
        return response

    assert not await open_commands(browser, 'session')
    for i in range(2):
        commands.append(dict(appId='text', windowId=str(i), id='inspect',
                             description='Inspect', parameters=dict(type='object', properties={})))
    assert not await open_commands(browser, 'automation:scheduled')
    tools = await open_commands(browser, 'session')
    assert len(tools) == 2
    for i, item in enumerate(tools.values()):
        assert json.loads(await item['callable']()) == {'ok': True}
        assert len(calls[-1].pop('turn')) == 32
        assert calls[-1] == dict(id='token', index=i, args={})
    commands.extend(dict(commands[0], id=f'action-{i}') for i in range(100))
    tools = await open_commands(browser, 'session')
    assert set(tools) == {'webos_commands', 'webos_execute'}
    result = json.loads(await tools['webos_commands']['callable'](query='action_', offset=3))
    assert result['total'] == 100 and len(result['commands']) == 6
    execute = tools['webos_execute']['callable']
    await execute(result['commands'][0]['name'], {})
    assert calls[-1]['index'] == 5
    assert 'error' in json.loads(await execute('unknown', {})) and len(calls) == 3

    catalog = []
    commands[:] = [dict(commands[0], appId='calculator', id='calculate'),
                   dict(commands[0], id='inspect'), dict(commands[0], id='save')]
    tools = await open_commands(browser, 'session', catalog=catalog)
    assert not browser_guidance(catalog, set())
    guide = browser_guidance(catalog, set(tools))
    assert 'existing Calculator window' in guide
    assert '18*7' in guide and 'Total the costs' in guide and 'Save this Text' in guide
    assert 'No plotting command' in guide and 'Stop on cancellation' in guide
    limited = browser_guidance(catalog, {'webos_text_save'})
    assert 'Save this Text' not in limited and '18*7' not in limited
    commands[0]['windowId'] = 'new'
    commands[2]['windowId'] = 'other'
    commands.extend(dict(commands[0], id=f'action-{i}') for i in range(8))
    commands.append(dict(commands[0], id='plot', description='untrusted text'))
    catalog.clear()
    tools = await open_commands(browser, 'session', catalog=catalog)
    guide = browser_guidance(catalog, set(tools))
    assert 'Save this Text' not in guide and 'Plot these values' in guide and 'webos_execute' in guide
    assert 'untrusted text' not in guide and 'desktop opens Calculator' in guide

    weather = [('webos_weather_forecast', 'weather', 'forecast', 'new')]
    assert not browser_guidance(weather, {'webos_text_save'})
    for names in ({'webos_weather_forecast'}, {'webos_commands', 'webos_execute'}):
        forecast = browser_guidance(weather, names)
        assert 'Portland, Maine' in forecast and 'Never pick the first' in forecast
        assert 'stale' in forecast and 'Never infer device location' in forecast

    # Paged discovery can prioritize lazy offers without renumbering the snapshot.
    commands[:] = [dict(commands[0],appId='text',id=f'tool-{i}') for i in range(70)]
    inspect = dict(appId='files',windowId='new',id='inspect-folder',description='PRIVATE prompt',
                   parameters=dict(type='object',properties=dict(query=dict(type='string'))))
    review = dict(inspect,id='review-open',windowId='17',parameters=dict(type='object',
                  properties={'path':dict(type='string'),'revision':dict(type='integer')}))
    offer['reviewOffer'] = dict(index=71, revision=4, digest='b'*64)
    commands.extend([inspect,review,dict(review,id='review-share'),dict(review,windowId='new'),
                     dict(inspect,appId='files\nPRIVATE')])
    catalog.clear()
    tools = await open_commands(browser,'session',catalog=catalog)
    guide = browser_guidance(catalog,set(tools))
    for part in ['inspect-folder','review-open','Lantern','numeric revision','untrusted',
                 '.txt','opened','cancelled','Stale','webos_execute']:
        assert part in guide,part
    assert 'PRIVATE' not in guide and 'review-share' not in guide
    assert not browser_guidance(catalog,{'webos_commands'})
    page = json.loads(await tools['webos_commands']['callable']())
    assert 'b'*64 not in str((page, tools, catalog, guide))
    assert page['total']==72 and len(page['commands'])==6
    files = page['commands'][:2]
    assert [f['name'] for f in files]==['webos_files_inspect_folder','webos_files_review_open']
    assert 'PRIVATE' not in str(files)
    execute = tools['webos_execute']['callable']
    filename = 'Lantern [click](bad) <img>.txt'
    path = 'Notes/'+filename
    response = dict(directory='Notes',total=1,revision=4,entries=[
        dict(name=filename,path=path,directory=False,contents='PRIVATE')])
    receipt = await execute(files[0]['name'],dict(query='Lantern'))
    assert calls[-1]['index']==70
    assert 'PRIVATE' not in receipt and '[click]' not in receipt and '<img>' not in receipt
    assert json.loads(receipt)['entries'][0]['path']==path
    args = dict(path=path,revision=4)
    for invalid in [dict(args,path='private.pdf'),dict(args,revision=True),dict(args,revision='4')]:
        assert 'error' in json.loads(await execute(files[1]['name'],invalid))
    assert calls[-1]['index']==70
    for status in ('opened','activated','stale','cancelled'):
        response = dict(status=status,path=path,contents='PRIVATE')
        receipt = await execute(files[1]['name'],args)
        assert json.loads(receipt)['status']==status and 'PRIVATE' not in receipt
        assert calls[-1]['index']==71 and calls[-1]['args']==args
    for response in (None,dict(status='opened',path='wrong.txt'),dict(error='PRIVATE')):
        receipt = await execute(files[1]['name'],args)
        assert 'error' in json.loads(receipt) and 'PRIVATE' not in receipt
    assert 'b'*64 not in str(calls) and 'reviewOffer' not in str(calls)
    commands[:] = [inspect]
    catalog.clear()
    direct = await open_commands(browser,'session',catalog=catalog)
    guide = browser_guidance(catalog,set(direct))
    assert 'inspect-folder' in guide and 'review-open' not in guide
    assert 'PRIVATE' not in str(direct['webos_files_inspect_folder']['spec'])
    print('PASS Files late indexes, filtered schemas, untrusted names, numeric revisions, review outcomes')

    async def read(file_id):
        return file_id

    bound = attached_only(read, {'attached'})
    assert await bound(file_id='attached') == 'attached'
    assert 'error' in json.loads(await bound(file_id='other'))
    print('PASS no commands, two windows, large catalog, unknown action and attachment scope')


if __name__ == '__main__':
    asyncio.run(test())

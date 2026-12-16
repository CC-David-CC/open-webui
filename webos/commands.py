"""Exercise dynamic schemas with no desktop, a small app, and a large editor."""
import asyncio
import json
import os
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'backend'))
from open_webui.utils.webos_commands import attached_only, browser_guidance, open_commands


async def test():
    os.environ['WEBOS_PARENT_ORIGIN'] = 'http://127.0.0.1:5174'
    commands = []
    calls = []
    response = dict(ok=True)

    async def browser(event):
        data = event['data']
        assert data['session_id'] == 'session'
        if data['action'] == 'list':
            return dict(id='token', commands=commands)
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

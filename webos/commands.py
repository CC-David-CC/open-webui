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

    async def browser(event):
        data = event['data']
        assert data['session_id'] == 'session'
        if data['action'] == 'list':
            return dict(id='token', commands=commands)
        calls.append(data['request'])
        return dict(ok=True)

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

    async def read(file_id):
        return file_id

    bound = attached_only(read, {'attached'})
    assert await bound(file_id='attached') == 'attached'
    assert 'error' in json.loads(await bound(file_id='other'))
    print('PASS no commands, two windows, large catalog, unknown action and attachment scope')


if __name__ == '__main__':
    asyncio.run(test())

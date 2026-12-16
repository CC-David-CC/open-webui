"""Exercise dynamic schemas with no desktop, a small app, and a large editor."""
import asyncio
import json
import os
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'backend'))
from open_webui.utils.webos_commands import attached_only, open_commands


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

    async def read(file_id):
        return file_id

    bound = attached_only(read, {'attached'})
    assert await bound(file_id='attached') == 'attached'
    assert 'error' in json.loads(await bound(file_id='other'))
    print('PASS no commands, two windows, large catalog, unknown action and attachment scope')


if __name__ == '__main__':
    asyncio.run(test())

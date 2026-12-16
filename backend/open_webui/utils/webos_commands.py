"""Resolve one WebOS turn against the originating browser's mounted commands."""

import asyncio
import json
import os
import re


def attachment_ids(messages, files):
    items = list(files or [])
    for message in messages:
        if message.get('role') == 'user':
            items.extend(message.get('files') or [])
    return {
        f['id'] for f in items if isinstance(f, dict) and f.get('type', 'file') == 'file'
        and isinstance(f.get('id'), str) and re.fullmatch(r'[\w-]{1,128}', f['id'])
    }


def attached_only(function, ids, reload_ids=None):
    async def run(**params):
        path = params.get('file_id') or params.get('path') or ''
        allowed = ids if reload_ids is None else ids.intersection(await reload_ids())
        if path.removeprefix('/api/v1/files/').removesuffix('/content') not in allowed:
            return json.dumps({'error': 'Select an attachment from this conversation.'})
        return await function(**params)
    return run


def tool(name, description, parameters, function):
    return {
        'tool_id': 'webos:' + name,
        'type': 'webos',
        'spec': dict(name=name, description=description, parameters=parameters),
        'callable': function,
    }


async def open_commands(caller, session_id, *, confirm=False):
    if not isinstance(session_id, str) or not session_id or session_id.startswith('automation:'):
        return {}

    async def rpc(action, request=None):
        data = dict(session_id=session_id, origin=os.environ['WEBOS_PARENT_ORIGIN'], action=action, request=request)
        try:
            async with asyncio.timeout(2 if action == 'list' else 35):
                return await caller({'type': 'webos:commands', 'data': data})
        except (TimeoutError, ConnectionError):
            return None

    snapshot = await rpc('list')
    if not isinstance(snapshot, dict) or not isinstance(snapshot.get('id'), str):
        return {}
    commands = snapshot.get('commands')
    if not isinstance(commands, list) or not commands or len(commands) > 4096:
        return {}
    names = {}
    for index, c in enumerate(commands):
        if not isinstance(c, dict) or not all(isinstance(c.get(k), str) for k in ('appId','windowId','id','description')):
            return {}
        if not isinstance(c.get('parameters'), dict):
            return {}
        name = re.sub('[^a-zA-Z0-9_]', '_', f"webos_{c['appId']}_{c['id']}")[:54]
        if name in names:
            name += f'_w{index}'
        names[name] = index

    async def invoke(index, args):
        request = dict(id=snapshot['id'], index=index, args=args)
        if confirm:
            request['confirm'] = True
        result = await rpc('execute', request)
        if result is None:
            return json.dumps({'error': 'Desktop disconnected. Outcome unknown. Do not repeat this action.'})
        return json.dumps(result, ensure_ascii=False)

    def bind(index):
        async def call(**args):
            return await invoke(index, args)
        return call

    # Avoid injecting hundreds of schemas when a large editor is open.
    if len(names) <= 6 and len(json.dumps(commands)) <= 5000:
        resolved = {}
        for name, index in names.items():
            c = commands[index]
            description = f"{c['appId']} window {c['windowId']}. {c['description']}"
            resolved[name] = tool(name, description, c['parameters'], bind(index))
        return resolved

    async def discover(query='', offset=0):
        matches = [dict(name=n, **{k: commands[i][k] for k in ('windowId','description','parameters')})
                   for n, i in names.items()
                   if query.lower() in (n + ' ' + commands[i]['description']).lower()]
        return json.dumps(dict(total=len(matches), commands=matches[offset:offset+6]))

    async def execute(name, args):
        if name not in names or not isinstance(args, dict):
            return json.dumps({'error': 'Check the name and arguments using webos_commands.'})
        return await invoke(names[name], args)

    apps = ', '.join(sorted({c['appId'] for c in commands}))
    return {
        'webos_commands': tool('webos_commands', f'Find commands for open apps ({apps}). Returns six matching schemas.',
            dict(type='object', properties=dict(query=dict(type='string'),offset=dict(type='integer',minimum=0))), discover),
        'webos_execute': tool('webos_execute', 'Run a command from webos_commands using its exact name and arguments.',
            dict(type='object', properties=dict(name=dict(type='string'),args=dict(type='object')),
                 required=['name','args']), execute),
    }

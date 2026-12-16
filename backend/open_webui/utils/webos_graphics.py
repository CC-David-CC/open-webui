"""One socket-bound, short-lived Desktop review. No asset names or document tokens."""

import asyncio
import json
import math
import re
import time

IMAGE = 'inspect-size-v1'
READ = 'inspect-model-v2'
CHANGE = 'set-parameters-v2'
APPS = ('image-editor', 'replicad')
ERROR = 'Desktop review was not confirmed. Do not retry this action.'
MAX = 2**53 - 1
FIELDS = {
    'format': dict(type='string', enum=['codi.primitive-model/1']),
    'shape': dict(type='string', enum=['box', 'cylinder']),
    **{k: dict(type='number', exclusiveMinimum=0, maximum=10000) for k in ('width', 'depth', 'height')},
    'holeDiameter': dict(type='number', minimum=0, maximum=10000),
    **{k: dict(type='number', minimum=-10000, maximum=10000) for k in ('holeX', 'holeY')},
}


def record(fields):
    return dict(type='object', properties=fields, required=list(fields), additionalProperties=False)


SCHEMAS = {
    IMAGE: dict(type='object', properties={}, additionalProperties=False),
    READ: record({}),
    CHANGE: record(dict(revision=dict(type='integer', minimum=0), model=record(FIELDS))),
}
DESCRIPTIONS = {
    IMAGE: 'Ask to share only the visible image width and height in pixels and whether it has unsaved edits.',
    READ: 'Ask to share the visible primitive parameters in millimetres, revision and edit status.',
    CHANGE: 'Only after inspection in this turn, ask to change this draft using its exact revision. No save or export.',
}


def valid_model(value):
    if not isinstance(value, dict) or value.keys() != FIELDS.keys():
        return False
    for key, field in FIELDS.items():
        number = value[key]
        if 'enum' in field:
            if number not in field['enum']:
                return False
        elif (type(number) not in (int, float) or not field.get('minimum', 0) <= number <= 10000
              or ('exclusiveMinimum' in field and not number)):
            return False
    radius = value['holeDiameter'] / 2
    x, y = abs(value['holeX']), abs(value['holeY'])
    if not radius:
        return True
    if value['shape'] == 'box':
        return x + radius < value['width'] / 2 and y + radius < value['depth'] / 2
    return math.hypot(x, y) + radius < value['width'] / 2


def valid_result(command, result, args):
    if not isinstance(result, dict) or type(result.get('dirty')) is not bool:
        return False
    if command == IMAGE:
        return (result.keys() == {'width', 'height', 'dirty'} and
                all(type(result[k]) is int and 0 < result[k] <= MAX for k in ('width', 'height')))
    return (result.keys() == {'revision', 'model', 'dirty'} and type(result['revision']) is int
            and 0 <= result['revision'] <= MAX and valid_model(result['model'])
            and (command == READ or (result['dirty'] and result['model'] == args['model']
                                     and result['revision'] == args['revision'] + 1)))


def descriptors(snapshot, turn):
    if (snapshot.get('reviewRenderer') != turn or snapshot.get('reviewWrapper') != turn
            or type(snapshot.get('documentConsent')) is not int or snapshot['documentConsent'] != 1
            or not re.fullmatch('[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}', snapshot['id'])):
        return {}
    items, seen = {}, set()
    for i, c in enumerate(snapshot['commands']):
        if not isinstance(c, dict) or c.get('appId') not in APPS:
            continue
        cmd, window = c.get('id'), c.get('windowId')
        if cmd not in ((IMAGE,) if c['appId'] == 'image-editor' else (READ, CHANGE)):
            continue
        if (c.keys() != {'appId', 'id', 'windowId', 'description', 'parameters'}
                or not isinstance(window, str) or not re.fullmatch('[1-9][0-9]{0,15}', window)
                or int(window) > MAX or (cmd, window) in seen or not isinstance(c['description'], str)
                or c['parameters'] != SCHEMAS[cmd]
                or json.dumps(c['parameters'], sort_keys=True) != json.dumps(SCHEMAS[cmd], sort_keys=True)):
            return {}
        seen.add((cmd, window))
        items[i] = dict(c, description=DESCRIPTIONS[cmd])
    return {i: c for i, c in items.items() if c['id'] != CHANGE or (READ, c['windowId']) in seen}


class Review:
    def __init__(self, caller, current, session):
        self.caller, self.current, self.session = caller, current, session
        self.expires = time.monotonic() + 60
        self.used, self.inspected = set(), {}
        self.closed = self.busy = False

    async def live(self):
        try:
            return not self.closed and await self.current() and not self.closed and time.monotonic() < self.expires
        except Exception:
            return False

    async def close(self):
        if self.closed:
            return
        self.closed = True
        self.inspected.clear()
        try:
            await self.rpc('cancel-review')
        except Exception:
            pass

    def valid(self, index, args):
        item = self.items[index]
        if index in self.used or self.closed or not isinstance(args, dict):
            return False
        if item['id'] != CHANGE:
            return not args
        revision, expiry = self.inspected.get(item['windowId'], (None, 0))
        return (args.keys() == {'revision', 'model'} and type(args['revision']) is int
                and args['revision'] == revision and revision < MAX and time.monotonic() < expiry
                and valid_model(args['model']))

    async def approve(self, index, args, call_id):
        approved = False
        try:
            if not self.valid(index, args) or self.busy or not await self.live():
                return False
            item = self.items[index]
            expires = self.expires
            if item['id'] == CHANGE:
                expires = min(expires, self.inspected[item['windowId']][1])
            async with asyncio.timeout(expires - time.monotonic()):
                response = await self.caller(dict(type='confirmation', data=dict(
                    session_id=self.session, review=self.turn, index=index,
                    tool_call=dict(id=call_id, name=item['id'], arguments={}))))
            approved = response is True and await self.live() and self.valid(index, args)
            return approved
        except Exception:
            return False
        finally:
            if not approved:
                await self.close()

    async def execute(self, index, args):
        error = json.dumps({'error': ERROR})
        if self.busy or not self.valid(index, args):
            return error
        self.busy = True
        success = False
        try:
            if not await self.live() or not self.valid(index, args):
                return error
            self.used.add(index)
            item = self.items[index]
            expires = self.expires
            if item['id'] == CHANGE:
                _, expiry = self.inspected.pop(item['windowId'])
                expires = min(expires, expiry)
            started = time.monotonic()
            async with asyncio.timeout(expires - started):
                result = await self.rpc('execute', dict(id=self.snapshot, index=index, args=args))
            if (not valid_result(item['id'], result, args) or not await self.live()
                    or time.monotonic() >= expires):
                return error
            if item['id'] == READ:
                self.inspected[item['windowId']] = (result['revision'], started + 28)
            success = True
            return json.dumps(result)
        except Exception:
            return error
        finally:
            self.busy = False
            if not success:
                await self.close()

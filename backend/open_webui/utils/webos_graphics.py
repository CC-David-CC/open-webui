"""One socket-bound, short-lived Desktop review. No asset names or document tokens."""

import asyncio
import hashlib
import json
import math
import re
import time

from open_webui.utils import webos_craft as craft

IMAGE = 'inspect-size-v1'
READ = 'inspect-model-v2'
CHANGE = 'set-parameters-v2'
APPS = ('image-editor', 'replicad') + craft.ALL_APPS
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
    if command in craft.ALL_SCHEMAS:
        return craft.valid_result(command, result, args)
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
        if not isinstance(c, dict) or c.get('appId') not in ('image-editor', 'replicad'):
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
    checked = {i: c for i, c in items.items() if c['id'] != CHANGE or (READ, c['windowId']) in seen}
    checked.update(craft.descriptors(snapshot, turn, renderer=True))
    return checked


class Review:
    def __init__(self, caller, current, session):
        self.caller, self.current, self.session = caller, current, session
        self.expires = time.monotonic() + 60
        self.used, self.inspected = set(), {}
        self.closed = self.busy = False
        self.live_craft, self.step = set(), 0
        self.cursor_copy, self.copy_tools = None, {}
        self.source_ids, self.instruction = frozenset(), ''
        self.craft_mode = self.expected = None
        self.confirmed, self.completed, self.checked = [], [], False
        self.program_steps = ()
        self.program_cell = None
        self.writes = set()
        self.history_direction = None

    def prepare_copy(self, catalog, exposed, evidence):
        """Choose a structured action only within a confirmed live WordCraft grant."""
        if not self.live_craft or self.craft_mode != 'edit' or self.closed or self.step:
            return
        choices = [(action, name) for name, app, action, window in catalog
                   if app == 'wordcraft' and name in exposed and any(
                       self.items[i]['windowId'] == window and self.items[i]['id'] == action
                       and self.items[i]['appId'] == app for i in self.live_craft)]
        if len(dict(choices)) != len(choices) or 'insert-text' not in dict(choices):
            return
        # The context service supplies the text as a JSON list after one line
        # of instructions. Never use file names, chat history or saved preferences.
        passages = []
        if self.source_ids and isinstance(evidence, str):
            try:
                data = json.loads(evidence.partition('\n')[2])
                if isinstance(data, list) and all(isinstance(row, dict) for row in data):
                    passages = [row.get('text') for row in data]
            except (ValueError, RecursionError):
                pass
        self.cursor_copy = craft.CursorCopy.requested(self.instruction, passages)
        if self.cursor_copy:
            self.copy_tools = dict(choices)

    def next_copy_tool(self):
        if self.cursor_copy and self.cursor_copy.passages and not self.closed:
            if not self.step:
                return self.copy_tools['insert-text']
            if self.cursor_copy.verify and self.completed == ['insert-text'] and self.step == 1:
                return self.copy_tools.get('read-document')

    def record(self, command, args, result):
        """Keep bounded facts for the final reply. Do not replay provider claims."""
        self.completed.append(command)
        if command in craft.PROGRAM_SCHEMAS:
            self.confirmed.append(craft.program_receipt(command, result))
            self.program_cell = result.get('cell')
            if command == 'notebook-run' and result['status'] == 'running':
                self.program_steps = self.program_steps[:1]
            return
        if command in craft.READ_ACTIONS:
            if self.expected:
                kind, value = self.expected
                if kind == 'text' and command == 'read-document':
                    self.checked = value in result['text'].replace('\r\n', '\n')
                elif kind == 'cells' and command == 'grid-read-cells':
                    self.checked = value == (result['range'], result['values'])
                elif kind == 'rotation' and command == 'pdf-inspect-pages':
                    self.checked = value == (result['page'], result['rotation'])
            return
        if command in craft.HISTORY:
            self.confirmed.append('Undid one change.' if args['direction'] == 'undo' else 'Redid one change.')
        elif command == 'select-text':
            self.confirmed.append('Selected the requested text.')
        elif command == 'move-cursor':
            self.confirmed.append('Moved the cursor to the ' + args['position'] + '.')
        elif command == 'grid-select-cells':
            self.confirmed.append('Selected ' + result['range'] + '.')
        elif command == 'pdf-go-to-page':
            self.confirmed.append('Opened page ' + str(result['page']) + '.')
        else:
            self.expected, self.checked = None, False
            if command == 'insert-text':
                self.confirmed.append('Replaced the selected text.' if result['status']=='replaced' else 'Inserted text.')
                self.expected = ('text', args['text'].replace('\r\n', '\n'))
            elif command in ('grid-set-cells', 'grid-set-cell'):
                self.confirmed.append('Updated ' + result['range'] + '.')
                self.expected = ('cells', (result['range'], args['values'] if 'values' in args else [[args['input']]]))
            elif command == 'pdf-rotate-page':
                self.confirmed.append(f"Rotated page {result['page']} {args['direction']}.")
                self.expected = ('rotation', (result['page'], result['rotation']))
            elif command in ('format-selection', 'grid-format-cells'):
                where = ' in ' + args['range'] if 'range' in args else ''
                self.confirmed.append(('Applied ' if args['enabled'] else 'Removed ') + args['style'] + where + '.')

    def receipt(self):
        # Saved state and checks come from exact editor results. Text and
        # filenames are not echoed into Markdown or presented as instructions.
        if self.program_steps:
            facts = list(self.confirmed)
            if self.step > len(self.completed):
                facts.append('The last action was not confirmed. Check the selected program before trying again.')
            elif len(self.completed) < len(self.program_steps):
                facts.append('No readback was confirmed.' if facts else 'No program action was confirmed.')
            return ' '.join(facts)
        if self.step > len(self.completed):
            prior = ' '.join(self.confirmed)
            return ((prior + ' ' if prior else '') +
                    'I lost confirmation for the last step. If you stopped, switched files or took over, '
                    'the editor can block a late request. Check the document before trying again.')
        changed = any(c in craft.MUTATIONS or c in craft.HISTORY for c in self.completed)
        facts = self.confirmed.copy()
        if self.cursor_copy and not changed:
            facts.append('No edit was confirmed. Check that the attached file contains the exact value you want to copy.')
        elif self.craft_mode == 'edit' and not changed:
            facts.append('No edit was confirmed. Try asking for one specific change.')
        elif not facts:
            facts.append('I could not confirm that action. Check the open editor and ask again.')
        if changed:
            if self.expected:
                if self.checked:
                    facts.append({'text': 'I read the document and found the text sent to WordCraft.',
                                  'cells': 'I read the cells and found the values sent to GridCraft.',
                                  'rotation': 'I checked the page and its new rotation.'}[self.expected[0]])
                else:
                    facts.append('Check the result in the editor. I could not verify it by reading it back.')
            app = craft.application(self.completed[-1])
            facts.append({'wordcraft':'Use Save in WordCraft to keep the document.',
                          'gridcraft':'Check AutoSave in GridCraft, or use Save.',
                          'pdfcraft':'Use Save in PdfCraft to keep the PDF.'}[app])
        return ' '.join(facts)

    @staticmethod
    def write_key(index, args):
        return index, hashlib.sha256(json.dumps(args, sort_keys=True).encode()).digest()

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
        if self.cursor_copy:
            tool = self.next_copy_tool()
            if not tool or self.copy_tools.get(item['id']) != tool:
                return False
            if item['id'] == 'insert-text' and not self.cursor_copy.permits(args):
                return False
            if item['id'] == 'read-document' and args.get('scope') != 'body':
                return False
        if item['appId'] in craft.PROGRAMS:
            return (index in self.live_craft and not self.source_ids and self.craft_mode == 'program'
                    and self.step == len(self.completed) and self.step < len(self.program_steps)
                    and self.program_steps[self.step] == item['id']
                    and craft.program_steps(self.instruction, item['appId'])[:len(self.program_steps)] == self.program_steps
                    and craft.permitted_program_args(item['id'], args, self.instruction))
        if item['appId'] in craft.APPS:
            return (craft.valid_args(item['id'], args)
                    and (item['id'] not in craft.HISTORY or (self.history_direction == args.get('direction')
                         and not self.step and craft.history_request(self.instruction, item['appId']) == self.history_direction))
                    and (not self.live_craft
                         or craft.allowed_live_args(item['id'], args, self.instruction))
                    and self.write_key(index, args) not in self.writes
                    and (not self.live_craft or (index in self.live_craft and self.step < 6)))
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
            # Explicit live editing in Desktop already names the single
            # current editor. The renderer and wrapper check every ordinal.
            if index in self.live_craft:
                approved = self.valid(index, args) and not self.busy
                return approved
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
            request = dict(id=self.snapshot, index=index, args=args)
            if index in self.live_craft:
                self.step += 1
                request['craftStep'] = self.step
                if self.items[index]['id'] in ('insert-text', 'grid-set-cell', 'grid-set-cells', 'pdf-rotate-page'):
                    self.writes.add(self.write_key(index, args))
            else:
                self.used.add(index)
            item = self.items[index]
            expires = self.expires
            if item['id'] == CHANGE:
                _, expiry = self.inspected.pop(item['windowId'])
                expires = min(expires, expiry)
            started = time.monotonic()
            async with asyncio.timeout(expires - started):
                result = await self.rpc('execute', request)
            if (not valid_result(item['id'], result, args) or not await self.live()
                    or time.monotonic() >= expires):
                return error
            if self.program_cell is not None and result.get('cell') != self.program_cell:
                return error
            if item['id'] == READ:
                self.inspected[item['windowId']] = (result['revision'], started + 28)
            if index in self.live_craft:
                self.record(item['id'], args, result)
            success = True
            if self.program_steps:
                # Even legacy tool rendering must not interpret program text as markup.
                return json.dumps(result).replace('<', '\\u003c').replace('>', '\\u003e').replace('&', '\\u0026')
            return json.dumps(result)
        except Exception:
            return error
        finally:
            self.busy = False
            if not success:
                await self.close()

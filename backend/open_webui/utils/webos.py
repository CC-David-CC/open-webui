"""Opt-in adapter for the KSU worker catalog and QCodex usage receipts."""

import json
import re
from uuid import NAMESPACE_URL, uuid5


def chat_catalog(response):
    models = []
    for model in response.get('data', []):
        info = model.get('webos') or {}
        if (
            info.get('kind') != 'worker_group'
            or info.get('schema') != 1
            or info.get('processor', 'gpu') != 'gpu'
            or info.get('continuation_only')
            or info.get('maintenance')
            or not info.get('slots')
            or not model.get('id')
        ):
            continue
        label = info.get('hardware') or model['id']
        mode = 'Vision' if info.get('vision') else 'Text'
        rates = info.get('cc_per_1000') or {}
        fields = ('resident', 'ram', 'disk', 'input', 'output')
        description = 'Rates unavailable'
        if all(type(rates.get(k)) in (int, float) for k in fields):
            description = (
                f"CC per 1,000 tokens — fresh input {rates['input']}, output {rates['output']}, "
                f"resident {rates['resident']}, RAM {rates['ram']}, disk {rates['disk']}."
            )
        speed = info.get('sample_output_tps')
        if type(speed) in (float, int) and speed > 0:
            description += f' December 2026 sample: {speed:g} output tokens/s.'
        models.append(
            {
                **model,
                'name': f"{model['id'].split('-')[0].upper()} · {label} · {mode}",
                'meta': {'description': description, 'capabilities': {'vision': bool(info.get('vision'))}},
            }
        )
    return {**response, 'data': models}


def prepare_chat(payload, headers, metadata, user_id):
    if "max_completion_tokens" not in payload:
        payload.setdefault("max_tokens", 2048)
    if payload.get('stream'):
        payload.setdefault('stream_options', {})['include_usage'] = True

    # Keep user-controlled chat IDs out of the shared gateway namespace.
    if user_id and metadata and metadata.get('chat_id') and metadata.get('message_id'):
        thread = uuid5(NAMESPACE_URL, f"open-webui/{user_id}/{metadata['chat_id']}")
        turn = uuid5(thread, str(metadata['message_id']))
        headers['X-WebOS-QCodex-Thread'] = str(thread)
        headers['X-WebOS-QCodex-Turn'] = str(turn)
        # Transport retries can receive fresh Open WebUI run IDs. Bind to the
        # stable assistant message and distinguish explicit continuation rounds.
        import hashlib
        import json

        round_id = 'reply'
        if metadata.get('assistant_message_id') or any(
            m.get('role') == 'tool' for m in payload.get('messages', [])
        ):
            round_id = hashlib.sha256(json.dumps(payload['messages'], sort_keys=True).encode()).hexdigest()
        headers['Idempotency-Key'] = 'ow-' + str(uuid5(turn, round_id))


class ReplyText:
    """Filter assistant text even when structured and inline reasoning are mixed."""

    # Keep in sync with DEFAULT_REASONING_TAGS and the WebOS display fallback.
    _names = ('think', 'thinking', 'reasoning', 'reason', 'thought')
    _tags = ('<|begin_of_thought|>', '<|end_of_thought|>', '◁think▷', '◁/think▷')
    _tag = re.compile(r'</?(?:think(?:ing)?|thought|reason(?:ing)?)(?:[ \t][^<>\r\n]{0,192})?>'
                      r'|<\|(?:begin|end)_of_thought\|>|◁/?think▷', re.IGNORECASE)
    _token = re.compile(r'[<◁\[\n]|`+|~+')

    def __init__(self, labels):
        self.citations = {label: f'(Source {i})' for i, label in enumerate(labels, 1)}
        self.pending = ''
        self.depth = 0
        self.code = ''
        self.visible = self.filtered = self.tool = False

    def _partial_tag(self, head):
        head = head.lower()
        if any(marker.startswith(head) for marker in self._tags):
            return True
        if not head.startswith('<') or re.search(r'[>\r\n]', head):
            return False
        word = head.removeprefix('<').removeprefix('/')
        if any(name.startswith(word) for name in self._names):
            return True
        return bool(re.fullmatch(r'(?:think(?:ing)?|thought|reason(?:ing)?)[ \t][^<>\r\n]{0,192}', word))

    def feed(self, chunk, final=False):
        # Hold only a possible delimiter or label, never buffer a whole reply.
        text, self.pending = self.pending + chunk, ''
        out = []
        pos = 0
        while match := self._token.search(text, pos):
            start = match.start()
            if not self.depth:
                out.append(text[pos:start])
            token, pos = match.group(), match.end()
            if token == '\n' and len(self.code) < 3:
                self.code = ''
            if token[0] in ('~', '`') and not self.depth:
                if pos == len(text) and not final and len(token) < 64:
                    self.pending = token
                    break
                if self.code == token:
                    self.code = ''
                elif not self.code and (token[0] == '`' or len(token) >= 3):
                    self.code = token
            if not self.code and token in ('<', '◁'):
                tag = self._tag.match(text, start)
                if tag:
                    self.filtered = True
                    closing = tag.group().lower().startswith(('</', '◁/', '<|end_'))
                    self.depth = max(0, self.depth + (-1 if closing else 1))
                    pos = tag.end()
                    continue
                if not final and len(text) - start < 206 and self._partial_tag(text[start:]):
                    self.pending = text[start:]
                    break
            if not self.code and not self.depth and token == '[':
                if pos == len(text) and not final:
                    self.pending = token
                    break
                if text.startswith('[[', start):
                    # The private broker uses short opaque labels. Bound malformed prefixes.
                    marker = re.match(r'\[\[([^\[\]\n]{1,256})\]\]', text[start:start + 260])
                    if marker:
                        out.append(self.citations.get(marker[1], '(unverified source)'))
                        pos = start + marker.end()
                        continue
                    if not final and len(text) - start < 260 and re.fullmatch(
                        r'\[\[[^\[\]\n]*\]?', text[start:]
                    ):
                        self.pending = text[start:]
                        break
            if not self.depth:
                out.append(token)
        else:
            if not self.depth:
                out.append(text[pos:])
        return ''.join(out)

    def completion(self, data):
        # KSU serves a single Chat Completions choice. Keep usage, tool calls
        # and the provider's separate reasoning field on their native paths.
        for choice in data.get('choices') or ():
            part = choice.get('delta', choice.get('message'))
            if not isinstance(part, dict):
                continue
            text = part.get('content')
            final = 'message' in choice or bool(choice.get('finish_reason'))
            self.tool |= bool(part.get('tool_calls') or part.get('function_call'))
            if isinstance(text, str) or (final and self.pending):
                part['content'] = self.feed(text or '', final)
                self.visible |= bool(part['content'].strip())
            # An all-thought response otherwise never completes in the JSON handler.
            if (final and self.filtered and not self.visible and not self.tool
                    and not data.get('output') and choice.get('finish_reason') in (None, 'stop', 'length')):
                part['content'] = 'The model returned no visible answer.'
                self.visible = True
        return data

    async def stream(self, lines):
        # stream_wrapper assembles complete lines and releases the upstream
        # response in its finally block, including on Stop and disconnect.
        try:
            async for line in lines:
                if line.startswith(b'data:'):
                    payload = line[5:].strip()
                    if payload == b'[DONE]' and self.pending:
                        # Preserve pending punctuation if a transport omitted its final delta.
                        tail = self.feed('', final=True)
                        if tail:
                            last = {'choices': [{'index': 0, 'delta': {'content': tail}}]}
                            yield b'data: ' + json.dumps(last).encode() + b'\n\n'
                    elif payload and payload != b'[DONE]':
                        data = json.loads(payload)
                        line = b'data: ' + json.dumps(self.completion(data)).encode() + b'\n'
                yield line
        finally:
            await lines.aclose()

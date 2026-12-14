"""Run a disposable, loopback-only Open WebUI with a simulated KSU gateway."""

import json
import os
from pathlib import Path
import secrets
import socket
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.request import Request, urlopen
from uuid import UUID

ROOT = Path(__file__).resolve().parents[1]
KEY = secrets.token_hex()
CALLS = []


def worker(name, hardware, **flags):
    return dict(id=f'qwen4-{name}', object='model', owned_by='webos', webos=dict(
        kind='worker_group', schema=1, hardware=hardware, vision=True, slots=1,
        cc_per_1000=dict(resident=0, ram=1, disk=2, input=3, output=4), **flags))


class Gateway(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path != '/v1/models' or self.headers.get('Authorization') != f'Bearer {KEY}':
            return self.send_error(403)
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.end_headers()
        self.wfile.write(json.dumps(dict(object='list', data=[
            worker('a-gpu', 'RTX 4090'), worker('b-gpu', 'RTX 3070'),
            worker('a-cpu', 'Ryzen', continuation_only=True),
            worker('c-gpu', 'Offline', maintenance=True),
        ])).encode())

    def do_POST(self):
        if self.path != '/v1/chat/completions' or self.headers.get('Authorization') != f'Bearer {KEY}':
            return self.send_error(403)
        body = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        # accounts.py also uses this provider for the session-backed browser test.
        if body.get('tools') or body.get('tool_choice'):
            return self.send_error(400, 'Unexpected tools on a plain WebOS chat')
        CALLS.append((body, self.headers))
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self.end_headers()
        for choices, usage in [
            ([dict(index=0, delta=dict(role='assistant', content='Local test reply'))], None),
            ([dict(index=0, delta={}, finish_reason='stop')], None),
            ([], dict(prompt_tokens=5, completion_tokens=3, total_tokens=8)),
        ]:
            event = dict(id='chatcmpl-test', model=body['model'], object='chat.completion.chunk',
                         choices=choices, usage=usage, created=int(time.time()))
            self.wfile.write(f'data: {json.dumps(event)}\n\n'.encode())
        self.wfile.write(b'data: [DONE]\n\n')


def run():
    gateway = ThreadingHTTPServer(('127.0.0.1', 0), Gateway)
    threading.Thread(target=gateway.serve_forever, daemon=True).start()
    password = secrets.token_urlsafe(20)
    email = 'test@example.com'
    with tempfile.TemporaryDirectory() as directory:
        env = dict(PATH=os.environ['PATH'], HOME=directory, DATA_DIR=directory,
                   WEBUI_SECRET_KEY=secrets.token_hex(), USE_SLIM_DOCKER='true', OFFLINE_MODE='true',
                   WEBUI_ADMIN_EMAIL=email, WEBUI_ADMIN_PASSWORD=password, ENABLE_SIGNUP='false',
                   ENABLE_OLLAMA_API='false', ENABLE_PERSISTENT_CONFIG='false',
                   ENABLE_TITLE_GENERATION='false', ENABLE_FOLLOW_UP_GENERATION='false',
                   ENABLE_TAGS_GENERATION='false', ENABLE_VERSION_UPDATE_CHECK='false',
                   OPENAI_API_BASE_URLS=f'http://127.0.0.1:{gateway.server_port}/v1',
                   OPENAI_API_KEYS=KEY, OPENAI_API_CONFIGS='{"0":{"webos":true}}')
        with socket.socket() as listener:
            listener.bind(('127.0.0.1', 0))
            port = listener.getsockname()[1]
            listener.listen()
            proc = subprocess.Popen([sys.executable, '-m', 'uvicorn', 'open_webui.main:app',
                                     '--fd', str(listener.fileno())], pass_fds=(listener.fileno(),),
                                    cwd=ROOT / 'backend', env=env)
        base = f'http://127.0.0.1:{port}'
        headers = {'Content-Type': 'application/json'}

        def request(path, data=None):
            req = Request(base + path, json.dumps(data).encode() if data else None, headers)
            with urlopen(req, timeout=15) as response:
                return response.read()

        try:
            for _ in range(120):
                if proc.poll() is not None:
                    raise RuntimeError('Backend exited')
                try:
                    request('/health')
                    break
                except OSError:
                    time.sleep(0.5)
            auth = json.loads(request('/api/v1/auths/signin', dict(email=email, password=password)))
            headers['Authorization'] = 'Bearer ' + auth['token']
            models = json.loads(request('/api/models'))['data']
            assert {m['id'] for m in models} == {'qwen4-a-gpu', 'qwen4-b-gpu'}, models
            assert all('RTX' in m['name'] and 'RAM 1' in m['meta']['description'] for m in models)
            chat = json.loads(request('/api/v1/chats/new', dict(chat=dict(title='Fixture'))))
            for model in models:
                reply = request('/api/chat/completions', dict(
                    model=model['id'], stream=True, messages=[dict(role='user', content='test')]))
                assert b'Local test reply' in reply and b'total_tokens' in reply, reply
                # Saved turns deliver output through chat events instead of the HTTP stream.
                request('/api/chat/completions', dict(
                    model=model['id'], chat_id=chat['id'], id=model['id'], stream=True,
                    messages=[dict(role='user', content='test')]))
                body, receipt = CALLS[-1]
                UUID(receipt['X-WebOS-QCodex-Thread'])
                UUID(receipt['X-WebOS-QCodex-Turn'])
                assert body['model'] == model['id'] and body['stream_options']['include_usage']
                assert body['max_tokens'] == 2048
                assert set(body) <= {'model', 'messages', 'stream', 'stream_options', 'max_tokens'}, body
            assert len(CALLS) == 4
            first, second = CALLS[1][1], CALLS[3][1]
            assert first['X-WebOS-QCodex-Thread'] == second['X-WebOS-QCodex-Thread']
            assert first['X-WebOS-QCodex-Turn'] != second['X-WebOS-QCodex-Turn']
            print('PASS: selector catalog, rates, two streamed chats and usage', flush=True)
            if '--preview' in sys.argv:
                print(base, email, password, flush=True)
                proc.wait()
        finally:
            proc.terminate()
            proc.wait(timeout=30)
            gateway.shutdown()


if __name__ == '__main__':
    run()

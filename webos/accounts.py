"""Local two-user integration rehearsal. Run with the slim requirements and pgserver."""

import contextlib
import http.client
import json
import os
import secrets
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path
from http.server import ThreadingHTTPServer
from urllib.request import Request, urlopen
from smoke import Gateway, KEY, ROOT, CALLS
import pgserver
from urllib.error import HTTPError

tickets = {secrets.token_urlsafe(32): name for name in ('alice', 'bob')}
active = set(tickets.values())
keys = {name: secrets.token_hex() for name in active}
history = {}


class Broker(Gateway):
    def reply(self, data):
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.end_headers()
        self.wfile.write(json.dumps(data).encode())

    def owner(self):
        return next((k for k, v in keys.items() if self.headers.get('Authorization') == 'Bearer ' + v), None)

    def do_GET(self):
        if not self.owner():
            return self.send_error(401)
        if self.path.startswith('/v1/webui-receipts/'):
            return self.reply({'turns': history.get((self.owner(), self.path.split('/')[-1]), [])})
        self.headers.replace_header('Authorization', 'Bearer ' + KEY)
        super().do_GET()

    def do_DELETE(self):
        if not self.owner():
            return self.send_error(401)
        history.pop((self.owner(), self.path.split('/')[-1]), None)
        self.reply({})

    def do_POST(self):
        if self.path == '/exchange':
            if self.headers.get('Authorization') != 'Bearer ' + KEY:
                return self.send_error(403)
            data = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
            name = tickets.pop(data.get('ticket'), None) or data.get('session')
            if name not in active:
                return self.send_error(401)
            return self.reply(dict(subject=name, name=name, session=name, key=keys[name]))
        if not self.owner():
            return self.send_error(401)
        thread = self.headers['X-WebOS-QCodex-Thread']
        turn = self.headers['X-WebOS-QCodex-Turn']
        assert self.headers['Idempotency-Key'] and thread and turn
        items = history.setdefault((self.owner(), thread), [])
        if not any(item['turn'] == turn for item in items):
            items.append(
                dict(
                    turn=turn,
                    cc=1,
                    pending=False,
                    requests=[
                        dict(
                            worker='RTX 4090',
                            cc=1,
                            status='completed',
                            evaluated=3,
                            resident=2,
                            host_ram=0,
                            local_disk=0,
                            accepted=3,
                            resident_rate=0,
                            host_ram_rate=1,
                            local_disk_rate=2,
                            evaluated_rate=3,
                            accepted_rate=4,
                            tariff='fixture',
                        )
                    ],
                    transfers=[],
                )
            )
        else:
            item = next(item for item in items if item['turn'] == turn)
            item['requests'].append(item['requests'][0].copy())
            item['cc'] += 1
        self.headers.replace_header('Authorization', 'Bearer ' + KEY)
        super().do_POST()
        if '--preview' in sys.argv:
            print('Provider fields', list(CALLS[-1][0]), flush=True)


def test():
    gateway = ThreadingHTTPServer(('127.0.0.1', 0), Broker)
    threading.Thread(target=gateway.serve_forever, daemon=True).start()
    origin = f'http://127.0.0.1:{gateway.server_port}'
    with tempfile.TemporaryDirectory() as directory:
        pg = pgserver.get_server(Path(directory) / 'pg')
        env = dict(
            PATH=os.environ['PATH'],
            HOME=directory,
            DATA_DIR=directory + '/data',
            USE_SLIM_DOCKER='true',
            OFFLINE_MODE='true',
            BYPASS_EMBEDDING_AND_RETRIEVAL='true',
            DATABASE_URL=pg.get_uri(),
            WEBUI_SECRET_KEY=secrets.token_hex(),
            WEBOS_SESSION_SECRET=KEY,
            WEBOS_APP_ORIGIN='http://127.0.0.1:5187',
            WEBOS_PARENT_ORIGIN='http://127.0.0.1:5174',
            WEBOS_SESSION_EXCHANGE=origin + '/exchange',
            ENABLE_SIGNUP='false',
            ENABLE_OLLAMA_API='false',
            ENABLE_PERSISTENT_CONFIG='false',
            ENABLE_TITLE_GENERATION='false',
            ENABLE_FOLLOW_UP_GENERATION='false',
            ENABLE_TAGS_GENERATION='false',
            USER_PERMISSIONS_CHAT_TEMPORARY='false',
            USER_PERMISSIONS_CHAT_SHARE='false',
            ENABLE_VERSION_UPDATE_CHECK='false',
            OPENAI_API_BASE_URLS=origin + '/v1',
            OPENAI_API_KEYS='unused',
            OPENAI_API_CONFIGS='{"0":{"webos":true}}',
        )
        proc = subprocess.Popen(
            [sys.executable, '-m', 'uvicorn', 'open_webui.main:app', '--port', '18276'],
            cwd=ROOT / 'backend',
            env=env,
        )

        def call(path, token='', data=None, method=None, expected=200):
            req = Request(
                'http://127.0.0.1:18276' + path,
                json.dumps(data).encode() if data else None,
                (
                    {'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json'}
                    if token
                    else {'Content-Type': 'application/json'}
                ),
                method=method,
            )
            try:
                with urlopen(req, timeout=15) as res:
                    assert expected == 200
                    return json.load(res)
            except HTTPError as e:
                if e.code != expected:
                    raise AssertionError((path, e.code, e.read()[:400]))

        try:
            for _ in range(120):
                if proc.poll() is not None:
                    raise RuntimeError('backend exited')
                try:
                    call('/health')
                    break
                except OSError:
                    time.sleep(0.5)
            # No new user should see Open WebUI's local administrator workflow.
            public = call('/api/config')
            assert not public.get('onboarding')
            assert not public['features']['enable_login_form']
            assert not public['features']['enable_signup']
            for target in ('/', '/auth?redirect=%2F', '/c/example', '/webos/start'):
                with contextlib.closing(http.client.HTTPConnection('127.0.0.1', 18276, timeout=5)) as conn:
                    conn.request('GET', target, headers={'Sec-Fetch-Dest': 'document'})
                    response = conn.getresponse()
                    assert response.status == 302, (target, response.status)
                    assert response.getheader('Location') == 'http://127.0.0.1:5174/?open=open-webui'
            request = Request('http://127.0.0.1:18276/webos/start', headers={'Sec-Fetch-Dest': 'iframe'})
            with urlopen(request, timeout=5) as response:
                assert b'open-webui-ready' in response.read()
            a, b = tickets
            alice = call('/webos/launch', data={'ticket': a})['token']
            call('/webos/launch', data={'ticket': a}, expected=401)
            bob = call('/webos/launch', data={'ticket': b})['token']
            for token in (alice, bob):
                assert call('/api/v1/auths/', token)['role'] == 'user'
                assert len(call('/api/models', token)['data']) == 2
            chat = call('/api/v1/chats/new', alice, {'chat': {'title': 'Private'}})['id']
            path = '/webos/receipts/' + chat
            call(path, bob, expected=404)
            call(
                '/api/chat/completions',
                alice,
                dict(
                    model='qwen4-a-gpu',
                    chat_id=chat,
                    id='first',
                    stream=True,
                    messages=[dict(role='user', content='Hello')],
                ),
            )
            assert call(path, alice)['turns'][0]['cc'] == 1
            assert next(iter(history))[0] == 'alice'
            call(
                '/api/chat/completions',
                alice,
                dict(
                    model='qwen4-a-gpu',
                    chat_id=chat,
                    id='first',
                    stream=True,
                    messages=[dict(role='user', content='Hello')],
                ),
                expected=409,
            )
            assert CALLS[0][0]['max_tokens'] == 2048
            assert len(CALLS) == 1 and CALLS[0][1]['Idempotency-Key'].startswith('ow-')
            assert call(path, alice)['turns'][0]['cc'] == 1
            reply = secrets.token_urlsafe(32)
            tickets[reply] = 'alice'
            other_device = call('/webos/launch', data={'ticket': reply})['token']
            assert call(path, other_device)['turns'][0]['cc'] == 1
            assert call('/api/v1/chats/' + chat, other_device)['title'] == 'Private'
            call('/api/v1/chats/' + chat, alice, method='DELETE')
            assert not history
            active.remove('alice')
            call('/api/models', alice, expected=401)
            print(
                'PASS PostgreSQL, launch, replay, roles, isolation, metered chat, receipts, deletion and logout',
                flush=True,
            )
            if '--preview' in sys.argv:
                ticket = secrets.token_urlsafe(32)
                tickets[ticket] = 'bob'
                print('Preview ticket', ticket, flush=True)
                proc.wait()
        finally:
            proc.terminate()
            proc.wait(timeout=30)
            pg.cleanup()
            gateway.shutdown()


if __name__ == '__main__':
    test()

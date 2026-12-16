"""Single-process, opt-in WebOS session bridge. No inference key leaves the server."""

import asyncio
import hashlib
import json
import os
import secrets
import time
from contextvars import ContextVar
from uuid import NAMESPACE_URL, uuid5

import httpx
from fastapi import Depends, HTTPException, Request, Response
from fastapi.responses import HTMLResponse, RedirectResponse

EXCHANGE = os.getenv('WEBOS_SESSION_EXCHANGE')
sessions = {}
current = ContextVar('webos_session', default=None)


async def exchange(data):
    async with httpx.AsyncClient(trust_env=False) as client:
        reply = await client.post(
            EXCHANGE, json=data, headers={'Authorization': 'Bearer ' + os.environ['WEBOS_SESSION_SECRET']}
        )
    if reply.status_code != 200:
        raise HTTPException(401, 'Reopen Open WebUI from WebOS')
    return reply.json()


async def validate(token):
    grant = sessions.get(token)
    if not grant or grant['expires'] <= time.monotonic():
        raise HTTPException(401, 'No WebOS session')
    try:
        check = await exchange({'session': grant['session']})
    except HTTPException:
        sessions.pop(token, None)
        raise
    if check['subject'] != grant['subject']:
        raise HTTPException(401)
    current.set(grant)
    return grant


def credential(user):
    grant = current.get()
    if not grant or not user or user.id != grant['uid']:
        raise HTTPException(403, 'Account mismatch')
    return grant['key']


def thread_id(uid, chat):
    return uuid5(NAMESPACE_URL, f'open-webui/{uid}/{chat}')


async def receipts(user, chat, delete=False):
    thread = thread_id(user.id, chat)
    url = os.environ['OPENAI_API_BASE_URLS'] + '/webui-receipts/' + str(thread)
    headers = {'Authorization': 'Bearer ' + credential(user)}
    async with httpx.AsyncClient(trust_env=False) as client:
        for attempt in range(3):
            try:
                res = await client.request('DELETE' if delete else 'GET', url, headers=headers)
                if res.status_code == 200:
                    return res.json()
            except httpx.HTTPError:
                pass
            await asyncio.sleep(0.25 * (attempt + 1))
    raise HTTPException(503, 'Gateway unavailable. Please retry.')


def install(app):
    from open_webui.internal.db import get_async_session
    from open_webui.models.users import Users
    from open_webui.models.chats import Chats
    from open_webui.routers.auths import signup_handler
    from open_webui.utils.auth import create_signin_response, get_verified_user

    if len(os.environ['WEBOS_SESSION_SECRET']) < 32:
        raise RuntimeError('Missing WebOS session secret')
    if len(os.environ['OPENAI_API_BASE_URLS'].split(';')) != 1 or json.loads(
        os.environ['OPENAI_API_CONFIGS']
    ) != {'0': {'webos': True}}:
        raise RuntimeError('WebOS requires a single dedicated inference connection')
    parent = json.dumps(os.environ['WEBOS_PARENT_ORIGIN'])

    @app.get('/webos/start')
    async def start():
        return HTMLResponse(
            """<!doctype html><meta charset=utf-8><p>Opening Open WebUI…</p>
<script>
const origin = """
            + parent
            + """;
addEventListener('message',async e=>{
 if(e.origin!==origin||e.source!==parent||!e.data?.ticket)return;
 const r=await fetch('/webos/launch',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({ticket:e.data.ticket})});
 if(!r.ok){document.querySelector('p').textContent='Session expired. Reopen from WebOS.';return}
 const auth=await r.json();
 if(localStorage.webosOwner!==auth.id){localStorage.clear(); sessionStorage.clear()}
 localStorage.webosOwner=auth.id;
 sessionStorage.webosParent=origin;
 localStorage.token=auth.token;
 location.replace('/');
});
parent.postMessage('open-webui-ready',origin);
</script>""",
            headers={
                'Cache-Control': 'no-store',
                'Content-Security-Policy': 'frame-ancestors ' + os.environ['WEBOS_PARENT_ORIGIN'],
                'Cross-Origin-Embedder-Policy': 'require-corp',
            },
        )

    @app.post('/webos/launch')
    async def launch(request: Request, response: Response, data: dict, db=Depends(get_async_session)):
        if not isinstance(data.get('ticket'), str) or len(data['ticket']) != 43:
            raise HTTPException(400)
        grant = await exchange({'ticket': data['ticket']})
        email = hashlib.sha256(grant['subject'].encode()).hexdigest() + '@webos.invalid'
        user = await Users.get_user_by_email(email, db=db)
        if user is None:
            user = await signup_handler(
                request, email, secrets.token_hex(), grant['name'], db=db, source='webos'
            )
        if user.role != 'user':
            raise HTTPException(403)
        result = await create_signin_response(
            request, user, db, response, set_cookie=True, source='trusted_header'
        )
        for token, old in list(sessions.items()):
            if old['expires'] <= time.monotonic():
                sessions.pop(token, None)
        sessions[result['token']] = dict(grant, uid=user.id, expires=time.monotonic() + 86400)
        response.headers['Cache-Control'] = 'no-store'
        return {'id': user.id, 'token': result['token']}

    @app.get('/webos/receipts/{chat}')
    async def history(chat: str, user=Depends(get_verified_user)):
        row = await Chats.get_chat_by_id_and_user_id(chat, user.id)
        if not row:
            raise HTTPException(404)
        result = await receipts(user, chat)
        thread = thread_id(user.id, chat)
        messages = row.chat.get('history', {}).get('messages', {})
        ids = {str(uuid5(thread, mid)): mid for mid in messages}
        for turn in result['turns']:
            turn['message'] = ids.get(turn['turn'])
        return result

    @app.get('/api/v1/webos/source/{chat_id}/{label}')
    async def source(chat_id: str, label: str, user=Depends(get_verified_user)):
        from open_webui.utils.webos_context import context
        if os.getenv('WEBOS_ASSISTANT') != '1' or len(label) != 24 or not label.isalnum():
            raise HTTPException(404)
        return Response(content=json.dumps(await context(user, chat_id, label=label)),
                        media_type='application/json', headers={'Cache-Control': 'private, no-store'})

    @app.middleware('http')
    async def guard(request, call_next):
        path = request.url.path
        # Direct visits must obtain a new desktop ticket. The embedded frame
        # navigates to / after the one-time exchange and stays on this origin.
        if request.method in ('GET', 'HEAD') and (
            path in ('/', '/auth', '/auth/') or path.startswith('/c/')
            or (path == '/webos/start' and request.headers.get('sec-fetch-dest') == 'document')
        ) and request.headers.get('sec-fetch-dest') != 'iframe':
            return RedirectResponse(
                os.environ['WEBOS_PARENT_ORIGIN'].rstrip('/') + '/?open=open-webui',
                status_code=302, headers={'Cache-Control': 'no-store'},
            )
        if request.method not in ('GET', 'HEAD', 'OPTIONS') and request.headers.get('sec-fetch-site') in (
            'cross-site',
            'same-site',
        ):
            return Response(status_code=403)
        if path.startswith(
            (
                '/openai',
                '/ollama',
                '/api/v1/auths/signin',
                '/api/v1/auths/signup',
                '/api/v1/auths/ldap',
                '/api/v1/auths/api_key',
                '/api/v1/automations',
                '/api/v1/tasks',
                '/api/v1/chats/share',
            )
        ):
            return Response(status_code=403)
        if path.startswith(('/api/', '/ws/', '/webos/receipts/')) and (
            path != '/api/config' or request.headers.get('Authorization')
        ):

            token = request.headers.get('Authorization', '').removeprefix('Bearer ') or request.cookies.get(
                'token'
            )
            try:
                await validate(token)
            except (HTTPException, httpx.HTTPError):
                return Response(status_code=401)
            if path == '/api/v1/auths/signout':
                sessions.pop(token, None)
        result = await call_next(request)
        result.headers['Cross-Origin-Embedder-Policy'] = 'require-corp'
        if path.startswith('/webos/'):
            result.headers['Cache-Control'] = 'private, no-store'
        if 'Content-Security-Policy' not in result.headers:
            result.headers['Content-Security-Policy'] = "frame-ancestors " + os.environ['WEBOS_PARENT_ORIGIN']
        return result


def is_worker(model):
    info = (model or {}).get('webos') or {}
    return bool(
        EXCHANGE
        and current.get()
        and info.get('kind') == 'worker_group'
        and info.get('schema') == 1
        and not info.get('continuation_only')
        and not info.get('maintenance')
        and info.get('slots')
    )

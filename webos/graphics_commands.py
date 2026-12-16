"""Offline guarded editor tests. No model, browser session, account or server."""
import ast
import asyncio
import json
import os
import sys
import time
from types import SimpleNamespace as NS
from unittest.mock import AsyncMock, patch
from uuid import uuid4

from blank_commands import SOURCE, commands, functions, tc
from open_webui.utils import webos_graphics as g

MODEL = dict(format='codi.primitive-model/1', shape='box', width=40, depth=40, height=20,
             holeDiameter=0, holeX=0, holeY=0)
UPDATE = dict(model=dict(MODEL, width=50), revision=1)
SIZE = dict(width=640, height=480, dirty=False)


def descriptor(app, cmd, win='1'):
    return dict(appId=app, windowId=win, id=cmd, parameters=g.SCHEMAS.get(cmd, {}),
                description='PRIVATE' if app != 'calculator' else 'Calculate')


def check_queue_boundary():
    # Exercise the route's actual extraction and forwarding, including a
    # conflicting browser metadata field. Only the route's local flag counts.
    main = ast.parse((SOURCE.parent/'main.py').read_text())
    assignment, = (n for n in ast.walk(main) if isinstance(n, ast.Assign)
                   and any(isinstance(t, ast.Name) and t.id == 'queue' for t in n.targets))
    call, = (n for n in ast.walk(main) if isinstance(n, ast.Call)
             and isinstance(n.func, ast.Name) and n.func.id == 'process_chat_payload')
    flag, = (kw.value for kw in call.keywords if kw.arg == 'queued')
    assert isinstance(flag, ast.Name) and flag.id == 'queue'
    middleware = ast.parse((SOURCE/'middleware.py').read_text())
    forward, = (n for n in ast.walk(middleware) if isinstance(n, ast.Call)
                and isinstance(n.func, ast.Name) and n.func.id == 'prepare_editor_review')
    assert any(kw.arg == 'queued' and isinstance(kw.value, ast.Name) and kw.value.id == 'queued'
               for kw in forward.keywords)
    for expected in (True, False):
        form = dict(queue=expected, metadata=dict(queued=not expected))
        scope = dict(form_data=form)
        exec(compile(ast.Module(body=[assignment], type_ignores=[]), 'main.py', 'exec'), scope)
        assert 'queue' not in form and form['metadata']==dict(queued=not expected)
        assert scope['queue'] is expected


async def exercise(case, paged):
    uid, chat, mid, reply = 'viewer', str(uuid4()), str(uuid4()), str(uuid4())
    message = dict(id=mid, role='user', content='Change width to 50 millimetres')
    stored = dict(message, childrenIds=[reply])
    meta = dict(user_id=uid, chat_id=chat, user_message_id=mid, user_message=message, message_id=reply,
                params=dict(tool_approval_mode='ask'), session_id='socket')
    grant = dict(uid=uid, expires=time.monotonic()+300)
    auth = NS(current=NS(get=lambda:grant), sessions={'fixture':grant})
    record = NS(user_id=uid, meta={}, current_message_id=reply)
    chats = NS(get_chat_metadata_by_id=AsyncMock(return_value=record),
               get_message_by_id_and_message_id=AsyncMock(return_value=stored))
    socket = NS(get_user_id_from_session_pool=AsyncMock(return_value=uid))
    rows = [descriptor('image-editor','inspect'), descriptor('replicad','set-parameters'),
            descriptor('image-editor',g.IMAGE),descriptor('replicad',g.READ,'2'),
            descriptor('replicad',g.CHANGE,'2'),descriptor('calculator','calculate')]
    if paged:
        rows += [descriptor('calculator','op'+str(i)) for i in range(7)]
    snapshot = str(uuid4())
    actions, approvals, catalog = [], [], []
    async def caller(event):
        data = event['data']
        assert data['session_id']=='socket'
        if event['type']=='confirmation':
            assert data['tool_call']['arguments']=={} and data['review']==review.turn
            approvals.append(data['index'])
            if case=='stop-ask':
                raise asyncio.CancelledError()
            return case!='deny'
        action = data['action']
        req = data['request']
        if action=='list':
            if case=='bad-schema':
                rows[2]['parameters']=dict(g.SCHEMAS[g.IMAGE],additionalProperties=0)
            if case=='duplicate':
                rows.append(rows[2])
            return dict(id=snapshot,commands=rows,documentConsent=True if case=='legacy' else 1,
                        reviewRenderer=None if case=='renderer' else req['turn'],
                        reviewWrapper=None if case=='wrapper' else req['turn'])
        assert req['turn']==review.turn==data['review']
        if action=='cancel-review':
            actions.append('cancel')
            return
        i=req['index']
        assert action=='execute' and req['id']==snapshot and i in (2,3,4)
        actions.append(i)
        if case=='stop':
            asyncio.current_task().cancel()
            await asyncio.sleep(0)
        if case=='socket':
            socket.get_user_id_from_session_pool.return_value = None
        if case=='selected':
            record.current_message_id='different'
        if case=='logout':
            auth.sessions.clear()
        if case=='leak':
            return dict(SIZE,path='PRIVATE')
        if i==2:
            return SIZE
        if i==3:
            return dict(model=MODEL,revision=1,dirty=False)
        assert req['args']==UPDATE
        return dict(model=UPDATE['model'],revision=3 if case=='mismatch' else 2,dirty=True)

    scope=dict(Chats=chats, get_event_call=AsyncMock(return_value=caller), time=time, json=json, JSONCodec=json,
               Any=object,prepare_tool_call=tc.prepare_tool_call,requires_tool_approval=AsyncMock(return_value=False),
               get_updated_tool_function=AsyncMock(side_effect=lambda **kw:kw['function']))
    functions(scope,'middleware.py','prepare_editor_review','execute_tool_call','_is_tool_result_error')
    with patch.dict(sys.modules,{'open_webui.socket.main':socket}),patch('open_webui.utils.webos_session',auth,create=True):
        prepare=scope['prepare_editor_review']
        for field in ('internal','subagent','automation_id','tool_approval_resume','assistant_message_id','files'):
            assert not await prepare(dict(meta,**{field:True}),NS(id=uid))
        if case=='queued':
            # Chat.svelte strips pending status. The preceding reply just
            # finished, so the server saved this as a fresh single reply.
            message['meta']={}
            stored['meta']={}
            meta['queued']=False
            review=await prepare(meta,NS(id=uid),queued=True)
            assert review is None
            scope['get_event_call'].assert_not_awaited()
        else:
            review=await prepare(meta,NS(id=uid))
            assert review
        tools=await commands.open_commands(caller,'socket',catalog=catalog,review=None if case=='ordinary' else review)
        assert any(row[1]=='calculator' for row in catalog)
        direct={row[2]:row[0] for row in catalog if row[1]!='calculator'}
        assert 'PRIVATE' not in repr([v['spec'] for v in tools.values()])
        if paged:
            page=await tools['webos_commands']['callable']()
            assert 'PRIVATE' not in page
        if case in ('queued','ordinary','legacy','renderer','wrapper','bad-schema','duplicate'):
            assert not direct
            return
        assert set(direct)==set(g.SCHEMAS)
        meta['tools']=tools
        async def call(cmd,args):
            name=direct[cmd]
            if paged:
                name,args='webos_execute',dict(name=name,args=args)
            item=dict(name=name,arguments=json.dumps(args),call_id='c')
            _,result,_,_=await scope['execute_tool_call']({},meta,caller,item)
            assert 'PRIVATE' not in str(result)
            return result
        if case.startswith('stop'):
            try:
                await call(g.IMAGE,{})
            except asyncio.CancelledError:
                assert actions[-1]=='cancel'
                return
            raise AssertionError()
        if case=='expiry':
            assert json.loads(await call(g.READ,{}))['model']==MODEL
            review.inspected['2']=(1,time.monotonic()-1)
            assert await call(g.CHANGE,UPDATE)==g.ERROR
            assert actions==approvals==[3]
            return
        if case=='mismatch':
            assert json.loads(await call(g.READ,{}))['model']==MODEL
            assert json.loads(await call(g.CHANGE,UPDATE))=={'error':g.ERROR}
            assert actions==[3,4,'cancel']
            return
        if case!='success':
            assert 'error' in (await call(g.IMAGE,{})).lower() or case=='deny'
            assert actions[-1]=='cancel'
            return
        assert json.loads(await call(g.IMAGE,{}))==SIZE
        await call(g.CHANGE,UPDATE)
        assert actions==[2]
        assert json.loads(await call(g.READ,{}))['model']==MODEL
        for bad in [dict(UPDATE,path='PRIVATE'),dict(UPDATE,revision=True),dict(UPDATE,revision=5),
                    dict(UPDATE,model=dict(MODEL,holeDiameter=40)),dict(UPDATE,model=dict(MODEL,width='40'))]:
            await call(g.CHANGE,bad)
        assert actions==[2,3]
        assert json.loads(await call(g.CHANGE,UPDATE))['revision']==2
        await call(g.CHANGE,UPDATE)
        assert actions==approvals==[2,3,4]


async def main():
    check_queue_boundary()
    for paged in (False,True):
        for case in ('queued','ordinary','legacy','renderer','wrapper','bad-schema','duplicate','success','stop','stop-ask',
                     'expiry','mismatch','selected','socket','logout','leak','deny'):
            await asyncio.create_task(exercise(case,paged))
        print('PASS', 'paged' if paged else 'direct','saved turn, queued fallback, typed approval, stale, Stop, legacy, mixed commands')


if __name__=='__main__':
    with patch.dict(os.environ,WEBOS_PARENT_ORIGIN='https://desktop.invalid'):
        asyncio.run(main())

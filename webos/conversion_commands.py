"""Offline WebUI conversion command contract, including old adapters and Stop."""
import asyncio
from copy import deepcopy
from hashlib import sha256
import json
import os
from pathlib import Path
import sys
from uuid import uuid4

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'backend'))
from open_webui.utils import webos_commands as w

os.environ['WEBOS_PARENT_ORIGIN']='https://desktop.invalid'
path = 'Music/test.FLAC'
args = dict(path=path,revision=12,format='wav')
name = 'webos_files_review_convert'
msg = dict(role='user',id=str(uuid4()),content='Convert Music/test.FLAC to wav.')
metadata = dict(user_message=msg,user_message_id=msg['id'],session_id='tab',user_id='owner',
                message_id=str(uuid4()),chat_id=str(uuid4()))
grant = w.conversion_request(metadata,dict(msg))
assert grant[0] == (path,'wav')
for stale in ('automation_id','regeneration_message_id','assistant_message_id','internal','subagent',
              'files','tool_ids','skill_ids','tool_approval_resume'):
    assert w.conversion_request(dict(metadata,**{stale:True}),msg) is None
for altered in [dict(msg,id='old'),dict(msg,role='assistant'),dict(msg,files=[{}]),dict(msg,content='old'),dict(msg,user_id='other')]:
    assert not w.conversion_request(metadata,altered)

key = str(uuid4())
digest = sha256((key+'\0'+path).encode()).hexdigest()
prior = [dict(appId='calculator',id='calculate',windowId=str(i),parameters=dict(type='object'),
              description='calculator') for i in range(12)]
command = dict(appId='files',id='review-convert',windowId='1',description='PRIVATE',
               parameters=w._conversion_schema())
listing = dict(id=key,commands=prior+[command],conversionConsent=1,conversionWrapper=1,
               convertOffers=[dict(index=len(prior),revision=12,digest=digest)])

for invalid in ('Do not convert a.wav to flac', 'convert http://a/b.flac to wav', 'convert a.wav to wav',
                'convert a.wav to flac and save', 'convert ../a.wav to flac', 'Explain how to convert a.wav to flac'):
    assert w.requested_conversion(invalid) is None
offer = listing['convertOffers'][0]
for invalid in (dict(convertOffers=[offer]*2),dict(convertOffers=[dict(offer,extra=True)]),
                dict(convertOffers=[dict(offer,index=1)]),dict(convertOffers=[dict(offer,revision=True)]),
                dict(conversionConsent=True),dict(commands=prior+[dict(command,windowId='new')]),
                dict(commands=prior+[dict(command,parameters=dict(command['parameters'],additionalProperties=True))])):
    assert not w.conversion_offer(dict(listing,**invalid),grant[0])
assert not w.valid_file_args('review-open',dict(path=path,revision=12))
assert not w.valid_file_args('unknown',{})


async def main():
    calls = []
    sent = asyncio.Event()
    response = {'status':'prepared'}
    snapshot = deepcopy(listing)
    async def caller(event):
        data = event['data']
        assert data['session_id']=='tab'
        calls.append(data)
        if data['action']=='list':
            if 'conversion' not in data:
                return snapshot
            assert data['conversion']==dict(version=1,turn=data['request']['turn'],chat=grant[2],message=grant[4])
            return dict(snapshot,conversionRenderer=data['request']['turn']) if renderer else snapshot
        if data['action']=='cancel-convert':
            return None
        assert data['action']=='execute'
        sent.set()
        if response=='wait':
            await asyncio.Future()
        if response=='raise':
            raise RuntimeError('PRIVATE')
        return response

    async def resolve():
        calls.clear()
        sent.clear()
        catalog=[]
        tools=await w.open_commands(caller,'tab',conversion=grant,catalog=catalog)
        assert list(tools)==[name] and catalog==[(name,'files','review-convert','1')]
        guidance=w.browser_guidance(catalog,{name})
        exposed=json.dumps(tools[name]['spec'])+guidance
        assert 'Never claim conversion' in guidance and 'Save new copy' in guidance
        assert not any(value in exposed for value in (path,'PRIVATE',digest,key))
        return tools[name]['callable']

    for sid in ('automation:task','another-tab'):
        assert not await w.open_commands(caller,sid,conversion=grant)
    assert not await w.open_commands(caller,'tab',conversion=grant,confirm=True)
    assert not calls
    renderer=False
    assert not await w.open_commands(caller,'tab',conversion=grant)
    snapshot['conversionRenderer']='0'*32
    assert not await w.open_commands(caller,'tab',conversion=grant)
    snapshot=deepcopy(listing)
    renderer=True
    for field in ('conversionConsent','conversionWrapper','convertOffers'):
        snapshot.pop(field)
        assert not await w.open_commands(caller,'tab',conversion=grant)
        snapshot=deepcopy(listing)
    # Conversion is hidden on ordinary turns without renumbering other offers.
    snapshot.update(documentConsent=1, commands=[
        dict(command,id='inspect-folder',parameters=dict(type='object',properties={'query':{}})), command,
        prior[0], dict(prior[0],appId='text',id='inspect-document'),
        dict(prior[0],appId='spreadsheet',id='new-blank')],convertOffers=[dict(offer,index=1)])
    tools=await w.open_commands(caller,'tab')
    assert set(tools)=={'webos_files_inspect_folder','webos_calculator_calculate','webos_text_inspect_document'}
    for label,index in [('webos_files_inspect_folder',0),('webos_calculator_calculate',2),
                        ('webos_text_inspect_document',3)]:
        await tools[label]['callable']()
        assert calls[-1]['request']['index']==index
    snapshot=deepcopy(listing)
    # Generic direct and paged discovery must never bypass the fresh-message gate.
    for length in (0,len(prior)):
        snapshot['commands']=prior[:length]+[command]
        tools=await w.open_commands(caller,'tab')
        assert name not in tools
        if length:
            assert name not in await tools['webos_commands']['callable'](query='convert')
            assert 'error' in await tools['webos_execute']['callable'](name,args)
    snapshot=deepcopy(listing)
    for change in (dict(path=path.lower()),dict(format='WAV'),dict(revision=True),dict(revision=11),
                   dict(output='private.wav'),dict(args=[]),dict(url='file:///etc')):
        run=await resolve()
        assert 'error' in json.loads(await run(**dict(args,**change)))
        assert len(calls)==1
    run=await resolve()
    assert json.loads(await run(**args))=={'status':'prepared'}
    assert calls[1]['request']==dict(turn=calls[0]['request']['turn'],index=len(prior),id=key,args=args)
    assert 'error' in json.loads(await run(**args)) and len(calls)==2
    for response in ({'status':'prepared','private':'PRIVATE'},{'status':'opened'},{'entries':[]},None,'raise'):
        run=await resolve()
        result=await run(**args)
        assert 'error' in result and 'PRIVATE' not in result
    response={'status':'cancelled'}
    assert json.loads(await (await resolve())(**args))==response
    response='wait'
    run=await resolve()
    task=asyncio.create_task(run(**args))
    await sent.wait()
    task.cancel()
    try:
        await task
    except asyncio.CancelledError:
        pass
    else:
        raise AssertionError('Stop swallowed')
    assert [x['action'] for x in calls]==['list','execute','cancel-convert']
    assert calls[-1]['request']==dict(turn=calls[0]['request']['turn'],index=len(prior),id=key)
    print('PASS WebUI conversion admission, direct/paged denial, exact private binding, status and Stop')

asyncio.run(main())

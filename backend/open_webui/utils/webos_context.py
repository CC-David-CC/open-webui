"""WebOS foreground context. Resolve membership and ownership in WebUI's database."""
import os
from pathlib import PurePath
from uuid import UUID

import httpx
from fastapi import HTTPException
from sqlalchemy import select

from open_webui.internal.db import get_async_db_context
from open_webui.models.chats import Chat, ChatFile
from open_webui.models.files import File
from open_webui.utils import webos_session


async def permitted_files(user, chat_id, ids):
    async with get_async_db_context(None) as db:
        rows = await db.scalars(
            select(ChatFile.file_id).join(Chat, Chat.id == ChatFile.chat_id)
            .join(File, File.id == ChatFile.file_id)
            .where(Chat.id == chat_id, Chat.user_id == user.id, ChatFile.user_id == user.id,
                   File.user_id == user.id, ChatFile.file_id.in_(ids))
        )
        return set(rows.all())


async def snapshots(user, chat_id, ids=None):
    async with get_async_db_context(None) as db:
        rows = (await db.execute(
            select(ChatFile, File).join(File, File.id == ChatFile.file_id)
            .join(Chat, Chat.id == ChatFile.chat_id)
            .where(Chat.id == chat_id, Chat.user_id == user.id, ChatFile.user_id == user.id,
                   File.user_id == user.id).order_by(File.id)
        )).all()
        sources = []
        for grant, file in rows:
            if ids is not None and file.id not in ids:
                continue
            if PurePath(file.filename).suffix.lower() not in ('.md', '.txt', '.docx'):
                continue
            text = (file.data or {}).get('content')
            if not isinstance(text, str) or not text.strip() or len(text) > 50000:
                raise HTTPException(422, 'Choose an extracted text document up to 50,000 characters.')
            sources.append(dict(file_id=file.id, grant=grant.id, name=PurePath(file.filename).name,
                                revision=f'{file.updated_at}/{file.hash}', text=text))
        return sources


async def context(user, chat_id, ids=None, **payload):
    webos_session.credential(user)
    grant = webos_session.current.get()
    sources = await snapshots(user, chat_id, ids)
    if ids and ids != await permitted_files(user, chat_id, ids):
        raise HTTPException(409, 'Check your current chat attachments.')
    endpoint = webos_session.EXCHANGE.rsplit('/', 1)[0] + '/context'
    async with httpx.AsyncClient(trust_env=False, timeout=95) as client:
        response = await client.post(endpoint, headers={'Authorization':'Bearer ' + os.environ['WEBOS_SESSION_SECRET']},
                                     json=dict(session=grant['session'], thread=str(UUID(chat_id)),
                                               files=sources, **payload))
    if response.status_code != 200:
        raise HTTPException(409, 'Check file access or choose a narrower selection.')
    if sources != await snapshots(user, chat_id, ids):
        raise HTTPException(409, 'Attachments changed. Ask again.')
    if (await webos_session.exchange({'session': grant['session']}))['subject'] != grant['subject']:
        raise HTTPException(403)
    reply = response.json()
    if ids and len(ids) != len(sources):
        reply['notice'] = ('Only text, Markdown and DOCX uploads support document search. ' +
                           reply.get('notice', '')).strip()
    return reply

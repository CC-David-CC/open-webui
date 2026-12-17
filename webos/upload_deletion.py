"""Offline upload/deletion regression. Run with the slim backend Python and -B."""

import asyncio
from io import BytesIO
import os
import sys
import tempfile
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, call, patch
from zipfile import ZIP_DEFLATED, ZipFile


def word_document(body=None, *, strict=False):
    """A tiny Word document with a real package, relationship and text."""
    output = BytesIO()
    with ZipFile(output, 'w', ZIP_DEFLATED) as archive:
        archive.writestr('[Content_Types].xml', (
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
            '<Override PartName="/word/document.xml" '
            'ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
            '</Types>'
        ))
        archive.writestr('_rels/.rels', (
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="rId1" Target="word/document.xml" '
            'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument"/>'
            '</Relationships>'
        ))
        namespace = ('http://purl.oclc.org/ooxml/wordprocessingml/main' if strict
                     else 'http://schemas.openxmlformats.org/wordprocessingml/2006/main')
        if body is None:
            body = (
                '<w:p><w:r><w:t>Juniper Picnic</w:t></w:r></w:p>'
                '<w:p><w:r><w:t xml:space="preserve">The blue ticket code is </w:t></w:r>'
                '<w:del><w:r><w:delText>OLD</w:delText></w:r></w:del>'
                '<w:r><w:rPr><w:vanish/></w:rPr><w:t>Hidden</w:t></w:r>'
                '<w:r><w:rPr><w:b/></w:rPr><w:t>LILAC-</w:t></w:r><w:r><w:t>482.</w:t></w:r></w:p>'
            )
        archive.writestr('word/document.xml', f'<w:document xmlns:w="{namespace}"><w:body>{body}</w:body></w:document>')
        archive.writestr('word/comments.xml', '<comment>Private notes</comment>')
    return output.getvalue()


async def check():
    import httpx
    from fastapi import FastAPI, HTTPException
    from open_webui.internal.db import Base, engine, async_engine, get_async_db
    from open_webui.models.knowledge import Knowledge, KnowledgeFile
    from open_webui.retrieval.vector import async_client
    from open_webui.retrieval.loaders.main import Loader
    from open_webui.routers import files, retrieval

    assert engine.url.get_backend_name() == 'sqlite'
    for table in ('file', 'knowledge', 'knowledge_directory', 'knowledge_file', 'access_grant'):
        Base.metadata.tables[table].create(engine)
    user = SimpleNamespace(id='owner', role='user', email='owner@example.invalid', name='Owner')
    app = FastAPI()
    app.include_router(files.router, prefix='/files')
    app.dependency_overrides[files.get_verified_user] = lambda: user
    vector = Mock()
    factory = Mock(return_value=vector, side_effect=PermissionError('native vector initialization forbidden'))
    events = AsyncMock()

    async def upload(name='sample.md', content_type='text/markdown', body=b'Local sample', *, indexed=False):
        response = await client.post('/files/', files={'file': (name, body, content_type)})
        assert response.status_code == 200, response.text
        row = await files.Files.get_file_by_id(response.json()['id'])
        assert row.data['status'] == 'completed', row.data.get('error')
        assert row.hash and row.data['content']
        assert ('collection_name' in row.meta) == indexed
        assert Path(row.path).read_bytes() == body
        events.reset_mock()
        return row

    async def delete(row, status=200):
        response = await client.delete(f'/files/{row.id}')
        assert response.status_code == status, response.text
        if status == 200:
            assert response.json() == {'message': 'File deleted successfully'}
            assert not Path(row.path).exists()
            assert await files.Files.get_file_by_id(row.id) is None
            events.assert_awaited_once()
            assert events.await_args.args[1] == files.EVENTS.FILE_DELETED
            assert events.await_args.kwargs['subject_id'] == row.id
        else:
            events.assert_not_awaited()

    with (
        patch.object(async_client, 'get_vector_db_client', factory),
        patch.object(files, 'publish_event', events),
        patch.object(retrieval, 'publish_event', AsyncMock()),
        patch.object(files, 'emit_to_users', AsyncMock()),
    ):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url='https://example.invalid') as client:
            row = await upload()
            access = AsyncMock(return_value=False)
            with patch.object(user, 'id', 'other'), patch.object(files, 'has_access_to_file', access):
                await delete(row, 404)
                assert access.await_args.args == (row.id, 'write', user)
                assert Path(row.path).exists() and await files.Files.get_file_by_id(row.id)
            with patch.object(files.Files, 'delete_file_by_id', AsyncMock(return_value=False)):
                await delete(row, 400)
                assert Path(row.path).exists() and await files.Files.get_file_by_id(row.id)
            await delete(row)
            await delete(await upload('text.TXT', 'text/plain'))
            # Exercise the configured extractor even when native indexing is disabled.
            docx = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
            row = await upload('report.docx', docx, word_document())
            assert row.data['content'].splitlines() == ['Juniper Picnic', '', 'The blue ticket code is LILAC-482.']
            # Only the WebOS slim path opts in. Other slim installations
            # still require an external document converter.
            loader = Loader({'rag.content_extraction_engine': '', 'rag.file.max_size': 10})
            with patch.dict(os.environ, WEBOS_SESSION_EXCHANGE=''):
                try:
                    loader.load('report.docx', docx, row.path)
                except HTTPException as error:
                    assert error.status_code == 503
                else:
                    raise AssertionError('Unexpected DOCX reader outside WebOS')
            await delete(row)
            table = (
                '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Tea</w:t><w:tab/><w:t>3</w:t>'
                '<w:br/><w:t>Café</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'
            )
            row = await upload('strict.DOCX', docx, word_document(table, strict=True))
            assert row.data['content'] == 'Tea\t3\nCafé'
            await delete(row)
            for body in (b'plain text', word_document(''), word_document('<w:p>')):
                bad = Path('sample.docx')
                bad.write_bytes(body)
                try:
                    loader.load(bad.name, docx, str(bad))
                except ValueError as error:
                    assert '.txt' in str(error)
                else:
                    raise AssertionError('Expected a readable Word body')
                finally:
                    bad.unlink()
            factory.assert_not_called()

            row = await upload()
            with patch.object(files.Storage, 'delete_file', side_effect=OSError('storage failed')):
                await delete(row, 400)
                assert Path(row.path).exists()
            factory.assert_not_called()

            # The same text upload outside WebOS or with bypass off still
            # requires native cleanup. A real failure must remain visible.
            row = await upload()
            with patch.dict(os.environ, WEBOS_SESSION_EXCHANGE=''):
                await delete(row, 400)
                factory.assert_called_once()
            factory.side_effect = None
            enabled = {'rag.bypass_embedding_and_retrieval': False}
            row = await upload()
            with patch.dict(files.Config.DEFAULTS, enabled):
                await delete(row)
                vector.delete.assert_called_once_with(f'file-{row.id}', None, None)

            # Simulate an earlier native embedding by mocking only the writer.
            # The real indexer must persist the marker across profile changes.
            vector.reset_mock()
            with (
                patch.dict(files.Config.DEFAULTS, enabled),
                patch.object(retrieval, 'save_docs_to_vector_db', AsyncMock(return_value=True)) as save,
            ):
                row = await upload(indexed=True)
                save.assert_awaited_once()
                assert row.meta['collection_name'] == f'file-{row.id}'
            await delete(row)
            vector.delete.assert_called_once_with(f'file-{row.id}', None, None)

            # A later knowledge link counts even if absent from upload metadata.
            vector.reset_mock()
            row = await upload()
            async with get_async_db() as db:
                db.add(Knowledge(id='kb', user_id=user.id, name='Test', description='', created_at=1, updated_at=1))
                await db.commit()
                db.add(KnowledgeFile(id='link', knowledge_id='kb', file_id=row.id, user_id=user.id,
                                     created_at=1, updated_at=1))
                await db.commit()
            await delete(row)
            assert vector.delete.call_args_list == [
                call('kb', None, {'file_id': row.id}),
                call('kb', None, {'hash': row.hash}),
                call(f'file-{row.id}', None, None),
            ]
            async with get_async_db() as db:
                assert await db.get(KnowledgeFile, 'link') is None

            vector.reset_mock()
            # The extraction path, not a filename allowlist, determines whether a native index exists.
            await delete(await upload('other.log', 'text/plain'))
            vector.delete.assert_not_called()

            for data, meta in [
                ({'status': 'failed'}, {}),
                ({'status': 'processing'}, {}),
                ({}, {'data': {'knowledge_id': 'kb'}}),
                ({}, {'collection_name': 'legacy'}),
                ({}, {'data': None}),
            ]:
                vector.reset_mock()
                row = await upload()
                await files.Files.update_file_data_by_id(row.id, data)
                await files.Files.update_file_metadata_by_id(row.id, meta)
                await delete(row)
                vector.delete.assert_called_once_with(f'file-{row.id}', None, None)
    await async_engine.dispose()
    engine.dispose()


if __name__ == '__main__':
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'backend'))
    with tempfile.TemporaryDirectory() as root, patch.dict(os.environ, clear=True):
        os.chdir(root)
        Path('data').mkdir()
        os.environ.update(
            HOME=root, PYTHON_DOTENV_DISABLED='1', GLOBAL_LOG_LEVEL='CRITICAL',
            DATA_DIR=root + '/data', STATIC_DIR=root + '/static',
            USE_SLIM_DOCKER='true', OFFLINE_MODE='true', ENABLE_DB_MIGRATIONS='false',
            WEBOS_APP_ORIGIN='https://example.invalid', WEBOS_SESSION_EXCHANGE='https://example.invalid/exchange',
            BYPASS_EMBEDDING_AND_RETRIEVAL='true', VECTOR_DB='pgvector', WEBUI_SECRET_KEY='synthetic-offline',
        )
        asyncio.run(check())
    print('WebOS upload deletion checks passed')

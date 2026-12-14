"""Opt-in adapter for the KSU worker catalog and QCodex usage receipts."""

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

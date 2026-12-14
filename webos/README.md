# Open WebUI for WebOS

This is an independent app repository. Keep main aligned with open-webui/open-webui main.
Merge reviewed upstream updates into webos/ksu and rerun the smoke test before considering
a WebOS parent pin. No launcher, production credentials, or deployment are included.

## Local test

From the repository root on Linux with uv installed, run

```sh
uv venv --python 3.12
uv pip install -r backend/requirements-slim.txt
.venv/bin/python webos/smoke.py
```

The test starts the real slim backend and a simulated provider on ephemeral loopback
ports, creates a disposable SQLite account and exercises the authenticated catalog and
streaming chat routes. Prices, models and replies are fixtures. To try the browser UI,
run the test with `--preview` and use its disposable login. If there is no frontend build,
use Node 22 in a second terminal with `npm ci` and
`WEBUI_BACKEND_URL=http://127.0.0.1:PORT npx vite dev --host 127.0.0.1`
using the printed backend port. Stop the preview with Ctrl+C.

## Integration contract

The opt-in OpenAI connection flag is `OPENAI_API_CONFIGS='{"0":{"webos":true}}'`
for connection zero. The intended API base is `https://api.ksu.codes/v1`.
Use dynamic discovery. A manual list bypasses worker capability checks. The selector
uses the advertised hardware and vision support, with the five CC rates per thousand
tokens in the description. Hardware labels do not guarantee throughput. CPU workers
marked continuation-only and workers in maintenance are omitted.

A saved chat and assistant message map to user-scoped QCodex thread and turn UUIDs.
Streaming requests ask for usage. For settlement, use the owner's authenticated
`GET /v1/goal-usage?scope=turn&thread=…&turn=…` receipt once pending reaches zero.
Only gateway receipts can distinguish resident, host RAM, local disk, evaluated and
accepted tokens. Never debit from streamed token counts or advertised rates.

Before shared testing, bind each session to its WebOS account on the server.
A shared provider key charges its owner for every user. Keep automatic title, tag,
follow-up and autocomplete requests disabled to avoid extra metered calls. Add
per-request webos_max_cc, replay-safe request IDs per model call and receipt display
before enabling spending. CPU continuation requires a prepared parent, a quote,
and a separate child thread. Cross-host copies need explicit transfer approval,
a ceiling and status reconciliation through /v1/chat-cache. None of those actions
are performed by the preview.

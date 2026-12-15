# Open WebUI for WebOS

This repository owns the app and its desktop launcher. Keep main aligned with
open-webui/open-webui main. Merge reviewed updates into webos/ksu, run the tests below,
and update the WebOS test assembly pin only after qualification. The integration is
opt-in. The ordinary Open WebUI authentication flow remains available outside this profile.

## Signed-in browser checks on December 15, 2026

Open **Office → Open WebUI** from a signed-in WebOS desktop. Search the model
picker, dismiss it and type a draft. Close the app without sending. Reopen
it in the same browser tab to recover the draft. To remove it with a
keyboard, select the text and press Backspace.

| Chromium renderer | 1366 × 810 | 820 × 1100 | 390 × 844 |
| --- | --- | --- | --- |
| NVIDIA RTX PRO 6000 | Passed | Passed | Passed |
| SwiftShader enabled explicitly | Passed | Passed | Passed |

The six runs reached an unsent draft within six seconds of launching the app
and recovered it after reopening. The smaller layouts used emulated touch.
A hardware GPU was optional for this workflow with SwiftShader enabled.
Automatic fallback, Intel hardware and physical touch devices still need
verification. These tests measured the browser interface only. They sent
no message and did not exercise model output or billing.

On one phone-sized run an automated clear left the draft selected. Select
All and Backspace cleared it, and it stayed empty across a second reopen on
the phone and tablet checks that used the keyboard. The browser also logged
missing settings and Ollama version responses and a denied guest-network
status request. Those responses did not prevent draft recovery.

The tested launcher is `0d61e88994b7f43dea0c4e6a6c1d5b9f18a5f186`.
[The WebOS sign-in repair](https://github.com/CC-David-CC/WebOS/commit/26eedf70e58aaabd4c73759590ad684724fdbc9f)
registers the launch and private exchange handlers.

## Direct links and automatic sign-in

In the WebOS profile, a top-level visit to the app root, a chat URL or the
auth page goes to `WEBOS_PARENT_ORIGIN/?open=open-webui`. WebOS restores its
own session or shows its account sign-in form. After sign-in the desktop
activates the user's existing Open WebUI window or opens one. A direct URL
never selects a user or transfers a chat ID. Administrator onboarding and
the local login form stay off even with an empty app database.

Register `webos/app.mjs` in the signed-in desktop menu and include the app
origin in the desktop frame policy. Build the redirect handler into the
desktop before generating its release manifest. The input must already
include the Open WebUI menu entry. Write to a new output file.

```sh
node webos/link-desktop.mjs /path/to/active-system/app.js /path/to/output/app.js
node --test webos/link-desktop.test.mjs
```

The launcher exchanges a one-use ticket in the embedded frame. Preserve
the browser's Sec-Fetch-Dest header through the reverse proxy so the
frame stays on the app origin. Keep the app database and browser storage
on a dedicated origin. Only the account, wallet and billing infrastructure
are shared with other WebOS chat interfaces. Conversation histories remain
separate.

## Metered chat

The WebOS profile omits Open WebUI's automatic built-in tools, including
previous-chat search, notes, memories, and calendars. Plain text chat uses
the current conversation. The provider still meters actual input, cache
loads and output. Changing the tool list can cause a fresh prompt evaluation.

## Tools from open windows

The desktop provides `window.codiDesktopCommands`. On each interactive turn
the server asks the originating WebUI socket for its mounted commands.
The launcher accepts requests only from its own WebUI frame and origin.
It keeps window and document bindings in the parent, checks the current
session, and calls the registered handler. A closed window or replaced
document invalidates that target. There is no new confirmation dialog.
A registered command may change a document or perform a save. Existing
application rules still apply. Minimized windows still count as open.

* With no commands or uploads, the chat sends zero automatic tools.
* Up to six small commands appear as native function tools. Above six
  commands or 5,000 serialized characters, `webos_commands` finds matching
  schemas in pages of six and `webos_execute` runs a selected command.
  Both modes include `ask_user` and `write_todos`.
* An uploaded file adds `view_file` and `display_file`, scoped to the
  conversation's attachments. Set `BYPASS_EMBEDDING_AND_RETRIEVAL=true`
  in the offline WebOS profile to extract text without a vector service.
* Each model request, including a follow-up with a tool result, gets its
  own idempotency key and contributes to the same assistant turn receipt.
  Tool results already in the conversation remain part of that conversation.

Deploy the frontend, backend and matching launcher together. Rebuild the
desktop launcher inventory with the new app hash. Refresh the desktop
and reopen the app to pick up the launcher.

## Local qualification

From the repository root on Linux, with uv and Node 22 installed, run

```sh
uv venv --python 3.12
uv pip install -r backend/requirements-slim.txt pgserver==0.1.4
.venv/bin/python webos/commands.py
node --test webos/*.test.mjs
.venv/bin/python webos/smoke.py
.venv/bin/python webos/accounts.py
```

To also exercise a mounted Calculator and an upload, set `CALC_FIXTURE`
for the browser test to a local directory containing the desktop command
registry as `registry.mjs`, the Calculator module as `calc.mjs`, and its
matching `engine-worker.mjs`. These app artifacts stay outside this fork.

The smoke test exercises a disposable SQLite backend. The account rehearsal uses
temporary PostgreSQL, two synthetic WebOS identities and a loopback provider.
It exercises account separation, a second login, duplicate submission, logout,
receipt access and deletion. All amounts in the browser rehearsal are fixtures.

For the browser test, run the following in separate terminals. The preview prints
a one-use ticket and must stay open until the browser test completes.

```sh
.venv/bin/python webos/accounts.py --preview
```

```sh
npm ci --ignore-scripts
npm run crypto:verify
WEBUI_BACKEND_URL=http://127.0.0.1:18276 npx vite dev --host 127.0.0.1 --port 5187 --strictPort
```

```sh
tools=$(mktemp -d)
npm install --prefix "$tools" playwright@1.56.1
"$tools/node_modules/.bin/playwright" install chromium
read -rs PREVIEW_TICKET
NODE_PATH="$tools/node_modules" PREVIEW_TICKET="$PREVIEW_TICKET" node webos/browser.cjs
```

Paste the printed ticket at the read prompt. Stop the preview and Vite with Ctrl+C.
The test uses the real app launcher with a simulated desktop host on port 5174.
The PostgreSQL wallet and gateway integration test lives in the WebOS assembly
as tests/open_webui_pg.py and uses the pinned platform repositories.

## WebOS integration contract

Use a dedicated app origin and database, one WebUI process and one launch broker.
Both keep temporary session bindings in memory. Restarting either requires reopening
the app. The launcher accepts an HTTPS origin supplied by WebOS, plus an explicit
loopback exception for the local browser test.

- Set WEBOS_APP_ORIGIN to the app origin and WEBOS_PARENT_ORIGIN to the desktop origin.
- WEBOS_SESSION_EXCHANGE points to the private /internal-open-webui/session endpoint.
  WEBOS_SESSION_SECRET is the hexadecimal encoding of the broker's random credential.
  Keep it stable, private and separate from WEBUI_SECRET_KEY.
- Use a dedicated PostgreSQL DATABASE_URL and a single OPENAI_API_BASE_URLS ending
  in /v1 at the private gateway. Keep discovery enabled. The application receives
  an account-specific provider credential only on its server. Users do not enter one.
- The profile disables shared chats, guest signup, temporary chat, external plugins
  and automatic inference tasks. Use a fresh database without imported accounts.
  Include the app origin in the desktop frame policy and preserve streaming and
  WebSocket upgrades through the isolated test proxy.

## Accounting

Saved chat and assistant IDs map to user-scoped QCodex thread and turn UUIDs.
The browser reads /webos/receipts/{chat} on open, completion and refresh. The backend
checks ownership and requests /v1/webui-receipts/{thread} on the private gateway.
This batches the underlying turn meter records and historical rates with checkpoint
moves, which the public goal-usage response does not itemize. Only settled inference
and posted transfers count toward the chat total. Streamed token counts are informational.
The gateway enforces its existing balance and token limits. The WebOS adapter
requests up to 2,048 output tokens by default and preserves explicit output
limits. The ledger settles measured usage. The output limit affects the
initial reservation even when the final answer is short.

Deleting a chat retries transcript cleanup before removing local history. If the
gateway remains unavailable the operation fails and the chat remains for retry.
Shared-account deployment, actual GPU traffic, CPU continuation and transfer initiation
are outside this rehearsal.

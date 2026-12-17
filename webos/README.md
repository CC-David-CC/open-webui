# Open WebUI for WebOS

**[Use OpenViking in Open WebUI on ksu.codes](USING-OPENVIKING.md)** has a
three-question walkthrough, two sample notices, phone instructions and steps
for checking a source, changing saved information and revoking tool access.

Try [writing beside chat](USING-OPENVIKING.md#write-a-document-with-chat-beside-you). Type `/open wo` and choose **WordCraft**. In a saved chat, choose a document under **Tools** for up to six editor steps per request. Each model call can cost CC. See the [protocol, limits and browser tests](https://github.com/CC-David-CC/WebOS/blob/webos/craft-live/docs/craft-editor-control.md).

The [programming walkthrough](USING-OPENVIKING.md#use-python-notebook-or-terminal-arm64) shows how to select Python Notebook or Terminal (ARM64), run a small example, read the result and disconnect. Opening an app alone leaves it under manual control.

This repository owns the app and its desktop launcher. Keep main aligned with
open-webui/open-webui main. Merge reviewed updates into webos/ksu, run the tests below,
and update the WebOS test assembly pin only after qualification. The integration is
opt-in. The ordinary Open WebUI authentication flow remains available outside this profile.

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
on a dedicated origin. The two WebOS chat apps share the account, billing
and explicitly saved Assistant profile, memories and prompt skills. Each app
keeps its own chats, attachments, defaults and conversation choices.

## Sources and tools

The WebOS Desktop adds a resizable right sidebar or a compact drawer above
the conversation. The same iframe stays mounted when the layout changes.
The parent requests the current thread without reading selected text. The
signed-in renderer answers a separate message on a dedicated channel for
the active composer's file names, upload states and picker availability.
The picker runs in Open WebUI. File bytes and source snippets stay inside
its own upload and source flows. Closing the host, changing conversations
or reloading retires the current channel. The count includes unsupported
attachments so they cannot be mistaken for an empty chat.

OpenViking ranks eligible text, Markdown and DOCX passages from the
current conversation. The service validates the chat, user and file
references again before using the answer or reopening an excerpt. Full
reads, summaries and saved preferences can work without any ranked source.
The [WebOS parent](https://github.com/CC-David-CC/WebOS/tree/webos/craft-live/deploy/openviking)
owns the shared settings and retrieval code. In this repository the launcher
lives in `webos/app.mjs`, the file bridge in `src/lib/utils/webosDocuments.js`
and the conversation controls in `src/lib/components/chat`.

For ranked answers, `backend/open_webui/utils/webos_context.py` requests short
references that apply to one answer. The server checks every reference before
using it for inline citations. Source buttons and saved chats keep their original
passage IDs. The server checks access again when the reader opens a source.
During a rolling update an older broker can still return its original labels.

Run the offline checks from this repository in the Open WebUI backend
environment. The reply test uses a simulated provider. The upload test
opens real Word packages in a temporary local database, verifies the text
that the chat would read and deletes the uploads. Run these checks in the
same environment as the service you intend to deploy.

The WebOS slim build reads DOCX body paragraphs and text in table cells
using the XML library already in `backend/requirements-slim.txt`. The main
XML part must fit within 8 MiB and the whole upload must pass the configured
archive and text limits. No remote converter is required. Headers, footers,
comments and images are outside the scope of this reader. Standard slim
installations without WebOS keep their original extraction rules.

```sh
node --test webos/*.test.mjs
python3 webos/reply_text.py
python3 webos/upload_deletion.py
```

## Metered chat

The WebOS profile omits Open WebUI's automatic built-in tools, including
previous-chat search, notes, memories and calendars. A signed-in WebOS turn
can add the explicitly enabled Assistant context to the current conversation. The provider still meters actual input, cache
loads and output. Changing the tool list can cause a fresh prompt evaluation.

## Desktop tools

The desktop provides `window.codiDesktopCommands`. On each interactive turn in an owned, saved chat
the server asks the originating WebUI socket for available commands from its desktop.
The launcher accepts requests only from its own WebUI frame and origin.
It keeps window and document bindings in the parent, checks the current
session, and calls the registered handler. A closed window or replaced
document invalidates that target. Browser tools start disabled. Assistant can
enable Calculator for automatic use or offer other app commands with
confirmation. The desktop checks the current conversation and permission
revision before discovery, execution and delivery. Switching chats or revoking
access invalidates the list and pending replies. Scheduled runs are excluded.
Weather can open beside chat for a named city. The desktop shows the
city and asks before opening Weather or contacting a forecast provider.
Ambiguous cities require a choice. This command cannot read the device
location or change a saved home. For other confirmed commands, review
the target window and arguments and select Run. Cancel leaves the
target unchanged. The launcher
rechecks the session and target after approval.
A registered command may change a document or perform a save. Existing
application rules still apply. Minimized windows still count as open.

* With no commands or uploads, the chat sends zero automatic tools.
* Up to six small commands appear as native function tools. Above six
  commands or 5,000 serialized characters, `webos_commands` finds matching
  schemas in pages of six and `webos_execute` runs a selected command.
  Both modes include `ask_user` and `write_todos`.
* Uploads can enable `view_file` and `display_file` for authorized
  attachments. Supported WebOS text can use ranked passages or direct reads. Set `BYPASS_EMBEDDING_AND_RETRIEVAL=true`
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

## WebOS document replies and deletion

The signed-in adapter supplies an explicit list of source labels for each
reply. A direct read or saved memory has no passage labels. Only a label in
the current list can become a numbered source. Opening the source still
checks current access. The Chat Completions adapter filters inline thought
blocks and formats citations before saving contextual replies. The browser
also handles earlier saved messages and uses the same visible answer for Copy.

When native retrieval is bypassed, the upload route can extract text without
building a native collection. Deletion still checks ownership, deletes the file
record and removes the stored upload. It skips native vector cleanup only for
completed extractions without a collection or knowledge link in this profile.
OpenViking manages its own snapshot lifetime.

Run the following checks from the repository root with the backend Python
environment and Node available. The Python checks use disposable local fixtures.

```sh
python -B webos/reply_text.py
python -B webos/upload_deletion.py
node --test webos/reply-renderer.test.mjs
```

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

# Try OpenViking in Open WebUI on ksu.codes

OpenViking helps the chat find the part of a document that answers your question. You choose the files. You can also ask ordinary questions with no files at all.

**Start here.** Sign in to the [WebOS desktop](https://ksu.codes/?open=open-webui). To open it from the desktop, choose **APPs**, **Office**, then **Open WebUI**. Use a private chat with one model selected.

**For live editing**, open a saved conversation. In a new chat, send a short message such as “Reply ready” and wait for the reply before you choose an editor. That first reply uses the paid model. Typing `/open` opens an app for you and does not count as that first message.

On a wide window, look for **Sources and tools** on the right. Choose **Hide** for more writing space. On a phone, tablet or narrow window, tap **Sources and tools** above the chat. Tap **Close** or press Escape to get back to your message. You can resize the window without starting over.

| I want to… | Choose |
| --- | --- |
| See which documents are attached | **Files** |
| Search a document or use saved information | **Settings** |
| Allow Calculator, ask about Weather or open an app | **Tools** |
| Change a memory, your instructions or a saved prompt | **Settings**, then **Assistant** |

## Open an app from your message box

Type `/open wo` on a line by itself. Pick **WordCraft** with a tap or the arrow keys and Enter, then choose **Open**. Escape closes the list and keeps what you typed. Try `/open grid`, `/open pdf` or `/open weather`. If the list is unavailable, type the full name, such as `/open WordCraft`, and press Enter.

The list comes from your desktop. It skips the chat you are using, background services and unavailable apps. **Live text editing**, **Live cell editing** and **Live page rotation** tell you which editors offer the live controls below. An app can have other tools too. For example, you can ask for a forecast in Weather. Opening an app and looking through the list use no paid model calls. Chat still needs your permission to use your work.

## Write a document with chat beside you

**If you want to type it yourself**, open WordCraft and start writing. Choose **Save As**, give the file a name ending in `.docx` and check that it saved to your account. To work on a document you already have, open **Files**, find the document and open it in WordCraft. You can leave chat closed the whole time.

**If you want chat to write**, try this with a practice document.

1. Open a private conversation in Open WebUI. Send a first message and wait for its reply, or open a saved chat. For a test without sources, start fresh, leave **Files** empty and turn **Saved information** off in **Settings**.
2. Type `/open WordCraft` and confirm **Open**. Wait for a new document. For a first run, save it as `Picnic Letter.docx` so you can recognize it. Keep the document open.
3. Go back to chat. In **Sources and tools**, choose **Tools** and turn on **Ask to use apps** for this chat. Under **Live editing**, check the file name and window number. Choose **Edit live side by side** or **Start live editing**. This gives that chat permission to read and change that document without asking before every step. WordCraft can send text that includes hidden or tracked changes. Only share a document you are comfortable sending to the model.
4. With the chat active, send this request.

   > Insert “You're invited to the Juniper Picnic.” at the cursor in WordCraft. Read it back and check it.

5. Watch the words appear in WordCraft. The live bar names the document and shows steps as they happen. In the reply, look for **Insert text** and **Read text**. You can expand a step for details. Check the result message to see whether chat found the words when it read them back. If a check did not finish, look at the document before repeating your request.
6. To try a source, add [Picnic A](examples/picnic-a.txt) under **Files**. Turn on **OpenViking search** in **Settings**. Wait until the note is available and send this request.

   > Using the attached notice, insert the Juniper Picnic blue ticket code at the cursor in WordCraft. Read it back and verify it.

   Look for **LILAC-482** in the document. For this kind of request, ask for one short item exactly as written in the note. The readback checks which text reached WordCraft. Compare it with line 9 of the notice to check that chat chose the right item. You can also ask about the code in a separate message and open the source under that answer. For a clean comparison, use a new chat and a new blank document for each notice. Turning search off still lets the model read an attached file directly.
7. Choose **Stop** on the live bar when you are done. Use **Save** in WordCraft. Wait for the saved message, close the document and reopen it from **Files**. Make sure the words you wanted are there.

**If you take turns**, click **View** or type in the document to take over. Let the current change settle, then ask again when ready. **Undo** steps back through the editor’s changes in order, including yours and chat’s. **Redo** puts the last undone change back if it is still available. Try adding an exclamation point, undoing it, then undoing chat’s previous edit. Check each step in the document. Save the version you want to keep. Reopening a file does not guarantee its old Undo history will be available.

**On a phone**, open **Sources and tools** above the chat. Tap **View** to take over in the editor and **Back to chat** to return. The live bar stays in chat even when the document is on a separate screen.

### Two documents open at once

Open each document from **Files**. To write in B while A is linked, press **Stop**, choose B in **Tools**, and check B’s name on the live bar. Say “Insert a greeting in this document.” Typing a name into your message cannot switch the selected window.

One chat can work on one selected window at a time. If two WordCraft windows say **Untitled**, save each under a different name first. Check the file and window in **Tools**. Choose **Stop** before selecting a different document. A late reply cannot move an old edit to the new selection. Switching documents does not erase the first document’s chat history. Start a new chat to keep the contents separate.

For separate projects you can pair Open WebUI with one file and AI Chat with the other. Bring the matching chat to the front before giving an instruction. A window already linked to one chat is unavailable to the other until you stop live editing there.

### What live editing covers

| App | Try saying | What to expect |
| --- | --- | --- |
| WordCraft | “Select the words Juniper Picnic.” Then “Make the selection bold.” | Chat can read a limited excerpt, select a unique phrase, move the cursor, insert or replace selected text, and apply bold, italic or underline. Use the editor for full page layout. |
| GridCraft | “Set A1 to 12 and read it back.” | Work on a small group of cells on the active sheet. Save a new workbook first. You can **Undo** after AutoSave. Your old value returns, and GridCraft has another change to save. **Redo** works the same way. If you see **AutoSave pending**, leave the workbook open until it saves or choose **Save** to save now. |
| PdfCraft | “Rotate the current page clockwise and check the rotation.” | Open a sample PDF first. Chat can inspect page details, go to a page and rotate it. It cannot read the page text or pictures through these controls. Save a copy in PdfCraft. |

**Check the cost.** One request can take more than one paid model call. Open WebUI can take up to six editor steps in one reply, including checks. Expand the model and **CC** amount below that reply to see the calls, token counts and charges. Wait for **Pending** to clear. AI Chat takes one editor action per request. Ask it to read back the result in a second message. Use **Receipts and rates** above AI Chat to see charges. Neither Stop nor Undo reverses model work already performed.

**If something changes mid-request**, check the live bar, the selected document and its contents. Stop prevents later steps and leaves completed changes in place. If necessary, choose Undo. Return to the intended chat, check access and send a fresh request. If chat says it could not confirm the edit, check first so you do not insert the same words twice.

## Use Python Notebook or Terminal (ARM64)

Start a private chat with **Files** empty. Send a short greeting and wait for the reply. Use a practice notebook or an empty terminal prompt. Choose **Sources and tools**, then **Tools** and enable **Ask to use apps** for this conversation.

Opening the app only opens its window. Choose the window under **Live editing** when you want this chat to control it. On a wide screen you can work side by side. On a phone, tap **View** to take over and **Back to chat** to return.

### Try Python

1. Type `/open jupy` and choose **Python Notebook**. Wait for Python to start. Click one code cell you are willing to replace.
2. Return to the chat and choose **Allow Python control** for that window. This lets chat read, change and run the selected cell and read its text output.
3. Ask “Replace the selected cell with Python that prints 6 times 7.” Check the code in the notebook. You can edit it by hand.
4. In Open WebUI, ask “Run the selected cell and show the output.” Look for **42** in the same cell and the reply. In AI Chat, send “Run the selected cell.” Then send “Read the cell output.”
5. To keep the notebook, use **Save to Files** and check the saved name. An already linked notebook can save changes automatically.

Chat uses the selected code cell in the notebook opened by WebOS. It can return text, including a Python error. Use the notebook itself to see charts and pictures. If a cell is still running, wait for it and ask for its output again. After changing the code, run the cell again for a fresh result.

### Try the terminal

1. Type `/open terminal`. Choose **Terminal (ARM64)** and wait for the prompt. The other Terminal and the X11 desktops have no chat control.
2. Choose **Allow terminal control** for the right window. Chat can type a line, press Enter and read the text on this terminal screen.
3. In Open WebUI, ask “In the ARM64 terminal, run a command to show the current date and read the output.” In AI Chat, ask for the command first, then ask “Read the terminal screen.”

A **Sent** message means the terminal received the input. Check the screen to see whether it finished. Scroll the terminal yourself to inspect earlier lines.

### Keep control

- **Choose your own code.** For exact input, put the code between backticks. Try ``Replace this cell with `print(6*7)`.`` or ``In Terminal (ARM64), run `echo $((6*7))` and read the output.`` Both chats check the proposed input against your literal text. For a plain-language request the model chooses the code.
- **Use one request at a time.** Writing Python and running it are separate requests. Open WebUI can also read back a result in the same reply. AI Chat performs one action per reply. Check the CC receipt for each reply.
- **Keep private material out.** The current request directs the action. Start fresh without attachments. A program can still use its normal access. Python runs with the notebook’s browser permissions. Commands in the ARM64 guest can change or delete WebOS Files under `/workspace`. Shared text can appear in chat history.
- **Take over when you want.** Type in the app, use **View** or press **Stop**. Stop disconnects chat and blocks later steps. A command or cell already started can keep running. Use the app to interrupt it. Undo can restore notebook text, but it cannot reverse what code did. Check the app before you retry.

## A three-question demo

Use these two made-up picnic notices. Save [Picnic A](examples/picnic-a.txt) and [Picnic B](examples/picnic-b.txt) to your device. On GitHub, open each file and choose **Download raw file**. You can also copy the text into separate plain text files.

Ask **exactly the same question** in three **new chats**.

> What is the Juniper Picnic blue ticket code? Use only the attached notice. If the code is missing, reply UNKNOWN. If you find it, give the code and cite the source.

1. **No document.** Choose **New Chat**. Check that **Files** says **No documents attached**. In **Settings**, note your current choices. Turn **Saved information** off and **OpenViking search** on. Send the question. Look for **UNKNOWN** or a request to attach the missing notice. If the model gives a code here, it has no notice to back it up.
2. **One document.** Choose **New Chat**, then **Files** and **Add a document**. In the prompt inside the chat, choose the file from your device. Select `picnic-a.txt`. On a small screen, reopen **Sources and tools** to check the file. Wait for **In draft**, return to your message and send the same question. Look for **LILAC-482**. Under the answer, select the source for line 9, for example **Source 1 · line 9**. Check the filename and excerpt. Choose **Close source** to return.
3. **A different document.** Choose **New Chat** again. Add only `picnic-b.txt` and repeat the question. This time, look for **CEDAR-719** and check its source.

Choose **New Chat** and restore your original settings when you finish. Charges depend on model use. Check the CC price and receipts in the chat. Sending another question or using a tool can add to the cost.

**Try your own document.** Open WebUI can search plain text (`.txt`), Markdown (`.md`) and Word documents (`.docx`). Paste one picnic notice into a blank Word document, save it as a `.docx` and attach it in a new chat. Check the sentence with the code. Line numbers count the text the chat reads and can differ from the page in Word.

For Word files, put the information in the main document or a table. Pictures, comments, headers and footers are left out. If a file is too large or has only scanned pages, copy the part you need into a small text file.

**How to check the answer.** Look under the reply for the source buttons. Open the one for line 9 and read the sentence in the notice. The code should match the reply. A model can guess, quote the wrong passage or copy a reference incorrectly. If the reply says **unverified source**, check the text yourself before relying on it. A full-text answer can appear without a passage link.

## Choose what the chat can read

**OpenViking search** looks for relevant passages in supported attachments. A specific question works best. A request for a summary or a whole document can use the full text instead. **Off still allows direct reading** when the text fits. Try a fresh chat with Picnic A and search off to see the difference.

**Saved information** controls whether the chat uses your shared Assistant profile, memories and prompts. You can turn it off independently of document search. Regular conversation history still gives the chat context. For a clean comparison, start a new chat, leave files out and switch saved information off.

Check the label next to **Refresh** before changing a switch.

- **Open WebUI defaults** applies to this app. New chats and conversations without their own choices use the defaults. AI Chat has its own defaults.
- **This conversation only** applies to the current saved chat. The two information choices are saved together. The two tool choices are also saved together.
- **Settings unavailable** means the menu could not confirm the choices. Open the intended chat and select **Refresh**. Wait for the actual On or Off labels.

### Manage attachments

- **In draft** means the file is attached to the message you are writing. To detach it, use the small button on the attachment above the message box. Its name for keyboard and screen reader users is **Remove File**. Sending a message is a separate step.
- **Sent earlier** means an earlier message on this conversation's current path includes the document. Start a new chat to leave it out. Removing a file from a separate list of chat controls can leave that earlier attachment in place.
- **Uploading** means wait before sending. For **Unavailable**, **Unsupported for search** or a text extraction problem, try a small plain text copy. Use TXT, Markdown (`.md`) or Word (`.docx`). A scan or picture needs readable text.
- The small-screen count includes attachments even if search cannot use them. The menu lists filenames and states. It cannot guarantee that a file still opens. Access, version and size are checked when needed. If a source has expired or been deleted, choose an accessible file and ask again.

An upload can stay in your account after detaching the file or deleting a chat. To delete an upload, use your **User menu**, **Settings**, **Data Controls**, then **Manage** for files. Select only the intended uploads and review the deletion prompt. Old messages can still contain quoted text. Deleting the upload is separate from deleting that history.

### Remember something for both chat apps

1. Open **Assistant** in the menu, or choose **Office** and **Assistant** on the desktop.
2. Under **Memories**, enter a harmless example such as “My favorite picnic fruit is a pear.” Choose **Remember**, check the text and confirm.
3. Start a **New Chat**, turn **Saved information** on and ask “What is my favorite picnic fruit?” Start another **New Chat**, turn it off and repeat the question. Restore your usual default in one more new chat.
4. Use **Forget** beside the example when you are finished. To see changes made in another window, use **Reload saved settings** in the desktop Assistant.

You can also enter an assistant name and instructions, then choose **Save profile**. Under **Prompt skills**, enter `/brief` as a new command, enter “Answer in one short sentence” as the prompt and choose **Create command**. Start a message with `/brief` to use it while saved information is on. A saved prompt cannot grant file or app access.

## Try the tools

Use a chat without attachments for these examples. Choose **Tools**. Both tool permissions start off.

- **Calculator** lets the chat use Calculator automatically. Try “Use Calculator to multiply 37 by 24.” The answer is **888**.
- **Ask to use apps** lets chat request an action such as a forecast or a folder listing. Try “Show me the weather in Portland, Maine.” Check the city and what the request will share. Confirm only the actions you want. You can decline.
- **Open an app yourself** lets you type an app name such as Weather and choose **Open**. Confirm the launch. Opening a window by itself shares no files.
- Turn a permission off to withdraw it for future actions in the indicated scope. Previously delivered answers and approved changes remain.

For a direct desktop request, type `/calculate 37*24` in the message box and confirm. To try `/weather Portland, Maine` or `/files`, enable **Ask to use apps** first. Review each confirmation. The desktop displays direct results separately. Check the forecast time and any cached-data notice. A place can use a state abbreviation such as **Portland, ME**.

## If something is missing

| What you see | What to try |
| --- | --- |
| The menu is hidden | Choose **Sources and tools** above the conversation. A wider window shows it beside the chat. |
| **Add a document** is unavailable | Finish the current reply, close other prompts, select a model and open a private chat. Choose **Refresh**. Check your upload permissions if it stays unavailable. |
| A reply has no source link | Check **Files** and **OpenViking search**. Ask about a specific detail. A direct read, a summary or a search with no matching passages may have no link. |
| Too much text | Try one file and a narrower question. Search handles up to 12 documents, 50,000 extracted characters per file and 100,000 in total. Search uses the first 400 characters of the question and up to 256 passages per file. The automatic full-text fallback has a combined 24,000-byte limit. |
| An old answer mentions a removed document | Start a new conversation without the attachment. Removing access cannot rewrite a past message. |
| A tool is missing | Try a fresh chat without files, check the two tool permissions and bring the intended app into view. Some commands require an open window and a saved chat. |
| A switch did not save | Use **Refresh** and check the scope. If you just updated WebOS, save your draft before reloading the desktop and reopening the app. |

## Using AI Chat instead

Open a saved chat or wait for the first reply in a new one. Choose your editor in **Tools**. AI Chat can perform one editor action per message. Try “Insert ‘Hello’ at the cursor in WordCraft.” Wait for the result, then send “Read the document in WordCraft.” Open WebUI can combine the edit and check in one reply.

**AI Chat** has the same **Sources and tools** menu and uses its own conversation history. Choose **Add from My Files** for an existing WebOS document. It starts read-only. **Edit** allows changes to the original. **Pause** suspends access, **Resume** restores reading and **Remove** unshares it without deleting the original. Keep a copy before allowing edits. A file shared with one chat is not automatically attached to another.

This guide covers the signed-in, WebOS-integrated version of Open WebUI on ksu.codes. See the [integration notes](README.md) for the code and local checks.

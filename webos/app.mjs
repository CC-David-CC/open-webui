const craftCommands = Object.freeze({
  wordcraft: ['read-document', 'insert-text', 'format-selection', 'select-text', 'move-cursor', 'word-history'],
  gridcraft: ['grid-read-cells', 'grid-set-cell', 'grid-set-cells', 'grid-format-cells', 'grid-select-cells', 'grid-history'],
  pdfcraft: ['pdf-inspect-pages', 'pdf-go-to-page', 'pdf-rotate-page', 'pdf-history'],
  notebook: ['notebook-read', 'notebook-write', 'notebook-run', 'notebook-output'],
  'terminal-arm64': ['terminal-send', 'terminal-read']
});
const isCraftCommand = item => Object.hasOwn(craftCommands,item?.appId) && craftCommands[item.appId].includes(item.id);
function scopedCraft(item, index, result) {
  if (result.craftConsent !== 1 || !isCraftCommand(item)) return false;
  if (item.appId !== 'notebook' && item.appId !== 'terminal-arm64') return true;
  const live = result.craftLive;
  return result.programConsent === 1 && Array.isArray(live) && live.includes(index) &&
    live.length <= craftCommands[item.appId].length && new Set(live).size === live.length &&
    live.every(i => Number.isInteger(i) && isCraftCommand(result.commands[i]) &&
      result.commands[i].appId === item.appId && result.commands[i].windowId === item.windowId);
}
const isReviewedApp = id => Object.hasOwn(craftCommands,id) || ['image-editor','replicad'].includes(id);

// Each turn sees only commands registered by windows on this desktop.
// Keep the registry and document bindings in the parent frame.
export function desktopCommands(registry, valid, confirm, scope) {
  const automatic = c => c.appId==='calculator' && c.id==='calculate';
  const permitted = (c,p) => !scope || (automatic(c) ? p.calculator===true : p.applications===true);
  const verify = async (command, context) => {
    const policy = await scope(context);
    return valid() && policy && policy.key === command.key && permitted(command, policy);
  };
  const snapshots = new Map();
  return async (action, request, context) => {
    if (!valid() || !registry) return null;
    if (action === 'list') {
      const policy = scope ? await scope(context) : null;
      if (!valid() || (scope && !policy?.key)) return null;
      const commands = registry.list().filter(c=>c.id!=='review-convert' && !isReviewedApp(c.appId) && permitted(c,policy));
      if (!commands.length) return null;
      const id = crypto.randomUUID();
      if (snapshots.size >= 32) snapshots.delete(snapshots.keys().next().value);
      snapshots.set(id, commands.map(({appId,windowId,id,documentToken}) =>
        ({appId,windowId,id,documentToken,key:policy?.key})));
      return {id, commands:commands.map(({appId,windowId,id,description,parameters}) =>
        ({appId,windowId,id,description,parameters}))};
    }
    if (action !== 'execute' || !Number.isInteger(request?.index)) return null;
    const command = snapshots.get(request.id)?.[request.index];
    if (!command) return {error:'Desktop command expired.'};
    const {appId,windowId,id,documentToken} = command;
    const changed = {error:'Window closed or document changed. Request a fresh list on the next turn.'};
    const current = () => snapshots.get(request.id)?.[request.index] === command &&
      registry.list().some(c => c.appId === appId && c.windowId === windowId &&
        c.id === id && c.documentToken === documentToken);
    if ((scope && !await verify(command, context)) || !current()) return changed;

    // Approval belongs to the desktop, never to the caller or a previous turn.
    // Dispatch a fresh copy of the exact arguments presented to the user.
    const denied = {error:'Command was not approved.'};
    const auto = scope && automatic(command);
    if (!auto && typeof confirm !== 'function') return denied;
    const invalid = {error:'Invalid command arguments. Use a JSON object up to 2,000 characters.'};
    let args;
    try {
      args = JSON.stringify(request.args);
      if (!args || args.length > 2000 || !args.startsWith('{')) return invalid;
    } catch {
      return invalid;
    }
    try {
      const approved = auto || await confirm('Run '+id+' in '+appId+' (window '+windowId+')?', {
        title:'Confirm desktop command',items:[args],requireTrustedClick:true,confirmLabel:'Run'
      });
      if (!valid()) return null;
      if (approved !== true) return denied;
    } catch {
      return valid() ? denied : null;
    }
    if ((scope && !await verify(command, context)) || !current()) return changed;
    try {
      const result = await registry.execute({windowId,command:id,args:JSON.parse(args),
        ...(documentToken ? {expectedDocumentToken:documentToken} : {})});
      if (!valid()) return null;
      if (scope && (!await verify(command, context) || !current())) return null;
      const text = JSON.stringify(result ?? {done:true});
      return text.length <= 65536 ? JSON.parse(text) : {error:'Result too large. Request a smaller range.'};
    } catch (e) {
      if (scope) return null;
      return valid() ? {error:String(e.message).slice(0,512),committed:e.committed === true} : null;
    }
  };
}

// Only the originating renderer may use or withdraw its one blank offer.
// Keep these snapshots on a separate dispatcher from ordinary browser tools.
function blankOffers(host, scope) {
  const offers = new Map();
  const token = value => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value);
  let dispatch;
  return async (data, context) => {
    const {blank, blankRenderer, session_id, action, request, thread} = data;
    if (!host.assistantCommands || !token(blank?.key) || blank.version !== 1 ||
        blankRenderer !== blank.key || !thread || thread !== blank.chat ||
        typeof blank.message !== 'string' || !blank.message ||
        typeof session_id !== 'string' || !session_id || !token(request?.turn) ||
        !['document-editor','spreadsheet'].includes(request.explicitBlank) ||
        context.signal.aborted) return null;
    const key = blank.key;
    if (action === 'list') {
      if (offers.size >= 32 || offers.has(key) || request.id !== undefined) return null;
      const controller = new AbortController();
      const signal = AbortSignal.any([context.signal, controller.signal]);
      const expiry = setTimeout(() => controller.abort(), 60000);
      const entry = {thread, version:context.version, message:blank.message, session_id,
        turn:request.turn, app:request.explicitBlank, controller, signal};
      offers.set(key, entry);
      signal.addEventListener('abort', () => {
        clearTimeout(expiry);
        if (offers.get(key) === entry) offers.delete(key);
      }, {once:true});
      try {
        dispatch ??= host.assistantCommands(scope);
        const result = await dispatch('list', request, {...context, signal});
        const c = result?.commands?.[0];
        if (!signal.aborted && typeof result?.id === 'string' && result.id &&
            result.commands?.length === 1 && c?.id === 'new-blank' &&
            c.appId === entry.app && c.windowId === 'new') {
          entry.snapshot = result.id;
          return {...result, blankWrapper:key};
        }
        return null;
      } finally {
        if (!entry.snapshot) controller.abort();
      }
    }
    const entry = offers.get(key);
    if (!entry || entry.signal.aborted || entry.version !== context.version ||
        entry.thread !== thread || entry.message !== blank.message || entry.session_id !== session_id ||
        entry.turn !== request.turn || entry.app !== request.explicitBlank) return null;
    if (action === 'cancel-blank') {
      if (request.id === undefined || request.id === entry.snapshot) entry.controller.abort();
      return null;
    }
    if (action !== 'execute' || entry.sent || !entry.snapshot || request.id !== entry.snapshot ||
        request.index !== 0 || !request.args || typeof request.args !== 'object' ||
        Array.isArray(request.args) || Object.keys(request.args).length) return null;
    entry.sent = true;
    const timer = setTimeout(() => entry.controller.abort(), 30000);
    try {
      // A committed editor can still return to this chat after the
      // one-shot command expires. Navigation grants no command authority.
      const reply = await dispatch('execute', request, {
        ...context, navigationSignal:context.signal, signal:entry.signal
      });
      return entry.signal.aborted ? null : reply;
    } finally {
      clearTimeout(timer);
      entry.controller.abort();
    }
  };
}

// A regular inspection can establish a Files page. Only the renderer with
// a live conversion offer may pass it to the conversion dispatcher.
export function conversionCommands(dispatch) {
  const offers = new Map(), reserved = new Map();
  return async (action,request,context) => {
    const {thread,version,signal,turn}=context;
    if (signal.aborted) return null;
    if (action==='list') {
      const eligible=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(thread) &&
        request?.turn===turn && /^[0-9a-f]{32}$/.test(turn);
      const listing=eligible ? {...context,conversionConsent:1} : context;
      const result=await dispatch(action,request,listing);
      if (listing.guardReady) context.guardReady=listing.guardReady;
      if (signal.aborted) return null;
      if (!Array.isArray(result?.commands)) return result;
      const indexes=result.commands.flatMap((c,i)=>c.id==='review-convert'?[i]:[]);
      if (!indexes.length) return result;
      const index=indexes[0], command=result.commands[index];
      if (!eligible || indexes.length!==1 || command.appId!=='files' || !command.windowId || command.windowId==='new' ||
          typeof result.id!=='string' || !result.id || result.conversionConsent!==1 ||
          !Array.isArray(result.convertOffers) || !result.convertOffers.length || result.convertOffers.length>50 ||
          !result.convertOffers.every(row=>row?.index===index) || reserved.has(result.id)) return null;
      if (reserved.size>=64) reserved.delete(reserved.keys().next().value);
      reserved.set(result.id,index);
      if (context.conversionRenderer!==turn) return result;
      if (offers.size>=32) offers.values().next().value.stop.abort();
      const stop=new AbortController();
      const pending=AbortSignal.any([signal,stop.signal]);
      const timer=setTimeout(()=>stop.abort(),120000);
      pending.addEventListener('abort',()=>{
        clearTimeout(timer);
        offers.delete(result.id);
      },{once:true});
      offers.set(result.id,{thread,version,turn,index,stop,pending,sent:false,
        rows:result.convertOffers.map(({revision,digest})=>({revision,digest}))});
      return {...result,conversionWrapper:1};
    }
    const entry=offers.get(request?.id);
    if (!entry || request.index!==entry.index) {
      if (request && reserved.has(request.id) && request.index===reserved.get(request.id)) return null;
      // No conversionConsent here. Desktop rejects conversion without it.
      return action==='execute' ? dispatch(action,request,context) : null;
    }
    if (context.conversionRenderer!==turn || entry.thread!==thread || entry.version!==version || entry.turn!==turn ||
        request.turn!==turn || entry.pending.aborted) return null;
    if (action==='cancel-convert') {
      if (Object.keys(request).length===3) entry.stop.abort();
      return null;
    }
    if (action!=='execute' || entry.sent || Object.keys(request).length!==4 ||
        !request.args || typeof request.args!=='object' || Array.isArray(request.args)) return null;
    entry.sent=true;
    const timer=setTimeout(()=>entry.stop.abort(),28000);
    try {
      const {path,revision,format}=request.args;
      if (Object.keys(request.args).length!==3 || typeof path!=='string' || path.length>2048 ||
          !Number.isSafeInteger(revision) || revision<0 ||
          !(format==='flac' && /[.]wav$/i.test(path) || format==='wav' && /[.]flac$/i.test(path))) return null;
      const bytes=new TextEncoder().encode(request.id+'\0'+path);
      const hash=await crypto.subtle.digest('SHA-256',bytes);
      const digest=Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('');
      if (entry.pending.aborted || entry.rows.filter(row=>row.revision===revision && row.digest===digest).length!==1) return null;
      const reply=await dispatch('execute',request,{...context,signal:entry.pending,conversionConsent:1});
      return entry.pending.aborted ? null : reply;
    } finally {
      clearTimeout(timer);
      // A prepared dialog belongs to Files, independently of chat lifetime.
      entry.stop.abort();
    }
  };
}

// The parent owns the menu. The native upload control and file objects stay in WebUI.
function documentMenu(bar, frame, origin, valid, signal, selected) {
  const slot = bar.sources;
  const make = (tag, text, css) => {
    const node = document.createElement(tag);
    node.textContent = text;
    node.style.cssText = css;
    return node;
  };
  const note = 'margin:0;font-size:13px;line-height:1.45;color:var(--chat-muted);overflow-wrap:anywhere';
  const add = make('button','Add a document',
    'display:block;width:100%;min-height:42px;padding:8px 12px;border-radius:10px;' +
    'border:1px solid var(--chat-line);background:var(--chat-tint);color:var(--chat-accent);font:inherit;font-weight:600');
  add.type='button';
  const panel=make('div','','display:grid;gap:8px;min-width:0;margin-top:10px');
  panel.setAttribute('aria-live','polite');
  slot.replaceChildren(add,panel);
  let channel, timer, ready=false, disposed=false;
  const allow = enabled => {
    add.disabled=!enabled;
    add.style.cursor=enabled?'pointer':'default';
    add.style.opacity=enabled?'1':'.65';
  };
  const clear = () => {
    clearTimeout(timer);
    channel?.close();
    channel=null;
    allow(false);
  };
  const status = text => {
    clear();
    bar.setSourceCount?.(null);
    panel.replaceChildren(make('p',text,note));
  };
  const unavailable = () => status('Files are unavailable. Open a private chat in Open WebUI and try Refresh.');
  const contextReady = () => {
    if (!ready && !disposed && valid()) {
      ready=true;
      bar.contextReady?.();
    }
  };
  const render = ({rows,canAdd}) => {
    const nodes=[];
    const labels={draft:'In draft',previous:'Sent earlier',uploading:'Uploading…',
      unsupported:'Unsupported for search',unavailable:'Unavailable',extraction:'Text extraction problem. Check the upload.'};
    if (!Array.isArray(rows) || rows.length>100 || typeof canAdd!=='boolean') return unavailable();
    const list=make('ul','','display:grid;gap:6px;list-style:none;padding:0;margin:0;min-width:0');
    for (const row of rows) {
      if (!row || typeof row.name!=='string' || !row.name || row.name.length>255 ||
          /[/\\\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(row.name) ||
          typeof row.state!=='string' || !Object.hasOwn(labels,row.state)) return unavailable();
      const item=make('li','','min-width:0;padding:7px 9px;border-radius:8px;background:var(--chat-paper);border:1px solid var(--chat-line)');
      item.append(make('bdi',row.name,'display:block;color:var(--chat-ink);font-weight:600;overflow-wrap:anywhere'),
        make('span',labels[row.state],note));
      list.append(item);
    }
    nodes.push(rows.length ? list : make('p','No documents attached.',note));
    if (!canAdd) nodes.push(make('p','Uploads are unavailable in this chat.',note));
    nodes.push(make('p','Search supports TXT, Markdown (.md) and DOCX. Access and the 50,000-character text limit are checked when you send.',note));
    if (rows.some(r=>r.state==='draft')) nodes.push(make('p','Use Remove File above the message box to detach a draft file. This does not delete the upload.',note));
    if (rows.some(r=>r.state==='previous')) nodes.push(make('p','Start a new chat to leave earlier files out. Uploaded files may remain after you delete a chat.',note));
    panel.replaceChildren(...nodes);
    allow(canAdd);
    // A PDF or a failed extraction still occupies an attachment slot.
    // A count of zero must mean there is nothing attached.
    bar.setSourceCount?.(rows.length);
    contextReady();
  };
  const refresh = () => {
    if (disposed || signal.aborted) return;
    status('Checking attachments…');
    if (!valid() || !frame.contentWindow) return unavailable();
    const {port1,port2}=new MessageChannel();
    channel=port1;
    // A supported route can answer settings requests even if its file list is unavailable.
    if (!ready) selected({settingsOnly:true}).then(contextReady).catch(()=>{});
    timer=setTimeout(unavailable,1800);
    port1.onmessageerror=()=>{if (channel===port1) unavailable();};
    port1.onmessage=event=>{
      if (channel!==port1) return;
      clearTimeout(timer);
      if (!event.data || !valid()) return unavailable();
      render(event.data);
    };
    try { frame.contentWindow.postMessage('webos:documents',origin,[port2]); }
    catch { port2.close(); unavailable(); }
  };
  const choose = () => {
    if (!channel || add.disabled || !valid()) return unavailable();
    channel.postMessage('choose');
    bar.closeMenu?.();
  };
  const destroy = () => {
    disposed=true;
    clear();
    slot.removeEventListener('webos:sources-refresh',refresh);
    add.removeEventListener('click',choose);
    slot.replaceChildren();
    bar.setSourceCount?.(null);
  };
  status('Opening chat…');
  timer=setTimeout(unavailable,10000);
  add.addEventListener('click',choose);
  slot.addEventListener('webos:sources-refresh',refresh);
  signal.addEventListener('abort',destroy,{once:true});
  return {refresh, reset() { ready=false; refresh(); }, destroy};
}

// The app origin comes from the trusted launch service, never a URL parameter.
export function mount(host) {
  const session = host.session();
  const owner = host.storage.signedInSubject();
  if (!owner || owner !== host.w.ownerSub) throw Error('Sign in to WebOS.');
  const element = document.createElement('div');
  element.className = 'window-content';
  element.style.cssText = 'display:flex;flex-direction:column;overflow:hidden;padding:0';
  element.textContent = 'Opening Open WebUI…';
  let menu;
  const ready = (async () => {
    const ctx = await host.storage.accountFileContext();
    const valid = () => !host.signal.aborted && session === host.session() &&
      owner === host.storage.signedInSubject() && ctx.valid();
    if (!valid()) return;
    const {ticket, origin} = await ctx.files.request('launch', {
      resource:'open-webui', username:session.public.name
    });
    if (!valid()) return;
    const localTest = location.hostname === '127.0.0.1' && origin === 'http://127.0.0.1:5187';
    if (new URL(origin).origin !== origin || (!localTest && !origin.startsWith('https://')) ||
        !/^[A-Za-z0-9_-]{43}$/.test(ticket)) throw Error('Invalid launch');
    const frame = document.createElement('iframe');
    frame.title = 'Open WebUI';
    frame.style.cssText = 'width:100%;height:100%;flex:1;min-height:0;border:0';
    frame.referrerPolicy = 'no-referrer';
    let epoch=0, approvals=new AbortController();
    const scope = async ({thread, version, signal, turn}) => {
      if (!/^[a-f0-9]{32}$/.test(turn)) return null;
      if (signal.aborted || !thread || version!==epoch || thread!==(await selected()).thread || !valid()) return null;
      const policy=await ctx.files.request('assistant-tools',{resource:'open-webui',thread});
      if (!policy?.revision || thread!==(await selected()).thread || version!==epoch || signal.aborted || !valid()) return null;
      return {...policy,key:JSON.stringify([thread,version,policy.revision,turn]),
        fileScopeKey:JSON.stringify([thread,version,policy.revision])};
    };
    // Legacy desktops still enforce the same thread and permission checks.
    const commands = host.assistantCommands ? conversionCommands(host.assistantCommands(scope)) :
      desktopCommands(window.codiDesktopCommands, valid,
        (message,options)=>host.ui?.confirm?.(message,{...options,signal:AbortSignal.any([host.signal,approvals.signal])}), scope);
    const blank = blankOffers(host, scope);
    const reviews = new Map();
    const editorStarts = new Map();
    function reviewSignal({action,reviewTurn,thread,request},signal) {
      if (!AbortSignal.timeout || !reviewTurn || reviewTurn!==request?.turn || !/^[a-f0-9]{32}$/.test(reviewTurn)) return;
      if (action==='list' && !reviews.has(reviewTurn) && reviews.size<32) {
        const stop=new AbortController();
        const lifetime=AbortSignal.any([signal,stop.signal,AbortSignal.timeout(65000)]);
        lifetime.addEventListener('abort',()=>reviews.delete(reviewTurn),{once:true});
        reviews.set(reviewTurn,{stop,lifetime,thread});
        return lifetime;
      }
      const entry=reviews.get(reviewTurn);
      if (action!=='execute'||entry?.thread!==thread||entry.snapshot!==request.id)return;
      if (entry.live?.has(request.index)) {
        if (request.craftStep!==entry.next||entry.next>6)return;
        entry.next++;
        return entry.lifetime;
      }
      if (!Object.hasOwn(request,'craftStep')&&entry.indexes?.delete(request.index))return entry.lifetime;
    }
    let launched = false, loaded = false, bar;
    const clearContext = () => {
      epoch++;
      editorStarts.clear();
      approvals.abort();
      approvals=new AbortController();
      bar?.clearContext?.();
      menu?.reset();
    };
    // A reload can keep the same WindowProxy and chat URL. Revoke the old
    // document's authority even if the replacement never boots Svelte.
    frame.addEventListener('load', () => {
      if (loaded && launched) clearContext();
      loaded = true;
    }, {signal:host.signal});
    const receive = event => {
      if (event.origin !== origin || event.source !== frame.contentWindow || !valid()) return;
      if (!launched && event.data === 'open-webui-ready') {
        launched = true;
        frame.contentWindow.postMessage({ticket}, origin);
      } else if (launched && event.data === 'webos:thread-changed') {
        clearContext();
      } else if (launched && event.data === 'webos:documents-changed') {
        menu?.refresh();
      } else if (launched && event.data?.type === 'webos:editor-start') {
        const {message,thread} = event.data;
        if (!/^[a-f0-9-]{36}$/i.test(message) || !/^[a-f0-9-]{36}$/i.test(thread) ||
            editorStarts.has(message)) return;
        if (editorStarts.size >= 32) editorStarts.delete(editorStarts.keys().next().value);
        editorStarts.set(message,{thread,request:bar?.captureEditor?.(),until:performance.now()+90000});
      } else if (launched && event.data?.type === 'webos:cancel-review') {
        const entry=reviews.get(event.data.turn);
        if (entry && entry.thread===event.data.thread) entry.stop.abort();
      } else if (launched && event.data?.type === 'webos:launcher-apps' &&
          Object.keys(event.data).length === 1 && event.ports.length === 1) {
        const [port] = event.ports;
        try { port.postMessage(bar?.launchApps?.() ?? []); } finally { port.close(); }
      } else if (launched && event.data?.type === 'webos:direct-command') {
        void bar?.runCommand(event.data.text);
      } else if (launched && event.data?.type === 'webos:commands' &&
          (event.ports.length === 1 || ['cancel-blank','cancel-convert'].includes(event.data.action))) {
        const port = event.ports[0];
        const signal=AbortSignal.any([host.signal,approvals.signal]);
        const context={thread:event.data.thread,version:epoch,signal,turn:event.data.request?.turn,
          conversionRenderer:event.data.conversionRenderer,guardSignal:reviewSignal(event.data,signal)};
        const {action,request} = event.data;
        if (action==='list' && context.guardSignal) {
          const key=event.data.reviewMessage;
          const initial=editorStarts.get(key);
          editorStarts.delete(key);
          if (initial && initial.thread===context.thread && performance.now()<initial.until)
            context.editorRequest=initial.request;
        }
        if (event.data.reviewTurn && !context.guardSignal) {
          port?.postMessage(null);
          port?.close();
          return;
        }
        const pending = event.data.blank || request?.explicitBlank || action === 'cancel-blank'
          ? blank(event.data,context) : Promise.resolve().then(()=>commands(action,request,context));
        pending.catch(() => null)
          .then(result => {
            if (action==='list' && context.guardSignal && !context.guardReady)
              reviews.get(context.turn)?.stop.abort();
            let ready = false;
            try { ready = valid() && !signal.aborted && context.version===epoch &&
              (!context.guardReady || context.guardReady()); } catch { /* A reviewed target closed. */ }
            if (context.clearModelReview && context.guardSignal) {
              if (context.guardSignal.aborted || !ready) context.clearModelReview();
              else context.guardSignal.addEventListener('abort',context.clearModelReview,{once:true});
            }
            if (action==='list' && Array.isArray(result?.commands)) {
              const entry=reviews.get(context.turn);
              const guarded=ready && entry && entry.lifetime===context.guardSignal &&
                context.guardReady && result.documentConsent===1;
              const indexes=new Set();
              const commands=result.commands.map((item,index)=>{
                if (!isReviewedApp(item?.appId)) return item;
                if (!guarded || !(item.appId==='image-editor' ? item.id==='inspect-size-v1' :
                    item.appId==='replicad' ? ['inspect-model-v2','set-parameters-v2'].includes(item.id) :
                    scopedCraft(item,index,result))) {
                  // Preserve unrelated command indices without sharing legacy descriptors.
                  return {appId:item.appId,id:''};
                }
                indexes.add(index);
                return item;
              });
              result={...result,commands};
              delete result.reviewRenderer;
              delete result.reviewWrapper;
              delete result.craftWrapper;
              delete result.craftRenderer;
              if(Object.hasOwn(result,'craftLive')){
                const live=result.craftLive;
                if(!guarded||!Array.isArray(live)||!live.length||live.length>6||
                    new Set(live).size!==live.length||!live.every(i=>indexes.has(i)&&isCraftCommand(commands[i])&&
                      commands[i].windowId===commands[live[0]].windowId&&commands[i].appId===commands[live[0]].appId)){
                  entry?.stop.abort();
                  port?.postMessage(null);
                  return;
                }
                entry.live=new Set(live);
                entry.next=1;
              }
              if (indexes.size) {
                entry.indexes=indexes;
                entry.snapshot=result.id;
                result.reviewWrapper=context.turn;
                if(commands.some(isCraftCommand))result.craftWrapper=context.turn;
              }
            } else if (context.guardSignal && (context.guardSignal.aborted || !context.guardReady)) ready=false;
            port?.postMessage(ready ? result : null);
          })
          .finally(() => port?.close());
      }
    };
    window.addEventListener('message', receive, {signal:host.signal});
    frame.src = origin + '/webos/start';
    element.replaceChildren(frame);
    // Only a reply from the chat can identify a new conversation. A missing
    // reply must not silently select the defaults shared by every conversation.
    const selected = ({settingsOnly=false}={}) => new Promise((resolve,reject) => {
      const version=epoch;
      const unavailable = () => reject(Error('Chat context unavailable. Reopen Assistant.'));
      if (!launched || !valid() || !frame.contentWindow) return unavailable();
      const signal=AbortSignal.any([host.signal,approvals.signal]);
      const {port1,port2} = new MessageChannel();
      const cancel = () => finish(null);
      const timer = setTimeout(cancel,1000);
      function finish(data) {
        clearTimeout(timer);
        signal.removeEventListener('abort',cancel);
        port1.close();
        if (version!==epoch || !valid() || !frame.contentWindow || !data || !Object.hasOwn(data,'thread') ||
            (data.thread !== undefined && (typeof data.thread !== 'string' ||
              data.thread==='00000000-0000-0000-0000-000000000000' ||
              !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(data.thread))) ||
            (data.selection !== undefined && typeof data.selection !== 'string')) return unavailable();
        resolve(settingsOnly ? {thread:data.thread} : {thread:data.thread,selection:data.selection});
      }
      signal.addEventListener('abort',cancel,{once:true});
      port1.onmessage = e => finish(e.data);
      port1.onmessageerror = cancel;
      try {
        frame.contentWindow.postMessage(settingsOnly ? 'webos:assistant-thread' : 'webos:assistant-selection',origin,[port2]);
      } catch {
        port2.close();
        cancel();
      }
    });
    if (host.chatAssistantBar) {
      bar = host.chatAssistantBar(host,ctx,valid,'open-webui',selected);
      element.prepend(bar);
      bar.attachLayout?.(element,frame);
      if (bar.sources) menu=documentMenu(bar,frame,origin,valid,host.signal,selected);
    }
  })();
  return {element, ready, dispose() { menu?.destroy(); element.replaceChildren(); }};
}

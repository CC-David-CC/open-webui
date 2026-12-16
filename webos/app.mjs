// Each turn sees only commands registered by windows on this desktop.
// Keep the registry and document bindings in the parent frame.
export function desktopCommands(registry, valid, confirm) {
  const snapshots = new Map();
  return async (action, request) => {
    if (!valid() || !registry) return null;
    if (action === 'list') {
      const commands = registry.list();
      if (!commands.length) return null;
      const id = crypto.randomUUID();
      if (snapshots.size >= 32) snapshots.delete(snapshots.keys().next().value);
      snapshots.set(id, commands);
      return {id, commands:commands.map(({appId,windowId,id,description,parameters}) =>
        ({appId,windowId,id,description,parameters}))};
    }
    if (action !== 'execute' || !Number.isInteger(request?.index)) return null;
    const command = snapshots.get(request.id)?.[request.index];
    if (!command) return {error:'Desktop command expired.'};
    const {appId,windowId,id,documentToken} = command;
    if (request.confirm) {
      const args = JSON.stringify(request.args);
      if (!confirm || !args || args.length > 2000 ||
          !await confirm('Run '+id+' in '+appId+'?', {title:'Confirm desktop command',
            items:[args],requireTrustedClick:true,confirmLabel:'Run'}) || !valid())
        return {error:'Command was not approved.'};
    }
    if (!registry.list().some(c => c.appId === appId && c.windowId === windowId &&
          c.id === id && c.documentToken === documentToken)) {
      return {error:'Window closed or document changed. Request a fresh list on the next turn.'};
    }
    try {
      const result = await registry.execute({windowId,command:id,args:request.args,
        ...(documentToken ? {expectedDocumentToken:documentToken} : {})});
      if (!valid()) return null;
      const text = JSON.stringify(result ?? {done:true});
      return text.length <= 65536 ? JSON.parse(text) : {error:'Result too large. Request a smaller range.'};
    } catch (e) {
      return valid() ? {error:String(e.message).slice(0,512),committed:e.committed === true} : null;
    }
  };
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
    const commands = desktopCommands(window.codiDesktopCommands, valid,
      (message,options)=>host.ui?.confirm?.(message,{...options,signal:host.signal}));
    let launched = false, bar;
    const receive = event => {
      if (event.origin !== origin || event.source !== frame.contentWindow || !valid()) return;
      if (!launched && event.data === 'open-webui-ready') {
        launched = true;
        frame.contentWindow.postMessage({ticket}, origin);
      } else if (launched && event.data?.type === 'webos:direct-command') {
        void bar?.runCommand(event.data.text);
      } else if (launched && event.data?.type === 'webos:commands' && event.ports.length === 1) {
        const port = event.ports[0];
        commands(event.data.action,event.data.request).catch(() => null)
          .then(result => port.postMessage(valid() ? result : null)).finally(() => port.close());
      }
    };
    window.addEventListener('message', receive, {signal:host.signal});
    frame.src = origin + '/webos/start';
    element.replaceChildren(frame);
    const selected = () => new Promise(resolve => {
      const {port1,port2} = new MessageChannel();
      const timer = setTimeout(()=>{port1.close();resolve({});},1000);
      port1.onmessage = e => {clearTimeout(timer);port1.close();resolve(valid()?e.data:{});};
      frame.contentWindow.postMessage('webos:assistant-selection',origin,[port2]);
    });
    if (host.chatAssistantBar) {
      bar = host.chatAssistantBar(host,ctx,valid,'open-webui',selected);
      element.prepend(bar);
    }
  })();
  return {element, ready, dispose() { element.replaceChildren(); }};
}

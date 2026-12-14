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
    const receive = event => {
      if (event.origin !== origin || event.source !== frame.contentWindow || !valid()) return;
      if (event.data === 'open-webui-ready') {
        window.removeEventListener('message', receive);
        frame.contentWindow.postMessage({ticket}, origin);
      }
    };
    window.addEventListener('message', receive, {signal:host.signal});
    frame.src = origin + '/webos/start';
    element.replaceChildren(frame);
  })();
  return {element, ready, dispose() { element.replaceChildren(); }};
}

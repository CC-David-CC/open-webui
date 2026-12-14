// Build the optional deep link into a WebOS desktop that already registers app.mjs.
// Always generate a new file so the desktop checkout stays unchanged.
import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const linkedLaunch = `
let pendingWebUI = new URL(location.href).searchParams.get('open')==='open-webui';
function launchLinkedWebUI(){
  if(!pendingWebUI || !enabledApp('open-webui'))return;
  const desktop=surfaces.get('Desktop');
  if(!desktop)return;
  if(!signedInSubject()){
    const button=desktop.root.querySelector('button.account');
    if(!button)return;
    desktop.showAccountForm('signin',button);
    const heading=desktop.root.querySelector('.account-popup h3');
    if(heading)heading.textContent='Sign in to WebOS to open Open WebUI';
    return;
  }
  pendingWebUI=false;
  const link=new URL(location.href);
  link.searchParams.delete('open');
  history.replaceState(history.state,'',link);
  const win=desktop.windows.find(w=>w.app==='open-webui' && w.ownerSub===signedInSubject());
  if(win)desktop.activateWindow(win);
  else desktop.launch('open-webui');
}`;

export function linkDesktop(source) {
  if (!source.includes("enabledApp('open-webui')")) throw Error('Register the Open WebUI launcher first');
  if (source.includes('function launchLinkedWebUI')) throw Error('Desktop link already installed');
  function after(marker, addition) {
    if (source.split(marker).length !== 2) throw Error('Expected one desktop hook at ' + marker);
    source = source.replace(marker, marker + addition);
  }
  after('const viewerProfile=window.CODI_VIEWER_PROFILE;', linkedLaunch);
  const open = '\n  if(pendingWebUI)setTimeout(launchLinkedWebUI,0);';
  after('for(const surface of surfaces.values()){surface.restoreLayout();surface.render();}', open);
  after('for(const surface of surfaces.values()){surface.closePopups();surface.restoreLayout();surface.render();}', open);
  return source;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , input, output] = process.argv;
  if (!input || !output) throw Error('Pass the desktop app.js and a new output path');
  await writeFile(output, linkDesktop(await readFile(input, 'utf8')), { flag: 'wx' });
}

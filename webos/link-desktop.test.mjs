import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { linkDesktop } from './link-desktop.mjs';

const source = `
const viewerProfile=window.CODI_VIEWER_PROFILE;
enabledApp('open-webui');
function start() {
  for(const surface of surfaces.values()){surface.restoreLayout();surface.render();}
}
function signIn() {
  for(const surface of surfaces.values()){surface.closePopups();surface.restoreLayout();surface.render();}
}
`;

function scenario({guest, query = '?open=open-webui', windows = []}) {
  const calls = [];
  const desktop = {
    windows, render() {}, restoreLayout() {}, closePopups() {},
    root: {querySelector: () => ({})},
    showAccountForm: action => calls.push(action),
    activateWindow: win => calls.push(win.id),
    launch: id => calls.push(id),
  };
  const context = vm.createContext({
    window: {}, URL, location: {href: 'https://example.test/' + query},
    history: {replaceState: (_, __, url) => calls.push(url.search)},
    surfaces: new Map([['Desktop', desktop]]), setTimeout: fn => fn(),
    enabledApp: () => true, signedInSubject: () => guest ? null : 'current',
  });
  vm.runInContext(linkDesktop(source),context);
  context.start();
  guest = false;
  context.signIn();
  return calls;
}

test('show WebOS sign-in once and consume only the Open WebUI link', () => {
  assert.deepEqual(scenario({guest:true, query:'?open=open-webui&view=full'}),['signin','?view=full','open-webui']);
  assert.deepEqual(scenario({guest:false, query:'?open=other'}),[]);
});
test('restore only the current account window or open a new one', () => {
  const windows = [{id:42, app:'open-webui', ownerSub:'other'}];
  assert.deepEqual(scenario({guest:false,windows}),['','open-webui']);
  windows.push({id:43,app:'open-webui',ownerSub:'current'});
  assert.deepEqual(scenario({guest:false,windows}),['',43]);
});

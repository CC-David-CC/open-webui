import test from 'node:test';
import assert from 'node:assert/strict';
import {
	launcherMatches,
	launcherQuery,
	sendWebosCommand,
	webosLauncher
} from '../src/lib/utils/webosLauncher.js';

const apps = [
	{ id: 'chat', name: 'Chat' },
	{ id: 'vector', name: 'My Grid Drawing' },
	{ id: 'gridcraft', name: 'GridCraft', hint: 'Live cell editing' },
	{ id: 'text', name: 'Text Editor' },
	{ id: 'media', name: 'Media Player' },
	{ id: 'photo', name: 'Photo Viewer' },
	{ id: 'tour', name: 'Tour' }
];

test('only a single-line /open command offers the local app list', () => {
	for (const value of ['/open', '/OPEN ', '/open\u00a0']) assert.equal(launcherQuery(value), '');
	assert.equal(launcherQuery('/open  Text Ed'), 'text ed');
	for (const value of ['/openly', '/weather', 'please /open', '/open mail\nbody', '/open\r', '']) {
		assert.equal(launcherQuery(value), null);
	}
	assert.equal(launcherMatches(apps, '').length, 6);
	assert.deepEqual(launcherMatches(apps, 'grid'), [apps[2], apps[1]]);
	assert.deepEqual(launcherMatches(apps, 'vector'), [apps[1]]);
	assert.deepEqual(launcherMatches(apps, 'live cell'), []);
	const ordinary = { id: 'grid', name: 'Grid Layout' };
	assert.deepEqual(launcherMatches([ordinary, ...apps], 'gr'), [apps[2], ordinary, apps[1]]);
	assert.deepEqual(launcherMatches([ordinary, ...apps], 'grid'), [ordinary, apps[2], apps[1]]);
});

function fixture(t) {
	const origin = 'https://desktop.invalid';
	const messages = [],
		requests = [];
	class Element extends EventTarget {
		children = [];
		attrs = new Map();
		style = {};
		setAttribute(key, value) {
			this.attrs.set(key, value);
		}
		getAttribute(key) {
			return this.attrs.get(key) ?? null;
		}
		removeAttribute(key) {
			this.attrs.delete(key);
		}
		replaceChildren(...items) {
			this.children = items;
		}
		append(item) {
			this.children.push(item);
			item.isConnected = true;
		}
		remove() {
			this.isConnected = false;
		}
		scrollIntoView() {}
		getBoundingClientRect() {
			return { top: 400, left: 0 };
		}
	}
	const container = new Element(),
		input = new Element(),
		body = new Element();
	input.id = 'chat-input';
	input.innerText = '/open grid';
	input.setAttribute('role', 'textbox');
	container.contains = (el) => el === input;
	const parent = {
		postMessage(data, to, ports) {
			assert.equal(to, origin);
			if (ports) {
				assert.deepEqual(data, { type: 'webos:launcher-apps' });
				requests.push(ports[0]);
			} else messages.push(data);
		}
	};
	const location = { pathname: '/' };
	for (const [key, value] of Object.entries({
		window: Object.assign(new EventTarget(), { parent }),
		document: { body, activeElement: input, createElement: () => new Element() },
		location,
		innerWidth: 600,
		innerHeight: 600,
		sessionStorage: { webosParent: origin },
		localStorage: { webosOwner: 'test' }
	})) {
		const prior = Object.getOwnPropertyDescriptor(globalThis, key);
		Object.defineProperty(globalThis, key, { value, configurable: true });
		t.after(() => (prior ? Object.defineProperty(globalThis, key, prior) : delete globalThis[key]));
	}
	const config = {
		enabled: true,
		chatId: '',
		clear: () => {
			input.innerText = '';
		},
		nearComposition: () => false
	};
	const action = webosLauncher(container, config);
	t.after(() => {
		action.destroy();
		for (const port of requests) port.close();
	});
	const type = () => container.dispatchEvent(new Event('input'));
	const answer = async () => {
		requests.at(-1).postMessage(apps);
		// Run after both MessagePort and immediate callbacks in Node's event loop.
		await new Promise((resolve) => setImmediate(() => setImmediate(resolve)));
	};
	return { container, input, body, requests, action, config, messages, answer, type, location };
}

test('keep filtering local, show capability as text, select once by name only', async (t) => {
	const f = fixture(t);
	f.type();
	f.input.innerText = '/open gridc';
	f.type();
	assert.equal(f.requests.length, 1);
	await f.answer();
	assert.equal(f.input.getAttribute('role'), 'combobox');
	const menu = f.body.children.at(-1);
	assert.equal(menu.children.length, 1);
	const option = menu.children[0];
	assert.deepEqual(
		option.children.map((v) => v.textContent),
		['GridCraft', 'Live cell editing']
	);
	option.onclick({ isTrusted: false });
	assert.deepEqual(f.messages, []);
	option.onclick({ isTrusted: true });
	option.onclick({ isTrusted: true });
	assert.deepEqual(f.messages, [{ type: 'webos:direct-command', text: '/open GridCraft' }]);
	assert.equal(f.input.innerText, '');
	assert.equal(f.input.getAttribute('role'), 'textbox');
});

test('ignore a late list after conversation changes, including a return to the same chat', async (t) => {
	const f = fixture(t);
	f.type();
	f.action.update({ ...f.config, chatId: 'other' });
	f.action.update(f.config);
	await f.answer();
	assert.equal(f.body.children.length, 0);
	assert.equal(f.input.innerText, '/open grid');
	assert.deepEqual(f.messages, []);
});

test('Escape and composition preserve drafts and ordinary direct commands', async (t) => {
	const f = fixture(t);
	f.type();
	await f.answer();
	const escape = Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape' });
	f.container.dispatchEvent(escape);
	assert.equal(escape.defaultPrevented, true);
	assert.equal(f.input.innerText, '/open grid');
	f.container.dispatchEvent(new Event('compositionstart'));
	f.type();
	assert.equal(f.requests.length, 1);
	assert.deepEqual(f.messages, []);
	assert.equal(sendWebosCommand('/open unmatched'), true);
	assert.equal(sendWebosCommand('/weather London'), true);
	assert.equal(sendWebosCommand('/open mail\nbody'), false);
	assert.equal(sendWebosCommand('hello'), false);
	assert.deepEqual(
		f.messages.map((m) => m.text),
		['/open unmatched', '/weather London']
	);
	window.parent = window;
	assert.equal(sendWebosCommand('/open Chat'), false);
	assert.equal(webosLauncher(f.container, f.config), undefined);
});

// Both a submitted command and a chosen app use the same Desktop confirmation.
// No draft or search string crosses the frame boundary during discovery.
export function sendWebosCommand(text) {
	const origin = sessionStorage.webosParent;
	if (launcherQuery(text) !== null) text = text.replaceAll('\u00a0', ' ');
	if (
		!origin ||
		window.parent === window ||
		!/^\/(open|weather|files|calculate)(?:[ \t]+[^\r\n]+)?$/i.test(text.trim())
	)
		return false;
	window.parent.postMessage({ type: 'webos:direct-command', text }, origin);
	return true;
}

export function launcherQuery(text) {
	// Chromium sometimes preserves a typed trailing space as a nonbreaking space.
	if (typeof text !== 'string') return null;
	const match = /^[ \t]*\/open(?:[ \t]+([^\r\n]*))?$/i.exec(text.replaceAll('\u00a0', ' '));
	return match ? (match[1] || '').trim().toLowerCase() : null;
}

export function launcherMatches(apps, query) {
	const exact = [],
		live = [],
		prefix = [],
		rest = [];
	for (const app of apps) {
		const fields = [app.name.toLowerCase(), app.id.toLowerCase()];
		if (fields.includes(query)) exact.push(app);
		else if (fields.some((field) => field.startsWith(query))) {
			if (query && typeof app.hint === 'string' && app.hint.trim()) live.push(app);
			else prefix.push(app);
		} else if (fields.some((field) => field.includes(query))) rest.push(app);
	}
	return exact.concat(live, prefix, rest).slice(0, 6);
}

export function launcherHost() {
	return (
		typeof window !== 'undefined' &&
		window.parent !== window &&
		sessionStorage.webosParent &&
		localStorage.webosOwner
	);
}

// Svelte action on the stable container around the replaceable TipTap editor.
export function webosLauncher(container, options) {
	if (!launcherHost()) return;
	const origin = sessionStorage.webosParent,
		owner = localStorage.webosOwner;
	const menu = document.createElement('div');
	menu.id = 'webos-apps-' + crypto.randomUUID();
	menu.className = 'webos-launcher';
	menu.setAttribute('role', 'listbox');
	menu.setAttribute('aria-label', 'Open an app');
	const lifetime = new AbortController();
	const listeners = { signal: lifetime.signal, capture: true };
	let current,
		saved,
		active = 0,
		matches = [],
		composing = false;

	function hide() {
		menu.remove();
		if (saved) {
			for (const [key, value] of saved) {
				if (value === null) current.input.removeAttribute(key);
				else current.input.setAttribute(key, value);
			}
		}
		saved = null;
		matches = [];
	}

	function close() {
		current?.port.close();
		clearTimeout(current?.timer);
		hide();
		current = null;
	}

	function valid(request) {
		return (
			current === request &&
			options.enabled &&
			!composing &&
			request.path === location.pathname &&
			request.thread === options.chatId &&
			origin === sessionStorage.webosParent &&
			owner === localStorage.webosOwner &&
			container.contains(request.input) &&
			document.activeElement === request.input &&
			!document.hidden &&
			request.input.innerText === request.text
		);
	}

	function choose(event, app) {
		if (!event.isTrusted || !current || !valid(current) || !matches.includes(app)) return;
		close();
		if (sendWebosCommand('/open ' + app.name)) options.clear();
	}

	function position() {
		if (!menu.isConnected) return;
		const box = container.getBoundingClientRect();
		menu.style.left = Math.max(4, Math.min(box.left, innerWidth - menu.offsetWidth - 4)) + 'px';
		menu.style.bottom = Math.max(4, innerHeight - box.top + 6) + 'px';
		menu.style.maxHeight = Math.max(44, box.top - 12) + 'px';
	}

	function highlight(index) {
		active = (index + matches.length) % matches.length;
		for (const [i, option] of Array.from(menu.children).entries()) {
			option.setAttribute('aria-selected', String(i === active));
		}
		const option = menu.children[active];
		current.input.setAttribute('aria-activedescendant', option.id);
		option.scrollIntoView({ block: 'nearest' });
	}

	function show(request) {
		if (!valid(request)) return close();
		matches = launcherMatches(request.apps, launcherQuery(request.text));
		if (!matches.length) return hide();
		menu.replaceChildren(
			...matches.map((app, i) => {
				const option = document.createElement('div');
				option.id = menu.id + '-' + i;
				option.setAttribute('role', 'option');
				const label = document.createElement('span');
				label.textContent = app.name;
				option.append(label);
				if (typeof app.hint === 'string' && app.hint.trim()) {
					const hint = document.createElement('small');
					hint.textContent = app.hint;
					option.append(hint);
				}
				option.onpointerdown = (event) => event.preventDefault();
				option.onclick = (event) => choose(event, app);
				return option;
			})
		);
		if (!menu.isConnected) document.body.append(menu);
		const input = request.input;
		saved ??= [
			'role',
			'aria-multiline',
			'aria-autocomplete',
			'aria-expanded',
			'aria-controls',
			'aria-activedescendant'
		].map((key) => [key, input.getAttribute(key)]);
		input.removeAttribute('aria-multiline');
		input.setAttribute('role', 'combobox');
		input.setAttribute('aria-autocomplete', 'list');
		input.setAttribute('aria-expanded', 'true');
		input.setAttribute('aria-controls', menu.id);
		position();
		highlight(0);
	}

	function sync() {
		const input = document.activeElement;
		if (
			!options.enabled ||
			composing ||
			!container.contains(input) ||
			input.id !== 'chat-input' ||
			document.hidden ||
			owner !== localStorage.webosOwner ||
			origin !== sessionStorage.webosParent ||
			(options.chatId ? location.pathname !== '/c/' + options.chatId : location.pathname !== '/')
		)
			return close();
		const text = input.innerText;
		if (launcherQuery(text) === null) return close();
		if (
			current &&
			current.input === input &&
			current.thread === options.chatId &&
			current.path === location.pathname
		) {
			if (current.text !== text) {
				current.text = text;
				if (current.apps) show(current);
			}
			return;
		}
		close();
		const { port1, port2 } = new MessageChannel();
		const request = (current = {
			input,
			text,
			path: location.pathname,
			thread: options.chatId,
			port: port1
		});
		request.timer = setTimeout(() => {
			if (current === request) close();
		}, 2500);
		port1.onmessage = ({ data }) => {
			port1.close();
			clearTimeout(request.timer);
			if (current !== request) return;
			if (!valid(request) || !Array.isArray(data)) return close();
			request.apps = data.filter((item) =>
				[item?.id, item?.name].every(
					(value) => typeof value === 'string' && value.trim() && !/[\r\n]/.test(value)
				)
			);
			show(request);
		};
		window.parent.postMessage({ type: 'webos:launcher-apps' }, origin, [port2]);
	}

	container.addEventListener(
		'keydown',
		(event) => {
			if (
				!current ||
				!valid(current) ||
				event.isComposing ||
				event.keyCode === 229 ||
				event.altKey ||
				event.metaKey ||
				event.ctrlKey ||
				event.shiftKey
			)
				return;
			if (
				event.key !== 'Escape' &&
				(!matches.length || !['ArrowUp', 'ArrowDown', 'Enter'].includes(event.key))
			)
				return;
			event.preventDefault();
			event.stopImmediatePropagation();
			if (options.nearComposition(event)) return;
			if (event.key === 'Escape') close();
			else if (event.key === 'Enter') choose(event, matches[active]);
			else highlight(active + (event.key === 'ArrowDown' ? 1 : -1));
		},
		listeners
	);
	container.addEventListener('input', sync, listeners);
	container.addEventListener('focusout', close, listeners);
	container.addEventListener(
		'compositionstart',
		() => {
			composing = true;
			close();
		},
		listeners
	);
	container.addEventListener(
		'compositionend',
		() => {
			composing = false;
			queueMicrotask(sync);
		},
		listeners
	);
	for (const type of ['pagehide', 'popstate', 'visibilitychange'])
		window.addEventListener(type, close, listeners);
	window.addEventListener('resize', position, listeners);
	return {
		update(next) {
			if (!next.enabled || options.chatId !== next.chatId || (current && next.prompt === ''))
				close();
			options = next;
		},
		destroy() {
			lifetime.abort();
			close();
		}
	};
}

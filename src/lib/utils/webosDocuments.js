// Only publish presentation data. Access and extracted text are checked on send.
const supported = name => /^.+\.(txt|md|docx)$/i.test(name);

function attachmentState(file, group) {
	if (file.deleted || file.file?.deleted || file.error || file.status === 'error') return 'unavailable';
	if ((file.type ?? 'file') !== 'file' || !supported(file.name)) return 'unsupported';
	if (file.status === 'uploading') return 'uploading';
	if (file.file?.error || file.file?.data?.status === 'failed') return 'extraction';
	if (typeof file.id !== 'string' || !/^[\w-]{1,128}$/.test(file.id) ||
		(file.status && file.status !== 'uploaded')) return 'unavailable';
	return group;
}

export function documentSummary({ files, chatFiles, history, canAdd }) {
	// The server replays attachments on the active user-message branch even
	// when an entry was removed from the separate Chat Controls file list.
	const previous = [], seen = new Set();
	if (!Array.isArray(files) || !Array.isArray(chatFiles)) return null;
	for (let id = history?.currentId; id; ) {
		const message = history.messages?.[id];
		if (!message || seen.has(id)) return null;
		seen.add(id);
		if (message.role === 'user') {
			if (message.files != null && !Array.isArray(message.files)) return null;
			for (const file of message.files ?? []) {
				if (!file?.id || !file.name) {
					const item = file?.id && chatFiles.find(f => f?.id === file.id);
					previous.push(item || file);
				} else previous.push(file);
			}
		}
		id = message.parentId;
	}
	const rows = [], listed = new Set();
	for (const [group, items] of [['draft', files], ['previous', previous]]) {
		for (const file of items ?? []) {
			if (!file) continue;
			if (file.id && listed.has(file.id)) continue;
			if (file.id) listed.add(file.id);
			const name = typeof file.name === 'string' ? file.name : '';
			const safe = name && name.length <= 255 && !/[/\\\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(name);
			const state = safe ? attachmentState(file, group) : 'unavailable';
			rows.push({ name: safe ? name : 'Attachment', state });
			if (rows.length > 100) return null;
		}
	}
	return { rows, canAdd: Boolean(canAdd) };
}

// A scoped composer owns the channel and the second, in-frame file choice.
export function webosDocuments(dialog, initial) {
	if (window.parent === window || !sessionStorage.webosParent) return;
	const origin = sessionStorage.webosParent;
	if (!/^https:\/\/[^/]+$/.test(origin) && !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) return;
	const input = dialog.querySelector('input');
	let current, summary, port, chosen;
	const active = () => current && sessionStorage.webosParent === origin &&
		(current.chatId ? /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(current.chatId) &&
			location.pathname === '/c/' + current.chatId : location.pathname === '/');
	const changed = () => window.parent.postMessage('webos:documents-changed', origin);
	const reset = () => {
		port?.close();
		port = chosen = null;
		if (dialog.open) dialog.close();
		input.value = '';
	};
	const update = next => {
		const previous = current;
		current = next;
		const data = active() ? documentSummary(next) : null;
		if (previous && previous.chatId === next.chatId && JSON.stringify(summary) === JSON.stringify(data)) return;
		summary = data;
		reset();
		changed();
	};
	const connect = event => {
		if (event.source !== window.parent || event.origin !== origin ||
			event.data !== 'webos:documents' || event.ports.length !== 1 || !active()) return;
		port?.close();
		const link = port = event.ports[0];
		link.onmessage = e => {
			if (link !== port || !active() || !summary?.canAdd || e.data !== 'choose' || dialog.open) return;
			chosen = current.chatId;
			dialog.showModal();
			input.focus();
		};
		link.postMessage(summary);
	};
	const choose = () => {
		const file = input.files?.[0];
		input.value = '';
		if (!dialog.open || !file || !active() || chosen !== current.chatId || !summary?.canAdd) return;
		dialog.close();
		if (supported(file.name)) current.upload([file]);
		else current.unsupported();
	};
	const contain = event => event.stopPropagation();
	dialog.addEventListener('keydown', contain);
	const leave = () => {
		reset();
		current = null;
		changed();
	};
	window.addEventListener('message', connect);
	window.addEventListener('pagehide', leave);
	input.addEventListener('change', choose);
	update(initial);
	return {
		update,
		destroy() {
			window.removeEventListener('message', connect);
			window.removeEventListener('pagehide', leave);
			input.removeEventListener('change', choose);
			dialog.removeEventListener('keydown', contain);
			leave();
		}
	};
}

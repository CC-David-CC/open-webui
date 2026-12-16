// One renderer lifetime only. An eligible listing never authorizes a conversion or save.
const offers = new Map();
const stopped = new Map();
const key = (chat, message) => JSON.stringify([chat, message]);
const token = (s) => typeof s === 'string' && /^[0-9a-f]{32}$/.test(s);
let full = false;

function remember(id) {
	const now = Date.now();
	for (const [old, expiry] of stopped) {
		if (expiry > now) break;
		stopped.delete(old);
	}
	if (stopped.size >= 8192) full = true;
	else if (!stopped.has(id)) stopped.set(id, now + 7200000);
}

function live(entry) {
	const { socket, user, chat } = entry.current();
	return offers.get(entry.id) === entry && user === entry.user && chat === entry.chat &&
		socket === entry.socket && socket.connected && socket.id === entry.session &&
		location.pathname === '/c/' + chat && sessionStorage.webosParent === entry.origin;
}

function retire(entry, cancel = true) {
	if (offers.get(entry.id) !== entry) return;
	offers.delete(entry.id);
	remember(entry.id);
	clearTimeout(entry.timer);
	if (cancel && entry.snapshot) {
		const { chat, turn, snapshot, index } = entry;
		window.parent.postMessage({
			type: 'webos:commands', thread: chat, action: 'cancel-convert',
			conversionRenderer: turn, request: { turn, id: snapshot, index }
		}, entry.origin);
	}
	entry.close?.();
}

export function stopConversion(chat, message) {
	if (!message) return;
	const id = key(chat || null, message);
	remember(id);
	for (const entry of offers.values()) {
		if (entry.message === message && (!chat || entry.chat === chat)) retire(entry);
	}
}

export function cancelConversionRun(event, current) {
	const { chat_id, message_id, user_id } = event;
	const { chat, socket, user } = current();
	const data = event.data?.data;
	if (!chat_id || !message_id || !user || (chat && chat !== chat_id) || (user_id && user_id !== user) ||
		!socket?.connected || (data?.session_id && data.session_id !== socket.id)) return;
	const entry = offers.get(key(chat_id, message_id));
	if (entry && (entry.socket !== socket || entry.session !== socket.id || entry.user !== user ||
		(data?.conversion && data.conversion.turn !== entry.turn))) return;
	if (entry || chat === chat_id) stopConversion(chat_id, message_id);
}

export function clearConversions(socket = null, assignedChat = null) {
	for (const entry of offers.values()) {
		if (entry.assigning && assignedChat === entry.chat) continue;
		if (!socket || socket === entry.socket) retire(entry);
	}
}

function relay(entry, action, request, cb) {
	let closed = false;
	const { port1, port2 } = new MessageChannel();
	const timer = setTimeout(() => retire(entry), action === 'list' ? 1000 : 30000);
	const answer = (value = null) => {
		if (closed) return;
		closed = true;
		clearTimeout(timer);
		port1.close();
		entry.close = null;
		cb(value);
	};
	entry.close = answer;
	port1.onmessage = ({ data }) => {
		if (closed) return;
		if (!live(entry)) return retire(entry);
		if (action === 'list') {
			const indexes = Array.isArray(data?.commands) ?
				data.commands.flatMap((cmd, i) => cmd?.id === 'review-convert' ? [i] : []) : [];
			const index = indexes[0];
			if (!data?.id || data.conversionConsent !== 1 || data.conversionWrapper !== 1 ||
				indexes.length !== 1 || data.commands[index].appId !== 'files' ||
				!Array.isArray(data.convertOffers) || !data.convertOffers.length ||
				!data.convertOffers.every(row => row?.index === index)) return retire(entry);
			entry.snapshot = data.id;
			entry.index = index;
			answer({ ...data, conversionRenderer: entry.turn });
		} else {
			entry.close = null;
			retire(entry, false);
			answer(data);
		}
	};
	try {
		window.parent.postMessage({
			type: 'webos:commands', thread: entry.chat, action, request, conversionRenderer: entry.turn
		}, entry.origin, [port2]);
	} catch {
		retire(entry);
	}
}

async function discover(entry, request, cb) {
	// A first submitted question can reach the socket before the saved chat URL.
	entry.assigning = true;
	entry.close = () => cb(null);
	const until = performance.now() + 750;
	while (offers.get(entry.id) === entry) {
		const { chat, socket, user } = entry.current();
		if (entry.socket !== socket || !socket.connected || socket.id !== entry.session ||
			entry.user !== user || document.hidden || (chat && chat !== entry.chat)) break;
		if (live(entry)) {
			entry.assigning = false;
			return relay(entry, 'list', request, cb);
		}
		if (performance.now() >= until || (location.pathname !== '/' &&
			location.pathname !== '/c/' + entry.chat)) break;
		await new Promise(resolve => setTimeout(resolve, 25));
	}
	retire(entry);
}

// Consume all conversion envelopes even when invalid. Never fall back to generic RPC.
export function receiveConversion(event, cb, current) {
	const { type, data } = event?.data ?? {};
	if (type !== 'webos:commands' || !(data?.conversion || data?.action === 'cancel-convert')) return false;
	const reject = () => { if (typeof cb === 'function') cb(null); return true; };
	const { conversion, action, session_id, request, origin } = data;
	const { socket, user } = current();
	const { chat_id: chat, message_id: message } = event;
	const turn = request?.turn;
	if (!chat || !message || !token(turn) || conversion?.version !== 1 || conversion.chat !== chat ||
		conversion.message !== message || conversion.turn !== turn || data.blank || request.explicitBlank ||
		window.parent === window || !origin || sessionStorage.webosParent !== origin ||
		!socket?.connected || !session_id || session_id !== socket.id || !user) return reject();
	const id = key(chat, message);
	const entry = offers.get(id);
	if (entry && (entry.user !== user || entry.socket !== socket || entry.session !== session_id ||
		entry.turn !== turn || entry.origin !== origin)) return reject();
	if (action === 'cancel-convert') {
		if (!entry || (entry.snapshot === request.id && entry.index === request.index)) stopConversion(chat, message);
		return reject();
	}
	if (typeof cb !== 'function' || full || stopped.has(id) || stopped.has(key(null, message))) return reject();
	if (action === 'list') {
		if (entry || offers.size >= 32 || Object.keys(request).length !== 1) return reject();
		const item = { id, chat, message, session: session_id, socket, user, turn, origin, current };
		offers.set(id, item);
		item.timer = setTimeout(() => retire(item), 92000);
		void discover(item, request, cb);
	} else if (action === 'execute' && entry?.snapshot && live(entry) && !entry.sent && !entry.close &&
		request.id === entry.snapshot && request.index === entry.index && Object.keys(request).length === 4) {
		entry.sent = true;
		relay(entry, action, request, cb);
	} else return reject();
	return true;
}

export function bindConversionConfirmation(event, cb, dismiss) {
	const { interaction_id, session_id, conversion, tool_call } = event.data.data;
	const entry = offers.get(key(event.chat_id, event.message_id));
	if (!entry?.snapshot || entry.sent || entry.close || entry.confirmed || entry.confirmation || !live(entry) ||
		!interaction_id || session_id !== entry.session || conversion?.version !== 1 ||
		conversion.turn !== entry.turn || conversion.chat !== entry.chat || conversion.message !== entry.message ||
		tool_call?.name !== 'webos_files_review_convert') {
		cb(false);
		return null;
	}
	entry.confirmation = interaction_id;
	entry.close = () => { dismiss(); cb(false); };
	return answer => {
		if (offers.get(entry.id) !== entry || entry.confirmation !== interaction_id || entry.sent) return;
		if (answer !== true || !live(entry)) return retire(entry);
		entry.close = null;
		entry.confirmation = null;
		entry.confirmed = true;
		cb(true);
	};
}

export function endConversionConfirmation(event) {
	const entry = offers.get(key(event.chat_id, event.message_id));
	if (entry?.confirmation && entry.confirmation === event.data.data?.interaction_id) retire(entry);
}

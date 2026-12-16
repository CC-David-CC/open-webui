// This state belongs to one embedded renderer. Never store a grant in chat history.
const waiting = new Map();
const pending = new Map();
const stopped = new Map();
const token = (s) => typeof s === 'string' && /^[a-f0-9]{32}$/.test(s);
const messageKey = (chat, message) => JSON.stringify([chat, message]);
let full = false;

function remember(id) {
	const now = Date.now();
	for (const [key, expiry] of stopped) {
		if (expiry > now) break;
		stopped.delete(key);
	}
	if (stopped.size >= 8192) full = true;
	else if (!stopped.has(id)) stopped.set(id, now + 7200000);
}

function finish(entry, cancel) {
	if (pending.get(entry.id) !== entry) return;
	pending.delete(entry.id);
	remember(entry.id);
	clearTimeout(entry.expires);
	if (cancel) {
		const { request, blank, session_id, thread } = entry;
		const withdrawal = { turn: request.turn, explicitBlank: request.explicitBlank };
		if (entry.snapshot) withdrawal.id = entry.snapshot;
		window.parent.postMessage({
			type: 'webos:commands', action: 'cancel-blank', thread, session_id, blank,
			blankRenderer: blank.key, request: withdrawal
		}, entry.origin);
	}
	entry.close?.();
}

export function stopBlank(chat, message) {
	if (!message) return;
	if (!chat) return remember(messageKey(null, message));
	const id = messageKey(chat, message);
	const entry = pending.get(id);
	if (entry) finish(entry, true);
	else remember(id); // Stop can precede the first list RPC.
}

// A run cancellation may arrive before the saved chat's URL or store id.
// Unlike a direct withdrawal it usually carries only chat and message.
export function cancelBlankRun(event, current) {
	const { chat, user, socket } = current();
	const { chat_id, message_id } = event;
	if (!chat_id || !message_id || !socket?.connected || !user ||
		(chat && chat_id !== chat) || (event.user_id && event.user_id !== user)) return;
	const id = messageKey(chat_id, message_id);
	const entry = pending.get(id) ?? waiting.get(id);
	const data = event.data?.data;
	if (data?.session_id && data.session_id !== socket.id) return;
	if (!entry) {
		if (chat === chat_id) stopBlank(chat_id, message_id);
		return;
	}
	if (entry.user !== user || entry.socket !== socket || entry.session_id !== socket.id ||
		(data?.blank && data.blank.key !== entry.blank?.key) ||
		(data?.request?.turn && data.request.turn !== entry.request?.turn)) return;
	stopBlank(chat_id, message_id);
}

// The socket may identify a first saved conversation before the HTTP reply
// installs its URL. Never select a default thread, activate a tab or navigate.
export async function awaitBlankThread(event, current) {
	const { socket, user } = current();
	const sid = socket?.id;
	const id = messageKey(event.chat_id, event.message_id);
	if (full || waiting.size >= 32 || waiting.has(id) || pending.has(id)) return false;
	const entry = { ...event.data.data, user, socket, thread: event.chat_id };
	waiting.set(id, entry);
	try {
		const until = performance.now() + 750;
		do {
			const now = current();
			if (!sid || socket !== now.socket || !socket.connected || socket.id !== sid ||
				user !== now.user || document.hidden || stopped.has(id) ||
				stopped.has(messageKey(null, event.message_id)) ||
				(now.chat && now.chat !== event.chat_id)) return false;
			if (location.pathname === '/c/' + event.chat_id && now.chat === event.chat_id) return true;
			if (location.pathname !== '/' && location.pathname !== '/c/' + event.chat_id) return false;
			await new Promise((resolve) => setTimeout(resolve, 25));
		} while (performance.now() < until);
		return false;
	} finally {
		waiting.delete(id);
	}
}

export function clearBlanks(socket = null, assignedChat = null) {
	for (const [id, entry] of waiting) {
		if (entry.thread !== assignedChat && (!socket || socket === entry.socket)) remember(id);
	}
	for (const entry of pending.values()) {
		if (!socket || socket === entry.socket) finish(entry, true);
	}
}

// Return true for every blank envelope, including unsupported versions. Such
// a request must never fall through to the generic one-shot MessageChannel.
export function receiveBlank(event, cb, current) {
	const { type, data } = event?.data ?? {};
	if (type !== 'webos:commands' || !(data?.blank || data?.request?.explicitBlank ||
		data?.action === 'cancel-blank')) return false;
	const reject = () => { if (typeof cb === 'function') cb(null); return true; };
	const { blank, request, session_id, origin, action } = data;
	const { chat, socket, user } = current();
	if (window.parent === window || !user || !socket?.connected || !session_id ||
		session_id !== socket.id || !origin || sessionStorage.webosParent !== origin ||
		!event.chat_id || !event.message_id || blank?.version !== 1 ||
		blank.chat !== event.chat_id || blank.message !== event.message_id || !token(blank.key) ||
		!token(request?.turn) || !['document-editor', 'spreadsheet'].includes(request.explicitBlank)) return reject();

	const id = messageKey(event.chat_id, blank.message);
	const assigning = waiting.get(id);
	if (chat !== event.chat_id && !(action === 'cancel-blank' && assigning && !chat)) return reject();
	let entry = pending.get(id) ?? assigning;
	if (entry && (entry.user !== user || entry.socket !== socket || entry.session_id !== session_id ||
		entry.blank?.key !== blank.key || entry.origin !== origin || entry.request?.turn !== request.turn ||
		entry.request.explicitBlank !== request.explicitBlank ||
		(request.id !== undefined && request.id !== entry.snapshot))) return reject();

	if (action === 'cancel-blank') {
		stopBlank(event.chat_id, blank.message);
		return reject();
	}
	if (typeof cb !== 'function' || full || stopped.has(id) ||
		stopped.has(messageKey(null, blank.message))) return reject();
	if (action === 'list') {
		if (entry || pending.size >= 32 || request.id !== undefined) return reject();
		entry = { id, user, socket, session_id, origin, thread: chat, request, blank };
		pending.set(id, entry);
		entry.expires = setTimeout(() => finish(entry, true), 60000);
	} else if (action !== 'execute' || !entry?.snapshot || request.id !== entry.snapshot ||
		entry.sent || entry.confirming || request.index !== 0 || !request.args || typeof request.args !== 'object' ||
		Array.isArray(request.args) || Object.keys(request.args).length) return reject();
	else entry.sent = true;

	const { port1, port2 } = new MessageChannel();
	const timer = setTimeout(() => finish(entry, true), action === 'list' ? 1000 : 30000);
	let closed = false;
	const answer = (result = null) => {
		if (closed) return;
		closed = true;
		clearTimeout(timer);
		port1.close();
		entry.close = null;
		cb(result);
	};
	entry.close = answer;
	port1.onmessage = ({ data: reply }) => {
		if (closed || pending.get(id) !== entry) return;
		const now = current();
		if (now.chat !== chat || now.user !== user || now.socket !== socket ||
			!socket.connected || socket.id !== session_id) return finish(entry, true);
		if (action === 'list') {
			if (!reply?.id || reply.blankWrapper !== blank.key || reply.commands?.length !== 1 ||
				reply.commands[0]?.appId !== request.explicitBlank ||
				reply.commands[0]?.id !== 'new-blank' || reply.commands[0]?.windowId !== 'new') return finish(entry, true);
			entry.snapshot = reply.id;
			answer({ ...reply, blankRenderer: blank.key });
		} else {
			entry.close = null;
			finish(entry, false);
			answer(reply);
		}
	};
	try {
		window.parent.postMessage({
			type, action, request, blank, session_id, thread: chat, blankRenderer: blank.key
		}, origin, [port2]);
	} catch {
		finish(entry, true);
	}
	return true;
}


// This is the optional native tool confirmation. The Desktop approval
// remains independent and mandatory. A cancelled callback can never resume.
export function bindBlankConfirmation(event, cb, current, dismiss) {
	const { blank, session_id, tool_call, interaction_id } = event.data.data;
	const id = messageKey(event.chat_id, event.message_id);
	const entry = pending.get(id);
	const active = () => {
		const { chat, socket, user } = current();
		return pending.get(id) === entry && chat === event.chat_id && user === entry.user &&
			socket === entry.socket && socket.connected && socket.id === entry.session_id;
	};
	if (!entry?.snapshot || entry.sent || entry.confirmation || !active() ||
		session_id !== entry.session_id || !interaction_id || blank?.version !== 1 ||
		blank.key !== entry.blank.key || blank.chat !== entry.thread || blank.message !== event.message_id ||
		tool_call?.name !== 'webos_' + entry.request.explicitBlank.replace('-', '_') + '_new_blank' ||
		!tool_call.arguments || typeof tool_call.arguments !== 'object' || Array.isArray(tool_call.arguments) ||
		Object.keys(tool_call.arguments).length) {
		cb(false);
		return null;
	}
	entry.confirmation = interaction_id;
	entry.confirming = true;
	entry.close = () => {
		entry.confirming = false;
		dismiss();
		cb(false);
	};
	return (answer) => {
		if (!entry.confirming) return;
		if (answer !== true || !active()) return finish(entry, true);
		entry.confirming = false;
		entry.close = null;
		cb(true);
	};
}

export function endBlankConfirmation(event) {
	const entry = pending.get(messageKey(event.chat_id, event.message_id));
	if (entry?.confirming && event.data.data?.interaction_id === entry.confirmation)
		finish(entry, true);
}

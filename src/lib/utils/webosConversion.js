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

function live(entry,entries=offers) {
	const { socket, user, chat } = entry.current();
	return entries.get(entry.id) === entry && user === entry.user && chat === entry.chat &&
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

// Reuse the renderer's exact Stop, disconnect and navigation boundaries for
// ordinary tool lists containing a guarded editor. Other commands keep their
// existing MessagePort and can finish independently.
const reviews = new Map();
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
const questions = {
	'read-document': 'Ask Desktop to review sharing an excerpt from WordCraft?',
	'insert-text': 'Review proposed text in WordCraft?',
	'format-selection': 'Review formatting for the WordCraft selection?',
	'select-text': 'Review a text selection in WordCraft?',
	'move-cursor': 'Review where to move the cursor in WordCraft?',
	'grid-read-cells': 'Review which GridCraft cells to share?',
	'grid-set-cell': 'Review a cell change in GridCraft?',
	'grid-set-cells': 'Review all proposed GridCraft entries?',
	'grid-format-cells': 'Review cell formatting in GridCraft?',
	'grid-select-cells': 'Review a selection in GridCraft?',
	'pdf-inspect-pages': 'Review sharing page details from PdfCraft?',
	'pdf-go-to-page': 'Review changing the displayed page in PdfCraft?',
	'pdf-rotate-page': 'Review a page rotation in PdfCraft?',
	'word-history': 'Review stepping through the shared edit history in WordCraft?',
	'grid-history': 'Review stepping through the shared edit history in GridCraft?',
	'pdf-history': 'Review stepping through the shared edit history in PdfCraft?',
	'inspect-size-v1': 'Ask Desktop to share the visible image dimensions and edit status?',
	'inspect-model-v2': 'Ask Desktop to share the visible model dimensions and edit status?',
	'set-parameters-v2': 'Ask Desktop to review changes to this draft?'
};
function withdrawReview(entry, cancel = true) {
	if (reviews.get(entry.id) !== entry) return;
	reviews.delete(entry.id);
	remember(entry.turn);
	clearTimeout(entry.timer);
	if (cancel) window.parent.postMessage({
		type: 'webos:cancel-review', thread: entry.chat, turn: entry.turn
	}, entry.origin);
	entry.close?.();
}

function activeReview(entry) {
	return !document.hidden && live(entry, reviews);
}

export function hideReviews() {
	if (document.hidden) for (const entry of reviews.values()) withdrawReview(entry);
}

// Redact an incompatible registration in place. Removing a row would shift
// the remaining Desktop command indexes, including Files review offers.
export function filterReviewList(result, commands = new Map()) {
	if (!Array.isArray(result?.commands)) return result;
	const filtered = { ...result, commands: result.commands.map((c, index) =>
		!commands.has(index) && (Object.hasOwn(craftCommands, c?.appId) || ['image-editor', 'replicad'].includes(c?.appId))
			? { appId: c.appId, id: '', windowId: '', description: '', parameters: {} } : c) };
	delete filtered.reviewRenderer;
	delete filtered.craftRenderer;
	return filtered;
}

export function editorReview(event, current) {
	const { chat_id: chat, message_id: message, user_id } = event;
	const { session_id: session, request, origin, action, review } = event.data.data;
	const { user, socket } = current();
	const turn = request?.turn;
	if (!token(turn) || review !== turn || !message || !chat || !user || (user_id && user_id !== user) ||
		!socket?.connected || session !== socket.id || !origin || full || stopped.has(turn) ||
		stopped.has(key(chat, message)) || stopped.has(key(null, message))) return;
	let entry = reviews.get(turn);
	if (entry && (entry.chat !== chat || entry.message !== message || entry.origin !== origin ||
		entry.user !== user || entry.socket !== socket || entry.session !== session)) return;
	if (action === 'cancel-review') {
		if (entry) withdrawReview(entry);
		else remember(turn);
		return;
	}
	if (action === 'list') {
		if (entry || stopped.has('review:' + key(chat, message)) || reviews.size >= 32 || Object.keys(request).length !== 1) return;
		entry = { id: turn, turn, chat, message, session, socket, user, origin, current, used: new Set() };
		reviews.set(turn, entry);
		remember('review:' + key(chat, message));
		entry.timer = setTimeout(() => withdrawReview(entry), 65000);
	} else if (action !== 'execute' || !entry || entry.close || request.id !== entry.snapshot ||
		!entry.commands?.has(request.index) || entry.used.has(request.index)) return;
	if (!activeReview(entry)) {
		withdrawReview(entry);
		return;
	}
	if (action === 'execute') {
		if (entry.live?.has(request.index)) {
			if (request.craftStep !== entry.next || entry.next > 6) return;
			entry.next++;
		} else {
			if (Object.hasOwn(request, 'craftStep')) return;
			entry.used.add(request.index);
		}
	}
	return {
		turn,
		pending(close) { entry.close = close; },
		finish(result) {
			entry.close = null;
			if (!activeReview(entry) || result == null) {
				withdrawReview(entry);
				return null;
			}
			if (action === 'list') {
				const commands = new Map();
				if (result.reviewWrapper === turn && result.documentConsent === 1 && Array.isArray(result.commands)) {
					result.commands.forEach((c, index) => {
						if ((result.craftWrapper === turn && scopedCraft(c, index, result)) ||
							(c?.appId === 'image-editor' && c.id === 'inspect-size-v1') ||
							(c?.appId === 'replicad' && ['inspect-model-v2', 'set-parameters-v2'].includes(c.id))) {
							commands.set(index, c.id);
						}
					});
				}
				if (Object.hasOwn(result, 'craftLive')) {
					const live = result.craftLive;
					if (!Array.isArray(live) || !live.length || live.length > 6 || new Set(live).size !== live.length ||
						!live.every(i => commands.has(i) && isCraftCommand(result.commands[i]) &&
							result.commands[i].appId === result.commands[live[0]].appId &&
							result.commands[i].windowId === result.commands[live[0]].windowId)) {
						withdrawReview(entry);
						return null;
					}
				}
				if (!commands.size || !result.id) {
					withdrawReview(entry);
					return filterReviewList(result);
				}
				entry.snapshot = result.id;
				entry.commands = commands;
				const craft = [...commands.keys()].some(index => isCraftCommand(result.commands[index]));
				if (craft && Array.isArray(result.craftLive) && result.craftLive.length &&
					result.craftLive.every(index => commands.has(index) && isCraftCommand(result.commands[index]))) {
					entry.live = new Set(result.craftLive);
					entry.next = 1;
				}
				return { ...filterReviewList(result, commands), reviewRenderer: turn, ...(craft && { craftRenderer: turn }) };
			}
			return result;
		}
	};
}

export function bindReviewConfirmation(event, cb, dismiss) {
	const { interaction_id, session_id, review, index, tool_call } = event.data.data;
	const entry = reviews.get(review);
	const command = entry?.commands?.get(index);
	if (!command || !Object.hasOwn(questions, command) || command !== tool_call?.name || entry.close || entry.used.has(index) ||
		entry.chat !== event.chat_id || entry.message !== event.message_id || !activeReview(entry) ||
		!interaction_id || entry.session !== session_id || entry.asked === index) {
		cb(false);
		return null;
	}
	entry.asked = index;
	entry.confirmation = interaction_id;
	entry.close = () => { dismiss(); cb(false); };
	return {
		question: questions[command],
		answer(value) {
			if (reviews.get(review) !== entry || entry.confirmation !== interaction_id) return;
			if (value !== true || !activeReview(entry)) return withdrawReview(entry);
			entry.close = null;
			entry.confirmation = null;
			cb(true);
		}
	};
}

export function stopConversion(chat, message) {
	if (!message) return;
	const id = key(chat || null, message);
	remember(id);
	for (const entry of reviews.values()) {
		if (entry.message === message && (!chat || entry.chat === chat)) withdrawReview(entry);
	}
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
	for (const entry of reviews.values()) {
		if (!socket || socket === entry.socket) withdrawReview(entry);
	}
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
	for (const item of reviews.values()) {
		if (item.chat === event.chat_id && item.message === event.message_id &&
			item.confirmation && item.confirmation === event.data.data?.interaction_id) withdrawReview(item);
	}
	const entry = offers.get(key(event.chat_id, event.message_id));
	if (entry?.confirmation && entry.confirmation === event.data.data?.interaction_id) retire(entry);
}

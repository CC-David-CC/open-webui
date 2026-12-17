// Older replies can have an output array and a different plain-text fallback.
// Keep this a display projection. Never rewrite chat history or tool results.
function webosParent() {
	try {
		return Boolean(globalThis.sessionStorage?.webosParent);
	} catch {
		return false;
	}
}

// Match the inline thought delimiters recognized by the provider adapter.
const thoughtNames = ['think', 'thinking', 'thought', 'reason', 'reasoning'];
const thoughtStart = ['<|begin_of_thought|>', '<|end_of_thought|>', '◁think▷', '◁/think▷'];

function cleanText(text, labels, streaming, state) {
	if (!state.depth && !/[<◁]|\[\[/.test(text)) return text;
	let fence = '';
	const lines = text.split(/(?<=\n)/);
	return lines.map((line, i) => {
		const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
		if (fence) {
			if (marker?.startsWith(fence) && !line.trim().slice(marker.length)) fence = '';
			return state.depth ? '' : line;
		}
		if (marker) {
			fence = marker;
			return state.depth ? '' : line;
		}

		let visible = '', start = 0, code = '';
		const tokens = /`+|<\/?(?:think(?:ing)?|thought|reason(?:ing)?)(?:[ \t][^<>\r\n]{0,192})?>|<\|(?:begin|end)_of_thought\|>|◁\/?think▷|\[\[([^\[\]\r\n]*)\]\]/gi;
		for (const match of line.matchAll(tokens)) {
			const [token, label] = match;
			if (token.startsWith('`')) {
				if (token === code) code = '';
				else if (!code && line.includes(token, match.index + token.length)) code = token;
				continue;
			}
			if (code) continue;
			if (!state.depth) visible += line.slice(start, match.index);
			start = match.index + token.length;
			if (label !== undefined) {
				if (state.depth) continue;
				const index = labels.get(label);
				visible += index ? '(Source ' + index + ')' : '(unverified source)';
			} else if (/^(?:<\/|◁\/|<\|end_)/i.test(token)) {
				if (state.depth) state.depth--;
			} else {
				state.depth++;
			}
		}
		if (!state.depth) visible += line.slice(start);
		if (streaming && !code && i === lines.length - 1) {
			// Hold a possible split delimiter until the next provider update.
			visible = visible.replace(/(?:[<◁][^<>\r\n▷]{0,205}|\[\[[^\[\]]*\]?)$/i, (tail) => {
				if (tail.startsWith('[[')) return '';
				const lower = tail.toLowerCase();
				if (thoughtStart.some(marker => marker.startsWith(lower))) return '';
				const tag = lower.replace(/^<\/?/, '').split(/[ \t]/)[0];
				return thoughtNames.some(name => name.startsWith(tag)) ? '' : tail;
			});
		}
		return visible;
	}).join('');
}

function cleanOutput(output, labels, streaming) {
	if (!Array.isArray(output)) return output;
	const state = { depth: 0 };
	return output.map(item => {
		if (item?.type !== 'message' || !Array.isArray(item.content)) return item;
		const content = item.content.slice();
		const isText = part => typeof part?.text === 'string' &&
			(!part.type || part.type === 'text' || part.type === 'output_text');
		for (let i = 0; i < content.length;) {
			if (!isText(content[i])) {
				i++;
				continue;
			}
			// The structured renderer joins adjacent segments without separators.
			const first = i;
			while (isText(content[i])) i++;
			const text = content.slice(first, i).map(part => part.text).join('');
			const value = cleanText(text, labels, streaming, state);
			if (text !== value) {
				content[first] = { ...content[first], text: value };
				for (let j = first + 1; j < i; j++) content[j] = { ...content[j], text: '' };
			}
		}
		return { ...item, content };
	});
}

export function webosReply(message, embedded = webosParent()) {
	if (!message) return {};
	const links = message.webosSources;
	if (!embedded && !Array.isArray(links)) return message;
	const labels = new Map();
	if (Array.isArray(links)) links.forEach((hit, index) => {
		if (hit?.label && !labels.has(hit.label)) labels.set(hit.label, index + 1);
	});
	const streaming = message.done === false;
	const content = typeof message.content === 'string'
		? cleanText(message.content, labels, streaming, { depth: 0 }) : message.content;
	return { content, output: cleanOutput(message.output, labels, streaming) };
}

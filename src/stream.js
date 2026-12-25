// @ts-check
'use strict';

/**
 * @typedef {{ type: 'text', text: string }
 *   | { type: 'thinking', text: string }
 *   | { type: 'toolCall', id: string, name: string, input: object }
 *   | { type: 'usage', usage: Record<string, unknown> }} AnswerPart
 */

/** The answer broke off or came in a form nobody can read. */
class AnswerError extends Error {
	/**
	 * @param {'length' | 'filtered' | 'refused' | 'broken'} kind
	 * @param {string} [message]
	 */
	constructor(kind, message = '') {
		super(message);
		this.name = 'AnswerError';
		this.kind = kind;
	}
}

/**
 * Reads one chat completion, streamed or in one piece.
 *
 * Tool calls arrive in fragments, so they are handed out whole at the end.
 *
 * @param {Response} response
 * @returns {AsyncGenerator<AnswerPart>}
 */
async function* readAnswer(response) {
	const calls = new ToolCalls();
	let finish;
	let usage;

	for await (const chunk of readChunks(response)) {
		if (chunk.error) {
			throw new AnswerError('refused', String(chunk.error.message ?? chunk.error));
		}
		usage = chunk.usage ?? usage;

		const choice = chunk.choices?.[0];
		if (!choice) {
			continue;
		}
		const delta = choice.delta ?? choice.message ?? {};
		const thinking = delta.reasoning_content ?? delta.reasoning;
		if (typeof thinking === 'string' && thinking) {
			yield { type: 'thinking', text: thinking };
		}
		if (typeof delta.content === 'string' && delta.content) {
			yield { type: 'text', text: delta.content };
		}
		for (const fragment of delta.tool_calls ?? []) {
			calls.add(fragment);
		}
		finish = choice.finish_reason ?? finish;
	}

	if (usage) {
		yield { type: 'usage', usage };
	}
	if (finish === 'length') {
		throw new AnswerError('length');
	}
	if (finish === 'content_filter') {
		throw new AnswerError('filtered');
	}
	yield* calls.finished();
}

/**
 * @param {Response} response
 * @returns {AsyncGenerator<any>}
 */
async function* readChunks(response) {
	if (response.headers.get('content-type')?.includes('application/json')) {
		yield await response.json();
		return;
	}
	for await (const data of readEvents(response.body)) {
		if (data === '[DONE]') {
			return;
		}
		yield JSON.parse(data);
	}
}

/**
 * The data of each server-sent event. Comments, which keep the line open, are left out.
 *
 * @param {ReadableStream<Uint8Array> | null} body
 * @returns {AsyncGenerator<string>}
 */
async function* readEvents(body) {
	if (!body) {
		return;
	}
	const decoder = new TextDecoder();
	let rest = '';
	try {
		for await (const bytes of body) {
			const lines = (rest + decoder.decode(bytes, { stream: true })).split('\n');
			rest = lines.pop() ?? '';
			yield* lines.map(dataOf).filter(Boolean);
		}
	} catch (error) {
		throw new AnswerError('broken', reasonOf(error));
	}
	const last = dataOf(rest);
	if (last) {
		yield last;
	}
}

/**
 * What stopped a connection. fetch() hides it one level down.
 *
 * @param {unknown} error
 * @returns {string}
 */
function reasonOf(error) {
	const { cause, message } = /** @type {{ cause?: { code?: string, message?: string }, message?: string }} */ (error);
	return cause?.code ?? cause?.message ?? message ?? '';
}

/** @param {string} line */
function dataOf(line) {
	return line.startsWith('data:') ? line.slice('data:'.length).trim() : '';
}

class ToolCalls {
	/** @type {Map<number, { id: string, name: string, json: string }>} */
	#calls = new Map();

	/** @param {{ index?: number, id?: string, function?: { name?: string, arguments?: string } }} fragment */
	add(fragment) {
		const index = fragment.index ?? this.#indexFor(fragment.id);
		const call = this.#calls.get(index) ?? { id: '', name: '', json: '' };
		call.id ||= fragment.id ?? '';
		call.name ||= fragment.function?.name ?? '';
		call.json += fragment.function?.arguments ?? '';
		this.#calls.set(index, call);
	}

	/** @returns {Generator<AnswerPart>} */
	*finished() {
		for (const [index, call] of this.#calls) {
			if (call.name) {
				yield { type: 'toolCall', id: call.id || `call_${Date.now()}_${index}`, name: call.name, input: parseInput(call.json) };
			}
		}
	}

	/**
	 * Without an index a fragment with a new id opens a call, any other one goes on with the last.
	 *
	 * @param {string | undefined} id
	 */
	#indexFor(id) {
		const known = [...this.#calls].find(([, call]) => id && call.id === id);
		if (known) {
			return known[0];
		}
		return id ? this.#calls.size : Math.max(0, this.#calls.size - 1);
	}
}

/**
 * VS Code checks the input against the tool's schema and tells the model what is wrong. So broken
 * JSON is passed on under a name no schema knows, and the model gets to try again.
 *
 * @param {string} json
 * @returns {object}
 */
function parseInput(json) {
	if (!json.trim()) {
		return {};
	}
	try {
		const input = JSON.parse(json);
		if (input && typeof input === 'object') {
			return input;
		}
	} catch {
		// Falls through to the text as it came.
	}
	return { invalidJson: json };
}

module.exports = { readAnswer, reasonOf, AnswerError };

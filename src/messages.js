// @ts-check
'use strict';

const vscode = require('vscode');

/**
 * @typedef {object} ApiMessage One message as the API takes it.
 * @property {'system' | 'user' | 'assistant' | 'tool'} role
 * @property {string} content
 * @property {string} [reasoning_content]
 * @property {{ id: string, type: 'function', function: { name: string, arguments: string } }[]} [tool_calls]
 * @property {string} [tool_call_id]
 */

const NO_PICTURE = '[A picture was left out: this model reads text only.]';
const NO_RESULT = 'The tool did not return a result.';

/**
 * Turns the messages of a chat into the ones the API takes.
 *
 * @param {readonly vscode.LanguageModelChatRequestMessage[]} messages
 * @returns {ApiMessage[]}
 */
function toApiMessages(messages) {
	return pairToolMessages(messages.flatMap(toApiMessage));
}

/**
 * One message of the chat can hold the results of several tools and a text. The API wants each
 * result in a message of its own, before the text.
 *
 * @param {vscode.LanguageModelChatRequestMessage} message
 * @returns {ApiMessage[]}
 */
function toApiMessage(message) {
	const { text, thinking, toolCalls, toolResults } = sortParts(message.content);

	if (message.role === vscode.LanguageModelChatMessageRole.Assistant) {
		if (!text && !toolCalls.length) {
			return [];
		}
		return [{
			role: 'assistant',
			content: text,
			...(thinking && { reasoning_content: thinking }),
			...(toolCalls.length && { tool_calls: toolCalls }),
		}];
	}
	const role = message.role === vscode.LanguageModelChatMessageRole.User ? 'user' : 'system';
	return text ? [...toolResults, { role, content: text }] : toolResults;
}

/** @param {readonly unknown[]} parts */
function sortParts(parts) {
	let text = '';
	let thinking = '';
	/** @type {NonNullable<ApiMessage['tool_calls']>} */
	const toolCalls = [];
	/** @type {ApiMessage[]} */
	const toolResults = [];

	for (const part of parts) {
		if (part instanceof vscode.LanguageModelToolCallPart) {
			toolCalls.push({
				id: part.callId,
				type: 'function',
				function: { name: part.name, arguments: JSON.stringify(part.input ?? {}) },
			});
		} else if (part instanceof vscode.LanguageModelToolResultPart) {
			toolResults.push({
				role: 'tool',
				tool_call_id: part.callId,
				content: part.content.map(textOf).join('') || NO_RESULT,
			});
		} else if (isThinking(part)) {
			thinking += [part.value].flat().join('');
		} else {
			text += textOf(part);
		}
	}
	return { text, thinking, toolCalls, toolResults };
}

/**
 * The readable text of a part, empty for VS Code's own bookkeeping.
 *
 * @param {unknown} part
 */
function textOf(part) {
	if (part instanceof vscode.LanguageModelTextPart) {
		return part.value;
	}
	if (part instanceof vscode.LanguageModelDataPart) {
		if (part.mimeType.startsWith('image/')) {
			return NO_PICTURE;
		}
		const readable = part.mimeType.startsWith('text/') || part.mimeType === 'application/json';
		return readable ? new TextDecoder().decode(part.data) : '';
	}
	return '';
}

/**
 * The class for thinking is not in the stable API yet, although every VS Code we support has it.
 *
 * @param {unknown} part
 * @returns {part is { value: string | string[] }}
 */
function isThinking(part) {
	const { LanguageModelThinkingPart } = /** @type {any} */ (vscode);
	return Boolean(LanguageModelThinkingPart) && part instanceof LanguageModelThinkingPart;
}

/**
 * The API refuses a conversation in which a tool call has no result, or a result no call. Both
 * happen when somebody stops an answer or VS Code shortens a long chat.
 *
 * @param {ApiMessage[]} messages
 * @returns {ApiMessage[]}
 */
function pairToolMessages(messages) {
	/** @type {ApiMessage[]} */
	const paired = [];
	/** @type {ApiMessage[]} */
	let strays = [];
	/** @type {Set<string | undefined>} */
	const waiting = new Set();

	const closeRound = () => {
		for (const id of waiting) {
			paired.push({ role: 'tool', tool_call_id: id, content: NO_RESULT });
		}
		waiting.clear();
		paired.push(...strays);
		strays = [];
	};

	for (const message of messages) {
		if (message.role !== 'tool') {
			closeRound();
			paired.push(message);
			message.tool_calls?.forEach(call => waiting.add(call.id));
		} else if (waiting.delete(message.tool_call_id)) {
			paired.push(message);
		} else {
			strays.push({ role: 'user', content: `Result of an earlier tool call:\n${message.content}` });
		}
	}
	closeRound();
	return paired;
}

module.exports = { toApiMessages, NO_PICTURE, NO_RESULT };

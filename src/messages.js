// @ts-check
'use strict';

const vscode = require('vscode');

/** @typedef {{ type: 'text', text: string } | { type: 'image_url', image_url: { url: string } }} ContentPart */

/**
 * @typedef {object} ApiMessage One message as the API takes it.
 * @property {'system' | 'user' | 'assistant' | 'tool'} role
 * @property {string | ContentPart[]} content
 * @property {string} [reasoning_content]
 * @property {{ id: string, type: 'function', function: { name: string, arguments: string } }[]} [tool_calls]
 * @property {string} [tool_call_id]
 */

/** @typedef {ApiMessage & { pictures?: ContentPart[] }} Draft A message whose pictures have no place yet. */

const NO_PICTURE = '[A picture was left out: this model reads text only.]';
const NO_SUCH_PICTURE = '[A picture was left out: only PNG, JPEG, WebP and GIF can be sent.]';
const NO_RESULT = 'The tool did not return a result.';
const PICTURE_FOLLOWS = '[The picture is in the next message.]';

/** The kinds of picture that every model with eyes takes. */
const PICTURE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

/**
 * Turns the messages of a chat into the ones the API takes.
 *
 * @param {readonly vscode.LanguageModelChatRequestMessage[]} messages
 * @param {{ pictures: boolean }} model Whether the model reads pictures. If not, a note takes their place.
 * @returns {ApiMessage[]}
 */
function toApiMessages(messages, { pictures }) {
	return pairToolMessages(messages.flatMap(message => toDrafts(message, pictures)));
}

/**
 * One message of the chat can hold the results of several tools and a text. The API wants each
 * result in a message of its own, before the text.
 *
 * @param {vscode.LanguageModelChatRequestMessage} message
 * @param {boolean} readsPictures
 * @returns {Draft[]}
 */
function toDrafts(message, readsPictures) {
	const isAssistant = message.role === vscode.LanguageModelChatMessageRole.Assistant;
	// The API takes pictures from the user only.
	const isUser = message.role === vscode.LanguageModelChatMessageRole.User;
	const { content, thinking, toolCalls, toolResults } = sortParts(message.content, readsPictures && isUser);

	if (isAssistant) {
		if (!content && !toolCalls.length) {
			return [];
		}
		return [{
			role: 'assistant',
			content,
			...(thinking && { reasoning_content: thinking }),
			...(toolCalls.length && { tool_calls: toolCalls }),
		}];
	}
	return content ? [...toolResults, { role: isUser ? 'user' : 'system', content }] : toolResults;
}

/**
 * @param {readonly unknown[]} parts
 * @param {boolean} readsPictures
 */
function sortParts(parts, readsPictures) {
	/** @type {unknown[]} */
	const spoken = [];
	let thinking = '';
	/** @type {NonNullable<ApiMessage['tool_calls']>} */
	const toolCalls = [];
	/** @type {Draft[]} */
	const toolResults = [];

	for (const part of parts) {
		if (part instanceof vscode.LanguageModelToolCallPart) {
			toolCalls.push({
				id: part.callId,
				type: 'function',
				function: { name: part.name, arguments: JSON.stringify(part.input ?? {}) },
			});
		} else if (part instanceof vscode.LanguageModelToolResultPart) {
			toolResults.push(toToolResult(part, readsPictures));
		} else if (isThinking(part)) {
			thinking += [part.value].flat().join('');
		} else {
			spoken.push(part);
		}
	}
	return { content: toContent(spoken, readsPictures), thinking, toolCalls, toolResults };
}

/**
 * The API takes no pictures in the result of a tool, so they wait for a message of their own.
 *
 * @param {vscode.LanguageModelToolResultPart} part
 * @param {boolean} readsPictures
 * @returns {Draft}
 */
function toToolResult({ callId, content }, readsPictures) {
	const pictures = readsPictures ? content.filter(isPicture).map(toPicture) : [];
	const text = content.map(part => pictures.length && isPicture(part) ? PICTURE_FOLLOWS : textOf(part)).join('');
	return {
		role: 'tool',
		tool_call_id: callId,
		content: text || NO_RESULT,
		...(pictures.length && { pictures }),
	};
}

/**
 * A plain text when there are no pictures to send, and a list of texts and pictures otherwise.
 *
 * @param {unknown[]} parts
 * @param {boolean} readsPictures
 * @returns {ApiMessage['content']}
 */
function toContent(parts, readsPictures) {
	if (!readsPictures || !parts.some(isPicture)) {
		return parts.map(textOf).join('');
	}
	/** @type {ContentPart[]} */
	const content = [];
	for (const part of parts) {
		const last = content.at(-1);
		const text = isPicture(part) ? '' : textOf(part);
		if (isPicture(part)) {
			content.push(toPicture(part));
		} else if (last?.type === 'text') {
			last.text += text;
		} else if (text) {
			content.push({ type: 'text', text });
		}
	}
	return content;
}

/**
 * @param {unknown} part
 * @returns {part is vscode.LanguageModelDataPart}
 */
function isPicture(part) {
	return part instanceof vscode.LanguageModelDataPart && PICTURE_TYPES.has(part.mimeType);
}

/**
 * @param {vscode.LanguageModelDataPart} part
 * @returns {ContentPart}
 */
function toPicture({ data, mimeType }) {
	return { type: 'image_url', image_url: { url: `data:${mimeType};base64,${Buffer.from(data).toString('base64')}` } };
}

/**
 * How many pictures a message holds, those in the results of tools included.
 *
 * @param {vscode.LanguageModelChatRequestMessage} message
 */
function countPictures({ content }) {
	return content
		.flatMap(part => part instanceof vscode.LanguageModelToolResultPart ? part.content : [part])
		.filter(isPicture)
		.length;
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
			return isPicture(part) ? NO_PICTURE : NO_SUCH_PICTURE;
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
 * happen when somebody stops an answer or VS Code shortens a long chat. The results of one answer
 * must also follow each other, so what belongs to them comes after the last one.
 *
 * @param {Draft[]} drafts
 * @returns {ApiMessage[]}
 */
function pairToolMessages(drafts) {
	/** @type {ApiMessage[]} */
	const paired = [];
	/** @type {ApiMessage[]} */
	let later = [];
	/** @type {Set<string | undefined>} */
	const waiting = new Set();

	const closeRound = () => {
		for (const id of waiting) {
			paired.push({ role: 'tool', tool_call_id: id, content: NO_RESULT });
		}
		waiting.clear();
		paired.push(...later);
		later = [];
	};

	for (const { pictures = [], ...message } of drafts) {
		if (message.role !== 'tool') {
			closeRound();
			paired.push(message);
			message.tool_calls?.forEach(call => waiting.add(call.id));
			continue;
		}
		if (waiting.delete(message.tool_call_id)) {
			paired.push(message);
		} else {
			later.push({ role: 'user', content: `Result of an earlier tool call:\n${message.content}` });
		}
		if (pictures.length) {
			later.push({ role: 'user', content: [{ type: 'text', text: 'From the result of the tool:' }, ...pictures] });
		}
	}
	closeRound();
	return paired;
}

module.exports = { countPictures, toApiMessages, NO_PICTURE, NO_RESULT, NO_SUCH_PICTURE, PICTURE_FOLLOWS };

// @ts-check
'use strict';

/**
 * @typedef {import('./router').ModelRow} ModelRow
 * @typedef {import('./router').PriceRow} PriceRow
 */

/**
 * @typedef {object} ChatModel A model as the chat's model list shows it.
 * @property {string} id
 * @property {string} name
 * @property {number} maxInputTokens
 * @property {number} maxOutputTokens
 * @property {readonly Effort[]} efforts How long the model may think, empty when nobody can choose.
 * @property {boolean} pictures Whether the model reads pictures.
 * @property {PriceRow} [price]
 */

/** @typedef {'none' | 'low' | 'high' | 'max'} Effort */

/**
 * Shown first, and the first one of them opens with the chat. The number is the context length its
 * maker documents, for the time in which the model list does not carry one.
 */
const RECOMMENDED = new Map([
	['deepseek-v4-1-flash-1214', 1_000_000],
	['deepseek-v4-pro', 1_000_000],
	['glm-5.4', 1_000_000],
	['kimi-k3.1-pro', 1_048_576],
	['qwen4-max', 991_808],
	['qwen3.8-flash', 991_808],
	['MiniMax-M4', 1_000_000],
	['glm-5.3-flashx', 1_000_000],
]);

/**
 * Models that read a number off a picture and then went on with a tool, tried on December 25, 2026.
 * Others may answer as if they had seen the picture, so a model stands here only after such a try.
 */
const READS_PICTURES = new Set([
	'deepseek-v4-1-flash',
	'deepseek-v4-1-flash-1017',
	'deepseek-v4-1-flash-1214',
	'gemini-4-hydrogen',
	'gemini-4-neon',
	'glm-5.3-flashx',
	'glm-5.4',
	'kimi-k2.6',
	'kimi-k3',
	'kimi-k3.1-pro',
	'MiniMax-M3.1-Flash',
	'MiniMax-M4',
	'qwen3.7-plus',
	'qwen3.8-flash',
	'qwen3.8-max',
	'qwen4-max',
]);

/** What a model reads when nobody says it. */
const USUAL_CONTEXT = 128_000;
const LONGEST_OUTPUT = 32_000;

/** The formats a chat can be sent in. A model that only speaks another one is left out. */
const CHAT_FORMATS = new Set(['openai', 'openai-response', 'anthropic']);

/** Models that answer something else than a chat, although they are listed as text models. */
const NO_CHAT = /^typesafe\//;

/**
 * Turns the models a key can call into the ones the chat offers.
 *
 * @param {ModelRow[]} rows
 * @param {PriceRow[]} prices
 * @param {{ contextLimit: number, showAll: boolean }} settings
 * @returns {ChatModel[]}
 */
function toChatModels(rows, prices, { contextLimit, showAll }) {
	const priceOf = new Map(prices.map(price => [price.model, price]));
	// Without a price list every chat model is shown, which beats an empty list.
	const offered = rows.filter(isChatModel).filter(row => showAll || !prices.length || priceOf.has(row.id));

	const names = new Set();
	return offered.sort(byRecommendation).flatMap(row => {
		const name = nameOf(row.id);
		const known = names.has(name);
		if (known && !showAll) {
			// The same model under a second spelling of its id.
			return [];
		}
		names.add(name);

		const price = priceOf.get(row.id);
		const documented = row.context_length || price?.context_tokens || RECOMMENDED.get(row.id) || USUAL_CONTEXT;
		const context = Math.min(documented, contextLimit);
		const maxOutputTokens = Math.min(LONGEST_OUTPUT, Math.floor(context / 4));
		return {
			id: row.id,
			name: known ? row.id : name,
			maxInputTokens: context - maxOutputTokens,
			maxOutputTokens,
			efforts: effortsOf(row.id),
			pictures: READS_PICTURES.has(row.id),
			price,
		};
	});
}

/** @param {ModelRow} row */
function isChatModel(row) {
	const formats = row.supported_endpoint_types;
	return (row.type ?? 'text') === 'text'
		&& !NO_CHAT.test(row.id)
		&& (!formats?.length || formats.some(format => CHAT_FORMATS.has(format)));
}

/**
 * @param {ModelRow} a
 * @param {ModelRow} b
 */
function byRecommendation(a, b) {
	return rankOf(a.id) - rankOf(b.id) || a.id.localeCompare(b.id, 'en', { numeric: true, sensitivity: 'base' });
}

/** @param {string} id */
function rankOf(id) {
	const place = [...RECOMMENDED.keys()].indexOf(id);
	return place < 0 ? RECOMMENDED.size : place;
}

/**
 * @param {string} id
 * @returns {readonly Effort[]}
 */
function effortsOf(id) {
	if (/^deepseek-v4/i.test(id)) {
		return ['none', 'low', 'high', 'max'];
	}
	if (/^glm-5\.4/i.test(id)) {
		return ['low', 'high', 'max'];
	}
	return [];
}

/** How the makers write their names. */
const SPELLING = new Map(Object.entries({
	deepseek: 'DeepSeek',
	glm: 'GLM',
	minimax: 'MiniMax',
	flashx: 'FlashX',
}));

/**
 * "deepseek-v4-1-flash-1214" becomes "DeepSeek V4.1 Flash 1214".
 *
 * @param {string} id
 */
function nameOf(id) {
	return id
		.replace(/^[^/]*\//, '')
		.replace(/\bv(\d)-(\d)(?=-|$)/i, 'v$1.$2')
		.split('-')
		.filter(Boolean)
		.map(word => SPELLING.get(word.toLowerCase()) ?? capitalized(word))
		.join(' ');
}

/** @param {string} word */
function capitalized(word) {
	// "27b" and "a3b" are sizes, "k3.1" and "v4" versions: a letter beside a digit is written large.
	return /^\d+b$|^a\d+b$/i.test(word) ? word.toUpperCase() : word[0].toUpperCase() + word.slice(1);
}

module.exports = { toChatModels, nameOf };

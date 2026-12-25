// @ts-check
'use strict';

const { readAnswer, reasonOf } = require('./stream');

/**
 * @typedef {object} ModelRow One row of GET /v1/models.
 * @property {string} id
 * @property {string} [type] "text", "image", "video" or "audio".
 * @property {string[]} [supported_endpoint_types]
 * @property {number} [context_length] Tokens the model reads and writes in one request.
 */

/**
 * @typedef {object} PriceRow One row of the public price list.
 * @property {string} model
 * @property {string} type
 * @property {number} [context_tokens]
 * @property {{ input?: number, output?: number, cache_read?: number }} [per_million_tokens]
 * @property {{ multiplier: number, utc: string[], days?: string, except_chinese_public_holidays?: boolean }} [peak_hours]
 */

/** An answer from Flatkey that says why it did not do what was asked. */
class RouterError extends Error {
	/**
	 * @param {number} status HTTP status, 0 when there was no answer at all.
	 * @param {string} message What Flatkey said, empty when it said nothing readable.
	 * @param {string} [code] Flatkey's own code, such as "insufficient_user_quota".
	 */
	constructor(status, message, code) {
		super(message);
		this.name = 'RouterError';
		this.status = status;
		this.code = code;
	}
}

const RETRY_STATUS = new Set([429, 502, 503, 504]);
const LONGEST_WAIT_MS = 15_000;

/**
 * Everything the add-on says to Flatkey goes through here.
 *
 * @param {object} options
 * @param {string} options.baseUrl Address of the API, with /v1.
 * @param {string} options.priceListUrl
 * @param {string} options.userAgent
 * @param {(ms: number, signal?: AbortSignal) => Promise<void>} [options.wait] Only tests pass their own.
 */
function createRouter({ baseUrl, priceListUrl, userAgent, wait = sleep }) {
	/**
	 * @param {string} url
	 * @param {RequestInit} init
	 * @returns {Promise<Response>} An answer with a 2xx status.
	 */
	async function request(url, init) {
		let response;
		try {
			response = await fetch(url, { ...init, headers: { 'User-Agent': userAgent, ...init.headers } });
		} catch (error) {
			if (init.signal?.aborted) {
				throw error;
			}
			throw new RouterError(0, reasonOf(error));
		}
		if (!response.ok) {
			throw await toRouterError(response);
		}
		return response;
	}

	return {
		/**
		 * The models this key can call.
		 *
		 * @param {string} apiKey
		 * @param {AbortSignal} [signal]
		 * @returns {Promise<ModelRow[]>}
		 */
		async listModels(apiKey, signal) {
			const response = await request(`${baseUrl}/models`, { headers: authorization(apiKey), signal });
			const list = /** @type {{ data?: ModelRow[] } | null} */ (await response.json());
			return list?.data ?? [];
		},

		/**
		 * The public price list. It needs no key.
		 *
		 * @param {AbortSignal} [signal]
		 * @returns {Promise<PriceRow[]>}
		 */
		async listPrices(signal) {
			const response = await request(priceListUrl, { signal });
			const list = /** @type {{ data?: { items?: PriceRow[] } } | null} */ (await response.json());
			return list?.data?.items ?? [];
		},

		/**
		 * Sends a chat request and hands out the answer piece by piece.
		 *
		 * @param {string} apiKey
		 * @param {Record<string, unknown> & { messages?: object[] }} body
		 * @param {AbortSignal} signal
		 * @returns {AsyncGenerator<import('./stream').AnswerPart>}
		 */
		async *chat(apiKey, body, signal) {
			const send = (/** @type {Record<string, unknown>} */ json) => request(`${baseUrl}/chat/completions`, {
				method: 'POST',
				headers: { ...authorization(apiKey), 'Content-Type': 'application/json', Accept: 'text/event-stream' },
				body: JSON.stringify(json),
				signal,
			});

			let response;
			try {
				response = await send(body);
			} catch (error) {
				if (!(error instanceof RouterError)) {
					throw error;
				}
				const accepted = withoutRefusedPart(error, body);
				if (accepted) {
					response = await send(accepted);
				} else if (RETRY_STATUS.has(error.status)) {
					await wait(waitFor(error), signal);
					response = await send(body);
				} else {
					throw error;
				}
			}
			yield* readAnswer(response);
		},
	};
}

/** @param {string} apiKey */
function authorization(apiKey) {
	return { Authorization: `Bearer ${apiKey}` };
}

/**
 * Some models write less than the limit we ask for, and some do not take their earlier thinking
 * back. They refuse the request and name the field.
 *
 * @param {RouterError} error
 * @param {Record<string, unknown> & { messages?: object[] }} body
 * @returns {Record<string, unknown> | undefined} The request without that field, if this is the reason.
 */
function withoutRefusedPart(error, body) {
	if (error.status !== 400) {
		return undefined;
	}
	if (body.max_tokens !== undefined && /max_(completion_|output_)?tokens/i.test(error.message)) {
		const { max_tokens: _, ...rest } = body;
		return rest;
	}
	if (body.messages && /reasoning_content/.test(error.message)) {
		return { ...body, messages: body.messages.map(message => ({ ...message, reasoning_content: undefined })) };
	}
	return undefined;
}

/** @param {RouterError & { retryAfterMs?: number }} error */
function waitFor(error) {
	return Math.min(error.retryAfterMs ?? 2_000, LONGEST_WAIT_MS);
}

/**
 * @param {Response} response
 * @returns {Promise<RouterError>}
 */
async function toRouterError(response) {
	const text = await response.text().catch(() => '');
	let message = '';
	let code;
	try {
		const body = JSON.parse(text);
		const error = body?.error ?? body;
		message = typeof error === 'string' ? error : String(error?.message ?? '');
		code = typeof error?.code === 'string' ? error.code : undefined;
	} catch {
		// A page instead of an answer of ours: its text helps nobody.
	}
	const result = /** @type {RouterError & { retryAfterMs?: number }} */ (new RouterError(response.status, message, code));
	const seconds = Number(response.headers.get('retry-after'));
	if (seconds > 0) {
		result.retryAfterMs = seconds * 1000;
	}
	return result;
}

/**
 * @param {number} ms
 * @param {AbortSignal} [signal]
 * @returns {Promise<void>}
 */
function sleep(ms, signal) {
	return new Promise((resolve, reject) => {
		const timer = setTimeout(resolve, ms);
		signal?.addEventListener('abort', () => {
			clearTimeout(timer);
			reject(signal.reason);
		}, { once: true });
	});
}

module.exports = { createRouter, RouterError };

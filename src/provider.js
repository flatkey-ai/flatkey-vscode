// @ts-check
'use strict';

const vscode = require('vscode');
const { explain } = require('./explain');
const { Keys } = require('./keys');
const { countPictures, toApiMessages } = require('./messages');
const { toChatModels } = require('./models');
const { RouterError } = require('./router');

/**
 * @typedef {import('./models').ChatModel} ChatModel
 * @typedef {import('./router').ModelRow} ModelRow
 * @typedef {import('./router').PriceRow} PriceRow
 * @typedef {ReturnType<typeof import('./router').createRouter>} Router
 */

/** Both lists change a few times a week. */
const FRESH_MS = 30 * 60 * 1000;
const MODELS_KEY = 'flatkey.models';
const PRICES_KEY = 'flatkey.prices';

/** An estimate. The makers of the models count pictures differently. */
const PICTURE_TOKENS = 2_000;

/** The chat reads token counts from a data part of this type. */
const USAGE_TYPE = 'usage';

/**
 * Hands Flatkey's models to VS Code's chat.
 *
 * VS Code keeps the API key in its secret storage and passes it in with every request for the model
 * list.
 *
 * @implements {vscode.LanguageModelChatProvider}
 */
class FlatkeyProvider {
	#router;
	#keys;
	#memory;
	#onWrongKey;
	/** @type {vscode.EventEmitter<void>} */
	#changed = new vscode.EventEmitter();
	/** @type {WeakMap<vscode.LanguageModelChatInformation, { apiKey: string, model: ChatModel }>} */
	#offered = new WeakMap();
	/** @type {Map<string, { rows: ModelRow[], at: number }>} */
	#models = new Map();
	/** @type {{ rows: PriceRow[], at: number } | undefined} */
	#prices;

	onDidChangeLanguageModelChatInformation = this.#changed.event;

	/**
	 * @param {object} options
	 * @param {Router} options.router
	 * @param {vscode.SecretStorage} options.secrets
	 * @param {vscode.Memento} options.memory Holds the last lists for a start without a connection.
	 * @param {(message: string) => void} options.onWrongKey Told when a key is not valid, unless VS Code asks in the background.
	 */
	constructor({ router, secrets, memory, onWrongKey }) {
		this.#router = router;
		this.#keys = new Keys(secrets);
		this.#memory = memory;
		this.#onWrongKey = onWrongKey;
	}

	/** Reads both lists again and tells the chat. */
	refresh() {
		this.#models.clear();
		this.#prices = undefined;
		this.#changed.fire();
	}

	/** Tells the chat to ask again, after a setting changed. */
	update() {
		this.#changed.fire();
	}

	/** How many entries for Flatkey VS Code has. It holds the key in there. */
	async countEntries() {
		// This makes VS Code ask for every entry again.
		await vscode.lm.selectChatModels({ vendor: 'flatkey' });
		return this.#keys.entries;
	}

	/**
	 * Uses this key instead of the one in VS Code's entry. Only for the case that there is one entry.
	 *
	 * @param {string} apiKey
	 */
	async replaceKey(apiKey) {
		await this.#keys.replace(apiKey);
		this.refresh();
	}

	/**
	 * @param {vscode.PrepareLanguageModelChatModelOptions & { configuration?: { apiKey?: string } }} options
	 * @param {vscode.CancellationToken} token
	 * @returns {Promise<vscode.LanguageModelChatInformation[]>}
	 */
	async provideLanguageModelChatInformation({ configuration, silent }, token) {
		if (!configuration) {
			await this.#keys.startRound();
			return [];
		}
		const apiKey = await this.#keys.keyFor(configuration.apiKey?.trim());
		if (!apiKey) {
			throw plainError(vscode.l10n.t('There is no API key for Flatkey on this computer. Run the command "Flatkey: Paste API Key".'));
		}
		void vscode.commands.executeCommand('setContext', 'flatkey.hasKey', true);

		const signal = signalOf(token);
		const [rows, prices] = await Promise.all([
			this.#listModels(apiKey, silent, signal),
			this.#listPrices(signal),
		]);
		const settings = vscode.workspace.getConfiguration('flatkey');
		const models = toChatModels(rows, prices, {
			contextLimit: settings.get('contextLimit', 200_000),
			showAll: settings.get('showAllModels', false),
		});
		return models.map(model => {
			const information = describe(model);
			this.#offered.set(information, { apiKey, model });
			return information;
		});
	}

	/**
	 * @param {vscode.LanguageModelChatInformation} information
	 * @param {readonly vscode.LanguageModelChatRequestMessage[]} messages
	 * @param {vscode.ProvideLanguageModelChatResponseOptions & { modelConfiguration?: { reasoningEffort?: string } }} options
	 * @param {vscode.Progress<vscode.LanguageModelResponsePart>} progress
	 * @param {vscode.CancellationToken} token
	 */
	async provideLanguageModelChatResponse(information, messages, options, progress, token) {
		const offered = this.#offered.get(information);
		if (!offered) {
			throw plainError(vscode.l10n.t('The model list is out of date. Choose the model again.'));
		}
		const { apiKey, model } = offered;
		const signal = signalOf(token);
		const report = reporter(progress);
		try {
			for await (const part of this.#router.chat(apiKey, toRequest(model, messages, options), signal)) {
				report(part);
			}
		} catch (error) {
			if (token.isCancellationRequested) {
				return;
			}
			if (error instanceof RouterError && error.status === 404) {
				// The model is gone, or this key may not call it any more.
				this.refresh();
			}
			throw this.#explained(error, false);
		}
	}

	/**
	 * An estimate: four letters of English or code make a token, other scripts need more.
	 *
	 * @param {vscode.LanguageModelChatInformation} information
	 * @param {string | vscode.LanguageModelChatRequestMessage} content
	 */
	async provideTokenCount({ capabilities }, content) {
		if (typeof content === 'string') {
			return textTokens(content);
		}
		const pictures = capabilities.imageInput ? countPictures(content) : 0;
		return textTokens(JSON.stringify(toApiMessages([content], { pictures: false }))) + pictures * PICTURE_TOKENS;
	}

	/**
	 * When the list cannot be read, the last one stays. That covers a start without a connection, and
	 * a key that is not valid any more: the chat then says so at the first message and offers the way
	 * out, where an empty list would say nothing.
	 *
	 * @param {string} apiKey
	 * @param {boolean} silent
	 * @param {AbortSignal} signal
	 * @returns {Promise<ModelRow[]>}
	 */
	async #listModels(apiKey, silent, signal) {
		const known = this.#models.get(apiKey);
		if (known && Date.now() - known.at < FRESH_MS) {
			return known.rows;
		}
		try {
			const rows = await this.#router.listModels(apiKey, signal);
			this.#models.set(apiKey, { rows, at: Date.now() });
			await this.#memory.update(MODELS_KEY, rows);
			return rows;
		} catch (error) {
			const explained = this.#explained(error, silent);
			const last = known?.rows ?? this.#memory.get(MODELS_KEY);
			if (!last) {
				throw explained;
			}
			return last;
		}
	}

	/**
	 * @param {unknown} error
	 * @param {boolean} silent
	 */
	#explained(error, silent) {
		const message = explain(error);
		if (!silent && error instanceof RouterError && error.status === 401) {
			this.#onWrongKey(message);
		}
		return plainError(message);
	}

	/**
	 * Prices are a help and no condition: without them the chat works all the same.
	 *
	 * @param {AbortSignal} signal
	 * @returns {Promise<PriceRow[]>}
	 */
	async #listPrices(signal) {
		if (this.#prices && Date.now() - this.#prices.at < FRESH_MS) {
			return this.#prices.rows;
		}
		try {
			const rows = (await this.#router.listPrices(signal)).filter(price => price.type === 'text');
			this.#prices = { rows, at: Date.now() };
			await this.#memory.update(PRICES_KEY, rows);
			return rows;
		} catch {
			return this.#prices?.rows ?? this.#memory.get(PRICES_KEY, []);
		}
	}
}

/** @param {string} text */
function textTokens(text) {
	const plain = text.replace(/[^\x00-\x7f]/g, '').length;
	return Math.ceil(plain / 4 + (text.length - plain) * 0.7);
}

/**
 * How a model looks in the chat's model list. Some fields are not in the stable API yet. VS Code
 * takes them from every add-on, and one that does not know a field ignores it.
 *
 * @param {ChatModel} model
 * @returns {vscode.LanguageModelChatInformation}
 */
function describe(model) {
	const price = shortPrice(model);
	const information = {
		id: model.id,
		name: model.name,
		family: model.id,
		version: '1',
		detail: price,
		pricing: price,
		tooltip: fullPrice(model),
		maxInputTokens: model.maxInputTokens,
		maxOutputTokens: model.maxOutputTokens,
		capabilities: { toolCalling: true, imageInput: model.pictures },
		isBYOK: true,
		isUserSelectable: true,
		...(model.efforts.length && { configurationSchema: effortSchema(model.efforts) }),
	};
	return information;
}

/**
 * The model list shows only the first letters, so the price comes before everything else.
 *
 * @param {ChatModel} model
 */
function shortPrice({ price }) {
	const { input, output } = price?.per_million_tokens ?? {};
	if (input === undefined || output === undefined) {
		return undefined;
	}
	return price?.peak_hours
		? vscode.l10n.t('{0} in, {1} out, {2}x in busy hours', dollars(input), dollars(output), price.peak_hours.multiplier)
		: vscode.l10n.t('{0} in, {1} out', dollars(input), dollars(output));
}

/** @param {ChatModel} model */
function fullPrice({ id, price }) {
	const { t } = vscode.l10n;
	const { input, output, cache_read: cached } = price?.per_million_tokens ?? {};
	const lines = [];
	if (input !== undefined && output !== undefined) {
		lines.push(cached === undefined
			? t('Flatkey price per 1M tokens: {0} read, {1} written.', dollars(input), dollars(output))
			: t('Flatkey price per 1M tokens: {0} read, {1} read again from the cache, {2} written.', dollars(input), dollars(cached), dollars(output)));
	}
	const peak = price?.peak_hours;
	if (peak) {
		lines.push(t('{0} times the price in busy hours: {1} UTC, Monday to Friday.', peak.multiplier, peak.utc.join(', ')));
	}
	lines.push(t('Model ID: {0}', id));
	return lines.join('\n');
}

/** @param {number} amount */
function dollars(amount) {
	return `$${amount < 0.01 ? amount : amount.toFixed(3).replace(/0$/, '')}`;
}

/** @param {readonly import('./models').Effort[]} efforts */
function effortSchema(efforts) {
	const { t } = vscode.l10n;
	const labels = {
		none: { label: t('Off'), description: t('Answers at once') },
		low: { label: t('Low'), description: t('Thinks briefly') },
		high: { label: t('High'), description: t('Thinks a problem through') },
		max: { label: t('Max'), description: t('Thinks longest and costs most') },
	};
	return {
		properties: {
			reasoningEffort: {
				type: 'string',
				title: t('Thinking'),
				enum: efforts,
				enumItemLabels: efforts.map(effort => labels[effort].label),
				enumDescriptions: efforts.map(effort => labels[effort].description),
				default: 'high',
				group: 'navigation',
			},
		},
	};
}

/**
 * @param {ChatModel} model
 * @param {readonly vscode.LanguageModelChatRequestMessage[]} messages
 * @param {vscode.ProvideLanguageModelChatResponseOptions & { modelConfiguration?: { reasoningEffort?: string } }} options
 */
function toRequest(model, messages, options) {
	const effort = model.efforts.find(known => known === options.modelConfiguration?.reasoningEffort) ?? 'high';
	return {
		model: model.id,
		messages: toApiMessages(messages, model),
		stream: true,
		stream_options: { include_usage: true },
		// Thinking counts as output, so the longest thinking needs more room.
		max_tokens: effort === 'max' && model.efforts.length ? model.maxOutputTokens * 2 : model.maxOutputTokens,
		...(model.efforts.length && (effort === 'none' ? { thinking: { type: 'disabled' } } : { reasoning_effort: effort })),
		...(options.tools?.length && {
			tools: options.tools.map(toApiTool),
			...(options.toolMode === vscode.LanguageModelChatToolMode.Required && { tool_choice: 'required' }),
		}),
		...samplingOf(model, options.modelOptions),
	};
}

/** @param {vscode.LanguageModelChatTool} tool */
function toApiTool({ name, description, inputSchema }) {
	return {
		type: 'function',
		function: { name, description, parameters: inputSchema ?? { type: 'object', properties: {} } },
	};
}

/**
 * What another add-on may set. The Kimi models take one temperature only, so they go without.
 *
 * @param {ChatModel} model
 * @param {{ readonly [name: string]: any } | undefined} wanted
 */
function samplingOf(model, wanted) {
	if (/^kimi-/i.test(model.id)) {
		return {};
	}
	const { temperature, top_p } = wanted ?? {};
	return {
		...(typeof temperature === 'number' && { temperature }),
		...(typeof top_p === 'number' && { top_p }),
	};
}

/** @param {vscode.Progress<vscode.LanguageModelResponsePart>} progress */
function reporter(progress) {
	const { LanguageModelThinkingPart } = /** @type {any} */ (vscode);
	/** @param {import('./stream').AnswerPart} part */
	return part => {
		switch (part.type) {
			case 'text':
				progress.report(new vscode.LanguageModelTextPart(part.text));
				break;
			case 'thinking':
				if (LanguageModelThinkingPart) {
					progress.report(new LanguageModelThinkingPart(part.text));
				}
				break;
			case 'toolCall':
				progress.report(new vscode.LanguageModelToolCallPart(part.id, part.name, part.input));
				break;
			case 'usage':
				progress.report(vscode.LanguageModelDataPart.json(part.usage, USAGE_TYPE));
				break;
		}
	};
}

/** @param {vscode.CancellationToken} token */
function signalOf(token) {
	const controller = new AbortController();
	if (token.isCancellationRequested) {
		controller.abort();
	}
	token.onCancellationRequested(() => controller.abort());
	return controller.signal;
}

/**
 * The chat prints an error's stack after its message, which nobody wants to read there.
 *
 * @param {string} message
 */
function plainError(message) {
	const error = new Error(message);
	error.stack = '';
	return error;
}

module.exports = { FlatkeyProvider };

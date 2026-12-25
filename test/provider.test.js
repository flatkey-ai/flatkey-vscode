'use strict';

const { cancellation, delta, json, startFlatkey, storage, stream } = require('./stand-in');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const vscode = require('vscode');
const { NO_PICTURE } = require('../src/messages');
const { FlatkeyProvider } = require('../src/provider');
const { createRouter } = require('../src/router');

const MODELS = '/v1/models';
const CHAT = '/v1/chat/completions';
const PRICES = '/prices';
const WRONG_KEY = 'Flatkey does not know this API key. Paste a new one.';

const modelList = json({ data: ['deepseek-v4-1-flash-1214', 'glm-5.4', 'kimi-k3.1-pro', 'qwen4-max'].map(id => ({ id, type: 'text' })) });
const priceList = json({
	data: {
		items: [
			{
				model: 'deepseek-v4-1-flash-1214',
				type: 'text',
				per_million_tokens: { input: 0.12, output: 0.48, cache_read: 0.0024 },
				peak_hours: { multiplier: 2, utc: ['01:00-04:00', '06:00-10:00'] },
			},
			{ model: 'glm-5.4', type: 'text', per_million_tokens: { input: 1.12, output: 3.52 } },
			{ model: 'kimi-k3.1-pro', type: 'text' },
			{ model: 'qwen4-max', type: 'text' },
			{ model: 'a-video-model', type: 'video' },
		],
	},
});
const hello = stream(delta({ content: 'Hello' }, 'stop'));
const question = [{ role: vscode.LanguageModelChatMessageRole.User, content: [new vscode.LanguageModelTextPart('Hi')] }];

async function connect(test, answers, memory = storage()) {
	const { address, received } = await startFlatkey(test, { [MODELS]: modelList, [PRICES]: priceList, ...answers });
	const notices = [];
	const provider = new FlatkeyProvider({
		router: createRouter({ baseUrl: `${address}/v1`, priceListUrl: address + PRICES, userAgent: 'test', wait: async () => {} }),
		secrets: storage(),
		memory,
		onWrongKey: message => notices.push(message),
	});
	const list = (options = {}) => provider.provideLanguageModelChatInformation(
		{ silent: false, configuration: { apiKey: 'sk-test' }, ...options },
		cancellation(),
	);
	const ask = async (id, options = {}, token = cancellation()) => {
		const model = (await list()).find(model => model.id === id);
		const parts = [];
		await provider.provideLanguageModelChatResponse(model, question, options, { report: part => parts.push(part) }, token);
		return parts;
	};
	const bodies = () => received.filter(({ path }) => path === CHAT).map(({ body }) => body);
	const paths = () => received.map(({ path }) => path).sort();
	return { ask, bodies, list, notices, paths, provider };
}

test('offers nothing and asks nobody before there is a key', async t => {
	const { list, paths } = await connect(t);
	assert.deepEqual(await list({ configuration: undefined }), []);
	assert.deepEqual(paths(), []);
});

test('shows each model with its price', async t => {
	const { list } = await connect(t);
	const [flash, glm, kimi] = await list();
	assert.equal(flash.name, 'DeepSeek V4.1 Flash 1214');
	assert.equal(flash.detail, '$0.12 in, $0.48 out, 2x in busy hours');
	assert.equal(flash.pricing, flash.detail);
	assert.equal(flash.tooltip, [
		'Flatkey price per 1M tokens: $0.12 read, $0.0024 read again from the cache, $0.48 written.',
		'2 times the price in busy hours: 01:00-04:00, 06:00-10:00 UTC, Monday to Friday.',
		'Model ID: deepseek-v4-1-flash-1214',
	].join('\n'));
	assert.equal(glm.detail, '$1.12 in, $3.52 out');
	assert.equal(kimi.detail, undefined);
});

test('reads both lists once and again after a refresh', async t => {
	const { list, paths, provider } = await connect(t);
	let changes = 0;
	provider.onDidChangeLanguageModelChatInformation(() => changes++);
	await list();
	await list();
	assert.deepEqual(paths(), [PRICES, MODELS]);
	provider.refresh();
	await list();
	assert.deepEqual(paths(), [PRICES, PRICES, MODELS, MODELS]);
	assert.equal(changes, 1);
});

test('keeps the models it knows while Flatkey cannot be reached', async t => {
	t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
	const { list } = await connect(t, { [MODELS]: [modelList, json({}, 503)], [PRICES]: [priceList, json({}, 503)] });
	const before = await list();
	t.mock.timers.tick(60 * 60 * 1000);
	assert.deepEqual(await list(), before);
});

test('starts with the models of the last time while Flatkey cannot be reached', async t => {
	const memory = storage();
	const before = await (await connect(t, {}, memory)).list();
	const { list } = await connect(t, { [MODELS]: json({}, 503), [PRICES]: json({}, 503) }, memory);
	assert.deepEqual(await list(), before);
});

test('says what to do about an entry that came without its key from another computer', async t => {
	const { list, paths } = await connect(t);
	await assert.rejects(list({ configuration: {} }), { message: 'There is no API key for Flatkey on this computer. Run the command "Flatkey: Paste API Key".' });
	assert.deepEqual(paths(), []);
});

test('streams the answer to the chat', async t => {
	const usage = { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 };
	const { ask } = await connect(t, {
		[CHAT]: stream(
			delta({ reasoning_content: 'Hm' }),
			delta({ content: 'Hello' }),
			delta({ tool_calls: [{ index: 0, id: 'a', function: { name: 'read', arguments: '{"n":1}' } }] }, 'tool_calls'),
			{ choices: [], usage },
		),
	});
	assert.deepEqual(await ask('deepseek-v4-1-flash-1214'), [
		new vscode.LanguageModelThinkingPart('Hm'),
		new vscode.LanguageModelTextPart('Hello'),
		vscode.LanguageModelDataPart.json(usage, 'usage'),
		new vscode.LanguageModelToolCallPart('a', 'read', { n: 1 }),
	]);
});

test('asks each model in the way it understands', async t => {
	const { ask, bodies } = await connect(t, { [CHAT]: hello });
	const effort = reasoningEffort => ({ modelConfiguration: { reasoningEffort } });
	const sampling = { modelOptions: { temperature: 0.2, top_p: 0.9, _internal: true } };
	await ask('deepseek-v4-1-flash-1214');
	await ask('deepseek-v4-1-flash-1214', effort('none'));
	await ask('glm-5.4', effort('max'));
	await ask('glm-5.4', effort('none'));
	await ask('qwen4-max', sampling);
	await ask('kimi-k3.1-pro', sampling);

	const common = { messages: [{ role: 'user', content: 'Hi' }], stream: true, stream_options: { include_usage: true } };
	assert.deepEqual(bodies(), [
		{ ...common, model: 'deepseek-v4-1-flash-1214', max_tokens: 32_000, reasoning_effort: 'high' },
		{ ...common, model: 'deepseek-v4-1-flash-1214', max_tokens: 32_000, thinking: { type: 'disabled' } },
		{ ...common, model: 'glm-5.4', max_tokens: 64_000, reasoning_effort: 'max' },
		{ ...common, model: 'glm-5.4', max_tokens: 32_000, reasoning_effort: 'high' },
		{ ...common, model: 'qwen4-max', max_tokens: 32_000, temperature: 0.2, top_p: 0.9 },
		{ ...common, model: 'kimi-k3.1-pro', max_tokens: 32_000 },
	]);
});

test('hands the tools over', async t => {
	const { ask, bodies } = await connect(t, { [CHAT]: hello });
	const schema = { type: 'object', properties: { path: { type: 'string' } } };
	await ask('qwen4-max', {
		toolMode: vscode.LanguageModelChatToolMode.Required,
		tools: [{ name: 'read', description: 'Reads a file', inputSchema: schema }, { name: 'stop', description: 'Stops' }],
	});
	const [{ tools, tool_choice }] = bodies();
	assert.equal(tool_choice, 'required');
	assert.deepEqual(tools, [
		{ type: 'function', function: { name: 'read', description: 'Reads a file', parameters: schema } },
		{ type: 'function', function: { name: 'stop', description: 'Stops', parameters: { type: 'object', properties: {} } } },
	]);
});

test('says what went wrong without a stack', async t => {
	const message = 'Your balance is empty. Add credit: https://example.com/wallet';
	const { ask, notices } = await connect(t, { [CHAT]: json({ error: { message, code: 'insufficient_user_quota' } }, 402) });
	await assert.rejects(ask('glm-5.4'), { message, stack: '' });
	assert.deepEqual(notices, []);
});

test('names a wrong key, but opens no notice while VS Code asks in the background', async t => {
	const { list, notices } = await connect(t, { [MODELS]: json({ error: { message: 'Invalid token' } }, 401) });
	await assert.rejects(list({ silent: true }), { message: WRONG_KEY });
	assert.deepEqual(notices, []);
	await assert.rejects(list({ silent: false }));
	assert.deepEqual(notices, [WRONG_KEY]);
});

test('keeps the models of a key that is not valid any more, so that the chat can say so', async t => {
	const invalid = json({ error: { message: 'Invalid token' } }, 401);
	const { ask, list, notices, provider } = await connect(t, { [MODELS]: [modelList, invalid], [CHAT]: invalid });
	const before = await list();
	provider.refresh();
	assert.deepEqual(await list({ silent: true }), before);
	assert.deepEqual(notices, []);
	await assert.rejects(ask('glm-5.4'), { message: WRONG_KEY });
	assert.equal(notices.at(-1), WRONG_KEY);
});

test('reads the model list again when a model is gone', async t => {
	const { ask, paths } = await connect(t, { [CHAT]: json({ error: { message: 'No such model' } }, 404) });
	await assert.rejects(ask('glm-5.4'), { message: 'No such model' });
	await assert.rejects(ask('glm-5.4'));
	assert.equal(paths().filter(path => path === MODELS).length, 2);
});

test('ends quietly when the reader stops the answer', async t => {
	const token = cancellation();
	const { ask } = await connect(t, {
		[CHAT]: response => {
			response.writeHead(200, { 'Content-Type': 'text/event-stream' });
			response.write(`data: ${JSON.stringify(delta({ content: 'Hel' }))}\n\n`);
			setTimeout(() => token.cancel(), 20);
		},
	});
	assert.deepEqual(await ask('glm-5.4', {}, token), [new vscode.LanguageModelTextPart('Hel')]);
});

test('counts more tokens for scripts that need more', async t => {
	const { provider } = await connect(t);
	assert.equal(await provider.provideTokenCount({}, 'abcdefgh'), 2);
	assert.equal(await provider.provideTokenCount({}, '日本語'), 3);
	assert.ok(await provider.provideTokenCount({ capabilities: {} }, question[0]) > 0);
});

test('counts a picture by what it costs and not by the length of its data', async t => {
	const { provider } = await connect(t);
	const picture = new vscode.LanguageModelDataPart(new Uint8Array(300_000), 'image/png');
	const message = { role: vscode.LanguageModelChatMessageRole.User, content: [picture, picture] };
	const viewer = await provider.provideTokenCount({ capabilities: { imageInput: true } }, message);
	const reader = await provider.provideTokenCount({ capabilities: { imageInput: false } }, message);
	assert.ok(viewer > 4_000 && viewer < 5_000, String(viewer));
	assert.ok(reader < 100, String(reader));
});

test('sends a picture to a model that reads it and a note to one that does not', async t => {
	const { bodies, list, provider } = await connect(t, {
		[MODELS]: json({ data: ['deepseek-v4-1-flash-1214', 'deepseek-v4-pro'].map(id => ({ id, type: 'text' })) }),
		[PRICES]: json({ data: { items: [] } }),
		[CHAT]: hello,
	});
	const models = await list();
	assert.deepEqual(models.map(({ id, capabilities }) => [id, capabilities.imageInput]), [['deepseek-v4-1-flash-1214', true], ['deepseek-v4-pro', false]]);
	const picture = new vscode.LanguageModelDataPart(new Uint8Array([1, 2, 3]), 'image/png');
	const message = { role: vscode.LanguageModelChatMessageRole.User, content: [picture] };
	for (const model of models) {
		await provider.provideLanguageModelChatResponse(model, [message], {}, { report() {} }, cancellation());
	}
	assert.deepEqual(bodies().map(({ messages }) => messages), [
		[{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AQID' } }] }],
		[{ role: 'user', content: NO_PICTURE }],
	]);
});

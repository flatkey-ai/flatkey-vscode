'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createRouter } = require('../src/router');
const { delta, json, startFlatkey, stream } = require('./stand-in');

const CHAT = '/v1/chat/completions';
const busy = json({ error: { message: 'Busy' } }, 429, { 'Retry-After': '3' });
const hello = stream(delta({ content: 'Hello' }, 'stop'));

async function connect(test, answers) {
	const { address, received } = await startFlatkey(test, answers);
	const waits = [];
	const router = createRouter({
		baseUrl: `${address}/v1`,
		priceListUrl: `${address}/prices`,
		userAgent: 'flatkey-vscode/1.2.3',
		wait: async ms => {
			waits.push(ms);
		},
	});
	const ask = body => Array.fromAsync(router.chat('sk-test', body, new AbortController().signal));
	return { router, received, waits, ask };
}

test('sends the key to the API and not to the price list', async t => {
	const { router, received } = await connect(t, {
		'/v1/models': json({ data: [{ id: 'glm-5.4' }] }),
		'/prices': json({ data: { items: [{ model: 'glm-5.4', type: 'text' }] } }),
	});
	assert.deepEqual(await router.listModels('sk-test'), [{ id: 'glm-5.4' }]);
	assert.deepEqual(await router.listPrices(), [{ model: 'glm-5.4', type: 'text' }]);
	assert.deepEqual(received.map(({ headers }) => [headers.authorization, headers['user-agent']]), [
		['Bearer sk-test', 'flatkey-vscode/1.2.3'],
		[undefined, 'flatkey-vscode/1.2.3'],
	]);
});

test('waits as long as asked and tries a busy model once more', async t => {
	const { ask, received, waits } = await connect(t, { [CHAT]: [busy, hello] });
	assert.deepEqual(await ask({ model: 'glm-5.4' }), [{ type: 'text', text: 'Hello' }]);
	assert.equal(received.length, 2);
	assert.deepEqual(waits, [3000]);
});

test('gives up when the model is still busy', async t => {
	const { ask, received } = await connect(t, { [CHAT]: busy });
	await assert.rejects(ask({}), { name: 'RouterError', status: 429, message: 'Busy' });
	assert.equal(received.length, 2);
});

test('asks without an output limit when the model writes less than that', async t => {
	const refusal = json({ error: { message: 'max_tokens must be at most 8192' } }, 400);
	const { ask, received } = await connect(t, { [CHAT]: [refusal, hello] });
	await ask({ model: 'small', max_tokens: 32_000 });
	assert.deepEqual(received.map(({ body }) => body), [{ model: 'small', max_tokens: 32_000 }, { model: 'small' }]);
});

test('asks without the earlier thinking when the model does not take it back', async t => {
	const refusal = json({ error: { message: 'messages.1.reasoning_content: not permitted' } }, 400);
	const { ask, received } = await connect(t, { [CHAT]: [refusal, hello] });
	const [question, answer] = [{ role: 'user', content: 'Hi' }, { role: 'assistant', content: 'Hello' }];
	await ask({ messages: [question, { ...answer, reasoning_content: 'A greeting.' }] });
	assert.deepEqual(received[1].body, { messages: [question, answer] });
});

test('hands on what Flatkey says about a refusal', async t => {
	const { ask, received } = await connect(t, {
		[CHAT]: json({ error: { message: 'Add credit at https://example.com', code: 'insufficient_user_quota' } }, 402),
	});
	await assert.rejects(ask({}), { status: 402, code: 'insufficient_user_quota', message: 'Add credit at https://example.com' });
	assert.equal(received.length, 1);
});

test('does not show a page it got in place of an answer', async t => {
	const { ask } = await connect(t, { [CHAT]: response => response.writeHead(403, { 'Content-Type': 'text/html' }).end('<h1>Blocked</h1>') });
	await assert.rejects(ask({}), { status: 403, message: '' });
});

test('says when there is no connection', async t => {
	const { router } = await connect(t, { '/v1/models': response => response.destroy() });
	await assert.rejects(router.listModels('sk-test'), { name: 'RouterError', status: 0, message: 'UND_ERR_SOCKET' });
});

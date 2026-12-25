'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readAnswer } = require('../src/stream');
const { delta } = require('./stand-in');

/** Sends the bytes in pieces of the given size, as a network does. */
function streamed(chunks, size = Infinity) {
	const bytes = new TextEncoder().encode(chunks.map(chunk => `data: ${typeof chunk === 'string' ? chunk : JSON.stringify(chunk)}\r\n\r\n`).join(''));
	return new Response(new ReadableStream({
		start(controller) {
			for (let from = 0; from < bytes.length; from += size) {
				controller.enqueue(bytes.slice(from, from + size));
			}
			controller.close();
		},
	}), { headers: { 'Content-Type': 'text/event-stream' } });
}

test('reads thinking, text and token counts, however the network cuts them', async () => {
	const usage = { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 };
	const chunks = [
		delta({ role: 'assistant', content: '' }),
		delta({ reasoning_content: 'Olá é ' }),
		delta({ reasoning_content: 'fácil' }),
		delta({ content: 'Não há 问题 👍' }),
		delta({}, 'stop'),
		{ choices: [], usage },
		'[DONE]',
	];
	for (const size of [1, 7, Infinity]) {
		assert.deepEqual(await Array.fromAsync(readAnswer(streamed(chunks, size))), [
			{ type: 'thinking', text: 'Olá é ' },
			{ type: 'thinking', text: 'fácil' },
			{ type: 'text', text: 'Não há 问题 👍' },
			{ type: 'usage', usage },
		]);
	}
});

test('puts tool calls together from their pieces', async () => {
	const answer = streamed([
		delta({ tool_calls: [{ index: 0, id: 'a', function: { name: 'read', arguments: '' } }] }),
		delta({ tool_calls: [{ index: 0, function: { arguments: '{"path":' } }] }),
		delta({ tool_calls: [{ index: 1, id: 'b', function: { name: 'list', arguments: '' } }] }),
		delta({ tool_calls: [{ index: 0, function: { arguments: '"x"}' } }] }),
		delta({}, 'tool_calls'),
		'[DONE]',
	]);
	assert.deepEqual(await Array.fromAsync(readAnswer(answer)), [
		{ type: 'toolCall', id: 'a', name: 'read', input: { path: 'x' } },
		{ type: 'toolCall', id: 'b', name: 'list', input: {} },
	]);
});

test('puts tool calls without an index together by their id', async () => {
	const answer = streamed([
		delta({ tool_calls: [{ id: 'a', function: { name: 'read', arguments: '{"n":' } }] }),
		delta({ tool_calls: [{ function: { arguments: '1}' } }] }),
		delta({ tool_calls: [{ id: 'b', function: { name: 'read', arguments: '{"n":2}' } }] }),
	]);
	assert.deepEqual((await Array.fromAsync(readAnswer(answer))).map(({ id, input }) => [id, input]), [['a', { n: 1 }], ['b', { n: 2 }]]);
});

test('passes on tool input that is no JSON, so that the model hears of it', async () => {
	const answer = streamed([delta({ tool_calls: [{ index: 0, id: 'a', function: { name: 'read', arguments: '{"path": "x' } }] }, 'tool_calls')]);
	assert.deepEqual(await Array.fromAsync(readAnswer(answer)), [{ type: 'toolCall', id: 'a', name: 'read', input: { invalidJson: '{"path": "x' } }]);
});

test('reads an answer that comes in one piece', async () => {
	const usage = { total_tokens: 5 };
	const message = { role: 'assistant', reasoning_content: 'Hm', content: 'Yes', tool_calls: [{ id: 'a', function: { name: 'go', arguments: '{}' } }] };
	assert.deepEqual(await Array.fromAsync(readAnswer(Response.json({ choices: [{ message, finish_reason: 'tool_calls' }], usage }))), [
		{ type: 'thinking', text: 'Hm' },
		{ type: 'text', text: 'Yes' },
		{ type: 'usage', usage },
		{ type: 'toolCall', id: 'a', name: 'go', input: {} },
	]);
});

test('says why an answer is not complete', async () => {
	const ends = async (...chunks) => Array.fromAsync(readAnswer(streamed(chunks)));
	await assert.rejects(ends(delta({ content: 'Half' }, 'length')), { name: 'AnswerError', kind: 'length' });
	await assert.rejects(ends(delta({}, 'content_filter')), { name: 'AnswerError', kind: 'filtered' });
	await assert.rejects(ends({ error: { message: 'Overloaded' } }), { name: 'AnswerError', kind: 'refused', message: 'Overloaded' });
});

test('says that the connection broke off', async () => {
	const answer = new Response(new ReadableStream({
		pull(controller) {
			controller.error(new TypeError('terminated', { cause: { code: 'UND_ERR_SOCKET' } }));
		},
	}));
	await assert.rejects(Array.fromAsync(readAnswer(answer)), { name: 'AnswerError', kind: 'broken', message: 'UND_ERR_SOCKET' });
});

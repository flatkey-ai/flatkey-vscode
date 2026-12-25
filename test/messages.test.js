'use strict';

require('./stand-in');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const vscode = require('vscode');
const { toApiMessages, NO_PICTURE, NO_RESULT } = require('../src/messages');

const { User, Assistant, System } = vscode.LanguageModelChatMessageRole;
const text = value => new vscode.LanguageModelTextPart(value);
const thinking = value => new vscode.LanguageModelThinkingPart(value);
const call = (id, input = {}) => new vscode.LanguageModelToolCallPart(id, 'read_file', input);
const result = (id, ...content) => new vscode.LanguageModelToolResultPart(id, content);
const apiCall = (id, json = '{}') => ({ id, type: 'function', function: { name: 'read_file', arguments: json } });

test('keeps who said what', () => {
	assert.deepEqual(toApiMessages([
		{ role: System, content: [text('You help.')] },
		{ role: User, content: [text('Hello '), text('there')] },
		{ role: Assistant, content: [text('Hi')] },
	]), [
		{ role: 'system', content: 'You help.' },
		{ role: 'user', content: 'Hello there' },
		{ role: 'assistant', content: 'Hi' },
	]);
});

test('hands back tool calls, their results and the thinking before them', () => {
	assert.deepEqual(toApiMessages([
		{ role: Assistant, content: [thinking('I need '), thinking(['the ', 'file']), text('Reading.'), call('a', { path: 'x.js' }), call('b')] },
		{ role: User, content: [text('And now?'), result('a', text('const x'), text(' = 1')), result('b')] },
	]), [
		{
			role: 'assistant',
			content: 'Reading.',
			reasoning_content: 'I need the file',
			tool_calls: [apiCall('a', '{"path":"x.js"}'), apiCall('b')],
		},
		{ role: 'tool', tool_call_id: 'a', content: 'const x = 1' },
		{ role: 'tool', tool_call_id: 'b', content: NO_RESULT },
		{ role: 'user', content: 'And now?' },
	]);
});

test('gives every tool call a result, also after the answer was stopped', () => {
	assert.deepEqual(toApiMessages([
		{ role: Assistant, content: [call('a'), call('b')] },
		{ role: User, content: [result('b', text('done'))] },
		{ role: User, content: [text('Go on')] },
	]), [
		{ role: 'assistant', content: '', tool_calls: [apiCall('a'), apiCall('b')] },
		{ role: 'tool', tool_call_id: 'b', content: 'done' },
		{ role: 'tool', tool_call_id: 'a', content: NO_RESULT },
		{ role: 'user', content: 'Go on' },
	]);
});

test('keeps the result of a call that is no longer in the conversation as text', () => {
	assert.deepEqual(toApiMessages([{ role: User, content: [result('gone', text('42'))] }]), [
		{ role: 'user', content: 'Result of an earlier tool call:\n42' },
	]);
});

test('says that a picture was left out and drops what only VS Code understands', () => {
	const data = (mimeType, content = 'x') => new vscode.LanguageModelDataPart(new TextEncoder().encode(content), mimeType);
	assert.deepEqual(toApiMessages([
		{ role: User, content: [text('See: '), data('image/png'), data('cache_control', 'ephemeral'), data('text/plain', ' note')] },
		{ role: Assistant, content: [data('stateful_marker')] },
	]), [{ role: 'user', content: `See: ${NO_PICTURE} note` }]);
});

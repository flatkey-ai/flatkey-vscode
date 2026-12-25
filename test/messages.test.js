'use strict';

require('./stand-in');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const vscode = require('vscode');
const { countPictures, toApiMessages, NO_PICTURE, NO_RESULT, NO_SUCH_PICTURE, PICTURE_FOLLOWS } = require('../src/messages');

const { User, Assistant, System } = vscode.LanguageModelChatMessageRole;
const text = value => new vscode.LanguageModelTextPart(value);
const thinking = value => new vscode.LanguageModelThinkingPart(value);
const call = (id, input = {}) => new vscode.LanguageModelToolCallPart(id, 'read_file', input);
const result = (id, ...content) => new vscode.LanguageModelToolResultPart(id, content);
const apiCall = (id, json = '{}') => ({ id, type: 'function', function: { name: 'read_file', arguments: json } });
const data = (mimeType, content = 'x') => new vscode.LanguageModelDataPart(new TextEncoder().encode(content), mimeType);
const shown = (mimeType, base64 = 'eA==') => ({ type: 'image_url', image_url: { url: `data:${mimeType};base64,${base64}` } });

const reader = { pictures: false };
const viewer = { pictures: true };

test('keeps who said what', () => {
	assert.deepEqual(toApiMessages([
		{ role: System, content: [text('You help.')] },
		{ role: User, content: [text('Hello '), text('there')] },
		{ role: Assistant, content: [text('Hi')] },
	], reader), [
		{ role: 'system', content: 'You help.' },
		{ role: 'user', content: 'Hello there' },
		{ role: 'assistant', content: 'Hi' },
	]);
});

test('hands back tool calls, their results and the thinking before them', () => {
	assert.deepEqual(toApiMessages([
		{ role: Assistant, content: [thinking('I need '), thinking(['the ', 'file']), text('Reading.'), call('a', { path: 'x.js' }), call('b')] },
		{ role: User, content: [text('And now?'), result('a', text('const x'), text(' = 1')), result('b')] },
	], reader), [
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
	], reader), [
		{ role: 'assistant', content: '', tool_calls: [apiCall('a'), apiCall('b')] },
		{ role: 'tool', tool_call_id: 'b', content: 'done' },
		{ role: 'tool', tool_call_id: 'a', content: NO_RESULT },
		{ role: 'user', content: 'Go on' },
	]);
});

test('keeps the result of a call that is no longer in the conversation as text', () => {
	assert.deepEqual(toApiMessages([{ role: User, content: [result('gone', text('42'))] }], reader), [
		{ role: 'user', content: 'Result of an earlier tool call:\n42' },
	]);
});

test('says that a picture was left out and drops what only VS Code understands', () => {
	assert.deepEqual(toApiMessages([
		{ role: User, content: [text('See: '), data('image/png'), data('cache_control', 'ephemeral'), data('text/plain', ' note')] },
		{ role: Assistant, content: [data('stateful_marker')] },
	], reader), [{ role: 'user', content: `See: ${NO_PICTURE} note` }]);
});

test('sends pictures where they stand between the texts', () => {
	assert.deepEqual(toApiMessages([
		{ role: User, content: [text('Before '), data('cache_control', 'ephemeral'), text('that:'), data('image/png'), data('image/jpeg', 'yz'), text('What changed?')] },
		{ role: User, content: [data('image/webp')] },
		{ role: User, content: [text('No '), text('picture')] },
	], viewer), [
		{ role: 'user', content: [{ type: 'text', text: 'Before that:' }, shown('image/png'), shown('image/jpeg', 'eXo='), { type: 'text', text: 'What changed?' }] },
		{ role: 'user', content: [shown('image/webp')] },
		{ role: 'user', content: 'No picture' },
	]);
});

test('says which pictures cannot be sent', () => {
	assert.deepEqual(toApiMessages([
		{ role: User, content: [data('image/svg+xml'), data('image/gif')] },
		{ role: Assistant, content: [data('image/png')] },
	], viewer), [
		{ role: 'user', content: [{ type: 'text', text: NO_SUCH_PICTURE }, shown('image/gif')] },
		{ role: 'assistant', content: NO_PICTURE },
	]);
});

test('sends the pictures of tool results after the last result', () => {
	const conversation = [
		{ role: Assistant, content: [call('a'), call('b'), call('c')] },
		{ role: User, content: [result('a', text('Page: '), data('image/png'))] },
		{ role: User, content: [result('b', data('image/jpeg'))] },
		{ role: User, content: [result('c', text('done')), text('Compare them')] },
	];
	assert.deepEqual(toApiMessages(conversation, viewer), [
		{ role: 'assistant', content: '', tool_calls: [apiCall('a'), apiCall('b'), apiCall('c')] },
		{ role: 'tool', tool_call_id: 'a', content: `Page: ${PICTURE_FOLLOWS}` },
		{ role: 'tool', tool_call_id: 'b', content: PICTURE_FOLLOWS },
		{ role: 'tool', tool_call_id: 'c', content: 'done' },
		{ role: 'user', content: [{ type: 'text', text: 'From the result of the tool:' }, shown('image/png')] },
		{ role: 'user', content: [{ type: 'text', text: 'From the result of the tool:' }, shown('image/jpeg')] },
		{ role: 'user', content: 'Compare them' },
	]);
	assert.deepEqual(toApiMessages(conversation, reader).slice(1, 3), [
		{ role: 'tool', tool_call_id: 'a', content: `Page: ${NO_PICTURE}` },
		{ role: 'tool', tool_call_id: 'b', content: NO_PICTURE },
	]);
});

test('counts the pictures of a message and of the tool results in it', () => {
	assert.equal(countPictures({ role: User, content: [text('a'), data('image/png'), result('a', data('image/webp'), text('b')), data('image/svg+xml')] }), 2);
	assert.equal(countPictures({ role: User, content: [text('a')] }), 0);
});

'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { nameOf, toChatModels } = require('../src/models');

const settings = { contextLimit: 200_000, showAll: false };
const priced = (...ids) => ids.map(model => ({ model, type: 'text' }));
const ids = models => models.map(({ id }) => id);

test('shows the recommended models first and the others by name', () => {
	const rows = ['qwen3.7-flash', 'glm-5.4', 'glm-5.2', 'kimi-k3', 'deepseek-v4-1-flash-1214'].map(id => ({ id }));
	assert.deepEqual(ids(toChatModels(rows, priced(...ids(rows)), settings)), [
		'deepseek-v4-1-flash-1214', 'glm-5.4', 'glm-5.2', 'kimi-k3', 'qwen3.7-flash',
	]);
});

test('shows models outside the price list only when asked, or when there is no price list', () => {
	const rows = [{ id: 'glm-5.4' }, { id: 'preview-model' }];
	const prices = priced('glm-5.4', 'not-for-this-key');
	assert.deepEqual(ids(toChatModels(rows, prices, settings)), ['glm-5.4']);
	assert.deepEqual(ids(toChatModels(rows, prices, { ...settings, showAll: true })), ['glm-5.4', 'preview-model']);
	assert.deepEqual(ids(toChatModels(rows, [], settings)), ['glm-5.4', 'preview-model']);
});

test('leaves out what cannot chat', () => {
	const rows = [
		{ id: 'a-chat', type: 'text', supported_endpoint_types: ['anthropic', 'openai'] },
		{ id: 'another-chat', type: 'text', supported_endpoint_types: ['anthropic'] },
		{ id: 'gemini-only', type: 'text', supported_endpoint_types: ['gemini'] },
		{ id: 'pictures', type: 'image', supported_endpoint_types: ['openai'] },
		{ id: 'typesafe/jev-1.13', type: 'text', supported_endpoint_types: ['openai'] },
	];
	assert.deepEqual(ids(toChatModels(rows, [], settings)), ['a-chat', 'another-chat']);
});

test('splits what a model reads into conversation and answer', () => {
	const sizes = (row, limit = 200_000, prices = []) => {
		const [{ maxInputTokens, maxOutputTokens }] = toChatModels([row], prices, { ...settings, contextLimit: limit });
		return [maxInputTokens, maxOutputTokens];
	};
	assert.deepEqual(sizes({ id: 'glm-5.4' }), [168_000, 32_000]);
	assert.deepEqual(sizes({ id: 'glm-5.4' }, 2_000_000), [968_000, 32_000]);
	assert.deepEqual(sizes({ id: 'unknown' }), [96_000, 32_000]);
	assert.deepEqual(sizes({ id: 'unknown' }, 200_000, [{ model: 'unknown', type: 'text', context_tokens: 64_000 }]), [48_000, 16_000]);
	assert.deepEqual(sizes({ id: 'glm-5.4', context_length: 32_000 }), [24_000, 8_000]);
});

test('writes names as their makers do', () => {
	assert.equal(nameOf('deepseek-v4-1-flash-1214'), 'DeepSeek V4.1 Flash 1214');
	assert.equal(nameOf('deepseek-v4-pro'), 'DeepSeek V4 Pro');
	assert.equal(nameOf('glm-5.3-flashx'), 'GLM 5.3 FlashX');
	assert.equal(nameOf('kimi-k3.1-pro'), 'Kimi K3.1 Pro');
	assert.equal(nameOf('minimax-m2.7'), 'MiniMax M2.7');
	assert.equal(nameOf('qwen3.5-397b-a17b'), 'Qwen3.5 397B A17B');
	assert.equal(nameOf('maker/some-model'), 'Some Model');
});

test('offers a model once that is listed under two spellings', () => {
	const rows = [{ id: 'deepseek-v4-1-flash' }, { id: 'deepseek-v4.1-flash' }];
	const names = showAll => toChatModels(rows, [], { ...settings, showAll }).map(({ name }) => name);
	assert.deepEqual(names(false), ['DeepSeek V4.1 Flash']);
	assert.deepEqual(names(true), ['DeepSeek V4.1 Flash', 'deepseek-v4.1-flash']);
});

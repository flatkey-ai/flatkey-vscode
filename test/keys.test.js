'use strict';

const { storage } = require('./stand-in');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Keys } = require('../src/keys');

/** One round of VS Code's questions about its entries. */
async function round(keys, ...entryKeys) {
	await keys.startRound();
	const used = [];
	for (const entryKey of entryKeys) {
		used.push(await keys.keyFor(entryKey));
	}
	return used;
}

test('uses the key of each entry', async () => {
	const keys = new Keys(storage());
	assert.equal(keys.entries, 0);
	assert.deepEqual(await round(keys, 'a', 'b'), ['a', 'b']);
	assert.equal(keys.entries, 2);
	assert.deepEqual(await round(keys), []);
	assert.equal(keys.entries, 0);
});

test('uses a newer key in place of the one in the entry, also after a restart', async () => {
	const secrets = storage();
	const keys = new Keys(secrets);
	await round(keys, 'old');
	await keys.replace('new');
	assert.deepEqual(await round(keys, 'old'), ['new']);
	await keys.replace('newest');
	assert.deepEqual(await round(new Keys(secrets), 'old'), ['newest']);
});

test('helps out an entry that has no key on this computer', async () => {
	const keys = new Keys(storage());
	assert.deepEqual(await round(keys, undefined), [undefined]);
	await keys.replace('new');
	assert.deepEqual(await round(keys, undefined), ['new']);
});

test('forgets the newer key when the entry gets another one or goes away', async () => {
	for (const later of [['other'], []]) {
		const keys = new Keys(storage());
		await round(keys, 'old');
		await keys.replace('new');
		assert.deepEqual(await round(keys, ...later), later);
		await round(keys);
		assert.deepEqual(await round(keys, 'old'), ['old']);
	}
});

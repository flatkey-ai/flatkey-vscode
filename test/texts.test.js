'use strict';

const assert = require('node:assert/strict');
const { readdirSync, readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');

const ROOT = join(__dirname, '..');
const read = file => readFileSync(join(ROOT, file), 'utf8');
const placeholders = text => [...text.matchAll(/\{\d\}/g)].map(([placeholder]) => placeholder).sort();
const sorted = values => [...new Set(values)].sort();

test('every text in the code has a Portuguese one', () => {
	const inCode = readdirSync(join(ROOT, 'src'))
		.flatMap(file => [...read(`src/${file}`).matchAll(/\bt\(\s*'((?:[^'\\]|\\.)*)'/g)])
		.map(([, text]) => text.replaceAll('\\\'', '\''));
	const portuguese = JSON.parse(read('l10n/bundle.l10n.pt-br.json'));
	assert.deepEqual(Object.keys(portuguese).sort(), sorted(inCode));
	for (const [text, translated] of Object.entries(portuguese)) {
		assert.deepEqual(placeholders(translated), placeholders(text), text);
	}
});

test('every text in the manifest is there in both languages', () => {
	const inManifest = sorted([...read('package.json').matchAll(/"%([^%"]+)%"/g)].map(([, name]) => name));
	assert.deepEqual(Object.keys(JSON.parse(read('package.nls.json'))).sort(), inManifest);
	assert.deepEqual(Object.keys(JSON.parse(read('package.nls.pt-br.json'))).sort(), inManifest);
});

test('every page of the walkthrough is there in both languages', () => {
	const pages = readdirSync(join(ROOT, 'media/walkthrough')).sort();
	const [walkthrough] = JSON.parse(read('package.json')).contributes.walkthroughs;
	const named = walkthrough.steps.map(({ media }) => media.markdown.replace('media/walkthrough/', ''));
	assert.deepEqual(pages, named.flatMap(page => [page, page.replace('.md', '.nls.pt-br.md')]).sort());
});

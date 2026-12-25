'use strict';

const { cancellation, storage } = require('./stand-in');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const vscode = require('vscode');
const manifest = require('../package.json');
const { activate } = require('../src/extension');

const ADD_ENTRY = 'lm.addLanguageModelsProviderGroup';
const LOCAL_CHAT = 'workbench.action.chat.newLocalChat';
const OPEN_WITH_MODEL = ['workbench.action.chat.open', { modelSelector: { vendor: 'flatkey', id: 'glm-5.4' } }];
const accepted = () => Response.json({ data: [{ id: 'glm-5.4' }] });
const refused = () => Response.json({ error: { message: 'Invalid token' } }, { status: 401 });

/** Starts the add-on with an API that gives this answer, and with VS Code's side written down. */
function start(t, answer = accepted) {
	const commands = new Map();
	const ran = [];
	const failing = new Set();
	const usedKeys = new Set();
	let provider;
	let box;

	t.mock.method(globalThis, 'fetch', async (_address, { headers }) => {
		usedKeys.add(headers.Authorization);
		return answer();
	});
	t.mock.method(vscode.commands, 'registerCommand', (name, run) => commands.set(name, run));
	t.mock.method(vscode.commands, 'executeCommand', async (name, ...values) => {
		ran.push([name, ...values]);
		if (failing.has(name)) {
			throw new Error(`${name} failed`);
		}
		await commands.get(name)?.();
	});
	t.mock.method(vscode.lm, 'registerLanguageModelChatProvider', (_vendor, registered) => {
		provider = registered;
	});
	t.mock.method(vscode.window, 'createInputBox', () => {
		box = { onDidTriggerButton() {}, onDidChangeValue() {}, show() {}, dispose() {} };
		box.onDidAccept = listener => {
			box.enter = value => {
				box.value = value;
				return listener();
			};
		};
		box.onDidHide = listener => {
			box.hide = listener;
		};
		return box;
	});

	activate({ subscriptions: [], extension: { packageJSON: manifest }, globalState: storage(), secrets: storage() });

	/** VS Code's entries for Flatkey, which it goes through whenever somebody asks for our models. */
	const entries = [];
	const list = async () => {
		await provider.provideLanguageModelChatInformation({ silent: true }, cancellation());
		for (const configuration of entries) {
			await provider.provideLanguageModelChatInformation({ silent: true, configuration }, cancellation());
		}
		return [];
	};
	t.mock.method(vscode.lm, 'selectChatModels', list);
	return { box: () => box, commands, entries, failing, list, provider, ran, usedKeys };
}

test('answers every command it announces', t => {
	const { commands } = start(t);
	assert.deepEqual([...commands.keys()].sort(), manifest.contributes.commands.map(({ command }) => command).sort());
});

test('gives a key that works to VS Code to keep', async t => {
	const { box, commands, ran } = start(t);
	const done = commands.get('flatkey.pasteKey')();
	await box().enter('  sk-good ');
	await done;
	assert.deepEqual(ran, [[ADD_ENTRY, { vendor: 'flatkey', name: 'Flatkey', apiKey: 'sk-good' }]]);
});

test('says in the box that a key does not work', async t => {
	const { box, commands, ran } = start(t, refused);
	const done = commands.get('flatkey.pasteKey')();
	await box().enter('sk-wrong');
	assert.equal(box().validationMessage, 'Flatkey does not know this API key. Paste a new one.');
	box().hide();
	await done;
	assert.deepEqual(ran, []);
});

test('uses a new key from then on, although VS Code keeps the old one in its entry', async t => {
	const { box, commands, entries, list, ran, usedKeys } = start(t);
	entries.push({ apiKey: 'sk-old' });
	const done = commands.get('flatkey.pasteKey')();
	await box().enter('sk-new');
	await done;
	assert.ok(!ran.some(([name]) => name === ADD_ENTRY));

	usedKeys.clear();
	await list();
	assert.deepEqual([...usedKeys], ['Bearer sk-new', undefined]);
});

test('leads to VS Code\'s own editor when there are several entries or it does not take the key', async t => {
	const { box, commands, entries, failing, ran } = start(t);
	const paste = async () => {
		const done = commands.get('flatkey.pasteKey')();
		await box().enter('sk-new');
		await done;
	};
	failing.add(ADD_ENTRY);
	await paste();
	assert.deepEqual(ran.at(-1), ['workbench.action.chat.manage']);

	entries.push({ apiKey: 'sk-one' }, { apiKey: 'sk-two' });
	ran.length = 0;
	await paste();
	assert.deepEqual(ran.filter(([name]) => name !== 'setContext'), [['workbench.action.chat.manage']]);
});

test('starts a local chat with the first model, or asks for a key', async t => {
	const { box, commands, ran } = start(t);
	const asked = commands.get('flatkey.openChat')();
	await new Promise(setImmediate);
	box().hide();
	await asked;
	assert.deepEqual(ran, [['flatkey.pasteKey']]);

	t.mock.method(vscode.lm, 'selectChatModels', async () => [{ id: 'glm-5.4' }, { id: 'qwen4-max' }]);
	ran.length = 0;
	await commands.get('flatkey.openChat')();
	assert.deepEqual(ran, [[LOCAL_CHAT], OPEN_WITH_MODEL]);
});

test('switches the chat on for people who are not signed in', async t => {
	const { commands, ran } = start(t);
	t.mock.method(vscode.lm, 'selectChatModels', async () => [{ id: 'glm-5.4' }]);
	t.mock.method(vscode.extensions, 'getExtension', () => undefined);
	await commands.get('flatkey.openChat')();
	assert.deepEqual(ran, [
		['workbench.action.chat.manage'],
		['workbench.action.closeModalEditor'],
		[LOCAL_CHAT],
		OPEN_WITH_MODEL,
	]);
});

test('opens the chat also where VS Code has no local one', async t => {
	const { commands, failing, ran } = start(t);
	t.mock.method(vscode.lm, 'selectChatModels', async () => [{ id: 'glm-5.4' }]);
	failing.add(LOCAL_CHAT);
	await commands.get('flatkey.openChat')();
	assert.deepEqual(ran.at(-1), OPEN_WITH_MODEL);
});

/** Starts the add-on in a VS Code that starts with Copilot, and answers its question. */
function startWithCopilotFirst(t, choose) {
	const { commands, ran } = start(t);
	const settings = { defaultToCopilotHarness: true, 'editor.preferCopilotHarness': true };
	const chat = { get: name => settings[name], update: async (name, value) => { settings[name] = value; } };
	t.mock.method(vscode.workspace, 'getConfiguration', () => chat);
	t.mock.method(vscode.lm, 'selectChatModels', async () => [{ id: 'glm-5.4' }]);
	const questions = t.mock.method(vscode.window, 'showQuickPick', async items => choose(items)).mock;
	const openChat = async () => {
		ran.length = 0;
		await commands.get('flatkey.openChat')();
		assert.deepEqual(ran, [[LOCAL_CHAT], OPEN_WITH_MODEL]);
	};
	return { chat, openChat, questions, settings };
}

test('lets VS Code start with Flatkey if the answer is yes', async t => {
	const { openChat, questions, settings } = startWithCopilotFirst(t, ([yes]) => yes);
	await openChat();
	assert.deepEqual(settings, { defaultToCopilotHarness: false, 'editor.preferCopilotHarness': false });
	const [[yes]] = questions.calls[0].arguments;
	assert.equal(yes.detail, 'Turns off in your settings: chat.defaultToCopilotHarness, chat.editor.preferCopilotHarness');
	await openChat();
	assert.equal(questions.callCount(), 1);
});

test('leaves the settings alone otherwise, and asks again only without an answer', async t => {
	const answers = [undefined, 'no'];
	const { openChat, questions, settings } = startWithCopilotFirst(t, ([, no]) => answers.shift() && no);
	await openChat();
	await openChat();
	await openChat();
	assert.deepEqual(settings, { defaultToCopilotHarness: true, 'editor.preferCopilotHarness': true });
	assert.equal(questions.callCount(), 2);
});

test('opens the chat also when a company has fixed the settings', async t => {
	const { chat, openChat } = startWithCopilotFirst(t, ([yes]) => yes);
	const notices = t.mock.method(vscode.window, 'showWarningMessage', async () => undefined).mock;
	chat.update = async () => { throw new Error('This setting is managed by your organization'); };
	await openChat();
	assert.deepEqual(notices.calls.map(call => call.arguments), [['This setting is managed by your organization']]);
});

test('offers to paste another key, with one notice at a time', async t => {
	const { box, list, provider, ran } = start(t, refused);
	let press;
	const notices = t.mock.method(vscode.window, 'showWarningMessage', () => new Promise(resolve => { press = resolve; })).mock;
	const fail = () => assert.rejects(provider.provideLanguageModelChatInformation({ silent: false, configuration: { apiKey: 'sk-old' } }, cancellation()));
	await fail();
	await fail();
	assert.deepEqual(notices.calls.map(call => call.arguments), [['Flatkey does not know this API key. Paste a new one.', 'Paste a New Key']]);

	press('Paste a New Key');
	await new Promise(setImmediate);
	assert.deepEqual(ran.at(-1), ['flatkey.pasteKey']);
	box().hide();
	await list();
	await fail();
	assert.equal(notices.callCount(), 2);
});

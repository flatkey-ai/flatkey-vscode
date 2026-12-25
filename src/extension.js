// @ts-check
'use strict';

const vscode = require('vscode');
const { explain } = require('./explain');
const { FlatkeyProvider } = require('./provider');
const { createRouter } = require('./router');

const VENDOR = 'flatkey';
/** Name of the entry VS Code keeps for us under Manage Language Models. */
const GROUP = 'Flatkey';
const MANAGE_MODELS = 'workbench.action.chat.manage';
/** The part of VS Code that answers in a local chat. It is off until somebody has set the chat up. */
const CHAT = 'GitHub.copilot-chat';
/** While one of these settings is on, VS Code goes back to Copilot each time it opens. */
const COPILOT_FIRST = ['defaultToCopilotHarness', 'editor.preferCopilotHarness'];
const ASKED_ABOUT_START = 'askedAboutStart';

const CONSOLE = 'https://console.flatkey.ai';
const SOURCE = 'utm_source=vscode&utm_medium=plugin&utm_campaign=own_vscode';
const PAGES = {
	createKey: `${CONSOLE}/sign-up?redirect=%2Fkeys&${SOURCE}`,
	wallet: `${CONSOLE}/wallet?${SOURCE}`,
	usage: `${CONSOLE}/usage-logs/common?${SOURCE}`,
};

/** @param {vscode.ExtensionContext} context */
function activate(context) {
	const router = createRouter({
		baseUrl: 'https://router.flatkey.ai/v1',
		priceListUrl: 'https://flatkey.ai/api/models/price-index',
		userAgent: `flatkey-vscode/${context.extension.packageJSON.version}`,
	});
	const provider = new FlatkeyProvider({
		router,
		secrets: context.secrets,
		memory: context.globalState,
		onWrongKey: wrongKeyNotice(),
	});

	context.subscriptions.push(
		vscode.lm.registerLanguageModelChatProvider(VENDOR, provider),
		vscode.commands.registerCommand('flatkey.pasteKey', () => pasteKey({ router, provider })),
		vscode.commands.registerCommand('flatkey.createKey', () => open(PAGES.createKey)),
		vscode.commands.registerCommand('flatkey.openChat', () => openChat(context.globalState)),
		vscode.commands.registerCommand('flatkey.addCredit', () => open(PAGES.wallet)),
		vscode.commands.registerCommand('flatkey.showUsage', () => open(PAGES.usage)),
		vscode.commands.registerCommand('flatkey.refreshModels', () => provider.refresh()),
		vscode.workspace.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration('flatkey')) {
				provider.update();
			}
		}),
	);
}

/** @param {string} page */
function open(page) {
	return vscode.env.openExternal(vscode.Uri.parse(page));
}

/**
 * Asks for a key, checks it and uses it, whether it is the first one or a new one.
 *
 * @param {object} parts
 * @param {ReturnType<typeof createRouter>} parts.router
 * @param {InstanceType<typeof FlatkeyProvider>} parts.provider
 */
async function pasteKey({ router, provider }) {
	const { t } = vscode.l10n;
	const entered = await askForKey(router);
	if (!entered) {
		return;
	}
	const entries = await provider.countEntries();
	if (entries > 1) {
		await manageModels(t('There are several entries for Flatkey. Open the menu of the one whose key you want to change.'));
		return;
	}
	if (entries === 1) {
		await provider.replaceKey(entered.apiKey);
	} else {
		try {
			await vscode.commands.executeCommand('lm.addLanguageModelsProviderGroup', {
				vendor: VENDOR,
				name: GROUP,
				apiKey: entered.apiKey,
			});
		} catch {
			// The command is not part of VS Code's documented API, so its own editor stands behind it.
			await manageModels(t('VS Code did not take the key. Choose Add Models here, then Flatkey.'));
			return;
		}
	}
	const openChatLabel = t('Open Chat');
	const answer = await vscode.window.showInformationMessage(
		t('Flatkey is ready. Its models are in the chat\'s model list.'),
		openChatLabel,
	);
	if (answer === openChatLabel) {
		// As a command it also ticks off the last step of the walkthrough.
		await vscode.commands.executeCommand('flatkey.openChat');
	}
}

/**
 * @param {ReturnType<typeof createRouter>} router
 * @returns {Promise<{ apiKey: string } | undefined>} Nothing when the box was closed.
 */
function askForKey(router) {
	const { t } = vscode.l10n;
	const input = vscode.window.createInputBox();
	input.title = t('Flatkey API Key');
	input.prompt = t('Paste your key. VS Code keeps it in its secret storage.');
	input.placeholder = 'sk-...';
	input.password = true;
	input.ignoreFocusOut = true;
	input.buttons = [{ iconPath: new vscode.ThemeIcon('link-external'), tooltip: t('Create a key at flatkey.ai') }];

	return new Promise(resolve => {
		input.onDidTriggerButton(() => open(PAGES.createKey));
		input.onDidChangeValue(() => {
			input.validationMessage = undefined;
		});
		input.onDidAccept(async () => {
			const apiKey = input.value.trim();
			if (!apiKey || input.busy) {
				return;
			}
			input.busy = true;
			try {
				await router.listModels(apiKey);
				resolve({ apiKey });
				input.hide();
			} catch (error) {
				input.validationMessage = explain(error);
			} finally {
				input.busy = false;
			}
		});
		input.onDidHide(() => {
			resolve(undefined);
			input.dispose();
		});
		input.show();
	});
}

/**
 * Starts a chat with the first of our models, so that the next message goes to Flatkey.
 *
 * It is a local chat because VS Code's default, the Copilot harness, offers no models with an own
 * key in remote windows and asks for a GitHub sign-in instead.
 *
 * @param {vscode.Memento} memory
 */
async function openChat(memory) {
	const [model] = await vscode.lm.selectChatModels({ vendor: VENDOR });
	if (!model) {
		await vscode.commands.executeCommand('flatkey.pasteKey');
		return;
	}
	if (!vscode.extensions.getExtension(CHAT)) {
		// Opening the list of models is what switches the chat on for people who are not signed in.
		await vscode.commands.executeCommand(MANAGE_MODELS);
		await runIfPresent('workbench.action.closeModalEditor');
	}
	await askAboutStart(memory);
	await runIfPresent('workbench.action.chat.newLocalChat');
	await vscode.commands.executeCommand('workbench.action.chat.open', {
		modelSelector: { vendor: VENDOR, id: model.id },
	});
}

/**
 * Asks once whether VS Code starts with Flatkey from now on. A new window has a Copilot chat again,
 * also after somebody chose the local one.
 *
 * @param {vscode.Memento} memory
 */
async function askAboutStart(memory) {
	const { t } = vscode.l10n;
	const chat = vscode.workspace.getConfiguration('chat');
	const settings = COPILOT_FIRST.filter(name => chat.get(name));
	if (settings.length === 0 || memory.get(ASKED_ABOUT_START)) {
		return;
	}
	const always = {
		label: t('Yes, always start with Flatkey'),
		detail: t('Turns off in your settings: {0}', settings.map(name => `chat.${name}`).join(', ')),
	};
	const once = {
		label: t('No, only this time'),
		detail: t('Later, the command "Flatkey: Open Chat" starts another chat with Flatkey.'),
	};
	const answer = await vscode.window.showQuickPick([always, once], {
		title: t('Always start with Flatkey?'),
		placeHolder: t('VS Code goes back to GitHub Copilot each time you open it.'),
		ignoreFocusOut: true,
	});
	if (!answer) {
		return;
	}
	await memory.update(ASKED_ABOUT_START, true);
	if (answer !== always) {
		return;
	}
	try {
		for (const name of settings) {
			await chat.update(name, false, vscode.ConfigurationTarget.Global);
		}
	} catch (error) {
		// A company can fix these settings. VS Code's own message says so.
		void vscode.window.showWarningMessage(error instanceof Error ? error.message : String(error));
	}
}

/** @param {string} command One that not every VS Code has. */
async function runIfPresent(command) {
	try {
		await vscode.commands.executeCommand(command);
	} catch {
		// The next step works without it.
	}
}

/** @param {string} hint */
async function manageModels(hint) {
	void vscode.window.showInformationMessage(hint);
	await vscode.commands.executeCommand(MANAGE_MODELS);
}

/**
 * Offers to paste another key, because the message in the chat cannot hold a button.
 *
 * @returns {(message: string) => Promise<void>}
 */
function wrongKeyNotice() {
	let isOpen = false;
	return async message => {
		if (isOpen) {
			return;
		}
		isOpen = true;
		const label = vscode.l10n.t('Paste a New Key');
		const answer = await vscode.window.showWarningMessage(message, label);
		isOpen = false;
		if (answer === label) {
			await vscode.commands.executeCommand('flatkey.pasteKey');
		}
	};
}

module.exports = { activate };

'use strict';

// The parts of VS Code's API the add-on touches, small enough to read. The tests load it in place
// of the real module, which exists only inside VS Code.

class LanguageModelTextPart {
	constructor(value) {
		this.value = value;
	}
}

class LanguageModelThinkingPart {
	constructor(value) {
		this.value = value;
	}
}

class LanguageModelToolCallPart {
	constructor(callId, name, input) {
		Object.assign(this, { callId, name, input });
	}
}

class LanguageModelToolResultPart {
	constructor(callId, content) {
		Object.assign(this, { callId, content });
	}
}

class LanguageModelDataPart {
	constructor(data, mimeType) {
		Object.assign(this, { data, mimeType });
	}

	static json(value, mimeType) {
		return new LanguageModelDataPart(new TextEncoder().encode(JSON.stringify(value)), mimeType);
	}
}

class EventEmitter {
	#listeners = [];

	event = listener => {
		this.#listeners.push(listener);
	};

	fire(value) {
		this.#listeners.forEach(listener => listener(value));
	}
}

class ThemeIcon {
	constructor(id) {
		this.id = id;
	}
}

module.exports = {
	EventEmitter,
	LanguageModelDataPart,
	LanguageModelTextPart,
	LanguageModelThinkingPart,
	LanguageModelToolCallPart,
	LanguageModelToolResultPart,
	ThemeIcon,
	ConfigurationTarget: { Global: 1 },
	LanguageModelChatMessageRole: { User: 1, Assistant: 2, System: 3 },
	LanguageModelChatToolMode: { Auto: 1, Required: 2 },
	Uri: { parse: text => text },
	l10n: { t: (text, ...values) => text.replace(/\{(\d)\}/g, (_, index) => values[index]) },

	// A test puts its own in place of these where it wants to see or answer a call.
	commands: { registerCommand() {}, async executeCommand() {} },
	env: { async openExternal() {} },
	extensions: { getExtension: id => ({ id }) },
	lm: { registerLanguageModelChatProvider() {}, async selectChatModels() { return []; } },
	window: { createInputBox() {}, async showInformationMessage() {}, async showQuickPick() {}, async showWarningMessage() {} },
	workspace: { getConfiguration: () => ({ get: (_name, fallback) => fallback }), onDidChangeConfiguration() {} },
};

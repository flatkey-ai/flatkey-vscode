// @ts-check
'use strict';

const NEWER_KEY = 'flatkey.newerKey';

/**
 * Knows which API key is in use.
 *
 * VS Code keeps the key in its entry for Flatkey, and no command changes it there: people would have
 * to find a menu in the list of models. So a key that is pasted later is kept here, in the same
 * secret storage, and stands in for the entry's own key until the entry gets another one.
 */
class Keys {
	#secrets;
	/**
	 * What VS Code named in the last round of questions, one key for each entry. An entry has none
	 * when it came from another computer.
	 *
	 * @type {(string | undefined)[] | undefined}
	 */
	#entryKeys;

	/** @param {import('vscode').SecretStorage} secrets */
	constructor(secrets) {
		this.#secrets = secrets;
	}

	/** How many entries for Flatkey VS Code has. */
	get entries() {
		return this.#entryKeys?.length ?? 0;
	}

	/** To be called when VS Code begins to ask: first without an entry, then once for each. */
	async startRound() {
		const newer = await this.#newer();
		if (newer && this.#entryKeys && !this.#entryKeys.includes(newer.entryKey)) {
			// The entry is gone, or somebody changed its own key.
			await this.#secrets.delete(NEWER_KEY);
		}
		this.#entryKeys = [];
	}

	/**
	 * The key to use for an entry.
	 *
	 * @param {string | undefined} entryKey
	 */
	async keyFor(entryKey) {
		(this.#entryKeys ??= []).push(entryKey);
		const newer = await this.#newer();
		return newer && newer.entryKey === entryKey ? newer.apiKey : entryKey;
	}

	/**
	 * Uses this key from now on. Only for the case that there is one entry.
	 *
	 * @param {string} apiKey
	 */
	async replace(apiKey) {
		await this.#secrets.store(NEWER_KEY, JSON.stringify({ entryKey: this.#entryKeys?.[0], apiKey }));
	}

	/** @returns {Promise<{ entryKey?: string, apiKey: string } | undefined>} */
	async #newer() {
		const text = await this.#secrets.get(NEWER_KEY);
		return text ? JSON.parse(text) : undefined;
	}
}

module.exports = { Keys };

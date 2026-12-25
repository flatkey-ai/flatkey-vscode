// @ts-check
'use strict';

const vscode = require('vscode');
const { RouterError } = require('./router');
const { AnswerError } = require('./stream');

const CONSOLE = 'https://console.flatkey.ai';

/**
 * Says in the reader's words why there is no answer and what to do. The chat turns the addresses into
 * links.
 *
 * @param {unknown} error
 */
function explain(error) {
	const { t } = vscode.l10n;
	if (error instanceof AnswerError) {
		return explainAnswer(error);
	}
	if (!(error instanceof RouterError)) {
		return t('The answer could not be read: {0}', messageOf(error));
	}

	const said = error.message;
	switch (error.status) {
		case 0:
			return t('Flatkey could not be reached ({0}). Check your connection and your proxy settings.', said);
		case 401:
			return t('Flatkey does not know this API key. Paste a new one.');
		case 402:
			// Flatkey's own text carries the link to the wallet and any offer that applies.
			return said || t('Your Flatkey balance is empty. Add credit at {0}, then send the message again.', `${CONSOLE}/wallet`);
		case 403:
			return error.code === 'insufficient_user_quota'
				? t('This API key has used up its own limit. Raise the limit at {0}, or paste another key.', `${CONSOLE}/keys`)
				: t('Flatkey refused the request: {0}', said || error.status);
		case 404:
			return said || t('Your API key cannot call this model.');
		case 429:
			return t('Too many requests at the moment. Wait a little, then send the message again.');
		default:
			return error.status >= 500
				? t('The model did not answer (HTTP {0}). Try again, or choose another model.', error.status)
				: t('Flatkey refused the request: {0}', said || error.status);
	}
}

/** @param {InstanceType<typeof AnswerError>} error */
function explainAnswer(error) {
	const { t } = vscode.l10n;
	switch (error.kind) {
		case 'length':
			return t('The answer got longer than this model may write in one go. Ask for a smaller step.');
		case 'filtered':
			return t('The model stopped, because its maker\'s rules do not allow this answer.');
		case 'broken':
			return t('The connection broke off before the answer was complete ({0}). Send the message again.', error.message);
		default:
			return t('The model broke off its answer: {0}', error.message);
	}
}

/** @param {unknown} error */
function messageOf(error) {
	return error instanceof Error ? error.message : String(error);
}

module.exports = { explain };

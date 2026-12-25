'use strict';

const { createServer } = require('node:http');
const { registerHooks } = require('node:module');
const { pathToFileURL } = require('node:url');

const vscodeUrl = pathToFileURL(require.resolve('./vscode.js')).href;

registerHooks({
	resolve: (specifier, context, nextResolve) => specifier === 'vscode'
		? { url: vscodeUrl, format: 'commonjs', shortCircuit: true }
		: nextResolve(specifier, context),
});

/**
 * A server on this computer that answers in Flatkey's place. A path with several answers gives them
 * one after the other and stays with the last one.
 */
async function startFlatkey(test, answers) {
	const received = [];
	const waiting = new Map(Object.entries(answers).map(([path, answer]) => [path, [answer].flat()]));
	const server = createServer(async (request, response) => {
		const text = (await request.toArray()).join('');
		received.push({ path: request.url, headers: request.headers, body: text && JSON.parse(text) });
		const left = waiting.get(request.url);
		(left.length > 1 ? left.shift() : left[0])(response);
	});
	await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
	test.after(() => {
		server.closeAllConnections();
		server.close();
	});
	return { address: `http://127.0.0.1:${server.address().port}`, received };
}

/** An answer in one piece. */
function json(body, status = 200, headers = {}) {
	return response => response.writeHead(status, { 'Content-Type': 'application/json', ...headers }).end(JSON.stringify(body));
}

/** A streamed chat completion. */
function stream(...chunks) {
	return response => {
		response.writeHead(200, { 'Content-Type': 'text/event-stream' });
		response.end([...chunks.map(chunk => JSON.stringify(chunk)), '[DONE]'].map(data => `data: ${data}\n\n`).join(''));
	};
}

/** One chunk of a streamed chat completion. */
function delta(content, finish_reason = null) {
	return { choices: [{ index: 0, delta: content, finish_reason }] };
}

/** The token VS Code passes with every request. */
function cancellation() {
	const listeners = [];
	return {
		isCancellationRequested: false,
		onCancellationRequested: listener => listeners.push(listener),
		cancel() {
			this.isCancellationRequested = true;
			listeners.forEach(listener => listener());
		},
	};
}

/** What VS Code gives an add-on to keep things in: its memory and its secrets, which look alike. */
function storage() {
	const kept = new Map();
	const keep = async (name, value) => void kept.set(name, value);
	return { get: (name, fallback) => kept.get(name) ?? fallback, update: keep, store: keep, delete: async name => void kept.delete(name) };
}

module.exports = { cancellation, delta, json, startFlatkey, storage, stream };

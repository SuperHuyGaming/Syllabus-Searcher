import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';

const SITE = 'findmysyllabus.bentruong.dev';
const env = { ORIGINS: { [SITE]: 'origin.example' } };
const realFetch = globalThis.fetch;

afterEach(() => {
	globalThis.fetch = realFetch;
	delete globalThis.HTMLRewriter;
});

// Answers every upstream request with one response and returns what the Worker sends the visitor.
async function visit(path, body, init) {
	const requested = [];
	globalThis.fetch = async (url) => {
		requested.push(String(url));
		return new Response(body, init);
	};
	const res = await worker.fetch(new Request(`https://${SITE}${path}`), env);
	return { res, requested };
}

// Node has no HTMLRewriter. This one only supports appending to <head>, which is all notFound() needs.
class HeadRewriter {
	on(selector, handler) {
		assert.equal(selector, 'head');
		this.handler = handler;
		return this;
	}

	transform(response) {
		let added = '';
		this.handler.element({ append: (html) => { added += html; } });
		const stream = response.body.pipeThrough(new TextDecoderStream()).pipeThrough(
			new TransformStream({
				transform: (chunk, out) => out.enqueue(chunk.replace('</head>', `${added}</head>`)),
			}),
		).pipeThrough(new TextEncoderStream());
		return new Response(stream, response);
	}
}

test('an HTML syllabus passes through unchanged', async () => {
	const html = '<html><head><title>CS 310</title></head><body>Syllabus</body></html>';
	const headers = {
		'content-type': 'text/html; charset=utf-8',
		'content-security-policy': "sandbox; default-src 'none'",
		'cache-control': 'public, max-age=31536000, immutable',
	};
	const { res, requested } = await visit('/api/syllabi/6ae787f48cf4ac9c6d8c8af4', html, { status: 200, headers });
	assert.equal(res.status, 200);
	assert.equal(await res.text(), html);
	for (const [name, value] of Object.entries(headers)) assert.equal(res.headers.get(name), value);
	assert.deepEqual(requested, ['https://origin.example/api/syllabi/6ae787f48cf4ac9c6d8c8af4']);
});

test('an address the app has no page for answers 404 with noindex', async () => {
	globalThis.HTMLRewriter = HeadRewriter;
	for (const path of ['/no-such-page', '/apiary']) {
		const { res } = await visit(path, '<html><head></head><body></body></html>', {
			status: 200,
			headers: { 'content-type': 'text/html' },
		});
		assert.equal(res.status, 404, path);
		assert.match(await res.text(), /<meta name="robots" content="noindex"><\/head>/);
	}
});

test('every request goes to our own origin, whatever the path looks like', async () => {
	const headers = { 'content-type': 'application/json' };
	for (const path of ['//other.example/x', '/\\other.example/x', '///other.example/x', '//other.example:8080/x?a=1']) {
		const { requested } = await visit(path, '{}', { status: 200, headers });
		assert.equal(new URL(requested[0]).host, 'origin.example', path);
	}
});

test('staging tells search engines not to list anything; the live site never does', async () => {
	const staging = `staging.${SITE}`;
	const hosts = { ORIGINS: { [SITE]: 'origin.example', [staging]: 'staging-origin.example' } };
	globalThis.HTMLRewriter = HeadRewriter;
	const answers = {
		'/api/syllabi/6ae787f48cf4ac9c6d8c8af4': 'application/pdf',
		'/robots.txt': 'text/plain',
		'/no-such-page': 'text/html',
	};
	for (const [path, type] of Object.entries(answers)) {
		globalThis.fetch = async () => new Response('<html><head></head></html>', { headers: { 'content-type': type } });
		const tag = async (host) => (await worker.fetch(new Request(`https://${host}${path}`), hosts)).headers.get('x-robots-tag');
		assert.equal(await tag(staging), 'noindex', path);
		assert.equal(await tag(SITE), null, path);
	}
});

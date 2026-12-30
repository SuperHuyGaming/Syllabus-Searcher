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

test('a page seen before is checked again, not answered "not modified" from the unchanged app file', async () => {
	globalThis.HTMLRewriter = HeadRewriter;
	const conditional = { 'if-none-match': 'W/"app"', 'if-modified-since': 'Tue, 22 Dec 2026 20:38:01 GMT' };
	const send = async (path, type) => {
		let sent;
		globalThis.fetch = async (url, init) => {
			if (String(url).includes('/api/topics/')) return answer(404, { error: 'No such topic' });
			sent = init.headers;
			return new Response('<html><head></head></html>', { headers: { 'content-type': type, etag: 'W/"app"', 'last-modified': conditional['if-modified-since'] } });
		};
		const res = await worker.fetch(new Request(`https://${SITE}${path}`, { headers: conditional }), env);
		return { sent, res };
	};

	// CloudFront answers all of these with the app's HTML file, a dot in the name or not.
	for (const path of ['/no-such-page', '/index.php', '/topics/Gone.js']) {
		const page = await send(path, 'text/html');
		assert.equal(page.sent.get('if-none-match'), null, path);
		assert.equal(page.sent.get('if-modified-since'), null, path);
		assert.equal(page.res.headers.get('etag'), null, path);
		assert.equal(page.res.headers.get('last-modified'), null, path);
		assert.equal(page.res.status, 404, path);
	}

	// Files and API answers don't depend on anything else, so they may still be "not modified".
	for (const path of ['/assets/index-abc.js', '/favicon.svg', '/api/courses/CS310']) {
		const file = await send(path, 'text/javascript');
		assert.equal(file.sent.get('if-none-match'), 'W/"app"', path);
		assert.equal(file.res.headers.get('etag'), 'W/"app"', path);
	}
});

const PAGE = '<html><head><title>findmysyllabus</title></head><body></body></html>';
const answer = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

// Opens a page while the API answers with `api(url, init)`; every other request gets the app's HTML.
async function open(path, api, headers) {
	globalThis.HTMLRewriter = PageRewriter;
	const asked = [];
	globalThis.fetch = async (url, init) => {
		if (!String(url).includes('/api/')) return new Response(PAGE, { headers: { 'content-type': 'text/html' } });
		asked.push({ url: String(url), init });
		return api(String(url), init);
	};
	const res = await worker.fetch(new Request(`https://${SITE}${path}`, { headers }), env);
	return { res, html: await res.text(), asked };
}

// Like HeadRewriter, but also takes a new <title>; other selectors match nothing in PAGE.
class PageRewriter {
	handlers = {};

	on(selector, handler) {
		this.handlers[selector] = handler;
		return this;
	}

	transform(response) {
		const run = async () => {
			let html = await response.text();
			this.handlers.title?.element({ setInnerContent: (text) => { html = html.replace(/<title>.*<\/title>/, `<title>${text}</title>`); } });
			this.handlers.head?.element({ append: (added) => { html = html.replace('</head>', `${added}</head>`); } });
			return new TextEncoder().encode(html);
		};
		const body = new ReadableStream({
			async start(controller) {
				controller.enqueue(await run());
				controller.close();
			},
		});
		return new Response(body, response);
	}
}

const MISSING = ['/courses/CS999', '/professors/nobody', '/topics/Binary%20search%20trees'];

test('a course, professor or topic that does not exist answers 404 with noindex', async () => {
	for (const path of MISSING) {
		const { res, html } = await open(path, () => answer(404, { error: 'Not here' }));
		assert.equal(res.status, 404, path);
		assert.match(html, /<meta name="robots" content="noindex"><\/head>/, path);
	}
});

test('an address that cannot be a course, professor or topic answers 404 without asking the API', async () => {
	for (const path of ['/courses/not-a-code', '/courses/%', '/professors/a_b', '/topics/%']) {
		const { res, asked } = await open(path, () => assert.fail('asked the API'));
		assert.equal(res.status, 404, path);
		assert.deepEqual(asked, [], path);
	}
});

test('a failing API keeps the page', async () => {
	const failures = {
		'server error': () => answer(500, { error: 'Something went wrong' }),
		'refused': () => answer(403, { error: 'Forbidden' }),
		'rate limited': () => answer(429, {}),
		'bad gateway page': () => new Response('<html></html>', { status: 502, headers: { 'content-type': 'text/html' } }),
		'a 404 that is not from the API': () => new Response('<html></html>', { status: 404, headers: { 'content-type': 'text/html' } }),
		'network error': () => { throw new TypeError('fetch failed'); },
		'broken JSON': () => new Response('{', { headers: { 'content-type': 'application/json' } }),
	};
	for (const [name, fail] of Object.entries(failures)) {
		for (const path of MISSING) {
			const { res, html } = await open(path, fail);
			assert.equal(res.status, 200, `${name} ${path}`);
			assert.doesNotMatch(html, /noindex/, `${name} ${path}`);
		}
	}
});

test('a slow API keeps the page', async () => {
	const hang = (url, init) => new Promise((resolve, reject) => {
		init.signal.addEventListener('abort', () => reject(init.signal.reason));
	});
	const { res, html } = await open('/courses/CS310', hang);
	assert.equal(res.status, 200);
	assert.doesNotMatch(html, /noindex/);
});

// Cloudflare keeps lookups for an hour, so a course added since then would still look missing.
test('a saved 404 is checked again before the page is called missing', async () => {
	const course = { code: 'CS999', display: 'CS 999', title: 'New Course', offerings: [{ termKey: '2026-3', termLabel: 'Fall 2026' }] };
	const { res, html } = await open('/courses/CS999', (url, init) =>
		init.cache === 'no-store' ? answer(200, course) : answer(404, { error: 'Not here' }));
	assert.equal(res.status, 200);
	assert.match(html, /<title>CS 999 New Course syllabus/);
});

test('a topic page gets its own title, and waits for the list when it is still being built', async () => {
	const found = await open('/topics/Node.js?school=unc', () => answer(200, { school: 'unc', tag: 'Node.js', count: 4, courses: [] }));
	assert.equal(found.res.status, 200);
	assert.match(found.html, /<title>Node\.js – University of North Carolina at Chapel Hill \| findmysyllabus<\/title>/);
	assert.equal(found.asked[0].url, 'https://origin.example/api/topics/Node.js?school=unc');
	// A "building" answer must not be kept for an hour.
	assert.equal(found.asked[0].init.cf.cacheTtl, undefined);

	const building = await open('/topics/Node.js', () => answer(200, { school: 'gmu', building: true, tag: 'Node.js', count: 0, courses: [] }));
	assert.equal(building.res.status, 200);
	assert.doesNotMatch(building.html, /noindex/);
});

// The CloudFront function in infra/template.yaml that picks between a file and the app.
test('CloudFront sends every page address to the app, dots or not, and leaves real files alone', async () => {
	const { readFile, readdir } = await import('node:fs/promises');
	const template = await readFile(new URL('../../infra/template.yaml', import.meta.url), 'utf8');
	const code = /FunctionCode: \|\r?\n((?: {8}.*\r?\n|\r?\n)+)/.exec(template)[1];
	const handler = new Function(`${code}; return handler;`)();
	const served = (uri) => handler({ request: { uri } }).uri;

	const pages = ['/', '/search', '/courses/CS310', '/topics/Node.js', '/topics/.NET', '/topics/ASP.NET%20Core', '/topics/style.css',
		'/professors/a.b', '/index.php', '/wp-content/x.php', '/no-such-page'];
	for (const path of pages) assert.equal(served(path), '/index.html', path);

	const files = (await readdir(new URL('../../client/public/', import.meta.url), { recursive: true, withFileTypes: true }))
		.filter((f) => f.isFile())
		.map((f) => (f.parentPath.replaceAll('\\', '/').endsWith('/fonts') ? `/fonts/${f.name}` : `/${f.name}`));
	assert.ok(files.length > 5);
	for (const path of [...files, '/index.html', '/assets/index-abc123.js', '/assets/gone.js', '/favicon.ico']) assert.equal(served(path), path, path);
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

test('only the passages address is reordered by the model', async () => {
	let asked = 0;
	const AI = { run: async () => { asked += 1; return { response: [{ id: 1, score: 1 }] }; } };
	const body = JSON.stringify({ query: 'final exam', passages: [{ text: 'a' }, { text: 'b' }] });
	globalThis.fetch = async () => new Response(body, { headers: { 'content-type': 'application/json' } });
	const get = async (path) => (await worker.fetch(new Request(`https://${SITE}${path}`), { ...env, AI })).json();
	assert.deepEqual((await get('/api/courses/CS310/passages?q=final+exam')).passages, [{ text: 'b' }, { text: 'a' }]);
	assert.deepEqual((await get('/api/courses/CS310')).passages, [{ text: 'a' }, { text: 'b' }]);
	assert.equal(asked, 1);
});

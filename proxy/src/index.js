// Forwards each request to the CloudFront distribution for this hostname and passes
// the visitor's IP (X-Client-Ip) with a shared secret so the API rate-limits uploads
// per visitor instead of per Cloudflare address. Course, professor, and school/dept pages
// also get their own title, description, canonical, and JSON-LD in the HTML (meta.js),
// for link previews and search engines.
import {
	courseFromPath,
	courseJsonLd,
	courseMeta,
	isEntityPath,
	isKnownPath,
	isCrawler,
	pagePath,
	professorFromPath,
	professorJsonLd,
	professorMeta,
	serializeJsonLd,
	staticPageMeta,
	topicFromPath,
	topicMeta,
} from './meta.js';
import { isPassages, orderedPassages, questionSearch } from './rerank.js';
import { dispatchScrapes } from './scheduler.js';

const API_TIMEOUT_MS = 1500; // a slow API never holds up the page: it goes out with the generic title
// Crawlers wait longer: a cold course/professor lookup can take 2-3 s, and without it Google sees the generic title.
const CRAWLER_TIMEOUT_MS = 8000;
// Course and professor titles change rarely; Cloudflare keeps each lookup an hour so cold lookups are rare.
const META_CACHE_SECONDS = 3600;
const META_CACHE = { cacheTtl: META_CACHE_SECONDS, cacheEverything: true };
// Topics keep the API's own cache time: while the list is being built it answers "not yet", which must not stay an hour.
const TOPIC_CACHE = { cacheEverything: true };
const MISSING = Symbol('missing');

export default {
	async scheduled(controller, env, ctx) {
		ctx.waitUntil(dispatchScrapes(controller.cron, env));
	},

	async fetch(request, env, ctx) {
		const url = new URL(request.url);
		const origin = env.ORIGINS?.[url.hostname];
		if (!origin) return new Response('Unknown host', { status: 404 });

		const headers = new Headers(request.headers);
		headers.delete('x-client-ip');
		headers.delete('x-proxy-secret');
		const ip = request.headers.get('cf-connecting-ip');
		if (ip && env.PROXY_SECRET) {
			headers.set('x-client-ip', ip);
			headers.set('x-proxy-secret', env.PROXY_SECRET);
		}

		// The app's HTML file only changes on a deploy, but what this page says (its title, or that it doesn't
		// exist) depends on the data too. So a page is never answered "not modified" from that file alone.
		if (isAppPage(url.pathname)) {
			headers.delete('if-none-match');
			headers.delete('if-modified-since');
		}

		if (request.method === 'GET' && isPassages(url.pathname)) {
			const path = url.pathname + questionSearch(url.searchParams);
			return orderedPassages(
				`https://${url.hostname}${path}`,
				() => fetch(`https://${origin}${path}`, { headers, redirect: 'manual', cache: 'no-store' }),
				{ ai: env.AI, cache: globalThis.caches?.default, ctx },
			);
		}

		// One string, not new URL(path, base): there, a path starting with "//" replaces the host.
		const upstream = new URL(`https://${origin}${url.pathname}${url.search}`);
		const hasBody = !['GET', 'HEAD'].includes(request.method);
		// CloudFront is the cache (each deploy clears it), so Cloudflare must not keep its own copy:
		// a second cache here kept serving files like fonts.css long after a deploy changed them.
		const res = await fetch(upstream, {
			method: request.method,
			headers,
			body: hasBody ? request.body : undefined,
			redirect: 'manual',
			cache: 'no-store',
		});

		const out = new Response(res.body, res);
		// Staging is a copy of the live site, so search engines are asked not to list any of it. Its robots.txt
		// still lets them in: a page they may not fetch is a page whose noindex they never see.
		if (url.hostname.startsWith('staging.')) out.headers.set('x-robots-tag', 'noindex');
		const location = out.headers.get('location');
		if (location?.startsWith(`https://${origin}`)) {
			out.headers.set('location', `https://${url.hostname}${location.slice(origin.length + 8)}`);
		}

		// API responses are data and files, not app pages. Some syllabi are HTML and must arrive as they are.
		if (url.pathname.startsWith('/api/')) return out;

		if (request.method !== 'GET' || res.status !== 200 || !(out.headers.get('content-type') || '').includes('text/html')) return out;
		const site = `https://${url.hostname}`;
		const timeoutMs = isCrawler(request.headers.get('user-agent')) ? CRAWLER_TIMEOUT_MS : API_TIMEOUT_MS;

		if (!isKnownPath(url.pathname)) return notFound(out);

		const code = courseFromPath(url.pathname);
		if (code) {
			try {
				const course = await fetchJson(`https://${origin}/api/courses/${encodeURIComponent(code)}`, timeoutMs, META_CACHE);
				if (course === MISSING) return notFound(out);
				const meta = courseMeta(course);
				if (meta) return withMeta(out, meta, site, courseJsonLd(course, site));
			} catch (err) {
				console.error('course meta', err?.message);
			}
		}

		const prof = professorFromPath(url.pathname, url.searchParams);
		if (prof) {
			try {
				const data = await fetchJson(
					`https://${origin}/api/professors?slug=${encodeURIComponent(prof.slug)}&school=${encodeURIComponent(prof.school)}`,
					timeoutMs,
					META_CACHE,
				);
				if (data === MISSING) return notFound(out);
				const meta = professorMeta(data?.professor, data?.school || prof.school);
				if (meta) return withMeta(out, meta, site, professorJsonLd(data.professor, data.school || prof.school, site));
			} catch (err) {
				console.error('professor meta', err?.message);
			}
		}

		const topic = topicFromPath(url.pathname, url.searchParams);
		if (topic) {
			try {
				const data = await fetchJson(
					`https://${origin}/api/topics/${encodeURIComponent(topic.tag)}?school=${encodeURIComponent(topic.school)}`,
					timeoutMs,
					TOPIC_CACHE,
				);
				if (data === MISSING) return notFound(out);
				const meta = topicMeta(data, topic.school);
				if (meta) return withMeta(out, meta, site, null);
			} catch (err) {
				console.error('topic meta', err?.message);
			}
		}

		// "/courses/not-a-code": no course, professor or topic can have this address.
		if (isEntityPath(url.pathname) && !code && !prof && !topic) return notFound(out);

		const pageMeta = staticPageMeta(url);
		if (pageMeta) return withMeta(out, pageMeta, site, null);

		// Every other page: point og:url and the canonical link at the page itself, not the home page.
		return withPageUrl(out, `${site}${pagePath(url)}`);
	},
};

// The same rule as CloudFront (SpaRewrite in infra/template.yaml): everything but these files and
// the API is a page of the app, also with a dot in it ("/topics/Node.js").
const isFile = (pathname) => /^\/(assets|fonts)\/|^\/[^/]+\.(css|html|ico|js|json|map|png|svg|txt|webmanifest|xml)$/.test(pathname);
const isAppPage = (pathname) => !pathname.startsWith('/api/') && !isFile(pathname);

// The API's own "no such course": a 404 (or 400, for text that can't be one) with a JSON body.
// Anything else that goes wrong says nothing about whether the page exists.
const saysMissing = (res) =>
	(res.status === 404 || res.status === 400) && (res.headers.get('content-type') || '').includes('application/json');

// The API's answer, MISSING when it says there is no such thing, or null when it failed. Throws on a timeout.
async function fetchJson(targetUrl, timeoutMs, cf) {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	try {
		let res = await fetch(targetUrl, { signal: controller.signal, cf });
		// The saved answer can be an hour old and the course added since, so ask the API itself.
		if (saysMissing(res)) res = await fetch(targetUrl, { signal: controller.signal, cache: 'no-store' });
		if (saysMissing(res)) return MISSING;
		if (!res.ok) return null;
		return await res.json();
	} finally {
		clearTimeout(timer);
	}
}

function rewrite(rewriter, response) {
	const rewritten = rewriter.transform(response);
	const headers = new Headers(rewritten.headers);
	// These describe the file before it was changed here.
	for (const name of ['content-length', 'etag', 'last-modified']) headers.delete(name);
	return new Response(rewritten.body, { status: rewritten.status, statusText: rewritten.statusText, headers });
}

const setHref = (value) => ({ element: (el) => el.setAttribute('href', value) });

// The app shows its own "not found" page; the status and noindex keep the address out of Google.
function notFound(response) {
	const page = rewrite(
		new HTMLRewriter().on('head', {
			element: (el) => el.append('<meta name="robots" content="noindex">', { html: true }),
		}),
		response,
	);
	return new Response(page.body, { status: 404, headers: page.headers });
}

function withPageUrl(response, pageUrl) {
	return rewrite(
		new HTMLRewriter()
			.on('meta[property="og:url"]', { element: (el) => el.setAttribute('content', pageUrl) })
			.on('link[rel="canonical"]', setHref(pageUrl)),
		response,
	);
}

function withMeta(response, meta, site, jsonLd) {
	const canonical = meta.canonical ? `${site}${meta.canonical}` : site;
	const setContent = (value) => ({ element: (el) => el.setAttribute('content', value) });
	let rewriter = new HTMLRewriter()
		.on('title', { element: (el) => el.setInnerContent(meta.title) })
		.on('meta[name="description"]', setContent(meta.description))
		.on('meta[property="og:type"]', setContent(meta.type || 'website'))
		.on('meta[property="og:title"]', setContent(meta.title))
		.on('meta[property="og:description"]', setContent(meta.description))
		.on('meta[name="twitter:title"]', setContent(meta.title))
		.on('meta[name="twitter:description"]', setContent(meta.description))
		.on('meta[property="og:url"]', setContent(canonical))
		.on('link[rel="canonical"]', setHref(canonical));

	const headInjections = [];
	if (meta.robots) {
		headInjections.push(`<meta name="robots" content="${meta.robots.replace(/"/g, '&quot;')}">`);
	}
	if (jsonLd) {
		headInjections.push(`<script type="application/ld+json" data-seo-jsonld="true">${serializeJsonLd(jsonLd)}</script>`);
	}
	if (headInjections.length) {
		const html = headInjections.join('');
		rewriter = rewriter.on('head', { element: (el) => el.append(html, { html: true }) });
	}
	return rewrite(rewriter, response);
}

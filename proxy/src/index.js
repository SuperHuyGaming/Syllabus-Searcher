// Forwards each request to the CloudFront distribution for this hostname and passes
// the visitor's IP (X-Client-Ip) with a shared secret so the API rate-limits uploads
// per visitor instead of per Cloudflare address. Course, professor, and school/dept pages
// also get their own title, description, canonical, and JSON-LD in the HTML (meta.js),
// for link previews and search engines.
import {
	courseFromPath,
	courseJsonLd,
	courseMeta,
	isKnownPath,
	isCrawler,
	pagePath,
	professorFromPath,
	professorJsonLd,
	professorMeta,
	serializeJsonLd,
	staticPageMeta,
} from './meta.js';
import { dispatchScrapes } from './scheduler.js';

const API_TIMEOUT_MS = 1500; // a slow API never holds up the page: it goes out with the generic title
// Crawlers wait longer: a cold course/professor lookup can take 2-3 s, and without it Google sees the generic title.
const CRAWLER_TIMEOUT_MS = 8000;
// Course and professor titles change rarely; Cloudflare keeps each lookup an hour so cold lookups are rare.
const META_CACHE_SECONDS = 3600;

export default {
	async scheduled(controller, env, ctx) {
		ctx.waitUntil(dispatchScrapes(controller.cron, env));
	},

	async fetch(request, env) {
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

		const code = courseFromPath(url.pathname);
		if (code) {
			try {
				const course = await fetchJson(`https://${origin}/api/courses/${encodeURIComponent(code)}`, timeoutMs);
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
				);
				const meta = professorMeta(data?.professor, data?.school || prof.school);
				if (meta) return withMeta(out, meta, site, professorJsonLd(data.professor, data.school || prof.school, site));
			} catch (err) {
				console.error('professor meta', err?.message);
			}
		}

		if (!isKnownPath(url.pathname)) return notFound(out);

		const pageMeta = staticPageMeta(url);
		if (pageMeta) return withMeta(out, pageMeta, site, null);

		// Every other page: point og:url and the canonical link at the page itself, not the home page.
		return withPageUrl(out, `${site}${pagePath(url)}`);
	},
};

async function fetchJson(targetUrl, timeoutMs) {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	try {
		const res = await fetch(targetUrl, {
			signal: controller.signal,
			cf: { cacheTtl: META_CACHE_SECONDS, cacheEverything: true },
		});
		if (!res.ok) return null;
		return await res.json();
	} finally {
		clearTimeout(timer);
	}
}

function rewrite(rewriter, response) {
	const rewritten = rewriter.transform(response);
	const headers = new Headers(rewritten.headers);
	headers.delete('content-length');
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

// Forwards each request to the CloudFront distribution for this hostname and passes
// the visitor's IP (X-Client-Ip) with a shared secret so the API rate-limits uploads
// per visitor instead of per Cloudflare address. Course pages also get their own title and
// description in the HTML (meta.js), for link previews and search engines.
import { courseFromPath, courseMeta, pagePath } from './meta.js';

const API_TIMEOUT_MS = 1500; // a slow API never holds up the page: it goes out with the generic title

export default {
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

		const upstream = new URL(url.pathname + url.search, `https://${origin}`);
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
		const location = out.headers.get('location');
		if (location?.startsWith(`https://${origin}`)) {
			out.headers.set('location', `https://${url.hostname}${location.slice(origin.length + 8)}`);
		}

		if (request.method !== 'GET' || res.status !== 200 || !(out.headers.get('content-type') || '').includes('text/html')) return out;
		const site = `https://${url.hostname}`;
		const code = courseFromPath(url.pathname);
		if (code) {
			try {
				const meta = await courseMetaFor(origin, code);
				if (meta) return withMeta(out, meta, site);
			} catch (err) {
				console.error('course meta', err?.message);
			}
		}
		// Every other page: point og:url and the canonical link at the page itself, not the home page.
		return withPageUrl(out, `${site}${pagePath(url)}`);
	},
};

async function courseMetaFor(origin, code) {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), API_TIMEOUT_MS);
	try {
		const res = await fetch(`https://${origin}/api/courses/${encodeURIComponent(code)}`, {
			signal: controller.signal,
			cf: { cacheTtl: 300, cacheEverything: true },
		});
		if (!res.ok) return null;
		return courseMeta(await res.json());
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

function withPageUrl(response, pageUrl) {
	return rewrite(
		new HTMLRewriter()
			.on('meta[property="og:url"]', { element: (el) => el.setAttribute('content', pageUrl) })
			.on('link[rel="canonical"]', setHref(pageUrl)),
		response,
	);
}

function withMeta(response, meta, site) {
	const canonical = `${site}${meta.canonical}`;
	const setContent = (value) => ({ element: (el) => el.setAttribute('content', value) });
	return rewrite(
		new HTMLRewriter()
			.on('title', { element: (el) => el.setInnerContent(meta.title) })
			.on('meta[name="description"]', setContent(meta.description))
			.on('meta[property="og:title"]', setContent(meta.title))
			.on('meta[property="og:description"]', setContent(meta.description))
			.on('meta[name="twitter:title"]', setContent(meta.title))
			.on('meta[name="twitter:description"]', setContent(meta.description))
			.on('meta[property="og:url"]', setContent(canonical))
			.on('link[rel="canonical"]', setHref(canonical)),
		response,
	);
}

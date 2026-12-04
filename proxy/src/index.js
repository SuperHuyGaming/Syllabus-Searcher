// Forwards each request to the CloudFront distribution for this hostname and passes
// the visitor's IP (X-Client-Ip) with a shared secret so the API rate-limits uploads
// per visitor instead of per Cloudflare address. Course pages also get their own title and
// description in the HTML (meta.js), for link previews and search engines.
import { courseFromPath, courseMeta } from './meta.js';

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
		const res = await fetch(upstream, {
			method: request.method,
			headers,
			body: hasBody ? request.body : undefined,
			redirect: 'manual',
		});

		const out = new Response(res.body, res);
		const location = out.headers.get('location');
		if (location?.startsWith(`https://${origin}`)) {
			out.headers.set('location', `https://${url.hostname}${location.slice(origin.length + 8)}`);
		}

		const code = request.method === 'GET' ? courseFromPath(url.pathname) : null;
		if (!code || res.status !== 200 || !(out.headers.get('content-type') || '').includes('text/html')) return out;
		try {
			const meta = await courseMetaFor(origin, code);
			return meta ? withMeta(out, meta, `https://${url.hostname}`) : out;
		} catch (err) {
			console.error('course meta', err?.message);
			return out;
		}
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

function withMeta(response, meta, site) {
	const canonical = `${site}${meta.canonical}`;
	const setContent = (value) => ({ element: (el) => el.setAttribute('content', value) });
	const rewritten = new HTMLRewriter()
		.on('title', { element: (el) => el.setInnerContent(meta.title) })
		.on('meta[name="description"]', setContent(meta.description))
		.on('meta[property="og:title"]', setContent(meta.title))
		.on('meta[property="og:description"]', setContent(meta.description))
		.on('meta[name="twitter:title"]', setContent(meta.title))
		.on('meta[name="twitter:description"]', setContent(meta.description))
		.on('head', { element: (el) => el.append(`<link rel="canonical" href="${canonical.replace(/"/g, '%22')}" />`, { html: true }) })
		.transform(response);
	const headers = new Headers(rewritten.headers);
	headers.delete('content-length');
	return new Response(rewritten.body, { status: rewritten.status, statusText: rewritten.statusText, headers });
}

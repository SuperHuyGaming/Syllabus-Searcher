// Puts a course's passages in the order a language model thinks answers the question best. The API finds the
// twenty likeliest by keyword; this reads each one next to the question. Runs on Cloudflare's free daily
// allowance. Past it the model answers with an error, never a bill, and visitors get the keyword order.
const MODEL = '@cf/baai/bge-reranker-base';
const TIMEOUT_MS = 2500;
const SHOWN = 10;
// Syllabi change rarely, so a question someone already asked costs neither the model nor the database again.
const KEEP = 'public, max-age=300, s-maxage=3600';

export const isPassages = (pathname) => /^\/api\/courses\/[^/]+\/passages$/.test(pathname);

// One address for the same question however it was typed, and nothing else in it, so the copies kept by
// Cloudflare and CloudFront are shared.
export function questionSearch(params) {
	const q = (params.get('q') || '').trim().replace(/\s+/g, ' ').toLowerCase();
	return `?${new URLSearchParams({ q })}`;
}

// `ask` fetches the API's answer; it is only called when this question has no ordered answer yet.
export async function orderedPassages(url, ask, { ai, cache, ctx } = {}) {
	const kept = await cache?.match(url).catch(() => null);
	if (kept) return kept;
	const res = await rerank(await ask(), ai);
	if (cache && res.headers.get('cache-control') === KEEP) {
		const saved = cache.put(url, res.clone()).catch((err) => console.error('rerank cache', err?.message));
		ctx?.waitUntil(saved);
	}
	return res;
}

export async function rerank(res, ai, timeoutMs = TIMEOUT_MS) {
	if (res.status !== 200 || !ai) return res;
	const body = await res.text();
	const headers = new Headers(res.headers);
	// These describe the answer before it was read here.
	for (const name of ['content-length', 'content-encoding', 'etag']) headers.delete(name);
	const asIs = () => new Response(body, { status: 200, headers });
	const data = await new Response(body).json().catch(() => null);
	const passages = data?.passages;
	if (!Array.isArray(passages)) return asIs();
	const answer = (ordered, more) =>
		new Response(JSON.stringify({ ...data, passages: ordered.slice(0, SHOWN), ...more }), { status: 200, headers });
	if (passages.length < 2) return asIs();

	let timer;
	try {
		const late = new Promise((_, reject) => {
			timer = setTimeout(() => reject(new Error('too slow')), timeoutMs);
		});
		const asked = ai.run(MODEL, { query: data.query, contexts: passages.map(({ text }) => ({ text })) });
		const { response } = await Promise.race([asked, late]);
		const best = [...response].sort((a, b) => b.score - a.score).map(({ id }) => passages[id]).filter(Boolean);
		if (!best.length) return answer(passages);
		const ordered = [...new Set([...best, ...passages])];
		headers.set('cache-control', KEEP);
		return answer(ordered, { reranked: true });
	} catch (err) {
		console.error('rerank', err?.message);
		return answer(passages);
	} finally {
		clearTimeout(timer);
	}
}

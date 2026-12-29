// Puts a course's passages in the order a language model thinks answers the question best. The API finds the
// ten likeliest by keyword; this reads each one next to the question. Runs on Cloudflare's free daily
// allowance. Past it the model answers with an error, never a bill, and visitors get the keyword order.
const MODEL = '@cf/baai/bge-reranker-base';
const TIMEOUT_MS = 2500;

export const isPassages = (pathname) => /^\/api\/courses\/[^/]+\/passages$/.test(pathname);

export async function rerank(res, ai, timeoutMs = TIMEOUT_MS) {
	if (res.status !== 200 || !ai) return res;
	const data = await res.clone().json().catch(() => null);
	const passages = data?.passages;
	if (!Array.isArray(passages) || passages.length < 2) return res;

	let timer;
	try {
		const late = new Promise((_, reject) => {
			timer = setTimeout(() => reject(new Error('too slow')), timeoutMs);
		});
		const asked = ai.run(MODEL, { query: data.query, contexts: passages.map(({ text }) => ({ text })) });
		const { response } = await Promise.race([asked, late]);
		const best = [...response].sort((a, b) => b.score - a.score).map(({ id }) => passages[id]).filter(Boolean);
		if (!best.length) return res;
		const ordered = [...new Set([...best, ...passages])];
		const headers = new Headers(res.headers);
		// These describe the answer before it was changed here.
		for (const name of ['content-length', 'content-encoding', 'etag']) headers.delete(name);
		return new Response(JSON.stringify({ ...data, passages: ordered, reranked: true }), { status: 200, headers });
	} catch (err) {
		console.error('rerank', err?.message);
		return res;
	} finally {
		clearTimeout(timer);
	}
}

// Starts the scrape workflow on a timer. GitHub creates only a few of the runs its own `schedule:`
// asks for (2 of 12 a day in December 2026), while API dispatches start within seconds.
// The token (GH_DISPATCH_TOKEN, a Worker secret) is a fine-grained token for this one repository
// with only "Actions: read and write".

const WORKFLOW_URL =
	'https://api.github.com/repos/SuperHuyGaming/Syllabus-Searcher/actions/workflows/scrape.yml/dispatches';

// Cron (UTC) -> workflow inputs for each run it starts. A dispatched run has no schedule to read,
// so every setting the scheduled run used to infer is passed explicitly.
export const DISPATCHES = {
	// Daily, after the search engines' caps reset at midnight UTC: discover + search.
	'17 5 * * *': [{ environment: 'production', sources: 'discover,search', catalog: 'false', coverage: 'true', ocr: '0' }],
	// Mondays: every source on both sites, OCR, and the production link check.
	'7 9 * * 1': [
		{ environment: 'production', catalog: 'true', coverage: 'true', ocr: '100', check_links: '100' },
		{ environment: 'staging', catalog: 'true', coverage: 'true', ocr: '100', check_links: '0' },
	],
};

export async function dispatchScrapes(cron, env, fetchImpl = fetch) {
	const runs = DISPATCHES[cron] || [];
	if (!runs.length) return 0;
	if (!env.GH_DISPATCH_TOKEN) throw new Error('GH_DISPATCH_TOKEN is not set');
	for (const inputs of runs) {
		const res = await fetchImpl(WORKFLOW_URL, {
			method: 'POST',
			headers: {
				Authorization: `Bearer ${env.GH_DISPATCH_TOKEN}`,
				Accept: 'application/vnd.github+json',
				'X-GitHub-Api-Version': '2022-11-28',
				'User-Agent': 'findmysyllabus-scheduler',
				'Content-Type': 'application/json',
			},
			body: JSON.stringify({ ref: 'main', inputs }),
		});
		if (!res.ok) {
			const text = await res.text().catch(() => '');
			throw new Error(`dispatch ${inputs.environment} failed: ${res.status} ${text.slice(0, 200)}`);
		}
		console.log(`dispatched scrape for ${inputs.environment} (${cron})`);
	}
	return runs.length;
}

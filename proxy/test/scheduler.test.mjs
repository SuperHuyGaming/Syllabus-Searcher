import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DISPATCHES, dispatchScrapes } from '../src/scheduler.js';

const ok = { ok: true, status: 204, text: async () => '' };

test('daily cron dispatches one production discover+search run on main', async () => {
	const calls = [];
	const n = await dispatchScrapes('17 5 * * *', { GH_DISPATCH_TOKEN: 't' }, async (url, init) => {
		calls.push({ url, init });
		return ok;
	});
	assert.equal(n, 1);
	assert.match(calls[0].url, /actions\/workflows\/scrape\.yml\/dispatches$/);
	assert.equal(calls[0].init.headers.Authorization, 'Bearer t');
	const body = JSON.parse(calls[0].init.body);
	assert.equal(body.ref, 'main');
	assert.deepEqual(body.inputs, { environment: 'production', sources: 'discover,search', catalog: 'false', coverage: 'true', ocr: '0' });
});

test('Monday cron dispatches production and staging', async () => {
	const envs = [];
	await dispatchScrapes('7 9 * * 1', { GH_DISPATCH_TOKEN: 't' }, async (_url, init) => {
		envs.push(JSON.parse(init.body).inputs.environment);
		return ok;
	});
	assert.deepEqual(envs, ['production', 'staging']);
});

test('unknown cron does nothing; missing token or a refused dispatch throws', async () => {
	assert.equal(await dispatchScrapes('0 0 * * *', {}, async () => ok), 0);
	await assert.rejects(dispatchScrapes('17 5 * * *', {}, async () => ok), /GH_DISPATCH_TOKEN/);
	await assert.rejects(
		dispatchScrapes('17 5 * * *', { GH_DISPATCH_TOKEN: 't' }, async () => ({ ok: false, status: 403, text: async () => 'no' })),
		/403/,
	);
});

test('wrangler crons match DISPATCHES', () => {
	const config = readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8');
	const crons = JSON.parse(/"crons":\s*(\[[^\]]*\])/.exec(config)[1]);
	assert.deepEqual(crons.sort(), Object.keys(DISPATCHES).sort());
});

test('workflow inputs exist in scrape.yml', () => {
	const wf = readFileSync(new URL('../../.github/workflows/scrape.yml', import.meta.url), 'utf8');
	for (const runs of Object.values(DISPATCHES)) {
		for (const inputs of runs) for (const key of Object.keys(inputs)) assert.match(wf, new RegExp(`^      ${key}:`, 'm'), key);
	}
});

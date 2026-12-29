import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rerank } from '../src/rerank.js';

const body = {
	code: 'CS310',
	query: 'is there a final exam',
	passages: [
		{ fileId: 'a', text: 'Homework is due on Friday.', score: 3 },
		{ fileId: 'b', text: 'The final exam is on May 12.', score: 2 },
		{ fileId: 'c', text: 'Office hours.', score: 1 },
	],
};
const answer = (data, init) => Response.json(data, init);
const files = async (res) => (await res.json()).passages.map((p) => p.fileId);

test('puts the passages in the order of the model', async () => {
	const asked = [];
	const AI = {
		run: async (model, input) => {
			asked.push([model, input]);
			return { response: [{ id: 1, score: 0.9 }, { id: 2, score: 0.2 }, { id: 0, score: 0.1 }] };
		},
	};
	const res = await rerank(answer(body, { headers: { 'cache-control': 'public, max-age=60' } }), AI);
	assert.equal(res.headers.get('cache-control'), 'public, max-age=60');
	const data = await res.json();
	assert.deepEqual(data.passages.map((p) => p.fileId), ['b', 'c', 'a']);
	assert.equal(data.reranked, true);
	assert.equal(asked[0][0], '@cf/baai/bge-reranker-base');
	assert.equal(asked[0][1].query, body.query);
	assert.deepEqual(asked[0][1].contexts, body.passages.map((p) => ({ text: p.text })));
});

test('keeps a passage the model left out, after the ones it scored', async () => {
	const AI = { run: async () => ({ response: [{ id: 2, score: 0.9 }] }) };
	assert.deepEqual(await files(await rerank(answer(body), AI)), ['c', 'a', 'b']);
});

test('keeps the keyword order when the model fails, is slow or answers nonsense', async () => {
	const bad = [
		{ run: async () => { throw new Error('daily limit reached'); } },
		{ run: () => new Promise(() => {}) },
		{ run: async () => ({ response: [{ id: 7, score: 1 }] }) },
		{ run: async () => null },
		undefined,
	];
	for (const AI of bad) {
		const res = await rerank(answer(body), AI, 20);
		assert.equal(res.status, 200);
		assert.deepEqual(await files(res), ['a', 'b', 'c']);
	}
});

test('does not ask the model about an error or a single passage', async () => {
	const AI = { run: async () => assert.fail('asked') };
	assert.equal((await rerank(answer({ error: 'Too short' }, { status: 400 }), AI)).status, 400);
	assert.deepEqual(await files(await rerank(answer({ ...body, passages: body.passages.slice(0, 1) }), AI)), ['a']);
});

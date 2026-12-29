import { test } from 'node:test';
import assert from 'node:assert/strict';
import { orderedPassages, questionSearch, rerank } from '../src/rerank.js';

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
	assert.match(res.headers.get('cache-control'), /s-maxage=3600/);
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

test('the same question typed differently is asked once', async () => {
	const kept = new Map();
	const cache = { match: async (url) => kept.get(url)?.clone(), put: async (url, res) => void kept.set(url, res) };
	let fetched = 0;
	let ran = 0;
	const ai = { run: async () => { ran += 1; return { response: [{ id: 1, score: 1 }] }; } };
	const visit = (search, model = ai) => {
		const url = `https://site/api/courses/CS310/passages${questionSearch(new URLSearchParams(search))}`;
		return orderedPassages(url, async () => { fetched += 1; return answer(body); }, { ai: model, cache });
	};
	assert.deepEqual(await files(await visit('q=Final+Exam')), ['b', 'a', 'c']);
	assert.deepEqual(await files(await visit('q=+final++exam+&x=1')), ['b', 'a', 'c']);
	assert.deepEqual([fetched, ran], [1, 1]);

	// The keyword order is not kept, so the model gets another chance.
	const broken = { run: async () => { throw new Error('daily limit reached'); } };
	await visit('q=late', broken);
	assert.deepEqual(await files(await visit('q=late')), ['b', 'a', 'c']);
	assert.deepEqual([fetched, ran], [3, 2]);
});

test('shows the ten best of all the passages it was given, with or without the model', async () => {
	const passages = Array.from({ length: 20 }, (_, i) => ({ fileId: `f${i}`, text: `Part ${i}` }));
	const reversed = { run: async (_, { contexts }) => ({ response: contexts.map((_, id) => ({ id, score: id })) }) };
	const first = await files(await rerank(answer({ ...body, passages }), reversed));
	assert.deepEqual([first.length, first[0]], [10, 'f19']);
	const broken = { run: async () => { throw new Error('daily limit reached'); } };
	const plain = await files(await rerank(answer({ ...body, passages }), broken));
	assert.deepEqual([plain.length, plain[0]], [10, 'f0']);
});

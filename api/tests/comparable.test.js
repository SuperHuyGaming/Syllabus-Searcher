const { comparable } = require('../src/lib/comparable');

const offering = (code, termKey, name, fileId = `${code}-${termKey}-${name}`) => ({ code, termKey, instructors: [name], fileId });
const read = (weights, more = {}) => ({ provider: 'rules', summary: { grading: weights.map((weight) => ({ item: 'Part', weight })) }, ...more });
const pick = (list, records) => comparable(list, new Map(list.map((o, i) => [o.fileId, records[i]]))).map((o) => o.fileId);

test('asks for the newest unclear syllabus of each professor, in courses with several professors', () => {
  const list = [
    offering('MATH113', '2025-3', 'Lee, A', 'new'),
    offering('MATH113', '2023-3', 'Lee, A', 'old'),
    offering('MATH113', '2024-3', 'Roy, B', 'clear'),
    offering('MATH113', '2024-1', 'Staff', 'nobody'),
    offering('MATH113', '2016-1', 'Diaz, C', 'too-old'),
    offering('CS310', '2025-3', 'Lee, A', 'one-professor'),
  ];
  const unclear = read(['20%', '30%']);
  expect(pick(list, [unclear, unclear, read(['40%', '60%']), unclear, unclear, unclear])).toEqual(['new']);
});

test('leaves syllabi an AI already read, an admin edited, or nobody could read', () => {
  const list = ['A', 'B', 'C', 'D'].map((n) => offering('IT104', '2025-3', `${n}, X`, n));
  expect(pick(list, [read([], { provider: 'gemini' }), read([], { editedAt: '2026-01-01' }), undefined, read([])])).toEqual(['D']);
});

test('undergraduate courses come before graduate and law courses', () => {
  const list = [
    offering('LAW203', '2026-3', 'Lee, A', 'law'),
    offering('LAW203', '2026-3', 'Roy, B', 'law2'),
    offering('CS583', '2026-3', 'Lee, A', 'graduate'),
    offering('CS583', '2026-1', 'Roy, B', 'graduate2'),
    offering('BIOL103', '2022-3', 'Ng, D', 'undergraduate'),
    offering('BIOL103', '2021-3', 'Poe, E', 'undergraduate2'),
  ];
  expect(pick(list, list.map(() => read(['10%']))).slice(0, 2)).toEqual(['undergraduate', 'undergraduate2']);
});

test('courses without a table yet come first, then the newest, and each file once', () => {
  const list = [
    offering('MATH113', '2026-3', 'Lee, A', 'has-table'),
    offering('MATH113', '2025-3', 'Roy, B', 'b'),
    offering('MATH113', '2025-3', 'Diaz, C', 'c'),
    offering('ENGH302', '2024-3', 'Ng, D', 'older'),
    offering('ENGH302', '2025-1', 'Poe, E', 'shared'),
    offering('ENGH303', '2025-1', 'Poe, E', 'shared'),
  ];
  const clear = read(['100%']);
  const unclear = read(['10%']);
  expect(pick(list, [unclear, clear, clear, unclear, unclear, unclear])).toEqual(['shared', 'older', 'has-table']);
});

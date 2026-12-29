const { performance } = require('perf_hooks');
const { STOPWORDS, tokens, chunk, bm25, order, topPassages } = require('../src/lib/passages');

describe('tokens and STOPWORDS', () => {
  test('drops common stopwords, lowercases, and keeps numbers', () => {
    expect(STOPWORDS.has('the')).toBe(true);
    expect(STOPWORDS.has('exam')).toBe(false);
    expect(STOPWORDS.size).toBe(49);
    expect(tokens('The CS 310 Midterm is 20% of your grade!')).toEqual(['cs', '310', 'midterm', '20', 'grad']);
  });

  test('matches common English inflections onto the same stem', () => {
    const stemOf = (word) => tokens(word)[0];

    expect(stemOf('policy')).toBe(stemOf('policies'));
    expect(stemOf('exam')).toBe(stemOf('exams'));
    expect(stemOf('grade')).toBe(stemOf('graded'));
    expect(stemOf('grade')).toBe(stemOf('grading'));
    expect(stemOf('grade')).toBe(stemOf('grades'));
    expect(stemOf('class')).toBe(stemOf('classes'));
    expect(stemOf('quiz')).toBe(stemOf('quizzes'));
    expect(stemOf('study')).toBe(stemOf('studies'));
    expect(stemOf('study')).toBe(stemOf('studied'));
    expect(stemOf('study')).toBe(stemOf('studying'));
    expect(stemOf('submit')).toBe(stemOf('submitted'));
    expect(stemOf('submit')).toBe(stemOf('submitting'));
    expect(stemOf('drop')).toBe(stemOf('dropped'));
    expect(stemOf('pass')).toBe(stemOf('passed'));
    expect(stemOf('pass')).toBe(stemOf('passing'));
  });

  test('does not mangle short words, digits, or non-suffix endings like spring', () => {
    expect(tokens('Spring 2025 CS300 syllabus staff')).toEqual(['spring', '2025', 'cs300', 'syllabus', 'staff']);
  });
});

describe('chunk', () => {
  test('covers the whole text and overlaps adjacent pieces', () => {
    const text = Array.from({ length: 900 }, (_, i) => `word${i}`).join(' ');
    const spans = chunk(text, 500, 100);
    expect(spans[0][0]).toBe(0);
    expect(spans[spans.length - 1][1]).toBe(text.length);
    for (const [a, b] of spans) expect(b - a).toBeLessThanOrEqual(500);
    for (let i = 1; i < spans.length; i++) {
      expect(spans[i - 1][1] - spans[i][0]).toBe(100);
    }
  });

  test('defaults to size 1000 and overlap 200', () => {
    const text = Array.from({ length: 400 }, (_, i) => `term${i}`).join(' ');
    const spans = chunk(text);
    expect(spans.length).toBeGreaterThan(2);
    for (const [a, b] of spans) expect(b - a).toBeLessThanOrEqual(1000);
    for (let i = 1; i < spans.length; i++) {
      expect(spans[i - 1][1] - spans[i][0]).toBe(200);
    }
  });

  test('prefers a line break, then a sentence break, then a space', () => {
    const withNewline = `${'a'.repeat(70)}\n${'b'.repeat(100)}`;
    expect(chunk(withNewline, 100, 0)[0]).toEqual([0, 70]);

    const withSentence = `${'a'.repeat(65)}. ${'b'.repeat(10)} ${'c'.repeat(50)}`;
    expect(chunk(withSentence, 100, 0)[0]).toEqual([0, 66]);

    const withSpace = `${'a'.repeat(70)} ${'b'.repeat(50)}`;
    expect(chunk(withSpace, 100, 0)[0]).toEqual([0, 70]);
  });

  test('handles empty text and refuses invalid overlaps', () => {
    expect(chunk('  \n ')).toEqual([]);
    expect(chunk('')).toEqual([]);
    expect(() => chunk('abc', 10, 10)).toThrow();
    expect(() => chunk('abc', 10, -1)).toThrow();
  });
});

describe('bm25 and order', () => {
  test('prefers the rare word and matches stems', () => {
    const docs = ['the exam is in May', 'exam exam grading', 'attendance policies matter'];
    expect(order(bm25('attendance policy', docs))[0]).toBe(2);
    expect(bm25('zebra', docs)).toEqual([0, 0, 0]);
  });

  test('matches hand-worked BM25 examples', () => {
    // Two 2-word docs; "cat" appears in one: idf = ln(1 + 1.5/1.5) = ln(2), tf = 1 at mean length gives 1.
    const simple = bm25('cat', ['cat dog', 'dog bird']);
    expect(simple[0]).toBeCloseTo(Math.log(2), 10);
    expect(simple[1]).toBe(0);

    // Unequal lengths (2 and 4, mean 3) and tf = 2 with k1 = 1.5, b = 0.75:
    // idf("exam") = ln(1 + 0.5/2.5) = ln(1.2); idf("policy") = ln(2).
    // doc 0: norm = 0.25 + 0.75*(2/3) = 0.75 -> exam: ln(1.2) * (2*2.5)/(2 + 1.5*0.75) = ln(1.2) * 1.6
    // doc 1: norm = 0.25 + 0.75*(4/3) = 1.25 -> (ln(1.2) + ln(2)) * 2.5/(1 + 1.5*1.25) = (ln(1.2)+ln(2)) * 20/23
    const weighted = bm25('exam policy', ['exam exam', 'exam policy late work']);
    expect(weighted[0]).toBeCloseTo(Math.log(1.2) * 1.6, 10);
    expect(weighted[1]).toBeCloseTo((Math.log(1.2) + Math.log(2)) * (20 / 23), 10);
  });

  test('handles empty docs and stopword-only queries without NaN', () => {
    expect(bm25('exam', [])).toEqual([]);
    expect(bm25('the and of', ['exam grading', 'office hours'])).toEqual([0, 0]);
    expect(bm25('exam', ['', '   '])).toEqual([0, 0]);
  });

  test('order puts highest scores first and keeps page order on ties', () => {
    expect(order([1, 3, 2])).toEqual([1, 2, 0]);
    expect(order([2, 2, 2])).toEqual([0, 1, 2]);
    expect(order([0, 5, 5, 1])).toEqual([1, 2, 3, 0]);
    expect(order([])).toEqual([]);
  });
});

describe('topPassages', () => {
  test('ranks pieces across files, trims text, drops zeros, and rounds scores to 2 decimals', () => {
    const docs = [
      {
        fileId: 'f1',
        title: 'Data Structures',
        termKey: '2025-3',
        termLabel: 'Fall 2025',
        section: '001',
        instructors: ['Ada'],
        text: '  Late policy: assignments lose 10% per day.  ',
      },
      {
        fileId: 'f2',
        title: 'Data Structures',
        termKey: '2024-3',
        termLabel: 'Fall 2024',
        section: '002',
        instructors: ['Grace'],
        text: 'Office hours are held in Engineering 4456 on Tuesdays.',
      },
    ];
    const results = topPassages('late policies', docs);
    expect(results).toHaveLength(1);
    expect(results[0]).toEqual({
      fileId: 'f1',
      title: 'Data Structures',
      termKey: '2025-3',
      termLabel: 'Fall 2025',
      section: '001',
      instructors: ['Ada'],
      text: 'Late policy: assignments lose 10% per day.',
      score: Math.round(bm25('late policies', [docs[0].text, docs[1].text])[0] * 100) / 100,
    });
    expect(topPassages('quantum mechanics', docs)).toEqual([]);
    expect(topPassages('late policy', [])).toEqual([]);
  });

  test('a quote never starts inside a word', () => {
    const text = `${'overview '.repeat(120)}The final exam is on May 12. ${'schedule '.repeat(20)}`;
    const [first] = topPassages('final exam', [{ fileId: 'f1', text }], { limit: 1 });
    expect(first.text).toMatch(/^(overview|The) /);
    expect(first.text).toContain('The final exam is on May 12.');
  });

  test('keeps at most perFile pieces per file and respects limit', () => {
    const makeSection = (label) => `${label}: midterm exam grading policy. ${'filler '.repeat(140)}`;
    const docs = [
      { fileId: 'f1', termKey: '2025-3', text: makeSection('One') + makeSection('Two') + makeSection('Three') },
      { fileId: 'f2', termKey: '2024-3', text: makeSection('Four') + makeSection('Five') + makeSection('Six') },
    ];
    const results = topPassages('midterm exam grading', docs, { limit: 3, perFile: 2 });
    expect(results).toHaveLength(3);
    const counts = results.reduce((acc, r) => ({ ...acc, [r.fileId]: (acc[r.fileId] || 0) + 1 }), {});
    expect(counts.f1).toBeLessThanOrEqual(2);
    expect(counts.f2).toBeLessThanOrEqual(2);
  });

  test('skips pieces whose letters and digits match one already kept across terms', () => {
    const reused = 'Late work loses 10% per day, up to three days.';
    const docs = [
      { fileId: 'fall2025', termKey: '2025-3', text: reused },
      // Same letters and digits with different spacing, case, and punctuation.
      { fileId: 'fall2024', termKey: '2024-3', text: 'LATE  WORK: loses\n10% per day — up to three days!' },
      { fileId: 'fall2023', termKey: '2023-3', text: 'Late work is not accepted after the deadline.' },
    ];
    // fall2023 is shorter so it ranks first; fall2025 and fall2024 tie and have identical letters/digits,
    // so only the earlier one (fall2025) is kept.
    const results = topPassages('late work', docs);
    expect(results.map((r) => r.fileId)).toEqual(['fall2023', 'fall2025']);
  });

  test('a skipped duplicate does not use up the second file perFile budget', () => {
    const shared = `Attendance policy: required every lecture. ${'overview '.repeat(120)}`;
    const unique = `Attendance grading: two excused absences allowed. ${'schedule '.repeat(120)}`;
    const docs = [
      { fileId: 'newer', termKey: '2025-3', text: shared },
      { fileId: 'older', termKey: '2024-3', text: `${shared}\n${unique}` },
    ];
    const results = topPassages('attendance policy', docs, { limit: 10, perFile: 1 });
    expect(results.map((r) => r.fileId)).toEqual(['newer', 'older']);
    expect(results[1].text).toContain('excused absences');
  });

  test('ranks 40 syllabi of 30,000 characters well under 300 ms', () => {
    const baseWords = [
      'students', 'expected', 'attend', 'lecture', 'complete', 'programming', 'assignments', 'grading',
      'midterm', 'final', 'exams', 'projects', 'recursion', 'trees', 'graphs', 'sorting', 'algorithms',
      'office', 'hours', 'building', 'tuesday', 'thursday', 'homework', 'quizzes', 'attendance', 'honor',
      'code', 'academic', 'integrity', 'textbook', 'required', 'schedule', 'readings', 'labs', 'sections',
    ];
    // Give each syllabus varied words so stemming is exercised across thousands of distinct tokens.
    const docs = Array.from({ length: 40 }, (_, i) => {
      const sentences = [];
      let len = 0;
      let line = 0;
      while (len < 30000) {
        const s = `${baseWords[(i + line) % baseWords.length]} topic${(i * 97 + line) % 500} ` +
          `${baseWords[(i * 3 + line) % baseWords.length]} week${(line % 15) + 1} ` +
          `reading${(i * 31 + line) % 300} exercises and discussions in class.\n`;
        sentences.push(s);
        len += s.length;
        line++;
      }
      const needle = i % 5 === 0 ? `Late policy for section ${i}: submissions lose ${10 + i}% per day.\n` : '';
      return { fileId: `file-${i}`, termKey: `2025-${(i % 3) + 1}`, text: `${sentences.join('').slice(0, 30000 - needle.length)}${needle}` };
    });

    const start = performance.now();
    const results = topPassages('what is the late submission policy', docs);
    const elapsedMs = performance.now() - start;

    expect(results.length).toBeGreaterThan(0);
    expect(results.length).toBeLessThanOrEqual(20);
    expect(results[0].text).toContain('Late policy');
    expect(elapsedMs).toBeLessThan(300);
  });
});

const { createSearch, snippet, terms, schoolFilter } = require('../src/repos/search');

describe('search helpers', () => {
  test('terms keep phrases and drop negations and tiny words', () => {
    expect(terms('"data structures" -java a python')).toEqual(['data structures', 'python']);
  });

  test('snippet matches whole words and phrases, not parts of words', () => {
    const text = `The related work section comes first. ${'filler '.repeat(60)}Late policy: 10% off per day.`;
    expect(snippet(text, ['late policy'])).toContain('Late policy: 10%');
    expect(snippet(text, ['late'])).toContain('Late policy');
  });

  test('snippet centers on the first match', () => {
    const text = `${'intro '.repeat(100)}We will use Python 3 for every assignment. ${'outro '.repeat(100)}`;
    const result = snippet(text, ['python']);
    expect(result).toContain('Python 3');
    expect(result.startsWith('…')).toBe(true);
    expect(result.endsWith('…')).toBe(true);
    expect(result.length).toBeLessThanOrEqual(245);
  });

  test('snippet falls back to the word stem', () => {
    expect(snippet('Students learn programming in C.', ['programs'])).toContain('programming');
  });

  test('snippet starts at the top when nothing matches', () => {
    expect(snippet('Course overview and goals', ['zzz'])).toBe('Course overview and goals');
  });
});

describe('search per school', () => {
  test('GMU means codes without a school prefix', () => {
    const { codes } = schoolFilter('gmu');
    expect(codes.$not.test('CS310')).toBe(false);
    expect(codes.$not.test('unc:COMP110')).toBe(true);
  });

  test('other schools match their prefix', () => {
    expect(schoolFilter('unc')).toEqual({ codes: { $regex: '^unc:' } });
  });
});

describe('special-topics in search', () => {
  test('search returns topic on matching syllabus results', async () => {
    const col = {
      find: jest.fn(() => ({
        sort: () => ({
          limit: () => ({
            toArray: async () => [
              {
                _id: 'f1',
                codes: ['CS399'],
                title: 'Special Topics in Computer Science',
                topic: 'AI, Technology & Society',
                termKey: '2026-3',
                termLabel: 'Fall 2026',
                section: '001',
                instructors: ['Ada Lovelace'],
                text: 'Exploring AI, Technology & Society in modern computing.',
                score: 3.14159,
              },
            ],
          }),
        }),
      })),
    };
    const search = createSearch({ db: { collection: () => col } });
    const results = await search.search('AI Technology', 'gmu');
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      fileId: 'f1',
      codes: ['CS399'],
      topic: 'AI, Technology & Society',
      termLabel: 'Fall 2026',
    });
  });

  test('refresh keeps topic when present and unsets it when absent', async () => {
    const col = { updateOne: jest.fn().mockResolvedValue(), deleteOne: jest.fn().mockResolvedValue() };
    const search = createSearch({ db: { collection: () => col } });
    await search.refresh('f1', [
      {
        code: 'CS399',
        title: 'Special Topics',
        topic: 'AI, Technology & Society',
        termKey: '2026-3',
        termLabel: 'Fall 2026',
        section: '001',
        instructors: ['Ada'],
      },
    ]);
    expect(col.updateOne).toHaveBeenCalledWith(
      { _id: 'f1' },
      { $set: expect.objectContaining({ topic: 'AI, Technology & Society' }) }
    );

    await search.refresh('f2', [
      {
        code: 'CS310',
        title: 'Data Structures',
        termKey: '2026-3',
        termLabel: 'Fall 2026',
        section: '001',
        instructors: ['Ada'],
      },
    ]);
    expect(col.updateOne).toHaveBeenCalledWith(
      { _id: 'f2' },
      { $set: expect.not.objectContaining({ topic: expect.anything() }), $unset: { topic: '' } }
    );
  });
});

describe('codesForFile', () => {
  test('reads only the codes field for the file, and returns [] when absent', async () => {
    const col = {
      findOne: jest
        .fn()
        .mockResolvedValueOnce({ _id: 'f1', codes: ['CS310', 'CS321'] })
        .mockResolvedValueOnce(null),
    };
    const search = createSearch({ db: { collection: () => col } });
    expect(await search.codesForFile('f1')).toEqual(['CS310', 'CS321']);
    expect(col.findOne).toHaveBeenCalledWith({ _id: 'f1' }, { projection: { codes: 1 } });
    expect(await search.codesForFile('missing')).toEqual([]);
  });
});

describe('courseTexts', () => {
  function mockFind(docs) {
    const toArray = jest.fn(async () => docs);
    const limit = jest.fn(() => ({ toArray }));
    const sort = jest.fn(() => ({ limit }));
    const find = jest.fn(() => ({ sort }));
    return { col: { find }, find, sort, limit, toArray };
  }

  test('fetches newest syllabi first, projects only passage fields, and drops empty text', async () => {
    const { col, find, sort, limit } = mockFind([
      {
        _id: 'f2',
        codes: ['CS310'],
        title: 'Data Structures',
        topic: 'Extra Field',
        termKey: '2026-3',
        termLabel: 'Fall 2026',
        section: '001',
        instructors: ['Ada Lovelace'],
        text: 'Late work loses 10% per day.',
      },
      { _id: 'f3', codes: ['CS310'], title: 'Data Structures', termKey: '2025-3', text: '' },
      { _id: 'f4', codes: ['CS310'], title: 'Data Structures', termKey: '2025-1', text: '   \n\t  ' },
      { _id: 'f5', codes: ['CS310'], title: 'Data Structures', termKey: '2024-3' },
    ]);
    const search = createSearch({ db: { collection: () => col } });
    const docs = await search.courseTexts('CS310');

    expect(find).toHaveBeenCalledWith(
      { codes: 'CS310', text: { $type: 'string', $ne: '' } },
      { projection: { title: 1, termKey: 1, termLabel: 1, section: 1, instructors: 1, text: 1 } }
    );
    expect(sort).toHaveBeenCalledWith({ termKey: -1 });
    expect(limit).toHaveBeenCalledWith(20);

    // The next question about the same course doesn't read the texts again, until they may have changed.
    await search.courseTexts('CS310');
    expect(find).toHaveBeenCalledTimes(1);
    const later = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 6 * 60 * 1000);
    await search.courseTexts('CS310');
    later.mockRestore();
    expect(find).toHaveBeenCalledTimes(2);
    expect(docs).toEqual([
      {
        fileId: 'f2',
        title: 'Data Structures',
        termKey: '2026-3',
        termLabel: 'Fall 2026',
        section: '001',
        instructors: ['Ada Lovelace'],
        text: 'Late work loses 10% per day.',
      },
    ]);
  });

  test('honors a custom limit and prefixed school codes', async () => {
    const { col, find, limit } = mockFind([]);
    const search = createSearch({ textDb: { collection: () => col } });
    expect(await search.courseTexts('unc:COMP110', { limit: 15 })).toEqual([]);
    expect(find).toHaveBeenCalledWith(
      expect.objectContaining({ codes: 'unc:COMP110' }),
      expect.any(Object)
    );
    expect(limit).toHaveBeenCalledWith(15);
  });
});

describe('text cluster selection', () => {
  function makeCollection(docs = []) {
    return {
      find: jest.fn(() => ({
        sort: () => ({
          limit: () => ({
            toArray: async () => docs,
          }),
        }),
      })),
      findOne: jest.fn(async ({ _id }) => docs.find((d) => d._id === _id) || null),
      updateOne: jest.fn().mockResolvedValue(),
      deleteOne: jest.fn().mockResolvedValue(),
    };
  }

  function loadSearchWithConfig(configOverrides) {
    let searchMod;
    const mainCol = makeCollection([{ _id: 'm1', codes: ['CS112'], text: 'Main syllabus', score: 1 }]);
    const poolCol = makeCollection([
      {
        _id: 'p1',
        codes: ['CS310'],
        title: 'Data Structures',
        termKey: '2026-3',
        termLabel: 'Fall 2026',
        section: '001',
        instructors: ['Ada'],
        text: 'Cluster 2 syllabus text',
        score: 2,
      },
    ]);
    const mainDb = { collection: jest.fn(() => mainCol) };
    const poolDb = { collection: jest.fn(() => poolCol) };
    const getDb = jest.fn(async () => mainDb);
    const connect = jest.fn(async () => poolDb);

    jest.isolateModules(() => {
      jest.doMock('../src/config', () => ({
        mongoDb: 'syllabus_searcher',
        mongoUri: 'mongodb://main',
        mongoPoolUris: [],
        textCluster: 1,
        ...configOverrides,
      }));
      jest.doMock('../src/repos/files', () => ({ getDb, connect }));
      searchMod = require('../src/repos/search');
    });

    return { searchMod, getDb, connect, mainDb, poolDb, mainCol, poolCol };
  }

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('uses main database by default (TEXT_CLUSTER=1)', async () => {
    const { searchMod, getDb, connect, mainDb } = loadSearchWithConfig({
      textCluster: 1,
      mongoPoolUris: ['mongodb://cluster2'],
    });
    const search = searchMod.createSearch();
    const results = await search.search('Main', 'gmu');
    expect(getDb).toHaveBeenCalledTimes(1);
    expect(connect).not.toHaveBeenCalled();
    expect(mainDb.collection).toHaveBeenCalledWith('syllabus_text');
    expect(results[0].fileId).toBe('m1');
  });

  test('connects to matching pool URI when TEXT_CLUSTER=2', async () => {
    const { searchMod, getDb, connect, poolDb, poolCol } = loadSearchWithConfig({
      textCluster: 2,
      mongoPoolUris: ['mongodb://cluster2', 'mongodb://cluster3'],
    });
    const search = searchMod.createSearch();
    const results = await search.search('Cluster', 'gmu');
    expect(connect).toHaveBeenCalledWith('mongodb://cluster2');
    expect(getDb).not.toHaveBeenCalled();
    expect(poolDb.collection).toHaveBeenCalledWith('syllabus_text');
    expect(results[0].fileId).toBe('p1');

    expect(await search.codesForFile('p1')).toEqual(['CS310']);
    await search.refresh('p1', []);
    expect(poolCol.deleteOne).toHaveBeenCalledWith({ _id: 'p1' });
  });

  test('falls back to main database and warns once when TEXT_CLUSTER URI is missing', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const { searchMod, getDb, connect } = loadSearchWithConfig({
      textCluster: 2,
      mongoPoolUris: [],
    });
    const search = searchMod.createSearch();

    expect((await search.search('Main', 'gmu'))[0].fileId).toBe('m1');
    expect(await search.codesForFile('m1')).toEqual(['CS112']);
    expect(getDb).toHaveBeenCalledTimes(2);
    expect(connect).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toMatch(/TEXT_CLUSTER=2/);
  });

  test('falls back to main database and warns once for invalid TEXT_CLUSTER', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const { searchMod, getDb, connect } = loadSearchWithConfig({
      textCluster: 0,
      mongoPoolUris: ['mongodb://cluster2'],
    });
    const search = searchMod.createSearch();

    await search.search('Main', 'gmu');
    await search.codesForFile('m1');
    expect(getDb).toHaveBeenCalledTimes(2);
    expect(connect).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  test('filters by course code when course option is passed', async () => {
    const col = {
      find: jest.fn(() => ({
        sort: () => ({
          limit: () => ({
            toArray: async () => [],
          }),
        }),
      })),
    };
    const { createSearch: makeSearch } = require('../src/repos/search');
    const search = makeSearch({ db: { collection: () => col } });
    await search.search('Python', 'gmu', { course: 'CS310' });
    expect(col.find).toHaveBeenCalledWith(
      expect.objectContaining({ $text: { $search: 'Python' }, codes: 'CS310' }),
      expect.any(Object)
    );
  });
});

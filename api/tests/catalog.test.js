const { createCatalog } = require('../src/repos/catalog');
const { createOfferingsSnapshot } = require('../src/repos/offeringssnapshot');
const { fakeMongo } = require('./helpers/fakemongo');

const record = (id) => ({ PK: 'SUMMARY', SK: id, summary: { overview: `About ${id}` }, provider: 'Gemini' });

// A fake DynamoDB client that answers by command name.
function fakeClient(answer) {
  return { send: jest.fn(async (command) => answer(command.constructor.name, command.input)) };
}

describe('summaries in the catalog', () => {
  test('reads summaries in batches and asks again for keys DynamoDB skipped', async () => {
    let calls = 0;
    const client = fakeClient((name, input) => {
      const keys = input.RequestItems.T.Keys;
      calls += 1;
      // The first answer leaves the last key unread, like a busy table can.
      if (calls === 1) {
        return { Responses: { T: keys.slice(0, -1).map((k) => record(k.SK)) }, UnprocessedKeys: { T: { Keys: keys.slice(-1) } } };
      }
      return { Responses: { T: keys.map((k) => record(k.SK)) } };
    });
    const catalog = createCatalog({ client, tableName: 'T' });
    const found = await catalog.getSummaries(['a', 'b', 'a', undefined]);
    expect(client.send).toHaveBeenCalledTimes(2);
    expect(client.send.mock.calls[0][0].input.RequestItems.T.Keys).toEqual([
      { PK: 'SUMMARY', SK: 'a' },
      { PK: 'SUMMARY', SK: 'b' },
    ]);
    expect([...found.keys()]).toEqual(['a', 'b']);
    expect(found.get('b')).toEqual(expect.objectContaining({ summary: { overview: 'About b' }, provider: 'Gemini' }));
    expect(found.get('b')).not.toHaveProperty('PK');
  });

  test('asks for at most 100 keys at a time, and nothing for no files', async () => {
    const client = fakeClient((name, input) => ({ Responses: { T: input.RequestItems.T.Keys.map((k) => record(k.SK)) } }));
    const catalog = createCatalog({ client, tableName: 'T' });
    expect((await catalog.getSummaries([])).size).toBe(0);
    expect(client.send).not.toHaveBeenCalled();
    const ids = Array.from({ length: 150 }, (_, i) => `f${i}`);
    expect((await catalog.getSummaries(ids)).size).toBe(150);
    expect(client.send.mock.calls.map((c) => c[0].input.RequestItems.T.Keys.length)).toEqual([100, 50]);
  });

  test('a course lists each offering with its file’s summary', async () => {
    const client = fakeClient((name) => {
      if (name === 'QueryCommand') {
        return {
          Items: [
            { SK: 'META', title: 'Data Structures' },
            {
              SK: 'TERM#2024-3#SEC#001#a',
              termKey: '2024-3',
              section: '001',
              instructors: ['Ada'],
              fileId: 'a',
              source: 'gmu-cs',
              sourceUrl: 'https://cs.gmu.edu/media/syllabi/Fall2024/CS_310.pdf',
              createdAt: '2026-03-10T12:00:00Z',
            },
            { SK: 'TERM#2024-3#SEC#002#b', termKey: '2024-3', section: '002', instructors: ['Bo'], fileId: 'b' },
          ],
        };
      }
      return { Responses: { T: [record('a')] } };
    });
    const course = await createCatalog({ client, tableName: 'T' }).getCourse('CS310');
    expect(course.offerings[0].summary.summary.overview).toBe('About a');
    expect(course.offerings[0].sourceUrl).toBe('https://cs.gmu.edu/media/syllabi/Fall2024/CS_310.pdf');
    expect(course.offerings[0].createdAt).toBe('2026-03-10T12:00:00Z');
    expect(course.offerings[1].summary).toBeNull();
    expect(course.offerings[1]).not.toHaveProperty('sourceUrl');
    expect(course.rollup).toBeNull();
  });

  test('a course includes its rollup when there is one', async () => {
    const client = fakeClient((name, input) => {
      if (name === 'QueryCommand') return { Items: [{ SK: 'META', title: 'Data Structures' }] };
      if (name === 'GetCommand' && input.Key.PK === 'ROLLUP' && input.Key.SK === 'CS310') {
        return { Item: { PK: 'ROLLUP', SK: 'CS310', rollup: { overview: 'Usually trees.' }, provider: 'Gemini', fileIds: ['a', 'b'] } };
      }
      return {};
    });
    const course = await createCatalog({ client, tableName: 'T' }).getCourse('CS310');
    expect(course.rollup).toEqual(expect.objectContaining({ rollup: { overview: 'Usually trees.' }, provider: 'Gemini', fileIds: ['a', 'b'] }));
    expect(course.rollup).not.toHaveProperty('PK');
  });

  test('a course includes topic on special-topics offerings and omits it when absent', async () => {
    const client = fakeClient((name) => {
      if (name === 'QueryCommand') {
        return {
          Items: [
            { SK: 'META', title: 'Special Topics in Computer Science' },
            {
              SK: 'TERM#2026-3#SEC#001#a',
              termKey: '2026-3',
              termLabel: 'Fall 2026',
              section: '001',
              instructors: ['Ada'],
              topic: 'AI, Technology & Society',
              fileId: 'a',
              source: 'gmu-cs',
            },
            {
              SK: 'TERM#2025-3#SEC#002#b',
              termKey: '2025-3',
              termLabel: 'Fall 2025',
              section: '002',
              instructors: ['Bo'],
              fileId: 'b',
              source: 'gmu-cs',
            },
          ],
        };
      }
      return { Responses: { T: [] } };
    });
    const course = await createCatalog({ client, tableName: 'T' }).getCourse('CS399');
    expect(course.offerings[0].topic).toBe('AI, Technology & Society');
    expect(course.offerings[1]).not.toHaveProperty('topic');
  });
});

describe('last updated status', () => {
  test('reads both times from one item, and an empty table gives neither', async () => {
    const client = fakeClient((name, input) =>
      input.Key.SK === 'UPDATED' ? { Item: { PK: 'STATUS', SK: 'UPDATED', scrapedAt: 'a', uploadedAt: 'b' } } : {}
    );
    const catalog = createCatalog({ client, tableName: 'T' });
    expect(await catalog.getStatus()).toEqual({ scrapedAt: 'a', uploadedAt: 'b' });
    const empty = createCatalog({ client: fakeClient(() => ({})), tableName: 'T' });
    expect(await empty.getStatus()).toEqual({ scrapedAt: undefined, uploadedAt: undefined });
  });

  test('an approved upload only sets uploadedAt, so the scrape time is kept', async () => {
    const client = fakeClient(() => ({}));
    await createCatalog({ client, tableName: 'T' }).markUploaded();
    const { input } = client.send.mock.calls[0][0];
    expect(client.send.mock.calls[0][0].constructor.name).toBe('UpdateCommand');
    expect(input.Key).toEqual({ PK: 'STATUS', SK: 'UPDATED' });
    expect(input.UpdateExpression).toBe('SET uploadedAt = :now');
  });
});

describe('offerings list cache', () => {
  const offering = (code) => ({ PK: `COURSE#${code}`, SK: `TERM#2025-fall#SEC#001#f-${code}`, code });
  const throttled = () => Object.assign(new Error('Throughput exceeds the current capacity'), { name: 'ProvisionedThroughputExceededException' });

  // A fake client: scans return `rows` (or throw while `fail` is set); everything else succeeds.
  function setup() {
    const state = { rows: [offering('CS310')], fail: false, scans: 0 };
    const client = fakeClient((name) => {
      if (name === 'ScanCommand') {
        state.scans += 1;
        if (state.fail) throw throttled();
        return { Items: state.rows };
      }
      if (name === 'QueryCommand') return { Items: [] };
      if (name === 'UpdateCommand') return { Attributes: { hasSyllabi: true } };
      return {};
    });
    return { state, catalog: createCatalog({ client, tableName: 'T' }) };
  }

  afterEach(() => jest.useRealTimers());

  test('scans once and reuses the list for later and concurrent requests', async () => {
    const { state, catalog } = setup();
    const [a, b] = await Promise.all([catalog.listOfferings(), catalog.listOfferings()]);
    expect(await catalog.listOfferings()).toBe(a);
    expect(b).toBe(a);
    expect(state.scans).toBe(1);
    expect(a.map((o) => o.code)).toEqual(['CS310']);
  });

  test('scans again after the cache expires', async () => {
    jest.useFakeTimers({ now: new Date('2026-11-17T12:00:00Z') });
    const { state, catalog } = setup();
    await catalog.listOfferings();
    jest.setSystemTime(new Date('2026-11-17T12:06:00Z'));
    state.rows = [offering('CS310'), offering('CS367')];
    expect((await catalog.listOfferings()).map((o) => o.code)).toEqual(['CS310', 'CS367']);
    expect(state.scans).toBe(2);
  });

  test('serves the last good list when a refresh is throttled', async () => {
    jest.useFakeTimers({ now: new Date('2026-11-17T12:00:00Z') });
    const { state, catalog } = setup();
    await catalog.listOfferings();
    jest.setSystemTime(new Date('2026-11-17T12:06:00Z'));
    state.fail = true;
    expect((await catalog.listOfferings()).map((o) => o.code)).toEqual(['CS310']);
  });

  test('throws when the first scan is throttled and there is nothing to fall back on', async () => {
    const { state, catalog } = setup();
    state.fail = true;
    await expect(catalog.listOfferings()).rejects.toThrow('Throughput');
    state.fail = false;
    expect((await catalog.listOfferings()).map((o) => o.code)).toEqual(['CS310']);
  });

  test('a write clears the cache so the next request sees it', async () => {
    const { state, catalog } = setup();
    await catalog.listOfferings();
    state.rows = [];
    await catalog.deleteOffering(offering('CS310'));
    expect(await catalog.listOfferings()).toEqual([]);
    expect(state.scans).toBe(2);
  });
});

describe('saved copy of the offerings list', () => {
  const item = (code, instructors = ['Zhu, Ziwei']) => ({
    PK: `COURSE#${code}`,
    SK: `TERM#2025-fall#SEC#001#f-${code}`,
    code,
    termKey: '2025-fall',
    section: '001',
    fileId: `f-${code}`,
    instructors,
  });

  // `table` is what DynamoDB holds; `snapshot` is the saved copy every server shares.
  function setup({ table = [item('CS310')], db = fakeMongo() } = {}) {
    const state = { table, scans: 0, queries: 0 };
    const client = fakeClient(async (name) => {
      if (name === 'ScanCommand') {
        state.scans += 1;
        await state.duringScan?.();
        return { Items: state.table };
      }
      if (name === 'QueryCommand') {
        state.queries += 1;
        return { Items: [] };
      }
      if (name === 'UpdateCommand') return { Attributes: { hasSyllabi: true } };
      return {};
    });
    const snapshot = createOfferingsSnapshot({ db });
    // Each call is a new server with nothing in memory.
    return { state, snapshot, server: () => createCatalog({ client, tableName: 'T', snapshot }) };
  }
  const codes = (list) => list.map((o) => o.code).sort();

  beforeEach(() => jest.useFakeTimers({ now: new Date('2026-12-22T12:00:00Z'), doNotFake: ['nextTick', 'setImmediate'] }));
  afterEach(() => jest.useRealTimers());

  test('a new server uses the saved copy instead of reading the whole table', async () => {
    const { state, server } = setup();
    await server().refreshOfferings();
    expect(await server().listOfferings()).toEqual([
      { code: 'CS310', display: 'CS 310', termKey: '2025-fall', section: '001', fileId: 'f-CS310', instructors: ['Zhu, Ziwei'] },
    ]);
    expect(state.scans).toBe(1);
  });

  test('an admin edit shows on every new server without reading the table again', async () => {
    const { state, server } = setup({ table: [item('CS310'), item('CS367')] });
    await server().refreshOfferings();
    const editing = server();
    await editing.listOfferings();
    await editing.deleteOffering(item('CS310'));
    await editing.updateOffering(item('CS367'), {
      dept: 'CS', code: 'CS368', title: 'Moved', term: { key: '2025-fall', label: 'Fall 2025' }, section: '001', instructors: ['Yu, Craig'],
    });
    await editing.putOffering({
      dept: 'CS', code: 'CS500', title: 'New', term: { key: '2026-1', label: 'Spring 2026' }, section: '002', instructors: ['Staff'], fileId: 'n',
    });
    for (const catalog of [editing, server()]) {
      const list = await catalog.listOfferings();
      expect(codes(list)).toEqual(['CS368', 'CS500']);
      expect(list.find((o) => o.code === 'CS368').instructors).toEqual(['Yu, Craig']);
    }
    expect(state.scans).toBe(1);
  });

  test('an older read never replaces newer topics', async () => {
    const { snapshot } = setup();
    const topics = (tag) => [{ fileId: 'f', summary: { topics: [tag], tools: [] } }];
    await snapshot.save({ at: new Date('2026-12-22T12:00:00Z'), items: [], topics: topics('new') });
    await snapshot.save({ at: new Date('2026-12-22T11:00:00Z'), items: [], topics: topics('old') });
    expect(await snapshot.loadTopics()).toEqual(topics('new'));
    await snapshot.save({ at: new Date('2026-12-22T13:00:00Z'), items: [], topics: topics('newest') });
    expect(await snapshot.loadTopics()).toEqual(topics('newest'));
  });

  test('an edit made while the table is being read is not lost', async () => {
    const { state, server, snapshot } = setup({ table: [item('CS310'), item('CS367')] });
    const readStarted = new Date();
    jest.advanceTimersByTime(5000);
    await server().deleteOffering(item('CS310'));
    jest.advanceTimersByTime(5000);
    // The slow read saw the table before the delete, and saves its list after it.
    const old = state.table.map((o) => ({ key: `${o.PK}|${o.SK}`, offering: { code: o.code } }));
    await snapshot.save({ at: readStarted, items: old });
    expect(codes(await server().listOfferings())).toEqual(['CS367']);
  });

  test('a slow read that finishes last does not replace a newer list', async () => {
    const { server, snapshot } = setup();
    await snapshot.save({ at: new Date('2026-12-22T11:00:00Z'), items: [{ key: 'new', offering: { code: 'CS367' } }] });
    await snapshot.save({ at: new Date('2026-12-22T10:50:00Z'), items: [{ key: 'old', offering: { code: 'CS310' } }] });
    expect(codes(await server().listOfferings())).toEqual(['CS367']);
  });

  test('two servers saving the first list at once keep the newer one', async () => {
    const db = fakeMongo();
    const { server, snapshot } = setup({ db });
    const old = { at: new Date('2026-12-22T10:50:00Z'), items: [{ key: 'old', offering: { code: 'CS310' } }] };
    db.beforeNextInsert(() => snapshot.save(old));
    await snapshot.save({ at: new Date('2026-12-22T11:00:00Z'), items: [{ key: 'new', offering: { code: 'CS367' } }] });
    expect(codes(await server().listOfferings())).toEqual(['CS367']);
  });

  test('a deleted syllabus stays gone for a page that loads while the list is being replaced', async () => {
    const db = fakeMongo();
    const { state, server } = setup({ table: [item('CS310'), item('CS367')], db });
    await server().refreshOfferings();
    jest.advanceTimersByTime(60 * 1000);
    await server().deleteOffering(item('CS310'));
    jest.advanceTimersByTime(60 * 60 * 1000);
    state.table = [item('CS367')];
    db.afterNextRead(() => server().refreshOfferings()); // the refresh lands between the two reads
    expect(codes(await server().listOfferings())).toEqual(['CS367']);
  });

  test('an edit made while a server reads the table for want of a copy shows there too', async () => {
    const { state, server } = setup({ table: [item('CS310'), item('CS367')] });
    state.duringScan = () => server().deleteOffering(item('CS310')); // after the read passed that row
    expect(codes(await server().listOfferings())).toEqual(['CS367']);
  });

  test('a refresh after a scrape shows the new syllabi on every new server', async () => {
    const { state, server } = setup();
    await server().refreshOfferings();
    jest.advanceTimersByTime(60 * 60 * 1000);
    state.table = [item('CS310'), item('CS367')];
    expect(await server().refreshOfferings()).toBe(2);
    expect(codes(await server().listOfferings())).toEqual(['CS310', 'CS367']);
  });

  test('a new server gets the topic tags from the saved copy instead of reading every summary', async () => {
    const summary = { PK: 'SUMMARY', SK: 'f-CS310', summary: { topics: ['Algorithms'], tools: ['Python'] } };
    const { state, server } = setup({ table: [item('CS310'), summary] });
    expect(await server().refreshOfferings()).toBe(1); // summaries aren't offerings
    expect(await server().listSummaries()).toEqual([{ fileId: 'f-CS310', summary: { topics: ['Algorithms'], tools: ['Python'] } }]);
    expect(codes(await server().listOfferings())).toEqual(['CS310']);
    expect([state.scans, state.queries]).toEqual([1, 0]);
  });

  test('reads the summaries when no tags were saved yet', async () => {
    const { state, server } = setup();
    expect(await server().listSummaries()).toEqual([]);
    expect(state.queries).toBe(1);
  });

  test('reads the table when the saved copy cannot be reached', async () => {
    const down = async () => {
      throw new Error('Atlas is down');
    };
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const client = fakeClient((name) => (name === 'ScanCommand' ? { Items: [item('CS310')] } : { Items: [] }));
    const catalog = createCatalog({ client, tableName: 'T', snapshot: { load: down, save: down, record: down } });
    expect(codes(await catalog.listOfferings())).toEqual(['CS310']);
    await catalog.deleteOffering(item('CS310')); // the edit itself is saved
    await expect(catalog.refreshOfferings()).rejects.toThrow('Atlas is down');
    console.error.mockRestore();
  });
});

describe('offeringsForFile', () => {
  test('queries each distinct course partition (with paging) when codes are given and never scans', async () => {
    const calls = [];
    const client = fakeClient((name, input) => {
      calls.push({ name, input });
      if (input.ExpressionAttributeValues[':pk'] === 'COURSE#CS310' && !input.ExclusiveStartKey) {
        return {
          Items: [{ PK: 'COURSE#CS310', SK: 'TERM#2024-3#SEC#001#f1', code: 'CS310', fileId: 'f1' }],
          LastEvaluatedKey: { PK: 'COURSE#CS310', SK: 'TERM#2024-3#SEC#001#f1' },
        };
      }
      if (input.ExpressionAttributeValues[':pk'] === 'COURSE#CS310' && input.ExclusiveStartKey) {
        return {
          Items: [{ PK: 'COURSE#CS310', SK: 'TERM#2025-1#SEC#001#f1', code: 'CS310', fileId: 'f1' }],
        };
      }
      return {
        Items: [{ PK: 'COURSE#CS321', SK: 'TERM#2024-3#SEC#001#f1', code: 'CS321', fileId: 'f1' }],
      };
    });
    const catalog = createCatalog({ client, tableName: 'T' });
    const items = await catalog.offeringsForFile('f1', ['CS310', 'CS321', 'CS310']);
    expect(calls.every((c) => c.name === 'QueryCommand')).toBe(true);
    expect(calls).toHaveLength(3);
    expect(calls[0].input).toMatchObject({
      TableName: 'T',
      KeyConditionExpression: 'PK = :pk AND begins_with(SK, :term)',
      FilterExpression: 'fileId = :file',
      ExpressionAttributeValues: { ':pk': 'COURSE#CS310', ':term': 'TERM#', ':file': 'f1' },
    });
    expect(items.map((i) => `${i.code}:${i.SK}`)).toEqual([
      'CS310:TERM#2024-3#SEC#001#f1',
      'CS310:TERM#2025-1#SEC#001#f1',
      'CS321:TERM#2024-3#SEC#001#f1',
    ]);
  });

  test('falls back to a table scan when codes is empty', async () => {
    const calls = [];
    const client = fakeClient((name, input) => {
      calls.push({ name, input });
      return { Items: [{ PK: 'COURSE#CS310', SK: 'TERM#2024-3#SEC#001#f1', code: 'CS310', fileId: 'f1' }] };
    });
    const catalog = createCatalog({ client, tableName: 'T' });
    const items = await catalog.offeringsForFile('f1', []);
    expect(calls).toHaveLength(1);
    expect(calls[0].name).toBe('ScanCommand');
    expect(calls[0].input).toMatchObject({
      TableName: 'T',
      FilterExpression: 'begins_with(SK, :term) AND fileId = :file',
      ExpressionAttributeValues: { ':term': 'TERM#', ':file': 'f1' },
    });
    expect(items).toHaveLength(1);
  });
});

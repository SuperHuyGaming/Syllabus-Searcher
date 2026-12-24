// Single-table DynamoDB layout. GMU's full catalog (every course, with or without a
// syllabus) is in MongoDB instead (repos/departments.js); this table has the courses
// with syllabi. CS catalog entries from before that move are still here (inCatalog).
//   PK=DEPT#CS        SK=COURSE#CS310                     -> course list for search (hasSyllabi, inCatalog)
//   PK=COURSE#CS310   SK=META                             -> title, plus credits/description/prereqs
//                                                            for older CS entries from the catalog
//   PK=COURSE#CS310   SK=TERM#2022-3#SEC#001#<fileId>     -> one syllabus offering
//   PK=RATE#<ipHash>  SK=<hour>                           -> upload rate limit (TTL)
//   PK=CURATED        SK=<sourceUrl>                      -> scraped file an admin edited or deleted;
//                                                            the scraper leaves it alone from then on
//   PK=SUMMARY        SK=<fileId>                         -> AI summary of one syllabus file. Kept apart
//                                                            from the offering, which the weekly scrape
//                                                            rewrites; a cross-listed file shares one
//   PK=ROLLUP         SK=CS310                            -> AI overview of a course made from its syllabi's
//                                                            summaries (lib/rollup.js)
//   PK=STATUS         SK=UPDATED                          -> scrapedAt (end of the last full scrape, set by
//                                                            the scraper) and uploadedAt (last approved upload)
const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const {
  DynamoDBDocumentClient,
  BatchGetCommand,
  QueryCommand,
  ScanCommand,
  UpdateCommand,
  GetCommand,
  PutCommand,
  DeleteCommand,
} = require('@aws-sdk/lib-dynamodb');
const config = require('../config');
const { displayCourse, deptOf } = require('../lib/terms');

const rollupRecord = ({ rollup, provider, model, generatedAt, fileIds }) => ({
  rollup,
  provider,
  model,
  generatedAt,
  fileIds: fileIds || [],
});

const OFFERINGS_TTL_MS = 5 * 60 * 1000;

// The fields of an offering that listOfferings() returns.
const LISTED_FIELDS = [
  'code', 'title', 'topic', 'termKey', 'termLabel', 'section', 'instructors', 'fileId', 'pdfFileId', 'source',
  'brokenLink', 'brokenLinkStatus', 'brokenLinkCheckedAt',
];
const offeringsOf = ({ items }) => items.map(({ offering }) => offering);
const offeringKey = ({ PK, SK }) => `${PK}|${SK}`;
const listed = (item) =>
  Object.fromEntries([...LISTED_FIELDS.filter((f) => item[f] !== undefined).map((f) => [f, item[f]]), ['display', displayCourse(item.code)]]);

// `snapshot` (repos/offeringssnapshot.js) is the saved copy of the offerings list. Without it,
// listOfferings() always reads the table.
function createCatalog({ client, tableName = config.tableName, snapshot } = {}) {
  const db =
    client ||
    DynamoDBDocumentClient.from(
      // The table is provisioned, so a busy moment (a scrape writing while an admin merges
      // professors) throttles instead of costing money; back off and retry instead of failing.
      new DynamoDBClient({ region: config.region, endpoint: config.dynamoEndpoint, maxAttempts: 10, retryMode: 'adaptive' }),
      { marshallOptions: { removeUndefinedValues: true } }
    );

  async function readAll(Command, params) {
    const items = [];
    let ExclusiveStartKey;
    do {
      const page = await db.send(new Command({ TableName: tableName, ...params, ExclusiveStartKey }));
      items.push(...(page.Items || []));
      ExclusiveStartKey = page.LastEvaluatedKey;
    } while (ExclusiveStartKey);
    return items;
  }
  const queryAll = (params) => readAll(QueryCommand, params);

  // Scanning the whole table (the GMU catalog and the summaries live in it too) takes about 20 s,
  // as long as a request may run. So listOfferings() keeps the list in memory for a few minutes
  // per Lambda instance, and an instance without one loads the saved copy (`snapshot`). Requests
  // that arrive together share one read, and if a refresh is throttled the last good list is served
  // instead of an error. Writes made through this API clear the memory copy.
  let offeringsCache = null; // { at, items }
  let offeringsScan = null;
  let offeringsGeneration = 0; // bumped by writes, so a scan that started before one isn't cached
  let summariesCache = null; // { at, items }
  let summariesScan = null;
  let summariesGeneration = 0;
  const clearOfferings = () => {
    offeringsGeneration += 1;
    offeringsCache = null;
    offeringsScan = null;
  };
  const clearSummaries = () => {
    summariesGeneration += 1;
    summariesCache = null;
    summariesScan = null;
  };
  // One read of the table: the list as [{ key, offering }], and the topic tags of every summary
  // (they come at no extra cost, a scan reads those rows anyway).
  async function scanOfferings() {
    const at = new Date();
    const items = await readAll(ScanCommand, {
      FilterExpression: 'begins_with(SK, :term) OR PK = :summary',
      ExpressionAttributeValues: { ':term': 'TERM#', ':summary': 'SUMMARY' },
      ProjectionExpression: `PK, SK, ${LISTED_FIELDS.map((f) => `#${f}`).join(', ')}, #summary.#topics, #summary.#tools`,
      ExpressionAttributeNames: Object.fromEntries([...LISTED_FIELDS, 'summary', 'topics', 'tools'].map((f) => [`#${f}`, f])),
    });
    const isSummary = (item) => item.PK === 'SUMMARY';
    return {
      at,
      items: items.filter((item) => !isSummary(item)).map((item) => ({ key: offeringKey(item), offering: listed(item) })),
      topics: items.filter((item) => isSummary(item) && item.summary).map(({ SK, summary }) => ({ fileId: SK, summary })),
    };
  }

  const logged = (what) => (err) => {
    console.error(what, err);
    return null;
  };

  // The saved copy, or null when there is none or it can't be read. Only the scrape and deploy
  // workflows replace it (scripts/refresh-offerings.js): Lambda stops running once it has answered,
  // so it couldn't finish a read of the table in the background.
  async function savedOfferings() {
    const saved = snapshot && (await snapshot.load().catch(logged('offerings copy: load')));
    return saved && offeringsOf(saved);
  }

  async function readOfferings() {
    const saved = await savedOfferings();
    if (saved) return saved;
    const copy = await scanOfferings();
    if (!snapshot) return offeringsOf(copy);
    await snapshot.save(copy).catch(logged('offerings copy: save'));
    // Loaded again for the edits made during the read.
    return (await savedOfferings()) || offeringsOf(copy);
  }

  // From the saved copy; reading every whole summary takes about 10 s.
  async function readSummaries() {
    const saved = snapshot && (await snapshot.loadTopics().catch(logged('topics copy: load')));
    if (saved) return saved;
    const items = await queryAll({
      KeyConditionExpression: 'PK = :pk',
      ExpressionAttributeValues: { ':pk': 'SUMMARY' },
      ProjectionExpression: 'SK, summary',
    });
    return items.filter((item) => item.summary).map((item) => ({ fileId: item.SK, summary: item.summary }));
  }

  // Call after a write to the table. The edit is already saved there, so a failure here only
  // means the list shows it later, at the next refresh.
  async function offeringChanged(item, { deleted = false } = {}) {
    if (snapshot) await snapshot.record(offeringKey(item), deleted ? null : listed(item)).catch(logged('offerings copy: record'));
    clearOfferings();
  }

  // Marks a course as having syllabi and sets its title, on both the list entry and the course record.
  // Returns true if the course had no syllabi before.
  async function touchCourse({ dept, code, title, keepTitle }) {
    const titleExpr = keepTitle ? 'title = if_not_exists(title, :title)' : 'title = :title';
    const now = new Date().toISOString();
    const { Attributes: before } = await db.send(
      new UpdateCommand({
        TableName: tableName,
        Key: { PK: `DEPT#${dept}`, SK: `COURSE#${code}` },
        UpdateExpression: `SET code = :code, ${titleExpr}, hasSyllabi = :yes, updatedAt = :now`,
        ExpressionAttributeValues: { ':code': code, ':title': title, ':yes': true, ':now': now },
        ReturnValues: 'UPDATED_OLD',
      })
    );
    await db.send(
      new UpdateCommand({
        TableName: tableName,
        Key: { PK: `COURSE#${code}`, SK: 'META' },
        UpdateExpression: `SET code = :code, ${titleExpr}, updatedAt = :now`,
        ExpressionAttributeValues: { ':code': code, ':title': title, ':now': now },
      })
    );
    // Old entries have no hasSyllabi flag, but they all had syllabi.
    return !before || before.hasSyllabi === false;
  }

  return {
    // Which of these course codes have syllabi (a Set), for course search results.
    async coursesWithSyllabi(codes) {
      const keys = [...new Set(codes)].map((code) => ({ PK: `DEPT#${deptOf(code)}`, SK: `COURSE#${code}` }));
      const found = new Set();
      for (let i = 0; i < keys.length; i += 100) {
        let batch = keys.slice(i, i + 100);
        for (let tries = 0; batch?.length && tries < 5; tries += 1) {
          const res = await db.send(
            new BatchGetCommand({
              RequestItems: { [tableName]: { Keys: batch, ProjectionExpression: 'code, hasSyllabi' } },
            })
          );
          for (const item of res.Responses?.[tableName] || []) {
            if (item.hasSyllabi !== false) found.add(item.code);
          }
          batch = res.UnprocessedKeys?.[tableName]?.Keys;
        }
      }
      return found;
    },

    // Titles of these courses that have syllabi: Map code -> title. One batch read per 100 codes.
    async titlesWithSyllabi(codes) {
      const keys = [...new Set(codes)].map((code) => ({ PK: `DEPT#${deptOf(code)}`, SK: `COURSE#${code}` }));
      const titles = new Map();
      for (let i = 0; i < keys.length; i += 100) {
        let batch = keys.slice(i, i + 100);
        for (let tries = 0; batch?.length && tries < 5; tries += 1) {
          const res = await db.send(
            new BatchGetCommand({
              RequestItems: {
                [tableName]: { Keys: batch, ProjectionExpression: 'code, #t, hasSyllabi', ExpressionAttributeNames: { '#t': 'title' } },
              },
            })
          );
          for (const item of res.Responses?.[tableName] || []) {
            if (item.hasSyllabi !== false) titles.set(item.code, item.title || '');
          }
          batch = res.UnprocessedKeys?.[tableName]?.Keys;
        }
      }
      return titles;
    },

    async listCourses(dept) {
      const items = await queryAll({
        KeyConditionExpression: 'PK = :pk',
        ExpressionAttributeValues: { ':pk': `DEPT#${dept}` },
      });
      // Entries written before the catalog import have no hasSyllabi flag, but they all had syllabi.
      return items.map(({ code, title, hasSyllabi }) => ({
        code,
        display: displayCourse(code),
        title,
        hasSyllabi: hasSyllabi !== false,
      }));
    },

    async getCourse(code) {
      const items = await queryAll({
        KeyConditionExpression: 'PK = :pk',
        ExpressionAttributeValues: { ':pk': `COURSE#${code}` },
        ScanIndexForward: false,
      });
      const meta = items.find((item) => item.SK === 'META');
      if (!meta) return null;
      const offerings = items
        .filter((item) => item.SK.startsWith('TERM#'))
        .map(
          ({ SK, termKey, termLabel, section, instructors, title, topic, fileId, pdfFileId, contentType, source, sourceUrl, createdAt }) => ({
            id: SK,
            termKey,
            termLabel,
            section,
            instructors,
            title,
            ...(topic && { topic }),
            fileId,
            // HTML syllabi get a PDF copy from the scraper (scraper/syllabus_scraper/pdf.py).
            pdfFileId,
            contentType,
            source,
            ...(sourceUrl && { sourceUrl }),
            ...(createdAt && { createdAt }),
          })
        );
      const [summaries, rollup] = await Promise.all([
        this.getSummaries(offerings.map((o) => o.fileId)),
        this.getRollup(code),
      ]);
      for (const o of offerings) o.summary = summaries.get(o.fileId) || null;
      return {
        code,
        display: displayCourse(code),
        title: meta.title,
        credits: meta.credits || '',
        description: meta.description || '',
        prereqs: meta.prereqs || '',
        rollup,
        offerings,
      };
    },

    // Every offering in the table, for the professor pages (cached, see offeringsCache).
    async listOfferings() {
      if (offeringsCache && Date.now() - offeringsCache.at < OFFERINGS_TTL_MS) return offeringsCache.items;
      if (!offeringsScan) {
        const stale = offeringsCache;
        const generation = offeringsGeneration;
        const scan = readOfferings()
          .then((items) => {
            if (generation === offeringsGeneration) offeringsCache = { at: Date.now(), items };
            return items;
          })
          .catch((err) => {
            if (stale) return stale.items;
            throw err;
          })
          .finally(() => {
            if (offeringsScan === scan) offeringsScan = null;
          });
        offeringsScan = scan;
      }
      return offeringsScan;
    },

    // Reads the table and replaces the saved copy. Run after a scrape (scripts/refresh-offerings.js).
    async refreshOfferings() {
      const copy = await scanOfferings();
      await snapshot.save(copy);
      return copy.items.length;
    },

    async getCourseMeta(code) {
      const { Item } = await db.send(
        new GetCommand({ TableName: tableName, Key: { PK: `COURSE#${code}`, SK: 'META' } })
      );
      return Item || null;
    },

    // Writes the course entries and the offering. Course entries are updated, not replaced,
    // so catalog details survive; an existing title (the catalog's) is kept.
    // Returns { firstSyllabus: true } if the course had no syllabi before.
    async putOffering({ dept, code, title, topic, term, section, instructors, fileId, contentType, source, sourceUrl }) {
      clearOfferings();
      const now = new Date().toISOString();
      const firstSyllabus = await touchCourse({ dept, code, title, keepTitle: true });
      const item = {
        PK: `COURSE#${code}`,
        SK: `TERM#${term.key}#SEC#${section}#${fileId}`,
        code,
        title,
        ...(topic && { topic }),
        termKey: term.key,
        termLabel: term.label,
        section,
        instructors,
        fileId,
        contentType,
        source,
        sourceUrl,
        createdAt: now,
      };
      await db.send(new PutCommand({ TableName: tableName, Item: item }));
      await offeringChanged(item);
      return { firstSyllabus };
    },

    async getOffering(code, id) {
      const { Item } = await db.send(new GetCommand({ TableName: tableName, Key: { PK: `COURSE#${code}`, SK: id } }));
      return Item || null;
    },

    // Every offering that points at one file (a cross-listed syllabus has one per course code).
    // When course codes are known, queries those partitions instead of scanning the table.
    async offeringsForFile(fileId, codes = []) {
      const distinct = [...new Set((codes || []).filter(Boolean))];
      if (distinct.length > 0) {
        const groups = await Promise.all(
          distinct.map((code) =>
            queryAll({
              KeyConditionExpression: 'PK = :pk AND begins_with(SK, :term)',
              FilterExpression: 'fileId = :file',
              ExpressionAttributeValues: { ':pk': `COURSE#${code}`, ':term': 'TERM#', ':file': fileId },
            })
          )
        );
        return groups.flat();
      }
      return readAll(ScanCommand, {
        FilterExpression: 'begins_with(SK, :term) AND fileId = :file',
        ExpressionAttributeValues: { ':term': 'TERM#', ':file': fileId },
      });
    },

    // Every offering that lists this exact professor name (full items, for editing).
    async offeringsByInstructor(name) {
      return readAll(ScanCommand, {
        FilterExpression: 'begins_with(SK, :term) AND contains(instructors, :name)',
        ExpressionAttributeValues: { ':term': 'TERM#', ':name': name },
      });
    },

    // The same for several names, with one read of the table.
    async offeringsByInstructors(names) {
      const wanted = new Set(names);
      const offerings = await readAll(ScanCommand, {
        FilterExpression: 'begins_with(SK, :term)',
        ExpressionAttributeValues: { ':term': 'TERM#' },
      });
      return offerings.filter((o) => (o.instructors || []).some((name) => wanted.has(name)));
    },

    // Rewrites an offering with new details. Course, term and section are part of the key,
    // so a change to any of them writes a new item and deletes the old one.
    async updateOffering(old, { dept, code, title, term, section, instructors }) {
      clearOfferings();
      const updated = {
        ...old,
        PK: `COURSE#${code}`,
        SK: `TERM#${term.key}#SEC#${section}#${old.fileId}`,
        code,
        title,
        termKey: term.key,
        termLabel: term.label,
        section,
        instructors,
        updatedAt: new Date().toISOString(),
      };
      if (code !== old.code || !(await this.getCourseMeta(code))) {
        await this.putCourse({ dept, code, title });
      }
      await db.send(new PutCommand({ TableName: tableName, Item: updated }));
      await offeringChanged(updated);
      if (updated.SK !== old.SK || updated.PK !== old.PK) await this.deleteOffering(old);
      return updated;
    },

    // Deletes one offering, and the course itself once it has no syllabi left.
    async deleteOffering(offering) {
      clearOfferings();
      await db.send(new DeleteCommand({ TableName: tableName, Key: { PK: offering.PK, SK: offering.SK } }));
      await offeringChanged(offering, { deleted: true });
      const { Items: left = [] } = await db.send(
        new QueryCommand({
          TableName: tableName,
          KeyConditionExpression: 'PK = :pk AND begins_with(SK, :term)',
          ExpressionAttributeValues: { ':pk': offering.PK, ':term': 'TERM#' },
          Limit: 1,
        })
      );
      if (left.length === 0) {
        const dept = deptOf(offering.code);
        const listKey = { PK: `DEPT#${dept}`, SK: offering.PK };
        const meta = await this.getCourseMeta(offering.code);
        if (meta?.inCatalog) {
          // Catalog courses stay listed, just without syllabi.
          await db.send(
            new UpdateCommand({
              TableName: tableName,
              Key: listKey,
              UpdateExpression: 'SET hasSyllabi = :no',
              ExpressionAttributeValues: { ':no': false },
            })
          );
        } else {
          await db.send(new DeleteCommand({ TableName: tableName, Key: { PK: offering.PK, SK: 'META' } }));
          await db.send(new DeleteCommand({ TableName: tableName, Key: listKey }));
        }
      }
    },

    // Sets a course's title (an admin naming a new course, or renaming one).
    async putCourse({ dept, code, title }) {
      await touchCourse({ dept, code, title, keepTitle: false });
    },

    // Marks a scraped file as fixed by an admin, so the weekly scrape doesn't undo the fix.
    async markCurated(sourceUrl, { action, by }) {
      if (!sourceUrl) return;
      await db.send(
        new PutCommand({
          TableName: tableName,
          Item: { PK: 'CURATED', SK: sourceUrl, action, by, at: new Date().toISOString() },
        })
      );
    },

    // Summaries for these files, as a Map of fileId -> { summary, provider, model, generatedAt, editedBy }.
    async getSummaries(fileIds) {
      const ids = [...new Set(fileIds.filter(Boolean))];
      const found = new Map();
      for (let i = 0; i < ids.length; i += 100) {
        let keys = ids.slice(i, i + 100).map((id) => ({ PK: 'SUMMARY', SK: id }));
        // DynamoDB may hand back some keys unread when it's busy; ask again for those.
        for (let tries = 0; keys?.length && tries < 5; tries += 1) {
          const res = await db.send(new BatchGetCommand({ RequestItems: { [tableName]: { Keys: keys } } }));
          for (const item of res.Responses?.[tableName] || []) {
            const { summary, provider, model, generatedAt, editedBy, editedAt } = item;
            found.set(item.SK, { summary, provider, model, generatedAt, editedBy, editedAt });
          }
          keys = res.UnprocessedKeys?.[tableName]?.Keys;
        }
      }
      return found;
    },

    // Files that already have a summary, so the backfill only sends new ones.
    async summarizedFileIds() {
      const items = await queryAll({
        KeyConditionExpression: 'PK = :pk',
        ExpressionAttributeValues: { ':pk': 'SUMMARY' },
        ProjectionExpression: 'SK',
      });
      return new Set(items.map((item) => item.SK));
    },

    // The topics and tools of each syllabus file, for the topic index.
    async listSummaries() {
      const fresh = summariesCache && Date.now() - summariesCache.at < OFFERINGS_TTL_MS;
      if (fresh) return summariesCache.items;
      if (!summariesScan) {
        const gen = summariesGeneration;
        summariesScan = readSummaries()
          .then((list) => {
            if (gen === summariesGeneration) summariesCache = { at: Date.now(), items: list };
            return list;
          })
          .catch((err) => {
            if (summariesCache) return summariesCache.items;
            throw err;
          })
          .finally(() => {
            summariesScan = null;
          });
      }
      return summariesScan;
    },

    async putSummary(fileId, record) {
      await db.send(new PutCommand({ TableName: tableName, Item: { PK: 'SUMMARY', SK: fileId, ...record } }));
      clearSummaries();
    },

    async deleteSummary(fileId) {
      await db.send(new DeleteCommand({ TableName: tableName, Key: { PK: 'SUMMARY', SK: fileId } }));
      clearSummaries();
    },

    // A course's rollup as { rollup, provider, model, generatedAt, fileIds }, or null.
    async getRollup(code) {
      const { Item } = await db.send(new GetCommand({ TableName: tableName, Key: { PK: 'ROLLUP', SK: code } }));
      return Item ? rollupRecord(Item) : null;
    },

    // Every saved rollup, as a Map of course code -> record, for the backfill.
    async listRollups() {
      const items = await queryAll({ KeyConditionExpression: 'PK = :pk', ExpressionAttributeValues: { ':pk': 'ROLLUP' } });
      return new Map(items.map((item) => [item.SK, rollupRecord(item)]));
    },

    async putRollup(code, record) {
      await db.send(new PutCommand({ TableName: tableName, Item: { PK: 'ROLLUP', SK: code, ...record } }));
    },

    async deleteRollup(code) {
      await db.send(new DeleteCommand({ TableName: tableName, Key: { PK: 'ROLLUP', SK: code } }));
    },

    // When the data last changed, as { scrapedAt, uploadedAt } (either may be missing).
    async getStatus() {
      const { Item } = await db.send(new GetCommand({ TableName: tableName, Key: { PK: 'STATUS', SK: 'UPDATED' } }));
      return { scrapedAt: Item?.scrapedAt, uploadedAt: Item?.uploadedAt };
    },

    // Records that an upload was just approved. The scraper sets scrapedAt on the same item.
    async markUploaded() {
      await db.send(
        new UpdateCommand({
          TableName: tableName,
          Key: { PK: 'STATUS', SK: 'UPDATED' },
          UpdateExpression: 'SET uploadedAt = :now',
          ExpressionAttributeValues: { ':now': new Date().toISOString() },
        })
      );
    },

    // Returns false once the caller has used up its uploads for this hour.
    async hitRateLimit(key, max) {
      const hour = new Date().toISOString().slice(0, 13);
      try {
        await db.send(
          new UpdateCommand({
            TableName: tableName,
            Key: { PK: `RATE#${key}`, SK: hour },
            UpdateExpression: 'ADD hits :one SET expiresAt = :ttl',
            ConditionExpression: 'attribute_not_exists(hits) OR hits < :max',
            ExpressionAttributeValues: {
              ':one': 1,
              ':max': max,
              ':ttl': Math.floor(Date.now() / 1000) + 2 * 3600,
            },
          })
        );
        return true;
      } catch (err) {
        if (err.name === 'ConditionalCheckFailedException') return false;
        throw err;
      }
    },

    async ping() {
      await db.send(new GetCommand({ TableName: tableName, Key: { PK: 'HEALTH', SK: 'HEALTH' } }));
    },
  };
}

module.exports = { createCatalog };

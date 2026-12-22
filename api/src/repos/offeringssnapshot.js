// One saved copy of the offerings list, shared by every Lambda instance. Reading the whole
// DynamoDB table takes about 20 s, so an instance that starts with an empty memory loads this
// instead (repos/catalog.js, listOfferings).
//
// MongoDB collections (main cluster):
//   offerings_snapshot { _id: 'offerings', at, data }   data = gzipped JSON of the list; at = when
//                                                       the table read behind it started
//                      { _id: 'topics', at, data }      the topic tags of each syllabus file
//   offerings_changes  { _id: <offering key>, at, offering }   edits made since, applied on load
//                                                       (offering is null once deleted)
const { promisify } = require('util');
const zlib = require('zlib');
const { getDb } = require('./files');

const gzip = promisify(zlib.gzip);
const gunzip = promisify(zlib.gunzip);

const ID = 'offerings';
const TOPICS_ID = 'topics';

// An edit made just before the table read started may have been missed by it, so keep those too.
const OVERLAP_MS = 5 * 1000;
const changesSince = (at) => new Date(at.getTime() - OVERLAP_MS);

// The driver returns binary fields as a Binary object, not a Buffer.
const bytes = (data) => (typeof data.value === 'function' ? data.value() : data);

function createOfferingsSnapshot({ db } = {}) {
  const collection = async (name) => (db || (await getDb())).collection(name);

  return {
    // { at: Date, items: [{ key, offering }] }, or null when nothing was saved yet.
    async load() {
      // Edits first: save() drops old edits only after its new list is in place, so an edit missing
      // here is in the list read next.
      const changes = await (await collection('offerings_changes')).find({}).sort({ at: 1 }).toArray();
      const doc = await (await collection('offerings_snapshot')).findOne({ _id: ID });
      if (!doc) return null;
      const byKey = new Map(JSON.parse(await gunzip(bytes(doc.data))).map((item) => [item.key, item]));
      for (const { _id: key, at, offering } of changes) {
        if (at < changesSince(doc.at)) continue;
        if (offering) byKey.set(key, { key, offering });
        else byKey.delete(key);
      }
      return { at: doc.at, items: [...byKey.values()] };
    },

    // [{ fileId, summary: { topics, tools } }], or null when nothing was saved yet. An edited summary
    // shows here after the next refresh.
    async loadTopics() {
      const doc = await (await collection('offerings_snapshot')).findOne({ _id: TOPICS_ID });
      return doc && JSON.parse(await gunzip(bytes(doc.data)));
    },

    // Replaces the copy, unless one from a read that started later is already there.
    async save({ at, items, topics }, { retry = true } = {}) {
      if (topics) {
        await (await collection('offerings_snapshot')).replaceOne({ _id: TOPICS_ID }, { at, data: await gzip(JSON.stringify(topics)) }, { upsert: true });
      }
      const data = await gzip(JSON.stringify(items));
      try {
        await (await collection('offerings_snapshot')).replaceOne({ _id: ID, at: { $lte: at } }, { at, data }, { upsert: true });
      } catch (err) {
        if (err.code !== 11000) throw err;
        // Duplicate key: there is a copy, either a newer one or one inserted this moment. Trying once
        // more replaces the second kind.
        if (retry) await this.save({ at, items }, { retry: false });
        return;
      }
      await (await collection('offerings_changes')).deleteMany({ at: { $lt: changesSince(at) } });
    },

    // Notes an edit made after the copy was saved. offering: null means it was deleted.
    async record(key, offering) {
      await (await collection('offerings_changes')).replaceOne({ _id: key }, { at: new Date(), offering }, { upsert: true });
    },
  };
}

module.exports = { createOfferingsSnapshot };

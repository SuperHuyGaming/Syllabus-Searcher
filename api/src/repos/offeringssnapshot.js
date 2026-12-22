// One saved copy of the offerings list, shared by every Lambda instance. Reading the whole
// DynamoDB table takes about 20 s, so an instance that starts with an empty memory loads this
// instead (repos/catalog.js, listOfferings).
//
// MongoDB collections (main cluster):
//   offerings_snapshot { _id: 'offerings', at, data }   data = gzipped JSON of the list; at = when
//                                                       the table read behind it started
//   offerings_changes  { _id: <offering key>, at, offering }   edits made since, applied on load
//                                                       (offering is null once deleted)
const { promisify } = require('util');
const zlib = require('zlib');
const { getDb } = require('./files');

const gzip = promisify(zlib.gzip);
const gunzip = promisify(zlib.gunzip);

const ID = 'offerings';

// An edit made just before the table read started may have been missed by it, so keep those too.
const OVERLAP_MS = 60 * 1000;
const changesSince = (at) => new Date(at.getTime() - OVERLAP_MS);

// The driver returns binary fields as a Binary object, not a Buffer.
const bytes = (data) => (typeof data.value === 'function' ? data.value() : data);

function createOfferingsSnapshot({ db } = {}) {
  const collection = async (name) => (db || (await getDb())).collection(name);

  return {
    // { at: Date, items: [{ key, offering }] }, or null when nothing was saved yet.
    async load() {
      const doc = await (await collection('offerings_snapshot')).findOne({ _id: ID });
      if (!doc) return null;
      const [json, changes] = await Promise.all([
        gunzip(bytes(doc.data)),
        (await collection('offerings_changes')).find({ at: { $gte: changesSince(doc.at) } }).sort({ at: 1 }).toArray(),
      ]);
      const byKey = new Map(JSON.parse(json).map((item) => [item.key, item]));
      for (const { _id: key, offering } of changes) {
        if (offering) byKey.set(key, { key, offering });
        else byKey.delete(key);
      }
      return { at: doc.at, items: [...byKey.values()] };
    },

    async save({ at, items }) {
      const data = await gzip(JSON.stringify(items));
      try {
        await (await collection('offerings_snapshot')).replaceOne({ _id: ID, at: { $lte: at } }, { at, data }, { upsert: true });
      } catch (err) {
        // Duplicate key: a read that started later has already saved its list. Keep that one.
        if (err.code === 11000) return;
        throw err;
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

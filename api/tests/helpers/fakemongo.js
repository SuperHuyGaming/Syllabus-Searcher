const { BSON } = require('mongodb');

// What a document looks like once stored and read back: a Buffer returns as the driver's Binary, for example.
const stored = (doc) => BSON.deserialize(BSON.serialize(doc));

// A tiny in-memory stand-in for the MongoDB calls repos/offeringssnapshot.js makes.
function fakeMongo() {
  const collections = new Map();
  // One-off callbacks that let a test put another writer in the middle of a call.
  const hooks = { read: null, insert: null };
  const runHook = async (name) => {
    const run = hooks[name];
    hooks[name] = null;
    if (run) await run();
  };
  const read = async (answer) => {
    await runHook('read');
    return answer;
  };
  return {
    // After the next read has got its answer.
    afterNextRead(fn) {
      hooks.read = fn;
    },
    // After the next upsert found nothing to replace, before it inserts.
    beforeNextInsert(fn) {
      hooks.insert = fn;
    },
    collection(name) {
      if (!collections.has(name)) collections.set(name, new Map());
      const docs = collections.get(name);
      const matching = ({ at } = {}) => [...docs.values()].filter((d) => !at || d.at >= at.$gte);
      return {
        findOne: ({ _id }) => read(docs.get(_id) || null),
        find: (query) => ({ sort: () => ({ toArray: () => read(matching(query).sort((a, b) => a.at - b.at)) }) }),
        async replaceOne({ _id, at }, doc) {
          const missing = !docs.has(_id);
          if (missing) await runHook('insert');
          // An upsert that matched nothing inserts, and fails if the _id is taken.
          if (docs.has(_id) && at && (missing || docs.get(_id).at > at.$lte)) {
            throw Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
          }
          docs.set(_id, stored({ _id, ...doc }));
        },
        async deleteMany({ at }) {
          for (const [id, d] of docs) if (d.at < at.$lt) docs.delete(id);
        },
      };
    },
  };
}

module.exports = { fakeMongo };

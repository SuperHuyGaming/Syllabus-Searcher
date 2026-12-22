// A tiny in-memory stand-in for the MongoDB calls repos/offeringssnapshot.js makes.
function fakeMongo() {
  const collections = new Map();
  return {
    collection(name) {
      if (!collections.has(name)) collections.set(name, new Map());
      const docs = collections.get(name);
      return {
        async findOne({ _id }) {
          return docs.get(_id) || null;
        },
        find: ({ at }) => ({
          sort: () => ({ toArray: async () => [...docs.values()].filter((d) => d.at >= at.$gte).sort((a, b) => a.at - b.at) }),
        }),
        async replaceOne({ _id, at }, doc) {
          // An upsert whose other conditions don't match inserts, and the _id is already taken.
          if (at && docs.get(_id)?.at > at.$lte) throw Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
          docs.set(_id, { _id, ...doc });
        },
        async deleteMany({ at }) {
          for (const [id, d] of docs) if (d.at < at.$lt) docs.delete(id);
        },
      };
    },
  };
}

module.exports = { fakeMongo };

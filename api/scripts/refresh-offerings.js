// Reads every offering from the DynamoDB table and replaces the saved copy the API loads
// (src/repos/offeringssnapshot.js), with the topic tags, so no visitor waits ~20 s for that read.
// Only reads the table; it writes the copy to MongoDB.
//
// Uses TABLE_NAME, AWS_REGION, MONGODB_URI and MONGODB_DB like the API. GitHub runs it after
// each scrape and each deploy.
const { createCatalog } = require('../src/repos/catalog');
const { createOfferingsSnapshot } = require('../src/repos/offeringssnapshot');

createCatalog({ snapshot: createOfferingsSnapshot() })
  .refreshOfferings()
  .then(
    (count) => {
      console.log(`Saved the offerings list: ${count} offering(s).`);
      process.exit(0);
    },
    (err) => {
      console.error(err.message);
      process.exit(1);
    }
  );

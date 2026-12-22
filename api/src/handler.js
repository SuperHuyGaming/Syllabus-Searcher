// AWS Lambda entry point, invoked through a Function URL behind CloudFront.
const { createApp } = require('./app');
const { createCatalog } = require('./repos/catalog');
const { createOfferingsSnapshot } = require('./repos/offeringssnapshot');
const { createFiles } = require('./repos/files');
const { createUploads } = require('./repos/uploads');
const { createSearch } = require('./repos/search');
const { createDepartments } = require('./repos/departments');
const { createAnalytics } = require('./repos/analytics');
const { createFeedback } = require('./repos/feedback');

const app = createApp({
  analytics: createAnalytics(),
  feedback: createFeedback(),
  catalog: createCatalog({ snapshot: createOfferingsSnapshot() }),
  files: createFiles(),
  uploads: createUploads(),
  search: createSearch(),
  departments: createDepartments(),
});

exports.handler = (event) => app(event);

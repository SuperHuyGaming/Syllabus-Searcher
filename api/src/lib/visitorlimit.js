const crypto = require('node:crypto');
const config = require('../config');
const { clientIp, HttpError } = require('./http');

// Stops one visitor after `max` calls of a kind in an hour. The address is hashed, so no IP is stored.
async function limitVisitor(catalog, event, kind, max) {
  const ipHash = crypto.createHash('sha256').update(config.ipHashSalt + clientIp(event, config.proxySecret)).digest('hex');
  if (!(await catalog.hitRateLimit(`${kind}:${ipHash}`, max))) {
    throw new HttpError(429, 'Too many in a short time. Try again in an hour.');
  }
}

module.exports = { limitVisitor };

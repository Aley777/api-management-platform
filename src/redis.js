const Redis = require('ioredis');
const config = require('./config');
const logger = require('./logger');

const redis = new Redis(config.redisUrl, {
  maxRetriesPerRequest: 2,
  enableReadyCheck: true,
  retryStrategy: (times) => Math.min(times * 200, 3000),
});

let lastLog = 0;
redis.on('error', (err) => {
  const now = Date.now();
  if (now - lastLog > 5000) {
    lastLog = now;
    logger.error({ err: err.message }, 'redis error');
  }
});

module.exports = redis;

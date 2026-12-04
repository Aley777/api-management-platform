const crypto = require('crypto');

// ak_<10 hex prefix>_<32 chars base64url secret>
const KEY_RE = /^ak_[0-9a-f]{10}_[A-Za-z0-9_-]{32}$/;

const hashKey = (key) => crypto.createHash('sha256').update(key).digest('hex');
const hashToken = hashKey;
const randomToken = (bytes = 48) => crypto.randomBytes(bytes).toString('base64url');

function generateApiKey() {
  const prefix = crypto.randomBytes(5).toString('hex');
  const secret = crypto.randomBytes(24).toString('base64url');
  const key = `ak_${prefix}_${secret}`;
  return { key, prefix, hash: hashKey(key) };
}

module.exports = { KEY_RE, generateApiKey, hashKey, hashToken, randomToken };

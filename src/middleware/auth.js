const jwt = require('jsonwebtoken');
const config = require('../config');
const { AppError } = require('../utils/errors');

function authenticate(req, res, next) {
  const [scheme, token] = (req.headers.authorization || '').split(' ');
  if (scheme !== 'Bearer' || !token) return next(new AppError(401, 'unauthorized', 'Missing bearer token'));
  try {
    const p = jwt.verify(token, config.jwt.accessSecret, { algorithms: ['HS256'] });
    req.user = { id: p.sub, email: p.email, role: p.role };
    return next();
  } catch (err) {
    const expired = err.name === 'TokenExpiredError';
    return next(new AppError(401, expired ? 'token_expired' : 'invalid_token', expired ? 'Access token expired' : 'Invalid access token'));
  }
}

module.exports = { authenticate };

const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { z } = require('zod');
const config = require('../config');
const { query } = require('../db');
const { authenticate } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const { platformLimit } = require('../middleware/platformLimit');
const asyncHandler = require('../utils/asyncHandler');
const { AppError } = require('../utils/errors');
const { hashToken, randomToken } = require('../utils/crypto');

const router = express.Router();
const DUMMY_HASH = bcrypt.hashSync('dummy-password-for-timing', 10);

const registerSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(8).max(72),
  name: z.string().trim().min(1).max(80),
});
const loginSchema = z.object({ email: z.string().trim().toLowerCase().email(), password: z.string().min(1).max(72) });
const refreshSchema = z.object({ refreshToken: z.string().min(20).max(200) });

const publicUser = (u) => ({ id: u.id, email: u.email, name: u.name, role: u.role, createdAt: u.created_at });

async function issueTokens(user, req) {
  const accessToken = jwt.sign({ email: user.email, role: user.role }, config.jwt.accessSecret, {
    subject: user.id, expiresIn: config.jwt.accessTtlSeconds, algorithm: 'HS256',
  });
  const refreshToken = randomToken(48);
  await query(
    `INSERT INTO refresh_tokens (user_id, token_hash, expires_at, user_agent)
     VALUES ($1, $2, now() + make_interval(days => $3::int), $4)`,
    [user.id, hashToken(refreshToken), config.jwt.refreshTtlDays, (req.headers['user-agent'] || '').slice(0, 200)],
  );
  return { accessToken, refreshToken, tokenType: 'Bearer', expiresIn: config.jwt.accessTtlSeconds };
}

router.post('/register', platformLimit({ name: 'register', limit: 5, windowMs: 60_000 * 10 }), validate(registerSchema),
  asyncHandler(async (req, res) => {
    if (!config.allowRegistration) throw new AppError(403, 'registration_disabled', 'Registration is disabled');
    const { email, password, name } = req.valid.body;
    const hash = await bcrypt.hash(password, 12);
    let user;
    try {
      ({ rows: [user] } = await query('INSERT INTO users (email, password_hash, name) VALUES ($1, $2, $3) RETURNING *', [email, hash, name]));
    } catch (err) {
      if (err.code === '23505') throw new AppError(409, 'email_taken', 'An account with this email already exists');
      throw err;
    }
    res.status(201).json({ user: publicUser(user), ...(await issueTokens(user, req)) });
  }));

router.post('/login', platformLimit({ name: 'login-ip', limit: 20 }), validate(loginSchema),
  platformLimit({ name: 'login-email', limit: 5, key: (req) => req.valid.body.email }),
  asyncHandler(async (req, res) => {
    const { email, password } = req.valid.body;
    const { rows: [user] } = await query('SELECT * FROM users WHERE lower(email) = $1', [email]);
    const ok = await bcrypt.compare(password, user ? user.password_hash : DUMMY_HASH);
    if (!user || !ok) throw new AppError(401, 'invalid_credentials', 'Email or password is incorrect');
    res.json({ user: publicUser(user), ...(await issueTokens(user, req)) });
  }));

router.post('/refresh', platformLimit({ name: 'refresh', limit: 30 }), validate(refreshSchema),
  asyncHandler(async (req, res) => {
    const hash = hashToken(req.valid.body.refreshToken);
    const { rows: [row] } = await query('SELECT * FROM refresh_tokens WHERE token_hash = $1', [hash]);
    if (!row) throw new AppError(401, 'invalid_refresh_token', 'Invalid refresh token');
    if (row.revoked_at) {
      // A rotated token was presented again: assume theft and kill every session of this user.
      await query('UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [row.user_id]);
      throw new AppError(401, 'refresh_token_reused', 'Refresh token was already used. Please sign in again');
    }
    if (new Date(row.expires_at) <= new Date()) throw new AppError(401, 'refresh_token_expired', 'Refresh token expired');
    const { rowCount } = await query('UPDATE refresh_tokens SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL', [row.id]);
    if (!rowCount) throw new AppError(401, 'invalid_refresh_token', 'Invalid refresh token');
    const { rows: [user] } = await query('SELECT * FROM users WHERE id = $1', [row.user_id]);
    if (!user) throw new AppError(401, 'invalid_refresh_token', 'Invalid refresh token');
    res.json({ user: publicUser(user), ...(await issueTokens(user, req)) });
  }));

router.post('/logout', validate(refreshSchema), asyncHandler(async (req, res) => {
  await query('UPDATE refresh_tokens SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL', [hashToken(req.valid.body.refreshToken)]);
  res.status(204).end();
}));

router.get('/me', authenticate, asyncHandler(async (req, res) => {
  const { rows: [user] } = await query('SELECT * FROM users WHERE id = $1', [req.user.id]);
  if (!user) throw new AppError(401, 'unauthorized', 'User no longer exists');
  res.json({ user: publicUser(user) });
}));

module.exports = router;

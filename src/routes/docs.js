const path = require('path');
const express = require('express');
const swaggerUiDist = require('swagger-ui-dist');
const config = require('../config');
const { query } = require('../db');
const asyncHandler = require('../utils/asyncHandler');
const { AppError } = require('../utils/errors');
const platformSpec = require('../docs/openapi');
const { buildApiSpec } = require('../docs/openapiBuilder');

const router = express.Router();
const page = path.join(__dirname, '..', '..', 'public', 'docs.html');

router.use('/docs-assets', express.static(swaggerUiDist.getAbsoluteFSPath(), { index: false, maxAge: '7d' }));
router.get('/openapi.json', (req, res) => res.json(platformSpec));
router.get('/docs', (req, res) => res.sendFile(page));
router.get('/docs/:slug', (req, res) => res.sendFile(page));

router.get('/docs/:slug/openapi.json', asyncHandler(async (req, res) => {
  const { rows: [api] } = await query('SELECT * FROM apis WHERE slug = $1 AND is_docs_public = true', [req.params.slug.toLowerCase()]);
  if (!api) throw new AppError(404, 'docs_not_found', 'Documentation not found');
  const { rows } = await query('SELECT * FROM api_endpoints WHERE api_id = $1 ORDER BY path, method', [api.id]);
  res.setHeader('Cache-Control', 'public, max-age=30');
  res.json(buildApiSpec({ api, endpoints: rows, publicUrl: config.publicUrl }));
}));

module.exports = router;

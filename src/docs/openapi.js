// OpenAPI description of the platform's own management API (served at /openapi.json and /docs).
const config = require('../config');

const ref = (n) => ({ $ref: `#/components/schemas/${n}` });
const body = (schema) => ({ required: true, content: { 'application/json': { schema } } });
const ok = (description, schema) => ({ description, ...(schema ? { content: { 'application/json': { schema } } } : {}) });
const errs = { 400: ok('Validation error', ref('Error')), 401: ok('Unauthorized', ref('Error')), 404: ok('Not found', ref('Error')) };
const secured = [{ BearerAuth: [] }];
const idParam = { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } };
const keyIdParam = { name: 'keyId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } };
const endpointIdParam = { name: 'endpointId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } };
const rangeParam = { name: 'range', in: 'query', schema: { type: 'string', enum: ['1h', '24h', '7d', '30d'], default: '24h' } };
const cursorParams = [
  { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 200, default: 50 } },
  { name: 'cursor', in: 'query', description: 'Pass nextCursor from the previous page', schema: { type: 'string' } },
];
const nullableInt = { type: 'integer', nullable: true, minimum: 1 };

const spec = {
  openapi: '3.0.3',
  info: {
    title: 'API Management Platform',
    version: '1.0.0',
    description:
      'Manage APIs, API keys, limits, usage statistics, logs and documentation.\n\n' +
      'Consumers call your APIs through the **gateway**: `{baseUrl}/gateway/{slug}/...` with an `x-api-key` header. ' +
      'The gateway enforces per-key rate limits (sliding window) and daily/monthly quotas, then proxies to your upstream.\n\n' +
      'Management endpoints below use JWT bearer authentication (`/auth/login`).',
  },
  servers: [{ url: `${config.publicUrl}/api/v1` }],
  tags: [{ name: 'Auth' }, { name: 'APIs' }, { name: 'Endpoints' }, { name: 'API keys' }, { name: 'Statistics' }, { name: 'Logs' }],
  components: {
    securitySchemes: { BearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
    schemas: {
      Error: { type: 'object', properties: { error: { type: 'object', properties: { code: { type: 'string' }, message: { type: 'string' }, details: { type: 'array', items: { type: 'object' } } } } } },
      User: { type: 'object', properties: { id: { type: 'string', format: 'uuid' }, email: { type: 'string' }, name: { type: 'string' }, role: { type: 'string' }, createdAt: { type: 'string', format: 'date-time' } } },
      Tokens: { type: 'object', properties: { user: ref('User'), accessToken: { type: 'string' }, refreshToken: { type: 'string' }, tokenType: { type: 'string' }, expiresIn: { type: 'integer' } } },
      ApiInput: {
        type: 'object', required: ['name', 'upstreamUrl'],
        properties: {
          name: { type: 'string' }, slug: { type: 'string', description: 'URL identifier, generated from name if omitted' }, description: { type: 'string' },
          version: { type: 'string', default: '1.0.0' }, upstreamUrl: { type: 'string', example: 'https://api.example.com/v1' },
          rateLimitPerMinute: { type: 'integer', default: 60 }, dailyQuota: nullableInt, monthlyQuota: nullableInt,
          timeoutMs: { type: 'integer', default: 15000 }, isDocsPublic: { type: 'boolean', default: true }, status: { type: 'string', enum: ['active', 'paused'] },
        },
      },
      Api: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid' }, name: { type: 'string' }, slug: { type: 'string' }, description: { type: 'string' }, version: { type: 'string' },
          upstreamUrl: { type: 'string' }, status: { type: 'string' }, rateLimitPerMinute: { type: 'integer' }, dailyQuota: nullableInt, monthlyQuota: nullableInt,
          timeoutMs: { type: 'integer' }, isDocsPublic: { type: 'boolean' }, gatewayUrl: { type: 'string' }, docsUrl: { type: 'string', nullable: true },
          keyCount: { type: 'integer' }, createdAt: { type: 'string', format: 'date-time' }, updatedAt: { type: 'string', format: 'date-time' },
        },
      },
      EndpointInput: {
        type: 'object', required: ['method', 'path'],
        properties: {
          method: { type: 'string', enum: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'] }, path: { type: 'string', example: '/users/{id}' },
          summary: { type: 'string' }, description: { type: 'string' }, tags: { type: 'array', items: { type: 'string' } },
          parameters: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, in: { type: 'string', enum: ['query', 'header', 'path'] }, required: { type: 'boolean' }, description: { type: 'string' }, type: { type: 'string' } } } },
          requestBody: { type: 'object', nullable: true, description: 'JSON Schema of the request body' },
          responses: { type: 'object', description: 'Map of status code to { description, schema }' },
        },
      },
      Endpoint: { allOf: [ref('EndpointInput'), { type: 'object', properties: { id: { type: 'string', format: 'uuid' } } }] },
      KeyInput: {
        type: 'object', required: ['name'],
        properties: { name: { type: 'string' }, rateLimitPerMinute: nullableInt, dailyQuota: nullableInt, monthlyQuota: nullableInt, expiresAt: { type: 'string', format: 'date-time', nullable: true } },
      },
      ApiKey: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid' }, name: { type: 'string' }, prefix: { type: 'string' }, status: { type: 'string', enum: ['active', 'revoked', 'expired'] },
          rateLimitPerMinute: nullableInt, dailyQuota: nullableInt, monthlyQuota: nullableInt, expiresAt: { type: 'string', format: 'date-time', nullable: true },
          lastUsedAt: { type: 'string', format: 'date-time', nullable: true }, createdAt: { type: 'string', format: 'date-time' },
        },
      },
      CreatedKey: { type: 'object', properties: { key: ref('ApiKey'), secret: { type: 'string', description: 'Shown once' }, notice: { type: 'string' } } },
    },
  },
  paths: {
    '/auth/register': { post: { tags: ['Auth'], summary: 'Create an account', requestBody: body({ type: 'object', required: ['email', 'password', 'name'], properties: { email: { type: 'string' }, password: { type: 'string', minLength: 8 }, name: { type: 'string' } } }), responses: { 201: ok('Created', ref('Tokens')), 409: ok('Email taken', ref('Error')), 400: errs[400] } } },
    '/auth/login': { post: { tags: ['Auth'], summary: 'Sign in', requestBody: body({ type: 'object', required: ['email', 'password'], properties: { email: { type: 'string' }, password: { type: 'string' } } }), responses: { 200: ok('Signed in', ref('Tokens')), 401: errs[401], 429: ok('Too many attempts', ref('Error')) } } },
    '/auth/refresh': { post: { tags: ['Auth'], summary: 'Rotate refresh token and get a new access token', requestBody: body({ type: 'object', required: ['refreshToken'], properties: { refreshToken: { type: 'string' } } }), responses: { 200: ok('New tokens', ref('Tokens')), 401: errs[401] } } },
    '/auth/logout': { post: { tags: ['Auth'], summary: 'Revoke a refresh token', requestBody: body({ type: 'object', required: ['refreshToken'], properties: { refreshToken: { type: 'string' } } }), responses: { 204: { description: 'Signed out' } } } },
    '/auth/me': { get: { tags: ['Auth'], summary: 'Current user', security: secured, responses: { 200: ok('User', { type: 'object', properties: { user: ref('User') } }), 401: errs[401] } } },
    '/apis': {
      get: { tags: ['APIs'], summary: 'List your APIs', security: secured, responses: { 200: ok('APIs', { type: 'object', properties: { data: { type: 'array', items: ref('Api') } } }) } },
      post: { tags: ['APIs'], summary: 'Create an API', security: secured, requestBody: body(ref('ApiInput')), responses: { 201: ok('Created', ref('Api')), 400: errs[400], 409: ok('Slug taken', ref('Error')) } },
    },
    '/apis/{id}': {
      parameters: [idParam],
      get: { tags: ['APIs'], summary: 'Get an API', security: secured, responses: { 200: ok('API', ref('Api')), 404: errs[404] } },
      patch: { tags: ['APIs'], summary: 'Update an API (including limits and status)', security: secured, requestBody: body(ref('ApiInput')), responses: { 200: ok('Updated', ref('Api')), 404: errs[404] } },
      delete: { tags: ['APIs'], summary: 'Delete an API with its keys and logs', security: secured, responses: { 204: { description: 'Deleted' }, 404: errs[404] } },
    },
    '/apis/{id}/endpoints': {
      parameters: [idParam],
      get: { tags: ['Endpoints'], summary: 'List documented endpoints', security: secured, responses: { 200: ok('Endpoints', { type: 'object', properties: { data: { type: 'array', items: ref('Endpoint') } } }) } },
      post: { tags: ['Endpoints'], summary: 'Document an endpoint', security: secured, requestBody: body(ref('EndpointInput')), responses: { 201: ok('Created', ref('Endpoint')), 409: ok('Already documented', ref('Error')) } },
    },
    '/apis/{id}/endpoints/{endpointId}': {
      parameters: [idParam, endpointIdParam],
      put: { tags: ['Endpoints'], summary: 'Replace an endpoint definition', security: secured, requestBody: body(ref('EndpointInput')), responses: { 200: ok('Updated', ref('Endpoint')), 404: errs[404] } },
      delete: { tags: ['Endpoints'], summary: 'Remove an endpoint definition', security: secured, responses: { 204: { description: 'Deleted' }, 404: errs[404] } },
    },
    '/apis/{id}/openapi.json': { parameters: [idParam], get: { tags: ['Endpoints'], summary: 'Generated OpenAPI document of an API (owner only)', security: secured, responses: { 200: ok('OpenAPI 3 document', { type: 'object' }) } } },
    '/apis/{id}/keys': {
      parameters: [idParam],
      get: { tags: ['API keys'], summary: 'List keys', security: secured, responses: { 200: ok('Keys', { type: 'object', properties: { data: { type: 'array', items: ref('ApiKey') } } }) } },
      post: { tags: ['API keys'], summary: 'Create a key. The secret is returned once.', security: secured, requestBody: body(ref('KeyInput')), responses: { 201: ok('Created', ref('CreatedKey')) } },
    },
    '/keys/{keyId}': {
      parameters: [keyIdParam],
      patch: { tags: ['API keys'], summary: 'Update name, limits or expiry', security: secured, requestBody: body(ref('KeyInput')), responses: { 200: ok('Updated', ref('ApiKey')) } },
      delete: { tags: ['API keys'], summary: 'Revoke a key', security: secured, responses: { 204: { description: 'Revoked' } } },
    },
    '/keys/{keyId}/rotate': { parameters: [keyIdParam], post: { tags: ['API keys'], summary: 'Replace a key with a new one that has the same limits', security: secured, responses: { 201: ok('Rotated', ref('CreatedKey')) } } },
    '/keys/{keyId}/usage': { parameters: [keyIdParam], get: { tags: ['API keys'], summary: 'Current quota consumption of a key', security: secured, responses: { 200: ok('Usage', { type: 'object' }) } } },
    '/apis/{id}/stats': { parameters: [idParam, rangeParam], get: { tags: ['Statistics'], summary: 'Usage statistics: totals, error rate, latency, time series, top endpoints and keys', security: secured, responses: { 200: ok('Statistics', { type: 'object' }) } } },
    '/stats/overview': { parameters: [rangeParam], get: { tags: ['Statistics'], summary: 'Usage across all of your APIs', security: secured, responses: { 200: ok('Overview', { type: 'object' }) } } },
    '/apis/{id}/logs': {
      parameters: [idParam, ...cursorParams,
        { name: 'status', in: 'query', description: 'Exact code (404) or class (4xx)', schema: { type: 'string' } },
        { name: 'method', in: 'query', schema: { type: 'string' } }, { name: 'keyId', in: 'query', schema: { type: 'string', format: 'uuid' } },
        { name: 'path', in: 'query', description: 'Substring match', schema: { type: 'string' } },
        { name: 'from', in: 'query', schema: { type: 'string', format: 'date-time' } }, { name: 'to', in: 'query', schema: { type: 'string', format: 'date-time' } }],
      get: { tags: ['Logs'], summary: 'Request logs, newest first', security: secured, responses: { 200: ok('Logs', { type: 'object' }) } },
    },
    '/apis/{id}/errors': {
      parameters: [idParam, ...cursorParams, { name: 'source', in: 'query', schema: { type: 'string', enum: ['gateway', 'upstream', 'platform'] } }],
      get: { tags: ['Logs'], summary: 'Error logs (gateway failures and upstream 5xx), newest first', security: secured, responses: { 200: ok('Errors', { type: 'object' }) } },
    },
  },
};

module.exports = spec;

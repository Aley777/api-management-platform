// Pure function: turns an API row + its documented endpoints into an OpenAPI 3 document.
function buildApiSpec({ api, endpoints, publicUrl }) {
  const paths = {};
  for (const e of endpoints) {
    const method = e.method.toLowerCase();
    const params = (e.parameters || []).map((p) => ({
      name: p.name,
      in: p.in,
      required: p.in === 'path' ? true : !!p.required,
      ...(p.description ? { description: p.description } : {}),
      schema: { type: p.type || 'string' },
    }));
    for (const m of e.path.matchAll(/\{([^}]+)\}/g)) {
      if (!params.some((p) => p.in === 'path' && p.name === m[1])) {
        params.push({ name: m[1], in: 'path', required: true, schema: { type: 'string' } });
      }
    }

    const responses = {};
    for (const [code, r] of Object.entries(e.responses || {})) {
      responses[code] = {
        description: r.description || 'Response',
        ...(r.schema ? { content: { 'application/json': { schema: r.schema } } } : {}),
      };
    }
    if (!Object.keys(responses).length) responses['200'] = { description: 'Successful response' };
    responses['401'] = { description: 'Missing, invalid, revoked or expired API key', content: { 'application/json': { schema: { $ref: '#/components/schemas/GatewayError' } } } };
    responses['429'] = {
      description: 'Rate limit or quota exceeded',
      headers: { 'Retry-After': { description: 'Seconds until the request can be retried', schema: { type: 'integer' } } },
      content: { 'application/json': { schema: { $ref: '#/components/schemas/GatewayError' } } },
    };

    const op = {
      operationId: `${method}${e.path.replace(/[^a-zA-Z0-9]+/g, '_')}`,
      summary: e.summary || undefined,
      description: e.description || undefined,
      tags: e.tags && e.tags.length ? e.tags : undefined,
      parameters: params.length ? params : undefined,
      responses,
    };
    if (e.request_body && !['get', 'head', 'delete'].includes(method)) {
      op.requestBody = { required: true, content: { 'application/json': { schema: e.request_body } } };
    }
    (paths[e.path] = paths[e.path] || {})[method] = op;
  }

  const limits = [`${api.rate_limit_per_minute} requests per minute`];
  if (api.daily_quota) limits.push(`${api.daily_quota} requests per day`);
  if (api.monthly_quota) limits.push(`${api.monthly_quota} requests per month`);

  return {
    openapi: '3.0.3',
    info: {
      title: api.name,
      version: api.version,
      description: `${api.description || ''}\n\n**Authentication:** send your API key in the \`x-api-key\` header.\n\n**Default limits:** ${limits.join(', ')}. Individual keys may have different limits.`.trim(),
    },
    servers: [{ url: `${publicUrl}/gateway/${api.slug}` }],
    security: [{ ApiKeyAuth: [] }],
    components: {
      securitySchemes: { ApiKeyAuth: { type: 'apiKey', in: 'header', name: 'x-api-key' } },
      schemas: {
        GatewayError: {
          type: 'object',
          properties: { error: { type: 'object', properties: { code: { type: 'string' }, message: { type: 'string' }, requestId: { type: 'string' } } } },
        },
      },
    },
    paths,
  };
}

module.exports = { buildApiSpec };

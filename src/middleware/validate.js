const { z } = require('zod');

// validate(schema, 'body' | 'query' | 'params') -> parsed data lands in req.valid[source]
const validate = (schema, source = 'body') => (req, res, next) => {
  const result = schema.safeParse(req[source]);
  if (!result.success) return next(result.error);
  req.valid = req.valid || {};
  req.valid[source] = result.data;
  return next();
};

const idParams = z.object({ id: z.string().uuid() });
const keyParams = z.object({ keyId: z.string().uuid() });
const endpointParams = z.object({ id: z.string().uuid(), endpointId: z.string().uuid() });

module.exports = { validate, idParams, keyParams, endpointParams };

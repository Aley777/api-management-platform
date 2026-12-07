# API Management Platform

A self-hosted platform where developers register their APIs, issue API keys, enforce rate limits and usage quotas, and watch usage statistics, request logs and error logs. Documentation for every registered API is generated automatically as OpenAPI + Swagger UI.

**Stack:** Node.js · Express · PostgreSQL · Redis · JWT · Docker · OpenAPI / Swagger

## Live demo

| | |
|---|---|
| **Dashboard** | https://api-management-platform-moq7.onrender.com |
| **Platform API docs (Swagger UI)** | https://api-management-platform-moq7.onrender.com/docs |
| **OpenAPI spec** | https://api-management-platform-moq7.onrender.com/openapi.json |
| **Health / readiness** | [`/health`](https://api-management-platform-moq7.onrender.com/health) · [`/ready`](https://api-management-platform-moq7.onrender.com/ready) |

> The demo runs on a free hosting tier, so the first request after a period of inactivity can take up to a minute while the instance wakes up. Please don't store anything sensitive there.

Quick tour: open the dashboard → create an account → create an API pointing at any public upstream (for example `https://jsonplaceholder.typicode.com`) → create a key → call it through the gateway (see [Usage example](#usage-example)).

## Features

- **API registry.** Create APIs with an upstream URL, version, status (active / paused), timeout and default limits. Each API gets a gateway URL: `/gateway/{slug}`.
- **API keys.** Secrets are shown once and stored only as SHA-256 hashes. Keys can be revoked, rotated and given an expiry date.
- **Rate limiting.** Per-key, per-minute sliding window enforced atomically in Redis (Lua). An API-level default can be overridden per key. Responses carry `X-RateLimit-*` and `Retry-After` headers.
- **Usage quotas.** Daily and monthly quotas per key (UTC). Exceeding one returns `429 quota_exceeded`.
- **Usage statistics.** Totals, error rate, average and p95 latency, time series, top endpoints, status code distribution and most active keys, for 1 h / 24 h / 7 d / 30 d.
- **Request and error logs.** Every gateway request is logged (method, path, status, latency, key, IP, sizes). Gateway failures and upstream 5xx responses go to a separate error log. Filtering, cursor pagination and automatic retention cleanup.
- **Generated documentation.** Describe your endpoints once and get a public OpenAPI 3 document and Swagger UI at `/docs/{slug}`. Docs can be made private.
- **Auth.** JWT access tokens (15 min) plus rotating refresh tokens with reuse detection.
- **Dashboard.** A built-in web UI for everything above.

## How it works

```
Consumer ──x-api-key──▶  /gateway/{slug}/...  ──▶  Upstream API
                          │ 1. validate key        (Redis cache → PostgreSQL)
                          │ 2. rate limit          (sliding window, Redis Lua, atomic)
                          │ 3. daily/monthly quota (Redis Lua, atomic)
                          │ 4. proxy the request   (streaming, timeout, SSRF protection)
                          └ 5. log the request     (in-memory buffer → batched inserts)

Developer ──JWT──▶  /api/v1/...    management API
                    /              dashboard
                    /docs          platform API docs
                    /docs/{slug}   generated docs of a registered API
```

Design notes:

- The gateway is mounted before the body parsers, so request bodies are streamed straight to the upstream.
- Request logs are buffered in memory and flushed in batches, so PostgreSQL is never on the request's critical path.
- API and key lookups are cached in Redis (30 s) and invalidated on change.
- Multiple instances are supported: limits and cache live in Redis, and background jobs take a PostgreSQL advisory lock so only one instance runs them.

## Quick start

### Docker

```bash
docker compose up --build
# Dashboard: http://localhost:3000    Docs: http://localhost:3000/docs
```

`docker-compose.yml` starts the app, PostgreSQL 16 and Redis 7. It sets `ALLOW_PRIVATE_UPSTREAMS=true` for local testing; keep that `false` in production.

### Local development

Requires Node.js 20+, a running PostgreSQL and a running Redis.

```bash
cp .env.example .env     # set DATABASE_URL, REDIS_URL and the JWT secrets
npm install
npm run dev              # migrations run automatically on startup
```

```bash
npm test                 # unit tests
npm run smoke            # end-to-end test against a running server
                         # (start the server with ALLOW_PRIVATE_UPSTREAMS=true)
```

## Usage example

```bash
BASE=https://api-management-platform-moq7.onrender.com   # or http://localhost:3000

# 1) Register (returns accessToken and refreshToken)
TOKEN=$(curl -s $BASE/api/v1/auth/register -H 'content-type: application/json' \
  -d '{"email":"me@example.com","password":"supersecret1","name":"Me"}' | jq -r .accessToken)

# 2) Create an API
API=$(curl -s $BASE/api/v1/apis -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"name":"Todos","upstreamUrl":"https://jsonplaceholder.typicode.com","rateLimitPerMinute":30,"dailyQuota":1000}')
ID=$(echo $API | jq -r .id); SLUG=$(echo $API | jq -r .slug)

# 3) Create an API key (the secret is returned only once)
KEY=$(curl -s $BASE/api/v1/apis/$ID/keys -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"name":"web"}' | jq -r .secret)

# 4) Call the API through the gateway
curl -i $BASE/gateway/$SLUG/todos/1 -H "x-api-key: $KEY"
# → X-RateLimit-Limit: 30, X-RateLimit-Remaining: 29, ...

# 5) Document an endpoint and view the generated docs
curl -s $BASE/api/v1/apis/$ID/endpoints -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"method":"GET","path":"/todos/:id","summary":"Get a todo","responses":{"200":{"description":"OK"}}}'
echo "$BASE/docs/$SLUG"
```

## API overview

All management endpoints live under `/api/v1` and require `Authorization: Bearer <accessToken>` unless noted. The full, interactive reference is at `/docs`.

| Area | Endpoints |
|---|---|
| Auth | `POST /auth/register` · `POST /auth/login` · `POST /auth/refresh` · `POST /auth/logout` · `GET /auth/me` |
| APIs | `GET/POST /apis` · `GET/PATCH/DELETE /apis/:id` |
| Endpoint docs | `GET/POST /apis/:id/endpoints` · `PUT/DELETE /apis/:id/endpoints/:endpointId` · `GET /apis/:id/openapi.json` |
| API keys | `GET/POST /apis/:id/keys` · `PATCH/DELETE /keys/:keyId` · `POST /keys/:keyId/rotate` · `GET /keys/:keyId/usage` |
| Statistics | `GET /apis/:id/stats?range=1h\|24h\|7d\|30d` · `GET /stats/overview` |
| Logs | `GET /apis/:id/logs` (filter by status, method, key, path, time) · `GET /apis/:id/errors` |
| Public | `GET /docs/:slug` · `GET /docs/:slug/openapi.json` · `ANY /gateway/:slug/*` (needs `x-api-key`) |

Gateway error codes: `invalid_api_key`, `key_revoked`, `key_expired`, `rate_limit_exceeded`, `quota_exceeded`, `api_paused`, `upstream_timeout`, `upstream_unreachable`.

## Configuration

| Variable | Default | Description |
|---|---|---|
| `DATABASE_URL` | – | PostgreSQL connection string. **Required in production.** |
| `REDIS_URL` | – | Redis connection string. **Required in production.** |
| `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` | – | At least 32 characters each. The app refuses to start in production without them. |
| `PUBLIC_URL` | `RENDER_EXTERNAL_URL` or `http://localhost:PORT` | Public base URL used in generated docs. Set it on any host other than Render. |
| `PORT` | `3000` | HTTP port. |
| `NODE_ENV` | `development` | Use `production` when deploying. |
| `DATABASE_SSL` | `false` | Set `true` for managed databases that require TLS (for example Neon). |
| `DB_POOL_MAX` | `10` | PostgreSQL pool size. |
| `TRUST_PROXY` | `1` | Number of reverse proxies in front of the app. Per-IP limits depend on it. |
| `CORS_ORIGINS` | empty | Comma-separated origins allowed to call the management API from a browser. |
| `AUTO_MIGRATE` | `true` | Run SQL migrations on startup. |
| `ALLOW_REGISTRATION` | `true` | Set `false` to close sign-ups. |
| `ALLOW_PRIVATE_UPSTREAMS` | `false` | Allow upstreams on private/loopback addresses. Keep `false` in production. |
| `GATEWAY_FAIL_OPEN` | `true` | If Redis is down: `true` lets traffic through, `false` returns 503. |
| `GATEWAY_MAX_BODY_BYTES` | `1048576` | Maximum proxied request body size. |
| `BAD_KEY_LIMIT_PER_MINUTE` | `30` | Failed key attempts allowed per IP per minute. |
| `LOG_RETENTION_DAYS` | `30` | Request and error logs older than this are deleted. |
| `MAX_APIS_PER_USER`, `MAX_KEYS_PER_API` | `20`, `20` | Per-account limits. |
| `LOG_LEVEL` | `info` | Application log level. |

## Deployment

The app is a single Docker container that needs PostgreSQL and Redis. Migrations run on startup.

### Render (Blueprint)

1. Push the repository to GitHub.
2. In Render choose **New → Blueprint** and select the repository. `render.yaml` creates the web service, a PostgreSQL database and a Key Value (Redis-compatible) instance, wires `DATABASE_URL` and `REDIS_URL`, and generates the JWT secrets.
3. Make sure all three services are in the **same region**; Render's internal addresses only resolve inside one region.
4. When the service is live, check `/ready`. It should report both `postgres` and `redis` as `ok`.

Free-tier notes (check the provider's current pricing): free web services sleep when idle, free instance hours are shared across a workspace, and free PostgreSQL databases expire. Use paid plans for production.

### Other hosts (for example Neon + external Redis)

Any host that can run a Dockerfile works. Provide the environment variables from the table above, at minimum:

```
NODE_ENV=production
DATABASE_URL=...        # PostgreSQL
DATABASE_SSL=true       # for TLS-only providers
REDIS_URL=...           # Redis
JWT_ACCESS_SECRET=...   # openssl rand -hex 48
JWT_REFRESH_SECRET=...
PUBLIC_URL=https://your-app-url
```

When using Neon, use the **direct** (non-pooled) connection string. The app uses PostgreSQL advisory locks for migrations and the retention job, and those are not reliable behind a transaction-mode connection pooler.

### Why not Vercel?

The gateway relies on long-lived streaming proxy connections, persistent PostgreSQL/Redis connections and an in-memory log buffer. None of these fit the serverless function model. Host the backend on a container platform; a separate frontend could still live on Vercel (use `CORS_ORIGINS`).

## Security

- API key secrets are never stored, only SHA-256 hashes. Failed key attempts are rate limited per IP.
- Upstream URLs are validated against private, loopback and cloud-metadata addresses when an API is saved **and at connection time** (protection against DNS rebinding). Redirects are not followed.
- The gateway rejects path traversal, caps request body size and never forwards the `x-api-key` header upstream.
- Login, registration and the management API are rate limited through Redis. Passwords use bcrypt (cost 12).
- Refresh tokens rotate on every use. Presenting an already-used token revokes all of that user's sessions.
- Responses are served with Helmet security headers and a strict Content-Security-Policy.

## Project structure

```
src/
  app.js, server.js, config.js, db.js, redis.js, migrate.js
  gateway/gateway.js          proxy, key check, rate limit, quota, logging
  routes/                     auth, apis (+ endpoint docs), keys, stats, logs, docs
  services/                   rateLimiter, quota, cache, requestLogger
  middleware/                 auth, validate, platformLimit, errorHandler
  docs/                       platform OpenAPI spec and per-API spec builder
  jobs/retention.js           log retention cleanup
  utils/                      crypto, slug, sql, ssrf, errors
migrations/                   SQL migrations (applied in order on startup)
public/                       dashboard (vanilla JS) and Swagger UI page
test/, scripts/smoke.js       unit tests and end-to-end smoke test
Dockerfile, docker-compose.yml, render.yaml
```

## Scaling and roadmap

- At high traffic, partition `request_logs` by date and add hourly rollup tables; statistics are currently computed from the raw log table.
- Ideas: teams and organizations, webhook alerts for quota usage, OpenAPI import, Prometheus metrics, billing plans.
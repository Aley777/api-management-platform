CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL,
  password_hash text NOT NULL,
  name          text NOT NULL,
  role          text NOT NULL DEFAULT 'developer' CHECK (role IN ('developer', 'admin')),
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_key ON users (lower(email));

CREATE TABLE refresh_tokens (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash  text NOT NULL UNIQUE,
  user_agent  text,
  expires_at  timestamptz NOT NULL,
  revoked_at  timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX refresh_tokens_user_idx ON refresh_tokens (user_id);

CREATE TABLE apis (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id              uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name                  text NOT NULL,
  slug                  text NOT NULL UNIQUE,
  description           text NOT NULL DEFAULT '',
  version               text NOT NULL DEFAULT '1.0.0',
  upstream_url          text NOT NULL,
  status                text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused')),
  rate_limit_per_minute integer NOT NULL DEFAULT 60 CHECK (rate_limit_per_minute > 0),
  daily_quota           integer CHECK (daily_quota > 0),
  monthly_quota         integer CHECK (monthly_quota > 0),
  timeout_ms            integer NOT NULL DEFAULT 15000 CHECK (timeout_ms BETWEEN 500 AND 60000),
  is_docs_public        boolean NOT NULL DEFAULT true,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX apis_owner_idx ON apis (owner_id);

CREATE TABLE api_endpoints (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  api_id       uuid NOT NULL REFERENCES apis(id) ON DELETE CASCADE,
  method       text NOT NULL,
  path         text NOT NULL,
  summary      text NOT NULL DEFAULT '',
  description  text NOT NULL DEFAULT '',
  tags         text[] NOT NULL DEFAULT '{}',
  parameters   jsonb NOT NULL DEFAULT '[]',
  request_body jsonb,
  responses    jsonb NOT NULL DEFAULT '{}',
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (api_id, method, path)
);

CREATE TABLE api_keys (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  api_id                uuid NOT NULL REFERENCES apis(id) ON DELETE CASCADE,
  owner_id              uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name                  text NOT NULL,
  key_prefix            text NOT NULL,
  key_hash              text NOT NULL UNIQUE,
  rate_limit_per_minute integer CHECK (rate_limit_per_minute > 0),
  daily_quota           integer CHECK (daily_quota > 0),
  monthly_quota         integer CHECK (monthly_quota > 0),
  expires_at            timestamptz,
  revoked_at            timestamptz,
  last_used_at          timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX api_keys_api_idx ON api_keys (api_id);
CREATE INDEX api_keys_owner_idx ON api_keys (owner_id);

CREATE TABLE request_logs (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  api_id        uuid NOT NULL REFERENCES apis(id) ON DELETE CASCADE,
  key_id        uuid REFERENCES api_keys(id) ON DELETE SET NULL,
  method        text NOT NULL,
  path          text NOT NULL,
  status_code   smallint NOT NULL,
  latency_ms    integer NOT NULL,
  ip            text,
  user_agent    text,
  request_size  integer NOT NULL DEFAULT 0,
  response_size integer NOT NULL DEFAULT 0,
  error         text,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX request_logs_api_id_idx ON request_logs (api_id, id DESC);
CREATE INDEX request_logs_api_time_idx ON request_logs (api_id, created_at);
CREATE INDEX request_logs_time_idx ON request_logs (created_at);

CREATE TABLE error_logs (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  api_id      uuid REFERENCES apis(id) ON DELETE CASCADE,
  key_id      uuid REFERENCES api_keys(id) ON DELETE SET NULL,
  source      text NOT NULL CHECK (source IN ('gateway', 'upstream', 'platform')),
  message     text NOT NULL,
  stack       text,
  status_code smallint,
  context     jsonb,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX error_logs_api_idx ON error_logs (api_id, id DESC);
CREATE INDEX error_logs_time_idx ON error_logs (created_at);

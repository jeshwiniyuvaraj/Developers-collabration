CREATE SCHEMA codesync;
REVOKE ALL ON SCHEMA codesync FROM PUBLIC;

CREATE TABLE codesync.users (
  id uuid PRIMARY KEY,
  email text COLLATE "C" NOT NULL UNIQUE CHECK (
    length(email) BETWEEN 3 AND 254 AND email = lower(email) AND email = btrim(email)
  ),
  password_hash text NOT NULL,
  verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE codesync.profiles (
  user_id uuid PRIMARY KEY REFERENCES codesync.users(id) ON DELETE RESTRICT,
  display_name text NOT NULL CHECK (length(display_name) BETWEEN 2 AND 50 AND display_name = btrim(display_name)),
  bio text CHECK (length(bio) <= 500),
  avatar_url text CHECK (length(avatar_url) <= 2048),
  github_url text CHECK (length(github_url) <= 2048),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE codesync.skills (
  id uuid PRIMARY KEY,
  name text COLLATE "C" NOT NULL UNIQUE CHECK (length(name) BETWEEN 1 AND 50 AND name = btrim(name))
);
CREATE TABLE codesync.profile_skills (
  user_id uuid NOT NULL REFERENCES codesync.profiles(user_id) ON DELETE RESTRICT,
  skill_id uuid NOT NULL REFERENCES codesync.skills(id) ON DELETE RESTRICT,
  PRIMARY KEY (user_id, skill_id)
);

CREATE TABLE codesync.sessions (
  sid text PRIMARY KEY CHECK (sid ~ '^[0-9a-f]{64}$'),
  sess json NOT NULL CHECK (json_typeof(sess) = 'object'),
  expire timestamptz NOT NULL,
  user_id uuid REFERENCES codesync.users(id) ON DELETE RESTRICT
);
CREATE INDEX sessions_expire_idx ON codesync.sessions(expire);
CREATE INDEX sessions_user_idx ON codesync.sessions(user_id) WHERE user_id IS NOT NULL;

CREATE TABLE codesync.auth_tokens (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES codesync.users(id) ON DELETE RESTRICT,
  token_hash bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
  purpose text NOT NULL CHECK (purpose IN ('verification', 'reset')),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL CHECK (expires_at > created_at),
  used_at timestamptz CHECK (used_at >= created_at AND used_at < expires_at),
  revoked_at timestamptz CHECK (revoked_at IS NULL OR (revoked_at >= created_at AND used_at IS NULL))
);
CREATE INDEX auth_tokens_user_purpose_idx ON codesync.auth_tokens(user_id, purpose, created_at DESC);
CREATE INDEX auth_tokens_expiry_idx ON codesync.auth_tokens(expires_at);

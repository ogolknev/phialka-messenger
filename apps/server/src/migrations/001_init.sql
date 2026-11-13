CREATE TABLE users (
  user_id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  name TEXT NOT NULL,
  tag TEXT NOT NULL UNIQUE,
  description TEXT,
  birthdate TEXT
);
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);
CREATE TABLE files (
  file_id TEXT PRIMARY KEY,
  download_id TEXT NOT NULL UNIQUE,
  size INTEGER NOT NULL,
  hash TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  upload_at TEXT NOT NULL,
  data TEXT NOT NULL
);
CREATE TABLE servers (
  server_id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(user_id),
  title TEXT NOT NULL,
  description TEXT,
  logo_id TEXT REFERENCES files(file_id),
  created_at TEXT NOT NULL
);
CREATE TABLE server_members (
  server_id TEXT NOT NULL REFERENCES servers(server_id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
  PRIMARY KEY (server_id, user_id)
);
CREATE INDEX members_user ON server_members(user_id);
CREATE TABLE channels (
  channel_id TEXT PRIMARY KEY,
  server_id TEXT NOT NULL REFERENCES servers(server_id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT,
  logo_id TEXT REFERENCES files(file_id),
  created_at TEXT NOT NULL,
  next_sequence INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX channels_server ON channels(server_id);
CREATE TABLE messages (
  message_id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL REFERENCES channels(channel_id) ON DELETE CASCADE,
  author_id TEXT NOT NULL REFERENCES users(user_id),
  content TEXT NOT NULL,
  request_id TEXT NOT NULL,
  sequence INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (channel_id, sequence),
  UNIQUE (channel_id, author_id, request_id)
);

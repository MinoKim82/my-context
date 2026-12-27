export interface Migration {
  id: string;
  sql: string;
}

export const MIGRATIONS: readonly Migration[] = [
  {
    id: '0001_initial',
    sql: `
CREATE TABLE IF NOT EXISTS oauth_tokens (
  provider TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  access_token_enc TEXT NOT NULL,
  refresh_token_enc TEXT,
  scope TEXT,
  expires_at TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS web_sessions (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  csrf_token TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_web_sessions_expires_at ON web_sessions(expires_at);

CREATE TABLE IF NOT EXISTS agent_tokens (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  scopes_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_agent_tokens_agent_id ON agent_tokens(agent_id);

CREATE TABLE IF NOT EXISTS sync_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS profile_sections (
  slug TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  content_md TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS vault_files (
  drive_file_id TEXT PRIMARY KEY,
  parent_drive_id TEXT,
  is_folder INTEGER NOT NULL DEFAULT 0 CHECK (is_folder IN (0, 1)),
  path TEXT NOT NULL,
  name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  file_kind TEXT NOT NULL CHECK (file_kind IN ('folder', 'note', 'image', 'pdf', 'other')),
  size_bytes INTEGER NOT NULL DEFAULT 0,
  md5_checksum TEXT,
  head_revision_id TEXT,
  modified_time TEXT,
  trashed INTEGER NOT NULL DEFAULT 0 CHECK (trashed IN (0, 1)),
  content_md TEXT,
  frontmatter_json TEXT,
  tags_json TEXT,
  links_json TEXT,
  synced_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_vault_files_path ON vault_files(path);
CREATE INDEX IF NOT EXISTS idx_vault_files_parent ON vault_files(parent_drive_id);
CREATE INDEX IF NOT EXISTS idx_vault_files_kind_trashed ON vault_files(file_kind, trashed);

CREATE TABLE IF NOT EXISTS pinned_notes (
  drive_file_id TEXT PRIMARY KEY REFERENCES vault_files(drive_file_id) ON DELETE CASCADE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS vault_notes_fts USING fts5(
  drive_file_id UNINDEXED,
  path,
  name,
  content_md,
  tags_text,
  tokenize = 'unicode61'
);

CREATE TRIGGER IF NOT EXISTS vault_files_ai
AFTER INSERT ON vault_files
WHEN NEW.file_kind = 'note' AND NEW.trashed = 0
BEGIN
  INSERT INTO vault_notes_fts(rowid, drive_file_id, path, name, content_md, tags_text)
  VALUES (
    NEW.rowid,
    NEW.drive_file_id,
    NEW.path,
    NEW.name,
    COALESCE(NEW.content_md, ''),
    COALESCE(NEW.tags_json, '')
  );
END;

CREATE TRIGGER IF NOT EXISTS vault_files_ad
AFTER DELETE ON vault_files
WHEN OLD.file_kind = 'note' AND OLD.trashed = 0
BEGIN
  DELETE FROM vault_notes_fts WHERE rowid = OLD.rowid;
END;

CREATE TRIGGER IF NOT EXISTS vault_files_au
AFTER UPDATE ON vault_files
BEGIN
  DELETE FROM vault_notes_fts WHERE rowid = OLD.rowid;
  INSERT INTO vault_notes_fts(rowid, drive_file_id, path, name, content_md, tags_text)
  SELECT
    NEW.rowid,
    NEW.drive_file_id,
    NEW.path,
    NEW.name,
    COALESCE(NEW.content_md, ''),
    COALESCE(NEW.tags_json, '')
  WHERE NEW.file_kind = 'note' AND NEW.trashed = 0;
END;

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  project TEXT NOT NULL,
  title TEXT NOT NULL,
  description_md TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo', 'in_progress', 'blocked', 'done', 'cancelled')),
  assignee_agent_id TEXT,
  progress_pct INTEGER NOT NULL DEFAULT 0 CHECK (progress_pct >= 0 AND progress_pct <= 100),
  revision INTEGER NOT NULL DEFAULT 1,
  created_by TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tasks_project_status ON tasks(project, status);

CREATE TABLE IF NOT EXISTS progress_logs (
  id TEXT PRIMARY KEY,
  task_id TEXT REFERENCES tasks(id) ON DELETE CASCADE,
  project TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  summary TEXT NOT NULL,
  details_md TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_progress_logs_task_id ON progress_logs(task_id);
CREATE INDEX IF NOT EXISTS idx_progress_logs_project ON progress_logs(project, created_at);

CREATE TABLE IF NOT EXISTS discussion_threads (
  id TEXT PRIMARY KEY,
  project TEXT NOT NULL,
  task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'archived')),
  decision_summary TEXT,
  revision INTEGER NOT NULL DEFAULT 1,
  created_by TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_discussion_threads_project_status ON discussion_threads(project, status);

CREATE TABLE IF NOT EXISTS discussion_comments (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES discussion_threads(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL,
  body_md TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_discussion_comments_thread_id ON discussion_comments(thread_id, created_at);

CREATE TABLE IF NOT EXISTS activity_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  project TEXT,
  action TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  summary TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_activity_events_project_seq ON activity_events(project, seq);
CREATE INDEX IF NOT EXISTS idx_activity_events_created_at ON activity_events(created_at);
`,
  },
];

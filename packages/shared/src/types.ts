export const PROFILE_SECTION_SLUGS = [
  'identity',
  'preferences',
  'active_projects',
  'rules',
  'custom',
] as const;

export type ProfileSectionSlug = (typeof PROFILE_SECTION_SLUGS)[number];

export const VAULT_FILE_KINDS = ['folder', 'note', 'image', 'pdf', 'other'] as const;

export type VaultFileKind = (typeof VAULT_FILE_KINDS)[number];

export const TASK_STATUSES = ['todo', 'in_progress', 'blocked', 'done', 'cancelled'] as const;

export type TaskStatus = (typeof TASK_STATUSES)[number];

export const THREAD_STATUSES = ['open', 'resolved', 'archived'] as const;

export type ThreadStatus = (typeof THREAD_STATUSES)[number];

export const AGENT_SCOPES = ['context:read', 'vault:write', 'collab:write'] as const;

export type AgentScope = (typeof AGENT_SCOPES)[number];

export const ACTIVITY_ENTITY_TYPES = [
  'profile',
  'pinned_note',
  'vault_file',
  'task',
  'progress_log',
  'discussion_thread',
  'discussion_comment',
] as const;

export type ActivityEntityType = (typeof ACTIVITY_ENTITY_TYPES)[number];

export interface HealthResponse {
  status: 'ok' | 'error';
  db: 'ok' | 'error';
  uptimeSec: number;
}

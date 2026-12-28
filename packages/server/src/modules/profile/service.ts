import { AppError, PROFILE_SECTION_SLUGS, type ProfileSectionSlug } from '@my-context/shared';
import type { DatabaseHandle } from '../storage/db.js';

export const DEFAULT_PROFILE_SECTION_TITLES: Record<ProfileSectionSlug, string> = {
  identity: '기본 프로필',
  preferences: '선호 스타일',
  active_projects: '현재 집중 프로젝트',
  rules: '작업 규칙',
  custom: '추가 컨텍스트',
};

const VALID_SLUG_SET = new Set<string>(PROFILE_SECTION_SLUGS);

export interface ProfileSection {
  slug: ProfileSectionSlug;
  title: string;
  contentMd: string;
  updatedAt: string | null;
}

export interface PinnedNoteItem {
  driveFileId: string;
  path: string;
  name: string;
  sortOrder: number;
  modifiedTime: string | null;
  contentMd?: string;
}

export interface ProfileBundle {
  sections: ProfileSection[];
  pinnedNotes: PinnedNoteItem[];
}

export interface GetProfileBundleOptions {
  includePinnedContent?: boolean;
}

export interface UpsertProfileSectionInput {
  slug: ProfileSectionSlug;
  title?: string;
  contentMd: string;
  actorId: string;
  expectedUpdatedAt?: string | null;
}

export interface PinNoteInput {
  driveFileId: string;
  actorId: string;
}

export interface UnpinNoteInput {
  driveFileId: string;
  actorId: string;
}

export interface ReorderPinsInput {
  driveFileIds: string[];
  actorId: string;
}

export interface ProfileService {
  getProfileBundle(options?: GetProfileBundleOptions): ProfileBundle;
  upsertSection(input: UpsertProfileSectionInput): ProfileSection;
  pinNote(input: PinNoteInput): PinnedNoteItem;
  unpinNote(input: UnpinNoteInput): void;
  reorderPins(input: ReorderPinsInput): PinnedNoteItem[];
}

interface ProfileSectionRow {
  slug: string;
  title: string;
  content_md: string;
  updated_at: string;
}

interface PinnedNoteRow {
  drive_file_id: string;
  path: string;
  name: string;
  sort_order: number;
  modified_time: string | null;
  content_md: string | null;
}

interface ActiveNoteRow {
  drive_file_id: string;
  path: string;
  name: string;
  modified_time: string | null;
}

interface ExistingPinRow {
  drive_file_id: string;
  sort_order: number;
}

interface UnpinTargetRow {
  drive_file_id: string;
  path: string | null;
}

interface PinWithStatusRow {
  drive_file_id: string;
  sort_order: number;
  is_active: number;
}

function assertValidSlug(slug: string): asserts slug is ProfileSectionSlug {
  if (!VALID_SLUG_SET.has(slug)) {
    throw new AppError('VALIDATION_ERROR', `Invalid profile section slug: ${slug}`);
  }
}

function normalizeActorId(actorId: string): string {
  const trimmed = actorId.trim();
  if (trimmed.length === 0) {
    throw new AppError('VALIDATION_ERROR', 'actorId must not be empty');
  }
  return trimmed;
}

function nextMonotonicIsoTimestamp(previous: string | null): string {
  const nowMs = Date.now();
  if (previous === null) {
    return new Date(nowMs).toISOString();
  }
  const previousMs = Date.parse(previous);
  if (Number.isNaN(previousMs) || nowMs > previousMs) {
    return new Date(nowMs).toISOString();
  }
  return new Date(previousMs + 1).toISOString();
}

function mapPinnedNoteRow(row: PinnedNoteRow, includeContent: boolean): PinnedNoteItem {
  const item: PinnedNoteItem = {
    driveFileId: row.drive_file_id,
    path: row.path,
    name: row.name,
    sortOrder: row.sort_order,
    modifiedTime: row.modified_time,
  };
  if (includeContent) {
    item.contentMd = row.content_md ?? '';
  }
  return item;
}

export function createProfileService(db: DatabaseHandle): ProfileService {
  const selectAllSectionsStmt = db.raw.prepare(`
    SELECT slug, title, content_md, updated_at
    FROM profile_sections
  `);

  const selectSectionBySlugStmt = db.raw.prepare(`
    SELECT slug, title, content_md, updated_at
    FROM profile_sections
    WHERE slug = ?
  `);

  const upsertSectionStmt = db.raw.prepare(`
    INSERT INTO profile_sections (slug, title, content_md, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(slug) DO UPDATE SET
      title = excluded.title,
      content_md = excluded.content_md,
      updated_at = excluded.updated_at
  `);

  const selectPinnedNotesStmt = db.raw.prepare(`
    SELECT
      p.drive_file_id,
      v.path,
      v.name,
      p.sort_order,
      v.modified_time,
      v.content_md
    FROM pinned_notes p
    INNER JOIN vault_files v ON v.drive_file_id = p.drive_file_id
    WHERE v.file_kind = 'note' AND v.trashed = 0
    ORDER BY p.sort_order ASC, p.created_at ASC, p.drive_file_id ASC
  `);

  const selectActiveNoteStmt = db.raw.prepare(`
    SELECT drive_file_id, path, name, modified_time
    FROM vault_files
    WHERE drive_file_id = ? AND file_kind = 'note' AND trashed = 0
  `);

  const selectPinByFileIdStmt = db.raw.prepare(`
    SELECT drive_file_id, sort_order
    FROM pinned_notes
    WHERE drive_file_id = ?
  `);

  const selectAllPinsWithStatusStmt = db.raw.prepare(`
    SELECT
      p.drive_file_id,
      p.sort_order,
      CASE
        WHEN v.file_kind = 'note' AND v.trashed = 0 THEN 1
        ELSE 0
      END AS is_active
    FROM pinned_notes p
    INNER JOIN vault_files v ON v.drive_file_id = p.drive_file_id
    ORDER BY p.sort_order ASC, p.created_at ASC, p.drive_file_id ASC
  `);

  const selectUnpinTargetStmt = db.raw.prepare(`
    SELECT p.drive_file_id, v.path
    FROM pinned_notes p
    LEFT JOIN vault_files v ON v.drive_file_id = p.drive_file_id
    WHERE p.drive_file_id = ?
  `);

  const selectMaxSortOrderStmt = db.raw.prepare(`
    SELECT COALESCE(MAX(sort_order), -1) AS max_order
    FROM pinned_notes
  `);

  const insertPinStmt = db.raw.prepare(`
    INSERT INTO pinned_notes (drive_file_id, sort_order, created_at)
    VALUES (?, ?, ?)
  `);

  const deletePinStmt = db.raw.prepare(`
    DELETE FROM pinned_notes
    WHERE drive_file_id = ?
  `);

  const updatePinOrderStmt = db.raw.prepare(`
    UPDATE pinned_notes
    SET sort_order = ?
    WHERE drive_file_id = ?
  `);

  function listPinnedNotes(includeContent: boolean): PinnedNoteItem[] {
    const rows = selectPinnedNotesStmt.all() as PinnedNoteRow[];
    return rows.map((row) => mapPinnedNoteRow(row, includeContent));
  }

  return {
    getProfileBundle(options: GetProfileBundleOptions = {}): ProfileBundle {
      const includeContent = options.includePinnedContent === true;
      const rows = selectAllSectionsStmt.all() as ProfileSectionRow[];
      const rowBySlug = new Map<string, ProfileSectionRow>();
      for (const row of rows) {
        rowBySlug.set(row.slug, row);
      }

      const sections: ProfileSection[] = PROFILE_SECTION_SLUGS.map((slug) => {
        const row = rowBySlug.get(slug);
        if (!row) {
          return {
            slug,
            title: DEFAULT_PROFILE_SECTION_TITLES[slug],
            contentMd: '',
            updatedAt: null,
          };
        }
        return {
          slug,
          title: row.title,
          contentMd: row.content_md,
          updatedAt: row.updated_at,
        };
      });

      return {
        sections,
        pinnedNotes: listPinnedNotes(includeContent),
      };
    },

    upsertSection(input: UpsertProfileSectionInput): ProfileSection {
      assertValidSlug(input.slug);
      const actorId = normalizeActorId(input.actorId);

      if (input.title !== undefined && input.title.trim().length === 0) {
        throw new AppError('VALIDATION_ERROR', 'Profile section title must not be empty');
      }

      return db.transaction(() => {
        const existingRow = selectSectionBySlugStmt.get(input.slug) as
          | ProfileSectionRow
          | undefined;
        const current: ProfileSection = existingRow
          ? {
              slug: input.slug,
              title: existingRow.title,
              contentMd: existingRow.content_md,
              updatedAt: existingRow.updated_at,
            }
          : {
              slug: input.slug,
              title: DEFAULT_PROFILE_SECTION_TITLES[input.slug],
              contentMd: '',
              updatedAt: null,
            };

        if (
          input.expectedUpdatedAt !== undefined &&
          input.expectedUpdatedAt !== current.updatedAt
        ) {
          throw new AppError(
            'CONFLICT',
            `Profile section '${input.slug}' was modified concurrently`,
            {
              details: { current },
            },
          );
        }

        const nextTitle = input.title !== undefined ? input.title.trim() : current.title;
        const updatedAt = nextMonotonicIsoTimestamp(current.updatedAt);

        upsertSectionStmt.run(input.slug, nextTitle, input.contentMd, updatedAt);

        db.appendActivityEvent({
          entityType: 'profile',
          entityId: input.slug,
          action: 'section_updated',
          actorId,
          summary: `Updated profile section '${input.slug}'`,
        });

        return {
          slug: input.slug,
          title: nextTitle,
          contentMd: input.contentMd,
          updatedAt,
        };
      });
    },

    pinNote(input: PinNoteInput): PinnedNoteItem {
      const actorId = normalizeActorId(input.actorId);

      return db.transaction(() => {
        const note = selectActiveNoteStmt.get(input.driveFileId) as ActiveNoteRow | undefined;
        if (!note) {
          throw new AppError('NOT_FOUND', `Note '${input.driveFileId}' not found`);
        }

        const existingPin = selectPinByFileIdStmt.get(input.driveFileId) as
          | ExistingPinRow
          | undefined;
        if (existingPin) {
          return {
            driveFileId: note.drive_file_id,
            path: note.path,
            name: note.name,
            sortOrder: existingPin.sort_order,
            modifiedTime: note.modified_time,
          };
        }

        const maxRow = selectMaxSortOrderStmt.get() as { max_order: number };
        const nextSortOrder = maxRow.max_order + 1;
        const createdAt = new Date().toISOString();

        insertPinStmt.run(input.driveFileId, nextSortOrder, createdAt);

        db.appendActivityEvent({
          entityType: 'pinned_note',
          entityId: input.driveFileId,
          action: 'note_pinned',
          actorId,
          summary: `Pinned note '${note.path}'`,
        });

        return {
          driveFileId: note.drive_file_id,
          path: note.path,
          name: note.name,
          sortOrder: nextSortOrder,
          modifiedTime: note.modified_time,
        };
      });
    },

    unpinNote(input: UnpinNoteInput): void {
      const actorId = normalizeActorId(input.actorId);

      db.transaction(() => {
        const target = selectUnpinTargetStmt.get(input.driveFileId) as UnpinTargetRow | undefined;
        if (!target) {
          throw new AppError('NOT_FOUND', `Pinned note '${input.driveFileId}' not found`);
        }

        deletePinStmt.run(input.driveFileId);

        const label = target.path ?? input.driveFileId;
        db.appendActivityEvent({
          entityType: 'pinned_note',
          entityId: input.driveFileId,
          action: 'note_unpinned',
          actorId,
          summary: `Unpinned note '${label}'`,
        });
      });
    },

    reorderPins(input: ReorderPinsInput): PinnedNoteItem[] {
      const actorId = normalizeActorId(input.actorId);

      const seen = new Set<string>();
      for (const id of input.driveFileIds) {
        if (seen.has(id)) {
          throw new AppError('VALIDATION_ERROR', `Duplicate pinned note ID: ${id}`);
        }
        seen.add(id);
      }

      return db.transaction(() => {
        const allPinRows = selectAllPinsWithStatusStmt.all() as PinWithStatusRow[];
        const activeRows: PinWithStatusRow[] = [];
        const inactiveRows: PinWithStatusRow[] = [];
        for (const row of allPinRows) {
          if (row.is_active === 1) {
            activeRows.push(row);
          } else {
            inactiveRows.push(row);
          }
        }

        const activeSet = new Set(activeRows.map((row) => row.drive_file_id));
        const unknownIds = input.driveFileIds.filter((id) => !activeSet.has(id));
        if (unknownIds.length > 0) {
          throw new AppError(
            'VALIDATION_ERROR',
            `Unregistered or inactive pinned note ID(s): ${unknownIds.join(', ')}`,
            {
              details: { unknownIds },
            },
          );
        }

        let order = 0;
        for (const id of input.driveFileIds) {
          updatePinOrderStmt.run(order, id);
          order += 1;
        }
        for (const row of activeRows) {
          if (!seen.has(row.drive_file_id)) {
            updatePinOrderStmt.run(order, row.drive_file_id);
            order += 1;
          }
        }
        for (const row of inactiveRows) {
          updatePinOrderStmt.run(order, row.drive_file_id);
          order += 1;
        }

        db.appendActivityEvent({
          entityType: 'pinned_note',
          entityId: 'pinned_notes',
          action: 'pins_reordered',
          actorId,
          summary: `Reordered ${input.driveFileIds.length} pinned note(s)`,
        });

        return listPinnedNotes(false);
      });
    },
  };
}

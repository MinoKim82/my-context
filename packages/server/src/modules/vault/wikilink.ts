import { AppError } from '@my-context/shared';

export interface VaultWikiLink {
  raw: string;
  target: string;
  embed: boolean;
  heading?: string;
  alias?: string;
}

export interface ParsedMarkdownMeta {
  frontmatter: Record<string, unknown>;
  tags: string[];
  links: VaultWikiLink[];
}

export function normalizeVaultPath(input: string): string {
  if (input.includes('\0')) {
    throw new AppError('VALIDATION_ERROR', 'Vault path must not contain null bytes');
  }

  const unified = input.normalize('NFC').replace(/\\/g, '/').replace(/\/+/g, '/');
  const trimmed = unified.replace(/^\/+/, '').replace(/\/+$/, '');
  if (trimmed === '') {
    return '';
  }

  const segments = trimmed.split('/');
  for (const segment of segments) {
    if (segment === '..' || segment === '.') {
      throw new AppError('VALIDATION_ERROR', 'Vault path must not contain relative traversal', {
        details: { path: input },
      });
    }
  }

  return segments.join('/');
}

function parseScalarValue(raw: string): unknown {
  const trimmed = raw.trim();
  if (trimmed === '') {
    return '';
  }
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1);
  }
  if (trimmed === 'true') {
    return true;
  }
  if (trimmed === 'false') {
    return false;
  }
  if (trimmed === 'null' || trimmed === '~') {
    return null;
  }
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
    return Number(trimmed);
  }
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    const inner = trimmed.slice(1, -1).trim();
    if (inner === '') {
      return [];
    }
    return inner.split(',').map((item) => parseScalarValue(item));
  }
  return trimmed;
}

function extractFrontmatter(contentMd: string): {
  frontmatter: Record<string, unknown>;
  body: string;
} {
  const normalized = contentMd.replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) {
    return { frontmatter: {}, body: normalized };
  }

  const closingIndex = normalized.indexOf('\n---', 4);
  if (closingIndex === -1) {
    return { frontmatter: {}, body: normalized };
  }

  const afterClosing = closingIndex + 4;
  if (afterClosing < normalized.length && normalized[afterClosing] !== '\n') {
    return { frontmatter: {}, body: normalized };
  }

  const yamlBlock = normalized.slice(4, closingIndex);
  const body = normalized.slice(
    afterClosing === normalized.length ? afterClosing : afterClosing + 1,
  );
  const frontmatter: Record<string, unknown> = {};
  const lines = yamlBlock.split('\n');

  let currentArrayKey: string | null = null;
  for (const line of lines) {
    if (line.trim() === '' || line.trim().startsWith('#')) {
      continue;
    }

    const listMatch = /^\s*-\s+(.+)$/.exec(line);
    if (listMatch && currentArrayKey !== null) {
      const existing = frontmatter[currentArrayKey];
      const itemValue = parseScalarValue(listMatch[1] ?? '');
      if (Array.isArray(existing)) {
        existing.push(itemValue);
      } else {
        frontmatter[currentArrayKey] = [itemValue];
      }
      continue;
    }

    const kvMatch = /^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/.exec(line);
    if (!kvMatch) {
      currentArrayKey = null;
      continue;
    }

    const key = (kvMatch[1] ?? '').trim();
    const rawValue = (kvMatch[2] ?? '').trim();
    if (rawValue === '') {
      frontmatter[key] = [];
      currentArrayKey = key;
    } else {
      frontmatter[key] = parseScalarValue(rawValue);
      currentArrayKey = null;
    }
  }

  return { frontmatter, body };
}

function stripCodeFromMarkdown(markdown: string): string {
  // Remove fenced code blocks first, then inline code spans.
  const withoutFences = markdown.replace(/^```[^\n]*\n[\s\S]*?^```\s*$/gm, '');
  return withoutFences.replace(/`[^`\n]+`/g, '');
}

function normalizeTag(raw: string): string | null {
  const cleaned = raw.trim().replace(/^#+/, '').normalize('NFC');
  if (cleaned === '' || /^\d+$/.test(cleaned)) {
    return null;
  }
  return cleaned;
}

function extractFrontmatterTags(frontmatter: Record<string, unknown>): string[] {
  const result: string[] = [];
  const rawTags = frontmatter.tags ?? frontmatter.tag;
  if (Array.isArray(rawTags)) {
    for (const item of rawTags) {
      if (typeof item === 'string') {
        const tag = normalizeTag(item);
        if (tag) {
          result.push(tag);
        }
      }
    }
  } else if (typeof rawTags === 'string') {
    for (const part of rawTags.split(/[,\s]+/)) {
      const tag = normalizeTag(part);
      if (tag) {
        result.push(tag);
      }
    }
  }
  return result;
}

function extractInlineTags(bodyWithoutCode: string): string[] {
  const result: string[] = [];
  const tagRegex = /(^|[\s(])#([\p{L}\p{N}_][\p{L}\p{N}_/-]*)/gu;
  for (const match of bodyWithoutCode.matchAll(tagRegex)) {
    const candidate = match[2];
    if (!candidate) {
      continue;
    }
    const tag = normalizeTag(candidate);
    if (tag) {
      result.push(tag);
    }
  }
  return result;
}

function extractWikiLinks(bodyWithoutCode: string): VaultWikiLink[] {
  const links: VaultWikiLink[] = [];
  const wikiLinkRegex = /(!)?\[\[([^\[\]\n]+)\]\]/g;

  for (const match of bodyWithoutCode.matchAll(wikiLinkRegex)) {
    const raw = match[0];
    const embed = match[1] === '!';
    const inner = (match[2] ?? '').trim();
    if (inner === '') {
      continue;
    }

    const pipeIndex = inner.indexOf('|');
    const targetAndHeading = pipeIndex === -1 ? inner : inner.slice(0, pipeIndex);
    const alias = pipeIndex === -1 ? undefined : inner.slice(pipeIndex + 1).trim();

    const hashIndex = targetAndHeading.indexOf('#');
    const rawTarget = hashIndex === -1 ? targetAndHeading : targetAndHeading.slice(0, hashIndex);
    const heading =
      hashIndex === -1 ? undefined : targetAndHeading.slice(hashIndex + 1).trim() || undefined;

    const target = rawTarget.trim().normalize('NFC');
    if (target === '') {
      continue;
    }

    const item: VaultWikiLink = { raw, target, embed };
    if (heading !== undefined) {
      item.heading = heading;
    }
    if (alias !== undefined && alias !== '') {
      item.alias = alias;
    }
    links.push(item);
  }

  return links;
}

export function parseMarkdownMeta(contentMd: string): ParsedMarkdownMeta {
  const { frontmatter, body } = extractFrontmatter(contentMd);
  const bodyWithoutCode = stripCodeFromMarkdown(body);

  const tagSet = new Set<string>();
  for (const tag of extractFrontmatterTags(frontmatter)) {
    tagSet.add(tag);
  }
  for (const tag of extractInlineTags(bodyWithoutCode)) {
    tagSet.add(tag);
  }

  const links = extractWikiLinks(bodyWithoutCode);

  return {
    frontmatter,
    tags: [...tagSet],
    links,
  };
}

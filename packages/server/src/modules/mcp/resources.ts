import { type McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { AppError } from '@my-context/shared';
import { requireScope, runResource } from './errors.js';
import type { McpAuthContext, McpServices } from './types.js';

function decodeTemplatePathVariable(rawValue: string | string[] | undefined): string {
  const joined = Array.isArray(rawValue) ? rawValue.join('/') : rawValue;
  if (!joined || joined.trim().length === 0) {
    throw new AppError('VALIDATION_ERROR', 'Note path variable is required');
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(joined);
  } catch (err) {
    throw new AppError('VALIDATION_ERROR', 'Invalid percent-encoding in note path', {
      cause: err,
    });
  }
  if (decoded.trim().length === 0) {
    throw new AppError('VALIDATION_ERROR', 'Note path variable must not be blank');
  }
  return decoded;
}

export function registerMcpResources(
  server: McpServer,
  authContext: McpAuthContext,
  services: McpServices,
): void {
  server.registerResource(
    'profile',
    'context://profile',
    {
      title: 'User Profile Context',
      description: 'Structured profile sections and pinned note summaries.',
      mimeType: 'application/json',
    },
    async (uri) =>
      runResource(() => {
        requireScope(authContext, 'context:read');
        const bundle = services.profile.getProfileBundle({ includePinnedContent: false });
        return {
          contents: [
            {
              uri: uri.href,
              mimeType: 'application/json',
              text: JSON.stringify(bundle),
            },
          ],
        };
      }),
  );

  server.registerResource(
    'vault-tree',
    'context://vault/tree',
    {
      title: 'Vault File Tree and Sync Status',
      description: 'Active Obsidian vault tree along with current Drive sync metadata.',
      mimeType: 'application/json',
    },
    async (uri) =>
      runResource(() => {
        requireScope(authContext, 'context:read');
        const tree = services.vault.getTree();
        const syncStatus = services.vault.getSyncStatus();
        return {
          contents: [
            {
              uri: uri.href,
              mimeType: 'application/json',
              text: JSON.stringify({ tree, syncStatus }),
            },
          ],
        };
      }),
  );

  server.registerResource(
    'vault-note',
    new ResourceTemplate('context://vault/note/{+path}', { list: undefined }),
    {
      title: 'Vault Note by Path',
      description: 'Markdown note content, frontmatter, tags, links, and current revision.',
      mimeType: 'application/json',
    },
    async (uri, variables) =>
      runResource(() => {
        requireScope(authContext, 'context:read');
        const notePath = decodeTemplatePathVariable(variables.path);
        const note = services.vault.readNote({ path: notePath });
        return {
          contents: [
            {
              uri: uri.href,
              mimeType: 'application/json',
              text: JSON.stringify(note),
            },
          ],
        };
      }),
  );

  server.registerResource(
    'collab-summary',
    'context://collab/summary',
    {
      title: 'Collaboration Summary',
      description: 'Active tasks, open discussion threads, and latest activity sequence cursor.',
      mimeType: 'application/json',
    },
    async (uri) =>
      runResource(() => {
        requireScope(authContext, 'context:read');
        const summary = services.collab.getCollabSummary();
        return {
          contents: [
            {
              uri: uri.href,
              mimeType: 'application/json',
              text: JSON.stringify(summary),
            },
          ],
        };
      }),
  );
}

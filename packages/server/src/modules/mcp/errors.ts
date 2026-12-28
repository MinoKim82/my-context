import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { type AgentScope, AppError, serializeError } from '@my-context/shared';
import { ZodError } from 'zod';
import type { McpAuthContext } from './types.js';

export function requireScope(authContext: McpAuthContext, requiredScope: AgentScope): void {
  if (!authContext.scopes.includes(requiredScope)) {
    throw new AppError('FORBIDDEN', `Missing required scope: ${requiredScope}`, {
      details: {
        requiredScope,
        scopes: authContext.scopes,
      },
    });
  }
}

export function formatToolError(err: unknown): CallToolResult {
  const normalized =
    err instanceof ZodError
      ? new AppError('VALIDATION_ERROR', 'Invalid tool arguments', {
          details: { issues: err.issues },
        })
      : err;

  const serialized = serializeError(normalized);
  return {
    isError: true,
    content: [
      {
        type: 'text',
        text: JSON.stringify(serialized.body),
      },
    ],
  };
}

export async function runTool<T>(fn: () => T | Promise<T>): Promise<CallToolResult> {
  try {
    const result = await fn();
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(result),
        },
      ],
    };
  } catch (err) {
    return formatToolError(err);
  }
}

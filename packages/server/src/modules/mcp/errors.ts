import { type CallToolResult, ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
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

function normalizeError(err: unknown, validationMessage: string): unknown {
  if (err instanceof ZodError) {
    return new AppError('VALIDATION_ERROR', validationMessage, {
      details: { issues: err.issues },
    });
  }
  return err;
}

export function formatToolError(err: unknown): CallToolResult {
  const serialized = serializeError(normalizeError(err, 'Invalid tool arguments'));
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

export async function runResource<T>(fn: () => T | Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof McpError) {
      throw err;
    }
    const serialized = serializeError(normalizeError(err, 'Invalid resource parameters'));
    const rpcCode =
      serialized.statusCode >= 500 ? ErrorCode.InternalError : ErrorCode.InvalidParams;
    throw new McpError(rpcCode, serialized.body.error.message, serialized.body);
  }
}

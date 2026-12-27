export const ERROR_CODES = [
  'CONFLICT',
  'AMBIGUOUS_PATH',
  'NOT_FOUND',
  'METHOD_NOT_ALLOWED',
  'FORBIDDEN',
  'UNAUTHORIZED',
  'VALIDATION_ERROR',
  'DRIVE_UNAVAILABLE',
  'INTERNAL_ERROR',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

const DEFAULT_STATUS_BY_CODE: Record<ErrorCode, number> = {
  CONFLICT: 409,
  AMBIGUOUS_PATH: 409,
  NOT_FOUND: 404,
  METHOD_NOT_ALLOWED: 405,
  FORBIDDEN: 403,
  UNAUTHORIZED: 401,
  VALIDATION_ERROR: 400,
  DRIVE_UNAVAILABLE: 503,
  INTERNAL_ERROR: 500,
};

export interface AppErrorOptions {
  statusCode?: number;
  details?: Record<string, unknown>;
  cause?: unknown;
}

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly statusCode: number;
  readonly details?: Record<string, unknown>;

  constructor(code: ErrorCode, message: string, options: AppErrorOptions = {}) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'AppError';
    this.code = code;
    this.statusCode = options.statusCode ?? DEFAULT_STATUS_BY_CODE[code];
    this.details = options.details;
  }
}

export interface ErrorResponseBody {
  error: {
    code: ErrorCode;
    message: string;
    details?: Record<string, unknown>;
  };
}

export function serializeError(err: unknown): {
  statusCode: number;
  body: ErrorResponseBody;
} {
  if (err instanceof AppError) {
    const errorPayload: ErrorResponseBody['error'] = {
      code: err.code,
      message: err.message,
    };
    if (err.details !== undefined) {
      errorPayload.details = err.details;
    }
    return {
      statusCode: err.statusCode,
      body: { error: errorPayload },
    };
  }

  return {
    statusCode: 500,
    body: {
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Internal server error',
      },
    },
  };
}

import { z } from 'zod';

const KEY_BYTE_LENGTH = 32;
const HEX_KEY_REGEX = /^[0-9a-fA-F]{64}$/;
const BASE64_KEY_REGEX = /^[A-Za-z0-9+/]{43}=$/;

export function parseEncryptionKey(raw: string): Buffer {
  const trimmed = raw.trim();
  if (HEX_KEY_REGEX.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }
  if (BASE64_KEY_REGEX.test(trimmed)) {
    const decoded = Buffer.from(trimmed, 'base64');
    if (decoded.length === KEY_BYTE_LENGTH) {
      return decoded;
    }
  }
  throw new Error(
    'TOKEN_ENCRYPTION_KEY must be a 32-byte key encoded as 64 hex characters or 44 base64 characters',
  );
}

const emptyToUndefined = (value: unknown): unknown => {
  if (typeof value === 'string' && value.trim() === '') {
    return undefined;
  }
  return value;
};

const optionalString = z.preprocess(emptyToUndefined, z.string().min(1).optional());

const configSchema = z.object({
  PORT: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).max(65535).default(3000)),
  HOST: z.preprocess(emptyToUndefined, z.string().min(1).default('0.0.0.0')),
  NODE_ENV: z.preprocess(
    emptyToUndefined,
    z.enum(['development', 'test', 'production']).default('development'),
  ),
  DATA_DIR: z.preprocess(emptyToUndefined, z.string().min(1).default('./data')),
  PUBLIC_BASE_URL: z
    .preprocess(emptyToUndefined, z.string().url().default('http://localhost:3000'))
    .refine(
      (val) => {
        const protocol = new URL(val).protocol;
        return protocol === 'http:' || protocol === 'https:';
      },
      { message: 'PUBLIC_BASE_URL must use http or https protocol' },
    )
    .transform((val) => val.replace(/\/+$/, '')),
  TOKEN_ENCRYPTION_KEY: optionalString.refine(
    (val) => {
      if (val === undefined) {
        return true;
      }
      try {
        parseEncryptionKey(val);
        return true;
      } catch {
        return false;
      }
    },
    {
      message:
        'TOKEN_ENCRYPTION_KEY must be a 32-byte key encoded as 64 hex characters or 44 base64 characters',
    },
  ),
  GOOGLE_CLIENT_ID: optionalString,
  GOOGLE_CLIENT_SECRET: optionalString,
  ALLOWED_EMAILS: z
    .preprocess(emptyToUndefined, z.string().optional())
    .transform((val): string[] => {
      if (!val) {
        return [];
      }
      return val
        .split(',')
        .map((email) => email.trim().toLowerCase())
        .filter((email) => email.length > 0);
    }),
  DRIVE_ROOT_FOLDER_ID: optionalString,
});

export type AppConfig = z.infer<typeof configSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  return configSchema.parse(env);
}

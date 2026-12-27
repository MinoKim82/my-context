import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { type DatabaseHandle, openDatabase } from '../src/modules/storage/db.js';

describe('GET /healthz', () => {
  let db: DatabaseHandle | undefined;
  let tempDir: string | undefined;

  afterEach(() => {
    db?.close();
    db = undefined;
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true });
      tempDir = undefined;
    }
  });

  it('returns 200 with ok status and db ok', async () => {
    db = openDatabase(':memory:');
    const config = loadConfig({ NODE_ENV: 'test' });
    const app = buildApp({ db, config });

    const response = await app.inject({
      method: 'GET',
      url: '/healthz',
    });

    expect(response.statusCode).toBe(200);
    const body = response.json() as { status: string; db: string; uptimeSec: number };
    expect(body.status).toBe('ok');
    expect(body.db).toBe('ok');
    expect(typeof body.uptimeSec).toBe('number');
    expect(body.uptimeSec).toBeGreaterThanOrEqual(0);

    await app.close();
  });

  it('serves static SPA fallback when staticDir exists and returns JSON 404 for /api routes', async () => {
    db = openDatabase(':memory:');
    tempDir = mkdtempSync(join(tmpdir(), 'my-context-web-'));
    writeFileSync(join(tempDir, 'index.html'), '<!doctype html><html><body>SPA</body></html>');

    const config = loadConfig({ NODE_ENV: 'test' });
    const app = buildApp({ db, config, staticDir: tempDir });

    const spaRes = await app.inject({ method: 'GET', url: '/dashboard/tasks' });
    expect(spaRes.statusCode).toBe(200);
    expect(spaRes.body).toContain('SPA');

    const apiRes = await app.inject({ method: 'GET', url: '/api/missing' });
    expect(apiRes.statusCode).toBe(404);
    expect(apiRes.json()).toEqual({
      error: {
        code: 'NOT_FOUND',
        message: 'Route GET /api/missing not found',
      },
    });

    const assetRes = await app.inject({ method: 'GET', url: '/assets/missing.js' });
    expect(assetRes.statusCode).toBe(404);

    const fileExtRes = await app.inject({ method: 'GET', url: '/favicon.ico' });
    expect(fileExtRes.statusCode).toBe(404);

    const jsonAcceptRes = await app.inject({
      method: 'GET',
      url: '/dashboard/tasks',
      headers: { accept: 'application/json' },
    });
    expect(jsonAcceptRes.statusCode).toBe(404);

    await app.close();
  });

  it('returns 503 when database is closed', async () => {
    db = openDatabase(':memory:');
    const config = loadConfig({ NODE_ENV: 'test' });
    const app = buildApp({ db, config });

    db.close();
    db = undefined;

    const response = await app.inject({
      method: 'GET',
      url: '/healthz',
    });

    expect(response.statusCode).toBe(503);
    const body = response.json() as { status: string; db: string; uptimeSec: number };
    expect(body.status).toBe('error');
    expect(body.db).toBe('error');

    await app.close();
  });

  it('returns 404 when staticDir exists without index.html', async () => {
    db = openDatabase(':memory:');
    tempDir = mkdtempSync(join(tmpdir(), 'my-context-empty-web-'));

    const config = loadConfig({ NODE_ENV: 'test' });
    const app = buildApp({ db, config, staticDir: tempDir });

    const res = await app.inject({ method: 'GET', url: '/dashboard' });
    expect(res.statusCode).toBe(404);

    await app.close();
  });
});

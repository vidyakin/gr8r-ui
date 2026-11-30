/* Поднятие изолированной демо-БД на кластере 5450, API и Vite dev-сервера для съёмки скриншотов docs:shots. */
import { createServer } from 'node:net';
import { join } from 'node:path';
import type { Subprocess } from 'bun';
import { createSql } from '@erp/db';
import { runSeed } from '../packages/db/src/seed';
import { setupTestDatabase } from '@erp/db/testing';
import { ROOT } from './docs-lib';

const DEFAULT_SHOTS_DB = 'postgres://postgres@127.0.0.1:5450/futureerp_shots_test';

export interface ShotsEnv {
  webBaseUrl: string;
  apiBaseUrl: string;
  dbName: string;
  stop: () => Promise<void>;
}

/** Свободный локальный TCP-порт на 127.0.0.1 */
async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') return reject(new Error('Не удалось получить порт'));
      srv.close(err => (err ? reject(err) : resolve(addr.port)));
    });
  });
}

function captureLogs(proc: Subprocess<'ignore', 'pipe', 'pipe'>, ring: string[], maxLines = 40) {
  const read = async (stream: ReadableStream<Uint8Array>) => {
    const dec = new TextDecoder();
    let buf = '';
    for await (const chunk of stream) {
      buf += dec.decode(chunk, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop() ?? '';
      for (const l of lines) {
        if (!l) continue;
        ring.push(l);
        if (ring.length > maxLines) ring.shift();
      }
    }
  };
  void read(proc.stdout);
  void read(proc.stderr);
}

async function waitHttp(url: string, proc: Subprocess<'ignore', 'pipe', 'pipe'>, logs: string[], label: string, timeoutMs = 45_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) {
      throw new Error(`${label} завершился до старта (код ${proc.exitCode}):\n${logs.join('\n')}`);
    }
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      /* ещё запускается */
    }
    await Bun.sleep(250);
  }
  throw new Error(`Таймаут ожидания ${label} (${url}):\n${logs.join('\n')}`);
}

/** Поднимает временную БД (никогда не трогая рабочую .env-БД), сидирует демо-данные и запускает API + Vite */
export async function startShotsEnv(): Promise<ShotsEnv> {
  const adminTarget = process.env.TEST_ADMIN_DATABASE_URL || DEFAULT_SHOTS_DB;
  const parsed = new URL(adminTarget);
  const dbName = parsed.pathname.slice(1);
  if (dbName === 'futureerp_dev' || parsed.port === '5433') {
    throw new Error(`Отказ запуска на рабочей БД (${adminTarget}): укажите отдельную тестовую БД на 5450`);
  }
  process.env.TEST_ADMIN_DATABASE_URL = adminTarget;

  console.log(`[docs:shots] Подготовка изолированной БД ${dbName} (${parsed.hostname}:${parsed.port})...`);
  const db = await setupTestDatabase();
  const sql = createSql(db.appUrl, { max: 4 });
  try {
    await runSeed(sql, msg => console.log(`[docs:shots] ${msg}`));
  } finally {
    await sql.end();
  }

  const apiPort = await freePort();
  const webPort = await freePort();
  const apiBaseUrl = `http://127.0.0.1:${apiPort}`;
  const webBaseUrl = `http://127.0.0.1:${webPort}/app`;
  const apiLogs: string[] = [];
  const webLogs: string[] = [];

  const apiProc = Bun.spawn(['bun', 'src/index.ts'], {
    cwd: join(ROOT, 'apps/api'),
    stdout: 'pipe',
    stderr: 'pipe',
    stdin: 'ignore',
    env: {
      ...process.env,
      NODE_ENV: 'development',
      API_PORT: String(apiPort),
      DATABASE_URL: db.appUrl,
      ADMIN_DATABASE_URL: db.adminUrl,
      DATABASE_URL_DDL: db.ddlUrl,
      AUTH_RATE_LIMIT_MAX: '200',
      CORS_ORIGINS: `http://127.0.0.1:${webPort},http://localhost:${webPort}`,
    },
  });
  captureLogs(apiProc, apiLogs);

  let webProc: Subprocess<'ignore', 'pipe', 'pipe'> | null = null;
  const stop = async () => {
    for (const p of [webProc, apiProc]) {
      if (!p || p.exitCode !== null) continue;
      p.kill('SIGTERM');
      await Promise.race([p.exited, Bun.sleep(3000)]);
      if (p.exitCode === null) p.kill('SIGKILL');
    }
  };

  try {
    await waitHttp(`${apiBaseUrl}/health`, apiProc, apiLogs, 'API');
    console.log(`[docs:shots] API запущен на ${apiBaseUrl}`);

    webProc = Bun.spawn(['bunx', 'vite', '--host', '127.0.0.1', '--port', String(webPort), '--strictPort'], {
      cwd: join(ROOT, 'apps/web'),
      stdout: 'pipe',
      stderr: 'pipe',
      stdin: 'ignore',
      env: { ...process.env, VITE_API_PROXY: apiBaseUrl },
    });
    captureLogs(webProc, webLogs);
    await waitHttp(`${webBaseUrl}/`, webProc, webLogs, 'Web (Vite)');
    console.log(`[docs:shots] Web запущен на ${webBaseUrl}/`);
    return { webBaseUrl, apiBaseUrl, dbName, stop };
  } catch (err) {
    await stop();
    throw err;
  }
}

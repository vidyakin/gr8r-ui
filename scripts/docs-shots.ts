/* Автоскриншоты пользовательской документации: bun run docs:shots [--only=key1,key2] [--landing]
   Поднимает изолированную демо-БД на кластере 5450, API и Vite, проходит по манифесту в светлой теме (1440×900, ru),
   сохраняет PNG в docs/user/img/ и при --landing обновляет кадры модулей в apps/landing/public/modules/. */
import { existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { DOCS_DIR, ROOT } from './docs-lib';
import { DOCS_SHOTS, type ShotSpec } from './docs-shots-manifest';
import { startShotsEnv } from './docs-shots-server';

const MIN_SHOT_BYTES = 10 * 1024;
const IMG_DIR = join(DOCS_DIR, 'img');
const LANDING_MODULES_DIR = join(ROOT, 'apps/landing/public/modules');

function parseArgs(argv: string[]) {
  let landing = false;
  let onlyRaw = '';
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--landing') landing = true;
    else if (a.startsWith('--only=')) onlyRaw = a.slice('--only='.length);
    else if (a === '--only' && argv[i + 1]) onlyRaw = argv[++i]!;
  }
  const only = onlyRaw ? onlyRaw.split(',').map(s => s.trim()).filter(Boolean) : null;
  if (only) {
    const known = new Set(DOCS_SHOTS.map(s => s.key));
    const unknown = only.filter(k => !known.has(k));
    if (unknown.length) throw new Error(`Неизвестные ключи в --only: ${unknown.join(', ')}`);
  }
  const shots = only ? DOCS_SHOTS.filter(s => only.includes(s.key)) : DOCS_SHOTS;
  return { landing, shots };
}

function findChrome(): string {
  const candidates = [
    process.env.CHROMIUM_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/opt/pw-browsers/chromium-1194/chrome-linux/chrome',
  ].filter((p): p is string => !!p);
  for (const p of candidates) if (existsSync(p)) return p;

  const pwCache = join(homedir(), 'Library/Caches/ms-playwright');
  if (existsSync(pwCache)) {
    for (const dir of readdirSync(pwCache).filter(d => d.startsWith('chromium-')).sort().reverse()) {
      for (const arch of ['chrome-mac-arm64', 'chrome-mac']) {
        const bin = join(pwCache, dir, arch, 'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing');
        if (existsSync(bin)) return bin;
      }
    }
  }
  return chromium.executablePath();
}

function loadSharp() {
  const req = createRequire(join(ROOT, 'packages/db/package.json'));
  return req('sharp') as (input: string) => {
    resize(w: number, h: number, opts?: Record<string, unknown>): {
      jpeg(opts?: Record<string, unknown>): { toFile(path: string): Promise<unknown> };
    };
  };
}

async function signInAndSetup(page: Page, webBaseUrl: string) {
  await page.goto(`${webBaseUrl}/#/signin`, { waitUntil: 'domcontentloaded' });
  await page.fill('#l-email', 'demo@future-erp.dev');
  await page.fill('#l-pw', 'demo1234');
  await page.click('#login-btn');
  await page.waitForSelector('.topbar', { timeout: 20_000 });

  const wsId = await page.evaluate(async () => {
    const r = await (await fetch('/api/workspaces', { credentials: 'include' })).json();
    const list = (r.items ?? r) as { id: string; name: string }[];
    const ws = list.find(w => w.name === 'FutureERP') ?? list[0];
    if (!ws) throw new Error('Воркспейс FutureERP не найден');
    localStorage.setItem('erp-ui.workspace', ws.id);
    localStorage.setItem('erp-ui.locale', 'ru');
    localStorage.setItem(
      'erp-ui.prefs',
      JSON.stringify({ theme: 'light', accent: 'indigo', density: 'comfortable', side: 'comfortable', motion: 'reduce' }),
    );
    await fetch('/api/auth/me', {
      method: 'PATCH',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ locale: 'ru' }),
    });
    return ws.id;
  });

  await page.goto(`${webBaseUrl}/#/overview`, { waitUntil: 'domcontentloaded' });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.topbar', { timeout: 20_000 });
  const envState = await page.evaluate(() => ({
    theme: document.documentElement.dataset.theme ?? null,
    lang: document.documentElement.lang,
  }));
  if (envState.theme !== 'light' || envState.lang !== 'ru') {
    throw new Error(`Ожидалась светлая тема и ru-локаль, получено: ${JSON.stringify(envState)}`);
  }
  console.log(`[docs:shots] Авторизован demo@future-erp.dev, воркспейс FutureERP (${wsId}), тема=light, язык=ru`);
}

async function captureShot(
  page: Page,
  webBaseUrl: string,
  shot: ShotSpec,
  landing: boolean,
  sharpFn: ReturnType<typeof loadSharp> | null,
) {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  const onPageErr = (e: Error) => pageErrors.push(e.message);
  const onConsole = (m: { type(): string; text(): string }) => {
    if (m.type() === 'error') consoleErrors.push(m.text());
  };
  page.on('pageerror', onPageErr);
  page.on('console', onConsole);

  try {
    const hashPath = shot.route.replace(/^\/?#\/?/, '/');
    await page.goto(`${webBaseUrl}/#${hashPath}`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(120);
    const main = page.locator('#main-content');
    try {
      await main.locator(shot.ready).first().waitFor({ state: 'visible', timeout: 20_000 });
    } catch (e) {
      const diag = await page.evaluate(() => ({
        href: location.href,
        hasMain: !!document.querySelector('#main-content'),
        mainText: document.querySelector('#main-content')?.textContent?.slice(0, 200) ?? '',
        bodyText: document.body.textContent?.slice(0, 200) ?? '',
      }));
      throw new Error(`${e instanceof Error ? e.message : String(e)} | diag=${JSON.stringify(diag)}`);
    }

    if (shot.steps) {
      for (const step of shot.steps) {
        await main.locator(step.click).first().click();
        await main.locator(step.waitFor).first().waitFor({ state: 'visible', timeout: 20_000 });
      }
    }

    await page.waitForFunction(() => document.querySelectorAll('#main-content .sk').length === 0, null, { timeout: 15_000 });
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(shot.settleMs ?? 250);

    const uiIssues = await page.evaluate(() => {
      const root = document.querySelector('#main-content');
      const visible = (sel: string) =>
        [...document.querySelectorAll<HTMLElement>(sel)].some(el => el.offsetParent !== null || el.getClientRects().length > 0);
      const msgs: string[] = [];
      if (!root) msgs.push('нет #main-content');
      if (visible('#main-content .alert.danger')) msgs.push('обнаружен .alert.danger');
      if (visible('#main-content .empty-state.err')) msgs.push('обнаружен .empty-state.err');
      if (visible('.toast[data-type="error"]')) msgs.push('обнаружен тост ошибки');
      if (document.querySelectorAll('#main-content .sk').length > 0) msgs.push('остались скелетоны .sk');
      if (document.documentElement.dataset.theme !== 'light') msgs.push(`тема=${document.documentElement.dataset.theme}`);
      return msgs;
    });

    if (pageErrors.length) throw new Error(`pageerror: ${pageErrors.join('; ')}`);
    if (consoleErrors.length) throw new Error(`console.error: ${consoleErrors.join('; ')}`);
    if (uiIssues.length) throw new Error(`UI ошибки: ${uiIssues.join('; ')}`);

    const outPng = join(IMG_DIR, `${shot.key}.png`);
    await page.screenshot({ path: outPng });
    const bytes = statSync(outPng).size;
    if (bytes <= MIN_SHOT_BYTES) throw new Error(`Скриншот ${shot.key}.png слишком мал (${bytes} байт)`);

    let landingInfo = '';
    if (landing && shot.landing && sharpFn) {
      const outJpg = join(LANDING_MODULES_DIR, shot.landing.module, shot.landing.file);
      mkdirSync(dirname(outJpg), { recursive: true });
      await sharpFn(outPng).resize(1280, 800, { fit: 'cover', position: 'top' }).jpeg({ quality: 85, progressive: true }).toFile(outJpg);
      landingInfo = ` → landing:${shot.landing.module}/${shot.landing.file}`;
    }
    console.log(`  ✓ ${shot.key}.png (${Math.round(bytes / 1024)} КБ)${landingInfo}`);
  } finally {
    page.off('pageerror', onPageErr);
    page.off('console', onConsole);
  }
}

async function main() {
  const { landing, shots } = parseArgs(process.argv.slice(2));
  mkdirSync(IMG_DIR, { recursive: true });
  const sharpFn = landing ? loadSharp() : null;
  const env = await startShotsEnv();
  const browser = await chromium.launch({ executablePath: findChrome(), headless: true, args: ['--no-sandbox'] });

  try {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      colorScheme: 'light',
      locale: 'ru-RU',
    });
    await context.addInitScript(() => {
      localStorage.setItem('erp-ui.locale', 'ru');
      localStorage.setItem(
        'erp-ui.prefs',
        JSON.stringify({ theme: 'light', accent: 'indigo', density: 'comfortable', side: 'comfortable', motion: 'reduce' }),
      );
      if (document.documentElement) document.documentElement.dataset.theme = 'light';
    });

    const page = await context.newPage();
    await signInAndSetup(page, env.webBaseUrl);

    const failed: string[] = [];
    for (const shot of shots) {
      try {
        await captureShot(page, env.webBaseUrl, shot, landing, sharpFn);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`  ✗ ${shot.key}: ${msg}`);
        failed.push(`${shot.key}: ${msg}`);
      }
    }

    if (failed.length) {
      throw new Error(`Скриншоты с ошибками (${failed.length}/${shots.length}):\n${failed.join('\n')}`);
    }
    console.log(`[docs:shots] Готово: снято ${shots.length} скриншотов в docs/user/img/`);
  } finally {
    await browser.close();
    await env.stop();
  }
}

main().catch(err => {
  console.error('[docs:shots] ОШИБКА:', err instanceof Error ? err.message : err);
  process.exit(1);
});

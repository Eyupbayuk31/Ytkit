import { test, expect } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));

function pickPython(): string {
  const winVenv = path.join(repoRoot, 'service', '.venv', 'Scripts', 'python.exe');
  if (fs.existsSync(winVenv)) return winVenv;
  const nixVenv = path.join(repoRoot, 'service', '.venv', 'bin', 'python');
  if (fs.existsSync(nixVenv)) return nixVenv;
  return process.platform === 'win32' ? 'python' : 'python3';
}

async function waitForHealth(port: number, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`SaveKit service did not become healthy on port ${port}`);
}

test('offline smoke: open panel, queue download with SAVEKIT_FAKE_ENGINE=1, see completion', async ({ page }) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'savekit-e2e-'));
  const dataDir = path.join(tmpDir, 'data');
  const dlDir = path.join(tmpDir, 'downloads');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(dlDir, { recursive: true });

  const port = 48788;
  const py = pickPython();

  const child: ChildProcess = spawn(
    py,
    ['-m', 'savekit_service.main', '--no-lock', '--port', String(port)],
    {
      cwd: path.join(repoRoot, 'service'),
      env: {
        ...process.env,
        SAVEKIT_DATA_DIR: dataDir,
        SAVEKIT_DOWNLOAD_DIR: dlDir,
        SAVEKIT_FAKE_ENGINE: '1',
        SAVEKIT_NO_NOTIFY: '1',
        SAVEKIT_DISABLE_SCHEDULER: '1',
        SAVEKIT_SKIP_OS_TASKS: '1',
        SAVEKIT_NO_CLIPBOARD_WIN32: '1',
      },
      stdio: 'pipe',
    },
  );

  try {
    await waitForHealth(port);
    const cfg = JSON.parse(fs.readFileSync(path.join(dataDir, 'config.json'), 'utf-8')) as { token: string };
    expect(cfg.token).toBeTruthy();

    // Open dashboard with bootstrap token
    await page.goto(`http://127.0.0.1:${port}/?token=${encodeURIComponent(cfg.token)}`);
    await expect(page.getByRole('heading', { name: 'SaveKit' })).toBeVisible();

    await page.getByRole('button', { name: 'Sonra devam et' }).click();

    // Token must be scrubbed from browser address bar
    await expect.poll(() => page.url()).not.toContain(cfg.token);

    // Inspect & queue a fake YouTube URL without any network calls
    const urlInput = page.locator('input[type="url"], input[placeholder*="http"], input[placeholder*="bağlantı"]').first();
    await urlInput.fill('https://www.youtube.com/watch?v=fakeE2E0001');
    await urlInput.press('Enter');

    const downloadBtn = page.getByRole('button', { name: /^İndir$/i });
    await expect(downloadBtn).toBeVisible({ timeout: 10_000 });
    await downloadBtn.click();

    // Verify completion via API + UI
    await expect
      .poll(async () => {
        const res = await fetch(`http://127.0.0.1:${port}/api/jobs`, {
          headers: { 'X-SaveKit-Token': cfg.token },
        });
        const data = (await res.json()) as { jobs: Array<{ status: string; outputPath: string | null }> };
        return data.jobs.find((j) => j.status === 'completed')?.outputPath ?? null;
      }, { timeout: 15_000 })
      .toBeTruthy();

    await page.getByRole('button', { name: 'Ayarlar', exact: true }).click();
    await page.getByLabel('Dil', { exact: true }).selectOption('en');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText('Settings saved.', { exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('button', { name: 'Settings', exact: true })).toBeVisible();
  } finally {
    child.kill();
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // best effort
    }
  }
});

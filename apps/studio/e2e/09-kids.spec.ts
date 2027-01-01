import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RESEARCHER, ensureAccounts, expect, horizontalOverflow, login, test } from './helpers.ts';

/** K. 아기 영상 화면: 완성본 보기·내려받기, 새 첫 그림 미리보기 (가짜 저장소 폴더) */
const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');

test('K1 아기 영상: 완성본이 재생되고 내려받아지며 가로로 넘치지 않는다', async ({ page }) => {
  const runs = path.join(process.env.E2E_DATA_DIR!, 'kids/runs');
  for (const id of ['jeon-100', 'jeon-200']) fs.mkdirSync(path.join(runs, id), { recursive: true });
  fs.copyFileSync(path.join(fixtures, 'tiny.mp4'), path.join(runs, 'jeon-100/kids_jeon.mp4'));
  for (const f of ['jeon-100/kf0.png', 'jeon-200/kf0.png', 'jeon-200/kf1.png']) fs.copyFileSync(path.join(fixtures, 'tiny.png'), path.join(runs, f));
  fs.utimesSync(path.join(runs, 'jeon-100/kids_jeon.mp4'), new Date('2026-12-01'), new Date('2026-12-01'));

  await ensureAccounts(page.request);
  await login(page.request, RESEARCHER);
  await page.goto('/#/');
  await page.getByRole('navigation', { name: '주요 메뉴' }).getByRole('link', { name: '아기 영상' }).click();
  const card = page.getByRole('region', { name: '전 지킴이 오빠' });
  await expect(card.getByText('겹치면 눅눅해! 내가 지켜!')).toBeVisible();
  await expect(card.getByText(/다음 판 첫 그림 미리보기/)).toBeVisible();
  await expect(page.getByText(/AI로 만든 영상/)).toBeVisible();

  const video = card.locator('video').first();
  await video.evaluate((v: HTMLVideoElement) => {
    v.muted = true;
    return v.play();
  });
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(2);

  const download = page.waitForEvent('download');
  await card.getByRole('link', { name: '영상 내려받기' }).click();
  expect((await download).suggestedFilename()).toContain('kids_jeon.mp4');
  for (const s of await card.locator('summary').all()) await s.click();
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
  if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT, fullPage: true });
});

test('K2 영상 만들기: 열쇠가 없으면 안내, 있으면 확인창을 거쳐 하나만 시작하고 멈출 수 있다', async ({ page }) => {
  const toggle = async (on: boolean) => (await (await page.request.post('/__e2e/kids-make', { data: { on } })).json()) as { dispatches: { inputs: Record<string, string> }[] };
  await ensureAccounts(page.request);
  await login(page.request, RESEARCHER);
  await toggle(false);
  await page.goto('/#/kids');
  const card = page.getByRole('region', { name: '달걀 까기 대결' });
  await card.getByRole('button', { name: '영상 만들기' }).click();
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByText('KIDS_GITHUB_TOKEN').first()).toBeVisible();
  if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT.replace('.png', '-key.png') });
  await sheet.getByRole('button', { name: '닫기' }).click();

  await toggle(true);
  await page.reload();
  await card.getByRole('button', { name: '영상 만들기' }).click();
  await expect(sheet.getByRole('radio', { name: /첫 그림만 먼저 보기/ })).toBeChecked();
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
  if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT.replace('.png', '-make.png') });
  await sheet.getByRole('button', { name: '크레딧 쓰고 만들기' }).click();
  await expect(page.getByText('달걀 까기 대결 첫 그림: 차례를 기다리고 있어요')).toBeVisible();
  await expect(page.getByText('달걀 까기 대결 첫 그림: 차례를 기다리고 있어요')).toBeInViewport();
  await expect(card.getByRole('button', { name: '영상 만들기' })).toBeDisabled();
  expect((await toggle(true)).dispatches.map((d) => d.inputs)).toEqual([{ story: 'egg', keyframes_only: 'true' }]);
  if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT.replace('.png', '-busy.png') });

  page.once('dialog', (d) => void d.accept());
  await page.getByRole('button', { name: '멈추기' }).click();
  await expect(page.getByText(/달걀 까기 대결 첫 그림: 만들기를 멈췄어요/)).toBeVisible();
  await expect(card.getByRole('button', { name: '영상 만들기' })).toBeEnabled();
  await toggle(false);
});

test('K3 인스타그램 올리기: 연결 → 시험 → 켜기 → 보고 승인해 예약, 실제 게시는 하지 않는다', async ({ page }) => {
  const calls = async () => (await (await page.request.get('/__e2e/meta-calls')).json()) as { published: number };
  const run = path.join(process.env.E2E_DATA_DIR!, 'kids/runs/walnut-300');
  fs.mkdirSync(run, { recursive: true });
  fs.copyFileSync(path.join(fixtures, 'tiny.mp4'), path.join(run, 'kids_walnut.mp4'));
  await ensureAccounts(page.request);
  await login(page.request, RESEARCHER);
  await page.request.post('/__e2e/instagram', { data: { on: true } });
  const published = (await calls()).published;
  page.on('dialog', (d) => void d.accept());
  try {
    await page.goto('/#/kids');
    const setup = page.getByRole('region', { name: '인스타그램 올리기' });
    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT.replace('.png', '-ig1.png') });
    await setup.getByRole('button', { name: '인스타그램 계정 연결' }).click();
    await expect(page.getByText('인스타그램 연결 완료')).toBeVisible();
    await page.goto('/#/kids');
    await setup.getByRole('button', { name: '올리기 시험' }).click();
    await expect(setup.getByText('올리기 직전까지 잘 됐어요.')).toBeVisible({ timeout: 15_000 });
    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT.replace('.png', '-ig2.png') });
    await setup.getByRole('button', { name: '예약 게시 켜기' }).click();
    await expect(setup.getByText(/준비가 끝났어요/)).toBeVisible();

    await page.getByRole('region', { name: '똑같이 나누기' }).getByRole('button', { name: '인스타그램에 올리기' }).click();
    const sheet = page.getByRole('dialog');
    await expect(sheet.getByLabel(/설명 글/)).toHaveValue(/AI로 만든 가상 인물이에요/);
    const send = sheet.getByRole('button', { name: '승인하고 예약하기' });
    await expect(send).toBeDisabled();
    await sheet.getByLabel(/영상을 끝까지 봤고/).check();
    await sheet.getByLabel(/재료·분량·순서가 맞아요/).check();
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT.replace('.png', '-ig3.png') });
    await send.click();
    await expect(setup.getByText('예약됨')).toBeVisible();
    await expect(setup.getByText('예약됨')).toBeInViewport();
    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT.replace('.png', '-ig4.png') });
    await setup.getByRole('button', { name: '예약 취소' }).click();
    await expect(setup.getByText('취소', { exact: true })).toBeVisible();
    expect((await calls()).published).toBe(published);
  } finally {
    await page.request.put('/api/auto/settings', { data: { autoPost: false } });
    await page.request.post('/__e2e/instagram', { data: { on: false } });
  }
});

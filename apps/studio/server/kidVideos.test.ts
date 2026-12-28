import './testDataDir.ts';
import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app.ts';
import { Auth } from './auth.ts';
import { DATA_DIR } from './config.ts';
import { openDb } from './db.ts';
import type { KidOverview } from './kidVideos.ts';
import { Repo } from './repo.ts';

const RUNS = path.join(DATA_DIR, 'kids', 'runs');
let root = '';
let close: () => void;
let auth: Auth;

function put(run: string, files: Record<string, string>, at: string) {
  const dir = path.join(RUNS, run);
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, text] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), text);
    fs.utimesSync(path.join(dir, name), new Date(at), new Date(at));
  }
}
const overview = async () => (await (await fetch(`${root}/api/kids`)).json()) as KidOverview;

beforeAll(async () => {
  const repo = new Repo(openDb(':memory:'));
  auth = new Auth(repo.db);
  const server = createApp(repo, { startRender: () => 0, auth }).listen(0);
  await new Promise((r) => server.once('listening', r));
  root = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => server.close();
});
afterAll(() => close());

describe('아기 영상', () => {
  it('저장소가 없으면 이야기만 보여 준다', async () => {
    const r = await overview();
    expect(r.connected).toBe(false);
    expect(r.stories.map((s) => s.id).sort()).toEqual(['egg', 'jeon', 'spinach', 'walnut']);
    expect(r.stories.every((s) => s.runs.length === 0 && s.lines.length > 0 && s.ingredients.length > 0)).toBe(true);
  });

  it('이야기별로 새 판부터, 완성 영상·첫 그림(장면 순서)·길이·크레딧을 묶는다', async () => {
    const summary = { story: 'jeon', duration: 21.4, warnings: ['검은 화면 1곳'], cost: { gpu_est_usd: 2.5, judge_usd: 0.123 } };
    put('jeon-1', { 'kids_jeon.mp4': '0123456789', 'kf10.png': 'p', 'kf2.png': 'p', 'summary.json': JSON.stringify(summary), 'beat0_t0.mp4': 'x', 'judge_videos.json': '{}' }, '2026-12-16T03:00:00Z');
    put('jeon-2', { 'kf0.png': 'p' }, '2026-12-26T03:00:00Z');
    put('egg-1', { 'kids_egg.mp4': 'v', 'kids_egg_silent.mp4': 'v', 'summary.json': '{ 쓰는 중' }, '2026-12-10T03:00:00Z');
    put('walnut-9', { 'line0.wav': 'x' }, '2026-12-27T03:00:00Z');
    const r = await overview();
    expect(r.connected).toBe(true);
    expect(r.stories.map((s) => s.id)).toEqual(['jeon', 'egg', 'spinach', 'walnut']);
    const [preview, done] = r.stories[0]!.runs;
    expect(preview).toMatchObject({ id: 'jeon-2', videos: [], frames: ['/media/kids/jeon-2/kf0.png'], seconds: null, costUsd: null });
    expect(done).toMatchObject({ id: 'jeon-1', videos: [{ url: '/media/kids/jeon-1/kids_jeon.mp4', silent: false }], frames: ['/media/kids/jeon-1/kf2.png', '/media/kids/jeon-1/kf10.png'], seconds: 21.4, costUsd: 2.62, warnings: ['검은 화면 1곳'] });
    // 요약이 깨져 있어도 영상은 보인다
    expect(r.stories[1]!.runs[0]!.videos.map((v) => v.silent)).toEqual([false, true]);
  });

  it('영상은 이어 보기(Range)가 되고 내려받기 이름이 붙는다', async () => {
    const part = await fetch(`${root}/media/kids/jeon-1/kids_jeon.mp4`, { headers: { range: 'bytes=2-4' } });
    expect(part.status).toBe(206);
    expect(await part.text()).toBe('234');
    const dl = await fetch(`${root}/media/kids/jeon-1/kids_jeon.mp4?download`);
    expect(dl.headers.get('content-disposition')).toBe('attachment; filename=jeon-1-kids_jeon.mp4');
  });

  it('제작 중간 파일·판정 기록·바깥 폴더는 열 수 없다', async () => {
    for (const p of ['jeon-1/summary.json', 'jeon-1/beat0_t0.mp4', 'jeon-1/judge_videos.json', 'jeon-1/kids_none.mp4?download', '..%2Fjeon-1/kids_jeon.mp4', '%2e%2e/kf0.png', 'jeon-1/..%2F..%2Fstudio.db', '.hidden/kf0.png']) {
      const r = await fetch(`${root}/media/kids/${p}`);
      expect(r.status, p).toBe(404);
      expect(r.headers.get('content-disposition'), p).toBeNull();
    }
  });

  it('계정이 있으면 로그인해야 목록과 영상을 볼 수 있다', async () => {
    auth.addUser('kidtester', '시험', 'kid tester password 1');
    expect((await fetch(`${root}/api/kids`)).status).toBe(401);
    expect((await fetch(`${root}/media/kids/jeon-1/kids_jeon.mp4`)).status).toBe(401);
  });
});

import './testDataDir.ts';
import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from './app.ts';
import { DATA_DIR, ROOT } from './config.ts';
import { openDb } from './db.ts';
import { FAKE_GH_TOKEN, fakeGithubRouter, newFakeGithubState } from './fakeGithub.ts';
import { KidMaker, STEP_BUDGET, STEP_MAKE, type KidMakeStatus } from './kidMake.ts';
import { Repo } from './repo.ts';

const github = newFakeGithubState();
let root = '';
let maker: KidMaker;
const closers: (() => void)[] = [];
const listen = async (app: express.Express) => {
  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  closers.push(() => server.close());
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};

beforeAll(async () => {
  vi.stubEnv('KIDS_GITHUB_API', await listen(express().use(fakeGithubRouter(github))));
  // 시험마다 새 상태로 (10초 기억·방금 시작한 작업)
  const fresh = { status: () => maker.status(), start: (i: object) => maker.start(i), cancel: (id: unknown) => maker.cancel(id) } as KidMaker;
  root = await listen(createApp(new Repo(openDb(':memory:')), { startRender: () => 0, kidMaker: fresh }));
  for (const [run, file] of [['jeon-1', 'kids_jeon.mp4'], ['walnut-7', 'kf0.png']] as const) {
    fs.mkdirSync(path.join(DATA_DIR, 'kids/runs', run), { recursive: true });
    fs.writeFileSync(path.join(DATA_DIR, 'kids/runs', run, file), 'x');
  }
});
afterAll(() => {
  closers.forEach((c) => c());
  vi.unstubAllEnvs();
});
beforeEach(() => {
  Object.assign(github, newFakeGithubState());
  maker = new KidMaker();
  vi.stubEnv('KIDS_GITHUB_TOKEN', FAKE_GH_TOKEN);
});

async function call(method: string, url: string, body?: unknown) {
  const res = await fetch(`${root}/api${url}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
}
const status = async () => (await call('GET', '/kids/make')).body as KidMakeStatus;
const run = (id: number, st: string, conclusion: string | null = null, title = 'Kid produce: jeon (video)') => ({ id, status: st, conclusion, display_title: title, created_at: '2027-01-01T03:00:00Z' });

describe('아기 영상 만들기', () => {
  it('열쇠가 없으면 설정 전으로 알리고 시작하지 않는다', async () => {
    vi.stubEnv('KIDS_GITHUB_TOKEN', '');
    expect(await status()).toEqual({ configured: false, active: null, last: null, problem: '' });
    expect((await call('POST', '/kids/make', { story: 'jeon', mode: 'video', confirm: true })).status).toBe(409);
    expect(github.dispatches).toEqual([]);
  });

  it('첫 그림만 · 처음부터 · 이어서를 정해진 입력으로만 시작한다 (예산 입력은 넘길 수 없다)', async () => {
    const make = async (body: object) => {
      github.runs = [];
      maker = new KidMaker();
      return (await call('POST', '/kids/make', { confirm: true, ...body })).status;
    };
    expect(await make({ story: 'jeon', mode: 'frames', reserve: '0', takes: '9', inputs: { reserve: '0' } })).toBe(202);
    expect(await make({ story: 'jeon', mode: 'video' })).toBe(202);
    expect(await make({ story: 'walnut', mode: 'continue' })).toBe(202);
    expect(github.dispatches).toEqual([
      { ref: 'main', inputs: { story: 'jeon', keyframes_only: 'true' } },
      { ref: 'main', inputs: { story: 'jeon', keyframes_only: 'false' } },
      { ref: 'main', inputs: { story: 'walnut', keyframes_only: 'false', run_id: 'walnut-7' } },
    ]);
  });

  it('확인 없음·없는 이야기·모르는 방식·이어서 만들 그림 없음은 시작하지 않는다', async () => {
    for (const [body, code] of [
      [{ story: 'jeon', mode: 'video' }, 400],
      [{ story: 'jeon,walnut', mode: 'video', confirm: true }, 404],
      [{ story: 'jeon', mode: 'all', confirm: true }, 400],
      [{ story: 'jeon', mode: 'continue', confirm: true }, 409],
    ] as const) expect((await call('POST', '/kids/make', body)).status, JSON.stringify(body)).toBe(code);
    expect(github.dispatches).toEqual([]);
  });

  it('도는 작업이 있거나 동시에 두 번 누르면 하나만 시작한다', async () => {
    github.runs = [run(1, 'in_progress')];
    expect((await call('POST', '/kids/make', { story: 'jeon', mode: 'video', confirm: true })).status).toBe(409);
    github.runs = [];
    github.lag = true;
    const body = { story: 'jeon', mode: 'video', confirm: true };
    const codes = (await Promise.all([call('POST', '/kids/make', body), call('POST', '/kids/make', body)])).map((r) => r.status).sort();
    expect(codes).toEqual([202, 409]);
    // GitHub 목록에 아직 안 보여도 도는 중으로 친다
    expect((await call('POST', '/kids/make', body)).status).toBe(409);
    expect((await status()).active).toMatchObject({ stories: ['jeon'], state: 'waiting' });
    expect(github.dispatches).toHaveLength(1);
  });

  it('진행 단계와 끝난 이유를 구분한다', async () => {
    const steps = (budget: [string, string | null], make: [string, string | null]) => [
      { name: STEP_BUDGET, status: budget[0], conclusion: budget[1] },
      { name: STEP_MAKE, status: make[0], conclusion: make[1] },
    ];
    const cases = [
      ['in_progress', null, steps(['in_progress', null], ['pending', null]), 'checking'],
      ['in_progress', null, steps(['completed', 'success'], ['in_progress', null]), 'making'],
      ['queued', null, [], 'waiting'],
      ['completed', 'failure', steps(['completed', 'failure'], ['completed', 'skipped']), 'no-credit'],
      ['completed', 'failure', steps(['completed', 'success'], ['completed', 'failure']), 'failed'],
      ['completed', 'cancelled', [], 'canceled'],
      ['completed', 'success', [], 'done'],
    ] as const;
    for (const [st, conclusion, s, want] of cases) {
      maker = new KidMaker();
      github.runs = [run(5, st, conclusion, 'Kid produce: jeon,walnut (frames)')];
      github.steps = { 5: [...s] };
      const r = await status();
      expect(st === 'completed' ? r.last : r.active, want).toMatchObject({ state: want, stories: ['jeon', 'walnut'], framesOnly: true });
    }
  });

  it('멈추기는 지금 도는 그 작업만', async () => {
    github.runs = [run(8, 'in_progress'), run(7, 'completed', 'success')];
    expect((await call('POST', '/kids/make/cancel', { id: 7 })).status).toBe(409);
    expect((await call('POST', '/kids/make/cancel', { id: 8 })).status).toBe(200);
    expect(github.canceled).toEqual([8]);
    expect((await status()).active).toBeNull();
  });

  it('열쇠 문제는 할 일로 알리고 열쇠·GitHub 본문은 내보내지 않는다', async () => {
    for (const [code, want] of [[401, /기한/], [403, /권한/], [404, /권한/], [500, /잠시/]] as const) {
      github.fail = code;
      maker = new KidMaker();
      const s = await status();
      expect(s.problem).toMatch(want);
      const post = await call('POST', '/kids/make', { story: 'jeon', mode: 'video', confirm: true });
      expect(post.status).toBe(502);
      expect(JSON.stringify([s, post.body])).not.toMatch(new RegExp(`${FAKE_GH_TOKEN}|secret detail`));
    }
  });

  it('작업 파일의 단계·제목·입력 이름이 이 코드와 같고, 예산 확인이 제작보다 먼저다', () => {
    const yml = fs.readFileSync(path.join(ROOT, '.github/workflows/kid-produce.yml'), 'utf8');
    const budget = yml.indexOf(`- name: ${STEP_BUDGET}\n`);
    expect(budget).toBeGreaterThan(0);
    expect(yml.indexOf(`- name: ${STEP_MAKE}\n`)).toBeGreaterThan(budget);
    expect(yml).toContain(`run-name: "Kid produce: \${{ inputs.story }} (\${{ inputs.keyframes_only == 'true' && 'frames' || 'video' }})"`);
    for (const k of ['story', 'run_id', 'keyframes_only']) expect(yml).toContain(`\n      ${k}:\n`);
  });
});

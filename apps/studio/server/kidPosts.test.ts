import './testDataDir.ts';
import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app.ts';
import { Auth } from './auth.ts';
import { AutoPilot } from './autoPilot.ts';
import { DATA_DIR } from './config.ts';
import { openDb } from './db.ts';
import { fakeMetaRouter, newFakeMetaState } from './fakeMeta.ts';
import { Instagram } from './instagram.ts';
import { AI_NOTICE, type KidPost, type KidPostOverview } from './kidPosts.ts';
import { Repo } from './repo.ts';

/** 아기 영상 올리기 — 가짜 Meta 서버로만 시험한다 (실제 인스타그램에는 아무것도 보내지 않는다) */
const VIDEO = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../e2e/fixtures/tiny.mp4'));
const RUNS = path.join(DATA_DIR, 'kids', 'runs');
const POSTS = path.join(DATA_DIR, 'kid-posts');
const WAKE = path.join(DATA_DIR, 'next-post.json');
const ENV = ['INSTAGRAM_APP_ID', 'INSTAGRAM_APP_SECRET', 'INSTAGRAM_GRAPH_URL', 'INSTAGRAM_OAUTH_URL', 'INSTAGRAM_AUTHORIZE_URL', 'IG_POLL_MS', 'IG_POLL_TRIES', 'IG_ALLOW_HTTP', 'IG_AI_LABEL'];
const meta = newFakeMetaState();
let root = '';
let repo: Repo;
let auto: AutoPilot;
let closeAll: () => void;
const cookies: Record<string, string> = {};

const call = async (method: string, p: string, body?: unknown, who = 'heejae') => {
  const r = await fetch(`${root}/api${p}`, { method, redirect: 'manual', headers: { 'content-type': 'application/json', cookie: cookies[who]! }, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text();
  return { status: r.status, body: t.startsWith('{') ? JSON.parse(t) : t };
};
const overview = async (who?: string) => (await call('GET', '/kids/posts', undefined, who)).body as KidPostOverview;
const HOUR = 3600_000;
const later = (ms = HOUR) => new Date(Date.now() + ms).toISOString();
const good = async (over: Record<string, unknown> = {}) => ({
  run: 'jeon-1',
  file: 'kids_jeon.mp4',
  caption: (await call('GET', '/kids/posts/draft?run=jeon-1&file=kids_jeon.mp4')).body.caption as string,
  watched: true,
  recipeOk: true,
  confirm: true,
  ...over,
});
const approve = async (over?: Record<string, unknown>, who?: string) => call('POST', '/kids/posts', await good(over), who);
const settled = async (id: number) => {
  await expect.poll(async () => (await overview()).posts.find((p) => p.id === id)!.status, { timeout: 5000 }).not.toBe('posting');
  return (await overview()).posts.find((p) => p.id === id) as KidPost;
};
const connect = async () => {
  const { body } = await call('POST', '/instagram/connect');
  const to = (await fetch(body.url, { redirect: 'manual' })).headers.get('location')!;
  expect((await fetch(to)).status).toBe(200);
};

beforeAll(async () => {
  const m = express();
  m.use(fakeMetaRouter(meta));
  const ms = m.listen(0);
  await new Promise((r) => ms.once('listening', r));
  const url = `http://127.0.0.1:${(ms.address() as AddressInfo).port}`;
  Object.assign(process.env, { INSTAGRAM_APP_ID: '1', INSTAGRAM_APP_SECRET: 'kid-secret', INSTAGRAM_GRAPH_URL: url, INSTAGRAM_OAUTH_URL: url, INSTAGRAM_AUTHORIZE_URL: `${url}/oauth/authorize`, IG_POLL_MS: '10', IG_POLL_TRIES: '3', IG_ALLOW_HTTP: '1' });
  repo = new Repo(openDb(':memory:'));
  const auth = new Auth(repo.db);
  auth.addUser('heejae', '이희재', 'correct horse battery', 'researcher');
  auth.addUser('helper', '도우미', 'helper horse battery');
  const ig = new Instagram(repo.db);
  auto = new AutoPilot(repo, ig);
  const s = createApp(repo, { startRender: () => 0, auth, instagram: ig, autoPilot: auto }).listen(0);
  await new Promise((r) => s.once('listening', r));
  root = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
  for (const [username, password] of [['heejae', 'correct horse battery'], ['helper', 'helper horse battery']]) {
    const r = await fetch(`${root}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password }) });
    cookies[username!] = r.headers.get('set-cookie')!.split(';')[0]!;
  }
  closeAll = () => {
    ms.close();
    s.close();
  };
});
afterAll(() => {
  closeAll();
  for (const k of ENV) delete process.env[k];
});
beforeEach(async () => {
  Object.assign(meta, newFakeMetaState());
  delete process.env.IG_AI_LABEL;
  repo.db.exec('DELETE FROM kid_posts; DELETE FROM kid_post_state; DELETE FROM auto_settings');
  fs.mkdirSync(path.join(RUNS, 'jeon-1'), { recursive: true });
  fs.writeFileSync(path.join(RUNS, 'jeon-1/kids_jeon.mp4'), VIDEO);
  await connect();
});

describe('아기 영상 올리기', () => {
  it('설명 글 초안은 원본 레시피 그대로이고 AI 안내가 들어 있다', async () => {
    const { caption } = await good();
    expect(caption).toContain('· 부침가루 1컵');
    expect(caption).toContain('5. 다 부친 전은 겹치지 않게 식힘망에 올린다.');
    expect(caption).toContain(AI_NOTICE);
    expect(caption).not.toMatch(/검토|검증|이희재/);
  });

  it('확인 없이는, 연구자가 아니면, AI 안내가 빠지거나 분량이 다르면 승인되지 않는다', async () => {
    expect((await approve({ watched: false })).status).toBe(400);
    expect((await approve({ recipeOk: undefined })).status).toBe(400);
    expect((await approve({ confirm: undefined })).status).toBe(400);
    expect((await approve({}, 'helper')).status).toBe(403);
    expect((await overview('helper')).canApprove).toBe(false);
    const { caption } = await good();
    expect((await approve({ at: later(), caption: '맛있는 김치전 #레시피' })).body.error).toContain('AI');
    expect((await approve({ at: later(), caption: caption.replace('1컵', '3컵') })).body.error).toContain('부침가루');
    expect((await approve({ at: later(), file: '../../studio.db' })).status).toBe(404);
    expect((await overview()).posts).toEqual([]);
    expect(meta.published).toBe(0);
  });

  it('지금 올리기: 규격에 맞춘 영상을 AI 표시와 함께 한 번 올리고 복사본을 지운다', async () => {
    process.env.IG_AI_LABEL = '0'; // 아기 영상은 이 설정으로도 표시를 끌 수 없다
    const r = await approve();
    expect(r.status).toBe(201);
    const p = await settled(r.body.id);
    expect(p).toMatchObject({ status: 'posted', permalink: 'https://www.instagram.com/reel/AUTO1/', approvedBy: '이희재' });
    expect(meta).toMatchObject({ published: 1, lastAiLabel: true, videoOk: true });
    expect(fs.readdirSync(POSTS)).toEqual([]);
    // 같은 이야기를 또 올리려면 한 번 더 확인
    expect(await approve()).toMatchObject({ status: 409, body: { code: 'duplicate' } });
    expect(auto.postedLast24h()).toBe(1);
  });

  it('인스타그램이 AI 표시를 받지 않으면 표시 없이 올리지 않고 실패로 남긴다', async () => {
    meta.rejectAiLabel = true;
    const p = await settled((await approve()).body.id);
    expect(p.status).toBe('failed');
    expect(p.reason).toContain('AI 정보');
    expect(meta.published).toBe(0);
    // 사람이 다시 누르면 승인한 복사본으로 다시 올린다
    meta.rejectAiLabel = false;
    expect((await settled((await call('POST', `/kids/posts/${p.id}/retry`)).body.id)).status).toBe('posted');
  });

  it('예약: 켰을 때만, 시각이 되면 승인한 그 영상을 한 번만 올린다', async () => {
    const r = await approve({ at: later() });
    expect(r.body.status).toBe('scheduled');
    expect((await approve({ at: later(), again: true })).status).toBe(409); // 같은 영상 두 번 예약
    // 승인한 뒤 원본이 다시 만들어져도 승인한 복사본을 쓴다
    fs.writeFileSync(path.join(RUNS, 'jeon-1/kids_jeon.mp4'), 'broken');
    const due = new Date(Date.now() + HOUR + 60_000);
    await auto.tick(due);
    expect(meta.published).toBe(0); // 꺼져 있음
    expect(JSON.parse(fs.readFileSync(WAKE, 'utf8'))).toEqual({ at: null });
    auto.setSettings({ autoPost: true, confirm: true });
    await auto.tick();
    expect(meta.published).toBe(0); // 아직 시각 전
    expect(JSON.parse(fs.readFileSync(WAKE, 'utf8'))).toEqual({ at: r.body.at }); // 서버를 깨울 시각
    await Promise.all([auto.tick(due), auto.kids.postDue(due, async () => null)]);
    expect((await settled(r.body.id)).status).toBe('posted');
    await auto.tick(due);
    expect(meta).toMatchObject({ published: 1, videoOk: true });
    expect(JSON.parse(fs.readFileSync(WAKE, 'utf8'))).toEqual({ at: null });
  });

  it('하루 최대에 닿으면 미루고, 6시간 넘게 지나면 올리지 않고, 취소하면 복사본을 지운다', async () => {
    auto.setSettings({ autoPost: true, dailyMax: 1, confirm: true });
    await settled((await approve()).body.id);
    expect((await approve({ again: true })).body.error).toContain('1건까지');
    const a = (await approve({ again: true, at: later() })).body as KidPost;
    const due = new Date(Date.now() + HOUR + 60_000);
    await auto.tick(due);
    const waiting = (await overview()).posts.find((p) => p.id === a.id)!;
    expect(waiting).toMatchObject({ status: 'scheduled', notBefore: new Date(due.getTime() + HOUR).toISOString() });
    expect((await call('DELETE', `/kids/posts/${a.id}`)).body.status).toBe('canceled');
    expect(fs.readdirSync(POSTS)).toEqual([]);

    const b = (await approve({ again: true, at: later() })).body as KidPost;
    await auto.tick(new Date(Date.now() + 30 * HOUR));
    expect((await overview()).posts.find((p) => p.id === b.id)).toMatchObject({ status: 'failed', reason: expect.stringContaining('6시간') });
    expect(meta.published).toBe(1);
  });

  it('올리는 도중 서버가 꺼졌으면 다시 올리지 않고 확인을 부탁한다', async () => {
    const r = await approve({ at: later() });
    repo.db.prepare("UPDATE kid_posts SET status = 'posting' WHERE id = ?").run(r.body.id);
    expect(auto.kids.recoverInterrupted()).toBe(1);
    expect((await overview()).posts[0]).toMatchObject({ status: 'failed', reason: expect.stringContaining('먼저 보고') });
    expect(fs.readdirSync(POSTS)).toHaveLength(1); // 다시 올릴 수 있게 남긴다
  });

  it('올리기 시험: 처리까지만 확인하고 게시하지 않는다', async () => {
    const body = { run: 'jeon-1', file: 'kids_jeon.mp4' };
    expect((await call('POST', '/kids/rehearse', body)).status).toBe(400);
    expect((await call('POST', '/kids/rehearse', { ...body, confirm: true }, 'helper')).status).toBe(403);
    expect((await call('POST', '/kids/rehearse', { ...body, confirm: true })).status).toBe(202);
    await expect.poll(async () => (await overview()).rehearsal?.ok).toBe(true);
    expect(meta).toMatchObject({ published: 0, lastAiLabel: true, videoOk: true });
    expect(meta.calls.some((c) => c.includes('media_publish'))).toBe(false);
    // 실패 이유를 남기고, 다시 시험할 수 있다
    meta.containerStatus = ['ERROR'];
    expect((await call('POST', '/kids/rehearse', { ...body, confirm: true })).status).toBe(202);
    await expect.poll(async () => (await overview()).rehearsal?.ok).toBe(false);
    expect((await overview()).rehearsal!.message).toContain('ERROR');
    expect((await overview()).rehearsing).toBe(false);
  });

  it('연결 상태를 로그인 없이 알 수 있지만 계정 이름은 내보내지 않는다', async () => {
    const h = await (await fetch(`${root}/api/health`)).text();
    expect(JSON.parse(h).instagram).toBe('connected');
    expect(h).not.toContain('matlab_lab');
  });
});

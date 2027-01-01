import './testDataDir.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SAMPLE_RECIPES } from '@mat-lab/recipe-core';
import { createApp } from './app.ts';
import { Auth } from './auth.ts';
import { openDb } from './db.ts';
import { Instagram, checkCaption, openToken, sealToken, igAppProblem, igConfig } from './instagram.ts';
import { Repo } from './repo.ts';

/**
 * 가짜 Meta 서버로 인스타그램 연결·게시 흐름 전체를 확인한다 (실제 계정에는 아무것도 올리지 않는다).
 * 공식 문서의 순서: 로그인 코드 → 짧은 토큰 → 장기 토큰 → 컨테이너 → 상태 FINISHED → media_publish → permalink
 */
const LONG_TOKEN = 'LONG-LIVED-SECRET-TOKEN-123';
const meta = {
  fetchedVideo: 0,
  videoBytes: 0,
  published: 0,
  containerStatus: ['IN_PROGRESS', 'FINISHED'] as string[],
  lastCaption: '',
  lastAuth: '',
  lastBody: {} as Record<string, unknown>,
  coverBytes: 0,
  images: 0,
  carousel: {} as Record<string, unknown>,
  /** true면 is_ai_generated 항목을 모르는 척한다 (라벨 없이 다시 보내는지 확인) */
  rejectAiLabel: false,
};

let metaUrl = '';
let studio = '';
let closeAll: () => void;
let repo: Repo;
let cookie = '';

beforeAll(async () => {
  // ── 가짜 Meta (instagram.com · api.instagram.com · graph.instagram.com 역할) ──
  const m = express();
  m.use(express.urlencoded({ extended: false }));
  m.use(express.json());
  m.post('/oauth/access_token', (req, res) => {
    if (req.body.code !== 'GOOD-CODE' || req.body.client_secret !== 'app-secret-xyz') return res.status(400).json({ error_type: 'OAuthException', code: 400, error_message: 'Matching code was not found or was already used' });
    res.json({ data: [{ access_token: 'SHORT-TOKEN', user_id: '1789', permissions: 'instagram_business_basic,instagram_business_content_publish' }] });
  });
  m.get('/access_token', (req, res) => {
    if (req.query.grant_type !== 'ig_exchange_token' || req.query.access_token !== 'SHORT-TOKEN') return res.status(400).json({ error: { message: 'bad exchange' } });
    res.json({ access_token: LONG_TOKEN, token_type: 'bearer', expires_in: 5183944 });
  });
  m.get('/v26.0/me', (req, res) => res.json({ user_id: '1789', username: 'matlab_lab' }));
  m.post('/v26.0/1789/media', async (req, res) => {
    meta.lastAuth = String(req.headers.authorization);
    meta.lastCaption = req.body.caption;
    meta.lastBody = req.body;
    if (req.body.is_carousel_item) {
      const img = await fetch(req.body.image_url);
      if (img.ok) meta.images++;
      return res.json({ id: `I-${meta.images}` });
    }
    if (req.body.media_type === 'CAROUSEL') {
      meta.carousel = req.body;
      return res.json({ id: 'C-1' });
    }
    if (req.body.media_type !== 'REELS') return res.status(400).json({ error: { message: 'need REELS' } });
    if (meta.rejectAiLabel && 'is_ai_generated' in req.body) return res.status(400).json({ error: { message: '(#100) Invalid parameter is_ai_generated' } });
    if (req.body.cover_url) {
      const c = await fetch(req.body.cover_url);
      meta.coverBytes = c.ok ? (await c.arrayBuffer()).byteLength : -1;
    }
    // Meta는 video_url을 직접 내려받는다: 로그인 없이 열려야 한다
    const v = await fetch(req.body.video_url);
    if (v.ok) {
      meta.fetchedVideo++;
      meta.videoBytes = (await v.arrayBuffer()).byteLength;
    }
    res.json({ id: 'C-1' });
  });
  m.get('/v26.0/C-1', (_req, res) => res.json({ status_code: meta.containerStatus.shift() ?? 'FINISHED' }));
  m.post('/v26.0/1789/media_publish', (req, res) => {
    if (req.body.creation_id !== 'C-1') return res.status(400).json({ error: { message: 'bad creation id' } });
    meta.published++;
    res.json({ id: 'M-1' });
  });
  m.get('/v26.0/M-1', (_req, res) => res.json({ permalink: 'https://www.instagram.com/reel/ABC123/' }));
  const ms = m.listen(0);
  await new Promise((r) => ms.once('listening', r));
  metaUrl = `http://127.0.0.1:${(ms.address() as AddressInfo).port}`;

  Object.assign(process.env, {
    INSTAGRAM_APP_ID: '990602627938098',
    INSTAGRAM_APP_SECRET: 'app-secret-xyz',
    INSTAGRAM_GRAPH_URL: metaUrl,
    INSTAGRAM_OAUTH_URL: metaUrl,
    INSTAGRAM_AUTHORIZE_URL: `${metaUrl}/oauth/authorize`,
    IG_POLL_MS: '20',
    IG_POLL_TRIES: '5',
    IG_ALLOW_HTTP: '1',
  });

  // ── 스튜디오 ──
  repo = new Repo(openDb(':memory:'));
  const auth = new Auth(repo.db);
  auth.addUser('heejae', '이희재', 'correct horse battery');
  const app = createApp(repo, { startRender: () => 0, auth, instagram: new Instagram(repo.db) });
  const ss = app.listen(0);
  await new Promise((r) => ss.once('listening', r));
  studio = `http://127.0.0.1:${(ss.address() as AddressInfo).port}`;
  const login = await fetch(`${studio}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'heejae', password: 'correct horse battery' }) });
  cookie = login.headers.get('set-cookie')!.split(';')[0]!;
  closeAll = () => {
    ms.close();
    ss.close();
  };
});

afterAll(() => {
  closeAll();
  for (const k of ['INSTAGRAM_APP_ID', 'INSTAGRAM_APP_SECRET', 'INSTAGRAM_GRAPH_URL', 'INSTAGRAM_OAUTH_URL', 'INSTAGRAM_AUTHORIZE_URL', 'IG_POLL_MS', 'IG_POLL_TRIES', 'IG_ALLOW_HTTP']) delete process.env[k];
});

const call = async (method: string, p: string, body?: unknown) => {
  const res = await fetch(`${studio}/api${p}`, { method, headers: { 'content-type': 'application/json', cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, text, json: (text ? JSON.parse(text) : null) as Record<string, unknown> };
};
const waitJob = async (jobId: string) => {
  for (let i = 0; i < 100; i++) {
    const j = (await call('GET', `/instagram/jobs/${jobId}`)).json;
    if (j.status === 'published' || j.status === 'failed') return j;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('job did not finish');
};

/** 승인된 대본 + 완성 영상(가짜 MP4)을 만든다 */
async function approvedProject(): Promise<{ pid: number; renderId: number }> {
  const pid = Number((await call('POST', '/projects', { recipe: SAMPLE_RECIPES[0] })).json.id);
  await call('POST', `/projects/${pid}/script/template`);
  const checklist = { ingredients: true, safety: true, noFakeClaims: true, expression: true };
  const ok = await call('POST', `/projects/${pid}/reviews`, { version: 1, reviewer: '이희재', checklist, decision: 'approved' });
  expect(ok.status).toBe(200);
  expect(ok.json.approval).toBeTruthy();
  const renderId = repo.createRender(pid, 1);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reel-'));
  fs.writeFileSync(path.join(dir, 'video.mp4'), Buffer.alloc(4096, 7));
  repo.updateRender(renderId, { status: 'done', outputDir: dir, finished: true });
  return { pid, renderId };
}

describe('인스타그램 토큰 보관', () => {
  it('토큰은 암호화해 저장하고, 앱 비밀값이 다르면 풀 수 없다', () => {
    const cfg = igConfig()!;
    const sealed = sealToken(cfg, LONG_TOKEN);
    expect(sealed).not.toContain(LONG_TOKEN);
    expect(openToken(cfg, sealed)).toBe(LONG_TOKEN);
    expect(openToken({ ...cfg, appSecret: 'other' }, sealed)).toBeNull();
  });

  it('앱 정보에 딸려 온 공백·줄바꿈은 지우고, 숫자가 아닌 앱 ID는 이유를 알려 준다', async () => {
    const { INSTAGRAM_APP_ID: id, INSTAGRAM_APP_SECRET: secret } = process.env;
    try {
      process.env.INSTAGRAM_APP_ID = ` ${id}\n`;
      process.env.INSTAGRAM_APP_SECRET = `"${secret}"\u200B\n`;
      expect(igAppProblem()).toBeNull();
      expect(igConfig()).toMatchObject({ appId: id, appSecret: secret });

      process.env.INSTAGRAM_APP_ID = 'my-studio-app';
      expect(igConfig()).toBeNull();
      expect((await call('GET', '/health')).json.instagram).toBe('bad-app-id');
      expect((await call('GET', '/instagram')).json).toMatchObject({ configured: false, problem: expect.stringContaining('숫자로만') });
      const connect = await call('POST', '/instagram/connect');
      expect(connect.status).toBe(409);
      expect(connect.text).toContain('숫자로만');

      process.env.INSTAGRAM_APP_ID = '0123456789abcdef0123456789abcdef';
      process.env.INSTAGRAM_APP_SECRET = '990602627938098';
      expect(igAppProblem()?.code).toBe('swapped');
    } finally {
      Object.assign(process.env, { INSTAGRAM_APP_ID: id, INSTAGRAM_APP_SECRET: secret });
    }
  });

  it('설명 글 한도(2,200자·해시태그 30개)를 지킨다', () => {
    expect(checkCaption('맛 연구소 #요리')).toBeNull();
    expect(checkCaption('가'.repeat(2201))).toMatch(/2,200/);
    expect(checkCaption(Array.from({ length: 31 }, (_, i) => `#t${i}`).join(' '))).toMatch(/30개/);
  });
});

describe('인스타그램 연결 (가짜 Meta 서버)', () => {
  it('연결 전에는 게시할 수 없고, 로그인 창 주소에 필요한 값이 들어 있다', async () => {
    const st = (await call('GET', '/instagram')).json;
    expect(st).toMatchObject({ configured: true, connected: false });
    expect(String(st.redirectUri)).toBe(`${studio}/api/instagram/callback`);
    const url = new URL(String((await call('POST', '/instagram/connect')).json.url));
    expect(url.searchParams.get('client_id')).toBe('990602627938098');
    expect(url.searchParams.get('redirect_uri')).toBe(`${studio}/api/instagram/callback`);
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('scope')).toBe('instagram_business_basic,instagram_business_content_publish');
    expect(url.searchParams.get('state')).toBeTruthy();
  });

  it('위조된 state나 취소는 연결하지 않는다', async () => {
    const forged = await fetch(`${studio}/api/instagram/callback?code=GOOD-CODE&state=forged`);
    expect(forged.status).toBe(400);
    expect(await forged.text()).toContain('만료');
    const canceled = await fetch(`${studio}/api/instagram/callback?error=access_denied&error_reason=user_denied`);
    expect(canceled.status).toBe(400);
    expect((await call('GET', '/instagram')).json.connected).toBe(false);
  });

  it('로그인하고 돌아오면(브라우저, 스튜디오 로그인 없이) 장기 토큰을 암호화해 저장한다', async () => {
    const url = new URL(String((await call('POST', '/instagram/connect')).json.url));
    const back = await fetch(`${studio}/api/instagram/callback?code=GOOD-CODE&state=${url.searchParams.get('state')}`);
    expect(back.status).toBe(200);
    expect(await back.text()).toContain('@matlab_lab');
    const st = await call('GET', '/instagram');
    expect(st.json).toMatchObject({ connected: true, username: 'matlab_lab' });
    // 화면 응답과 DB 어디에도 토큰 원문이 없다
    expect(st.text).not.toContain(LONG_TOKEN);
    const row = JSON.stringify(repo.db.prepare('SELECT * FROM instagram_account').all());
    expect(row).not.toContain(LONG_TOKEN);
    expect(row).toContain('1789');
    // 같은 state는 다시 쓸 수 없다
    expect((await fetch(`${studio}/api/instagram/callback?code=GOOD-CODE&state=${url.searchParams.get('state')}`)).status).toBe(400);
  });
});

describe('인스타그램 연결 요청 표 (state)', () => {
  it('로그인하는 사이 서버가 다시 켜져도(새 Instagram 객체) 서명된 state로 이어서 연결된다', async () => {
    const before = new Instagram(repo.db);
    const url = new URL(before.authorizeUrl(`${studio}/api/instagram/callback`));
    const state = url.searchParams.get('state')!;
    // 다시 켜진 서버: 메모리는 비어 있다 → 서명만 맞으면 된다 (토큰 교환 단계까지 간다)
    const after = new Instagram(repo.db, async () => new Response('{"error":{"message":"stop here"}}', { status: 400 }));
    await expect(after.completeLogin('CODE', state)).rejects.not.toThrow(/만료/);
    // 서명을 바꾸면 거절
    await expect(after.completeLogin('CODE', `${state.split('.')[0]}.AAAA`)).rejects.toThrow(/만료/);
  });
});

describe('인스타그램 릴스 게시 (가짜 Meta 서버)', () => {
  it('승인 전 영상은 올릴 수 없고, 확인 없이는 올리지 않는다', async () => {
    const pid = Number((await call('POST', '/projects', { recipe: SAMPLE_RECIPES[1] })).json.id);
    await call('POST', `/projects/${pid}/script/template`);
    const renderId = repo.createRender(pid, 1);
    repo.updateRender(renderId, { status: 'done', outputDir: os.tmpdir(), finished: true });
    expect((await call('POST', `/renders/${renderId}/instagram`, { confirm: true, caption: 'x' })).status).toBe(409);
    const { renderId: ok } = await approvedProject();
    expect((await call('POST', `/renders/${ok}/instagram`, { caption: '맛 연구소' })).status).toBe(400);
  });

  it('승인된 영상: 컨테이너 → 처리 완료 → 게시 → 게시 이력에 주소 기록, 임시 영상 주소는 게시 후 닫힌다', async () => {
    const { pid, renderId } = await approvedProject();
    const pre = await call('GET', `/renders/${renderId}/instagram`);
    expect(pre.status).toBe(200);
    const caption = String(pre.json.caption);
    expect(caption.length).toBeGreaterThan(10);
    const started = await call('POST', `/renders/${renderId}/instagram`, { confirm: true, caption });
    expect(started.status).toBe(202);
    const done = await waitJob(String(started.json.id));
    expect(done).toMatchObject({ status: 'published', permalink: 'https://www.instagram.com/reel/ABC123/' });
    expect(meta.fetchedVideo).toBe(1);
    expect(meta.videoBytes).toBe(4096);
    expect(meta.published).toBe(1);
    expect(meta.lastCaption).toBe(caption);
    expect(meta.lastAuth).toBe(`Bearer ${LONG_TOKEN}`);
    const pubs = repo.listPublications(pid);
    expect(pubs[0]).toMatchObject({ platform: 'instagram', status: 'published', url: 'https://www.instagram.com/reel/ABC123/', renderId });
    // 같은 콘텐츠를 다시 올리려면 따로 확인해야 한다
    const again = await call('POST', `/renders/${renderId}/instagram`, { confirm: true, caption });
    expect(again.status).toBe(409);
    expect(again.text).toContain('이미 인스타그램에 올렸어요');
    expect(meta.published).toBe(1);
  });

  it('표지(cover_url)를 함께 보내고, AI 정보 라벨을 붙이고, 올리기 전 점검을 돌려준다', async () => {
    const { renderId } = await approvedProject();
    const dir = repo.getRender(renderId).outputDir;
    fs.writeFileSync(path.join(dir, 'cover.jpg'), Buffer.alloc(1234, 9));
    fs.writeFileSync(path.join(dir, 'timeline.json'), JSON.stringify([{ sceneId: 's1', from: 0, durationInFrames: 900, speechFrames: 800 }]));
    const pre = await call('GET', `/renders/${renderId}/instagram`);
    const checks = pre.json.checks as { level: string; text: string }[];
    expect(checks.map((c) => c.text).join('\n')).toContain('영상 길이 30초');
    expect(checks.some((c) => c.text.includes('표지 이미지를 함께'))).toBe(true);
    // 연구자 계정이 정해지지 않았으면, 연구자 본인의 승인이라고 확인됐다고 하지 않는다
    const approvalLine = checks.find((c) => c.text.includes('승인'))!;
    expect(approvalLine.level).toBe('warn');
    expect(approvalLine.text).toContain('연구자 계정');
    expect(approvalLine.text).not.toMatch(/^이희재 연구자가 승인/);
    // 규격 줄은 실제로 있는 영상 파일 + 렌더 설정 기준이라고 밝힌다 (파일이 없으면 오류)
    expect(checks.find((c) => c.text.includes('1080×1920'))!.text).toContain('렌더 설정');
    fs.renameSync(path.join(dir, 'video.mp4'), path.join(dir, 'video.bak'));
    const missing = (await call('GET', `/renders/${renderId}/instagram`)).json.checks as { level: string; text: string }[];
    expect(missing.some((c) => c.level === 'error' && c.text.includes('영상 파일'))).toBe(true);
    expect(missing.some((c) => c.text.includes('1080×1920'))).toBe(false);
    fs.renameSync(path.join(dir, 'video.bak'), path.join(dir, 'video.mp4'));
    const started = await call('POST', `/renders/${renderId}/instagram`, { confirm: true, caption: String(pre.json.caption), confirmDuplicate: true });
    const done = await waitJob(String(started.json.id));
    expect(done.status).toBe('published');
    expect(meta.coverBytes).toBe(1234);
    expect(meta.lastBody).toMatchObject({ is_ai_generated: true, share_to_feed: true });
    expect(meta.lastBody.trial_params).toBeUndefined();
  });

  it('체험용 릴스: trial_params를 보내고 피드에는 공유하지 않는다. AI 라벨을 거절하면 라벨 없이 한 번 더 보내고 알려 준다', async () => {
    const { pid, renderId } = await approvedProject();
    meta.rejectAiLabel = true;
    const caption = String((await call('GET', `/renders/${renderId}/instagram`)).json.caption);
    const started = await call('POST', `/renders/${renderId}/instagram`, { confirm: true, caption, trial: true });
    const done = await waitJob(String(started.json.id));
    meta.rejectAiLabel = false;
    expect(done).toMatchObject({ status: 'published', trial: true });
    expect(String(done.note)).toContain('AI 정보');
    expect(meta.lastBody).toMatchObject({ share_to_feed: false, trial_params: { graduation_strategy: 'MANUAL' } });
    expect(meta.lastBody.is_ai_generated).toBeUndefined();
    expect(repo.listPublications(pid)[0]!.note).toContain('체험용');
  });

  it('레시피 카드 캐러셀: 이미지마다 항목을 만들고 묶어서 올린다. 릴스와 따로 센다', async () => {
    const { pid, renderId } = await approvedProject();
    const dir = repo.getRender(renderId).outputDir;
    const none = await call('POST', `/renders/${renderId}/instagram`, { confirm: true, caption: '레시피 카드 #요리', kind: 'carousel' });
    expect(none.status).toBe(409);
    for (const n of ['01', '02', '03']) fs.writeFileSync(path.join(dir, `carousel-${n}.jpg`), Buffer.alloc(100, 1));
    const pre = await call('GET', `/renders/${renderId}/instagram`);
    expect(pre.json.cards).toBe(3);
    const caption = String(pre.json.caption);
    // 릴스를 먼저 올려도 카드는 따로 올릴 수 있다
    await waitJob(String((await call('POST', `/renders/${renderId}/instagram`, { confirm: true, caption, confirmDuplicate: true })).json.id));
    const before = meta.images;
    const started = await call('POST', `/renders/${renderId}/instagram`, { confirm: true, caption, kind: 'carousel' });
    expect(started.status).toBe(202);
    const done = await waitJob(String(started.json.id));
    expect(done.status).toBe('published');
    expect(meta.images - before).toBe(3);
    expect(meta.carousel).toMatchObject({ media_type: 'CAROUSEL', children: `I-${before + 1},I-${before + 2},I-${before + 3}`, caption });
    const notes = repo.listPublications(pid).map((p) => p.note);
    expect(notes.some((n) => n.includes('레시피 카드 캐러셀'))).toBe(true);
    // 같은 카드를 다시 올리려면 확인이 필요하다
    expect((await call('POST', `/renders/${renderId}/instagram`, { confirm: true, caption, kind: 'carousel' })).status).toBe(409);
  });

  it('설명 글에 원본에 없는 분량을 넣으면 올릴 수 없다', async () => {
    const { renderId } = await approvedProject();
    const r = await call('POST', `/renders/${renderId}/instagram`, { confirm: true, caption: '오늘은 설탕 999g을 넣었어요 #요리' });
    expect(r.status).toBe(409);
    expect(r.text).toContain('999g');
  });

  it('인스타그램이 처리하는 동안 대본이 바뀌면(승인 풀림) 게시하지 않는다', async () => {
    const { pid, renderId } = await approvedProject();
    meta.containerStatus = ['IN_PROGRESS', 'IN_PROGRESS', 'FINISHED'];
    const before = meta.published;
    const started = await call('POST', `/renders/${renderId}/instagram`, { confirm: true, caption: '맛 연구소 실험 #요리' });
    expect(started.status).toBe(202);
    // 처리 중에 새 대본 버전을 만든다 → 승인이 풀린다
    await call('POST', `/projects/${pid}/script/template`);
    const done = await waitJob(String(started.json.id));
    expect(done.status).toBe('failed');
    expect(String(done.message)).toContain('대본이 바뀌었어요');
    expect(meta.published).toBe(before);
    expect(repo.listPublications(pid)).toHaveLength(0);
  });

  it('인스타그램이 처리에 실패하면 게시하지 않고 실패로 알린다', async () => {
    const { pid, renderId } = await approvedProject();
    meta.containerStatus = ['IN_PROGRESS', 'ERROR'];
    const before = meta.published;
    const started = await call('POST', `/renders/${renderId}/instagram`, { confirm: true, caption: '맛 연구소 실험 #요리' });
    const done = await waitJob(String(started.json.id));
    expect(done.status).toBe('failed');
    expect(String(done.message)).toContain('ERROR');
    expect(meta.published).toBe(before);
    expect(repo.listPublications(pid)).toHaveLength(0);
  });

  it('연결을 끊으면 게시할 수 없다', async () => {
    await call('POST', '/instagram/disconnect');
    const { renderId } = await approvedProject();
    const r = await call('POST', `/renders/${renderId}/instagram`, { confirm: true, caption: '맛 연구소' });
    expect(r.status).toBe(409);
    expect(r.text).toContain('연결');
  });
});

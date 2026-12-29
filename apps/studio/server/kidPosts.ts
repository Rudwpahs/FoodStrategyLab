import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Request, Response, Router } from 'express';
import { RecipeInputSchema, findEfficacyClaims, type RecipeInput } from '@mat-lab/recipe-core';
import { blogQuantityIssues } from '@mat-lab/publishing';
import { extractFrame, reelFile } from '@mat-lab/video/audio';
import { publicOrigin } from './auth.ts';
import { DATA_DIR } from './config.ts';
import { Instagram, activeIgJob, checkCaption } from './instagram.ts';
import { kidStoryFile, kidVideoFile } from './kidVideos.ts';
import { keepAwake } from './pipeline.ts';
import { HttpError, type Repo } from './repo.ts';

/**
 * 아기 영상을 인스타그램에 올리기 (#/kids).
 * - 사람이 끝까지 보고 승인한 영상만 올린다. 만들기가 끝났다고 저절로 올라가지 않는다.
 * - 승인하면 그 영상을 복사해 둔다. 그 뒤 같은 이름으로 다시 만들어도 승인한 바로 그 영상이 올라간다.
 * - 진짜 아이처럼 보이는 AI 영상이라 'AI 정보' 표시 없이는 올리지 않는다 (표시를 거절당하면 실패로 남긴다).
 * - 예약 시각에 올리는 일은 autoPilot.ts가 부른다 (켜기·하루 최대·깨워 두기를 함께 쓴다).
 */
const HOUR = 3600_000;
const DAY = 24 * HOUR;
const POSTS_DIR = path.join(DATA_DIR, 'kid-posts');
const graceMs = () => Number(process.env.AUTO_GRACE_MS) || 6 * HOUR;

export type KidPostStatus = 'scheduled' | 'posting' | 'posted' | 'failed' | 'canceled';
export interface KidPost {
  id: number;
  story: string;
  title: string;
  run: string;
  file: string;
  caption: string;
  at: string;
  notBefore: string;
  status: KidPostStatus;
  reason: string;
  permalink: string;
  approvedBy: string;
  updatedAt: string;
}
export interface KidRehearsal {
  at: string;
  ok: boolean;
  message: string;
}
export interface KidPostOverview {
  instagram: { configured: boolean; connected: boolean; username: string; problem: string };
  autoPost: boolean;
  /** 승인·올리기를 할 수 있는 계정인지 (연구자 계정이 있으면 연구자만) */
  canApprove: boolean;
  /** 올리기 직전까지 해 본 마지막 시험 */
  rehearsal: KidRehearsal | null;
  rehearsing: boolean;
  posts: KidPost[];
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS kid_posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  story TEXT NOT NULL,
  title TEXT NOT NULL,
  run_id TEXT NOT NULL,
  file TEXT NOT NULL,
  folder TEXT NOT NULL,
  caption TEXT NOT NULL,
  origin TEXT NOT NULL DEFAULT '',
  at TEXT NOT NULL,
  not_before TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('scheduled', 'posting', 'posted', 'failed', 'canceled')),
  reason TEXT NOT NULL DEFAULT '',
  permalink TEXT NOT NULL DEFAULT '',
  approved_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS kid_posts_open ON kid_posts (run_id, file) WHERE status IN ('scheduled', 'posting');
CREATE TABLE IF NOT EXISTS kid_post_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

type Row = Record<string, unknown>;
const iso = (d: Date | number = new Date()) => new Date(d).toISOString();
const toPost = (r: Row): KidPost => ({
  id: Number(r.id),
  story: String(r.story),
  title: String(r.title),
  run: String(r.run_id),
  file: String(r.file),
  caption: String(r.caption),
  at: String(r.at),
  notBefore: String(r.not_before),
  status: String(r.status) as KidPostStatus,
  reason: String(r.reason),
  permalink: String(r.permalink),
  approvedBy: String(r.approved_by),
  updatedAt: String(r.updated_at),
});

/** 이 문장이 설명 글에 있어야 올릴 수 있다 (AI라는 말만 있으면 고쳐 써도 된다) */
export const AI_NOTICE = '이 영상의 아이들과 목소리, 장면은 AI로 만들었어요. 실제 인물이 아니에요.';

/** 설명 글 초안: 재료·분량·순서는 이야기 파일의 원본 레시피 그대로 */
export function kidCaption(title: string, recipe: RecipeInput): string {
  const tag = recipe.dishName.split(/\s+/).at(-1)!.replace(/[^가-힣A-Za-z0-9]/g, '');
  return [
    recipe.topic,
    `동생이랑 오빠의 「${title}」`,
    '',
    `${recipe.dishName} 재료`,
    ...recipe.ingredients.map((i) => `· ${[i.name, i.amount].filter(Boolean).join(' ')}`),
    '',
    '만드는 법',
    ...recipe.steps.map((s, i) => `${i + 1}. ${s}`),
    '',
    AI_NOTICE,
    '',
    `#${tag} #레시피 #집밥 #AI영상`,
  ].join('\n');
}

function captionProblem(caption: string, recipe: RecipeInput): string | null {
  const bad = checkCaption(caption);
  if (bad) return bad;
  if (!/AI|인공지능/i.test(caption)) return `설명 글에 AI로 만든 영상이라는 말이 있어야 해요. (예: ${AI_NOTICE})`;
  const claims = findEfficacyClaims(caption);
  if (claims.length) return `설명 글에 식품 효능 주장(${claims.join(', ')})이 있어요. 부당 광고가 될 수 있어 빼 주세요.`;
  const wrong = blogQuantityIssues(recipe, { answers: {} }, caption);
  if (wrong.length) return `설명 글에 ${wrong.join(', ')}이(가) 있어요. 원본 레시피의 분량만 쓸 수 있어요.`;
  return null;
}

async function storyRecipe(story: string): Promise<{ title: string; recipe: RecipeInput }> {
  const s = await kidStoryFile(story);
  const recipe = RecipeInputSchema.safeParse(s?.recipe);
  if (!recipe.success) throw new HttpError(404, '이 영상의 레시피를 찾을 수 없어요.');
  return { title: typeof s?.title === 'string' && s.title ? s.title : recipe.data.dishName, recipe: recipe.data };
}

export class KidPoster {
  private rehearsing = false;

  constructor(
    private repo: Repo,
    private ig: Instagram,
  ) {
    repo.db.exec(SCHEMA);
  }
  private get db() {
    return this.repo.db;
  }

  list(): KidPost[] {
    return (this.db.prepare("SELECT * FROM kid_posts ORDER BY CASE WHEN status IN ('scheduled', 'posting') THEN 0 ELSE 1 END, at DESC LIMIT 50").all() as Row[]).map(toPost);
  }
  private get(id: number): KidPost {
    const r = this.db.prepare('SELECT * FROM kid_posts WHERE id = ?').get(id) as Row | undefined;
    if (!r) throw new HttpError(404, '예약을 찾을 수 없어요.');
    return toPost(r);
  }
  open(): KidPost[] {
    return this.list().filter((p) => p.status === 'scheduled' || p.status === 'posting');
  }
  postedSince(since: string): number {
    return Number((this.db.prepare("SELECT COUNT(*) AS n FROM kid_posts WHERE status IN ('posted', 'posting') AND updated_at >= ?").get(since) as { n: number }).n);
  }
  rehearsal(): KidRehearsal | null {
    const r = this.db.prepare("SELECT value FROM kid_post_state WHERE key = 'rehearsal'").get() as { value: string } | undefined;
    return r ? (JSON.parse(r.value) as KidRehearsal) : null;
  }
  isRehearsing() {
    return this.rehearsing;
  }

  async draft(run: string, file: string): Promise<{ caption: string }> {
    const v = await kidVideoFile(run, file);
    const { title, recipe } = await storyRecipe(v.story);
    return { caption: kidCaption(title, recipe) };
  }

  /** 올릴 파일을 따로 복사해 둔다: 인스타그램 규격으로 담은 영상 + 표지(자막이 보이는 1초쯤 장면) */
  private async prepare(source: string): Promise<string> {
    const folder = crypto.randomUUID();
    const dir = path.join(POSTS_DIR, folder);
    fs.mkdirSync(dir, { recursive: true });
    try {
      await reelFile(source, path.join(dir, 'video.mp4'));
      await extractFrame(path.join(dir, 'video.mp4'), 1, path.join(dir, 'cover.jpg'), 1080).catch(() => undefined); // 표지가 없으면 인스타그램이 고른다
      if (!fs.statSync(path.join(dir, 'video.mp4')).size) throw new Error('빈 파일');
      return folder;
    } catch {
      this.drop(folder);
      throw new HttpError(409, '영상 파일을 읽지 못했어요. 만드는 중일 수 있으니 잠시 뒤 다시 해 주세요.');
    }
  }
  private drop(folder: string) {
    if (/^[0-9a-f-]{36}$/.test(folder)) fs.rmSync(path.join(POSTS_DIR, folder), { recursive: true, force: true });
  }

  /** 사람이 보고 승인: 예약하거나(at) 지금 올린다(at 없음, limit로 하루 최대·인스타그램 한도를 먼저 본다) */
  async approve(input: { run: string; file: string; caption: string; at?: string; again?: boolean; origin: string; by: string }, limit: (now: Date) => Promise<string | null>): Promise<KidPost> {
    const now = new Date();
    const when = input.at === undefined ? now.getTime() : Date.parse(input.at);
    if (Number.isNaN(when)) throw new HttpError(400, '올릴 날짜와 시간을 골라 주세요.');
    if (input.at !== undefined && when < now.getTime() + 60_000) throw new HttpError(400, '예약 시각은 지금부터 1분 뒤 이후로 골라 주세요.');
    if (when > now.getTime() + 60 * DAY) throw new HttpError(400, '예약은 60일 안으로만 할 수 있어요.');
    this.checkOrigin(input.origin);
    const v = await kidVideoFile(input.run, input.file);
    const { title, recipe } = await storyRecipe(v.story);
    const caption = input.caption.trim();
    const bad = captionProblem(caption, recipe);
    if (bad) throw new HttpError(400, bad);
    const before = this.db.prepare("SELECT * FROM kid_posts WHERE story = ? AND status IN ('scheduled', 'posting', 'posted') ORDER BY id DESC").get(v.story) as Row | undefined;
    if (before && !input.again) {
      throw new HttpError(409, before.status === 'posted' ? `「${title}」은(는) 이미 올렸어요. 한 번 더 올릴까요?` : `「${title}」은(는) 이미 예약돼 있어요. 하나 더 올릴까요?`, 'duplicate');
    }
    if (input.at === undefined) {
      const st = await this.ig.status();
      if (!st.connected) throw new HttpError(409, st.problem || '인스타그램 계정을 먼저 연결해 주세요.');
      const why = await limit(now);
      if (why) throw new HttpError(409, why);
    }
    const folder = await this.prepare(v.path);
    let id: number;
    try {
      const t = iso(now);
      id = Number(
        this.db
          .prepare("INSERT INTO kid_posts (story, title, run_id, file, folder, caption, origin, at, status, approved_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'scheduled', ?, ?, ?)")
          .run(v.story, title, input.run, input.file, folder, caption, input.origin, iso(when), input.by, t, t).lastInsertRowid,
      );
    } catch (e) {
      this.drop(folder);
      if (/UNIQUE/i.test((e as Error).message)) throw new HttpError(409, '이 영상은 이미 예약돼 있어요.');
      throw e;
    }
    if (input.at === undefined) await this.post(id);
    return this.get(id);
  }

  cancel(id: number): KidPost {
    if (!this.db.prepare("UPDATE kid_posts SET status = 'canceled', reason = '', updated_at = ? WHERE id = ? AND status = 'scheduled'").run(iso(), id).changes) {
      throw new HttpError(409, '이미 올리고 있거나 끝난 예약이라 취소할 수 없어요.');
    }
    this.drop(this.folder(id));
    return this.get(id);
  }

  /** 실패한 것을 사람이 다시 누름: 바로 올린다 */
  async retry(id: number, limit: (now: Date) => Promise<string | null>): Promise<KidPost> {
    const p = this.get(id);
    if (p.status !== 'failed') throw new HttpError(409, '실패한 것만 다시 올릴 수 있어요.');
    const why = await limit(new Date());
    if (why) throw new HttpError(409, why);
    try {
      if (!this.db.prepare("UPDATE kid_posts SET status = 'scheduled', at = ?, not_before = '', reason = '', updated_at = ? WHERE id = ? AND status = 'failed'").run(iso(), iso(), id).changes) throw new HttpError(409, '이미 다시 올리고 있어요.');
    } catch (e) {
      if (/UNIQUE/i.test((e as Error).message)) throw new HttpError(409, '이 영상은 이미 예약돼 있어요.');
      throw e;
    }
    await this.post(id);
    return this.get(id);
  }

  private folder(id: number): string {
    return String((this.db.prepare('SELECT folder FROM kid_posts WHERE id = ?').get(id) as Row).folder);
  }
  private checkOrigin(origin: string) {
    if (!origin.startsWith('https://') && process.env.IG_ALLOW_HTTP !== '1') throw new HttpError(409, '인스타그램은 공개 https 주소의 영상만 가져갈 수 있어요. 클라우드 스튜디오에서 해 주세요.');
  }
  private finish(id: number, status: KidPostStatus, reason: string, permalink = '') {
    this.db.prepare('UPDATE kid_posts SET status = ?, reason = ?, permalink = ?, updated_at = ? WHERE id = ?').run(status, reason.slice(0, 500), permalink, iso(), id);
  }

  /** 하나를 집어 올린다. 같은 것을 두 번 집지 않는다 */
  private async post(id: number, now = new Date()): Promise<void> {
    if (!this.db.prepare("UPDATE kid_posts SET status = 'posting', reason = '', updated_at = ? WHERE id = ? AND status = 'scheduled'").run(iso(now), id).changes) return;
    let stop: () => void = () => undefined;
    try {
      const p = this.get(id);
      if (Math.max(Date.parse(p.at), Date.parse(p.notBefore) || 0) + graceMs() < now.getTime()) throw new Error('예약 시각이 6시간 넘게 지나서 올리지 않았어요. 다시 올리기를 누르면 바로 올려요.');
      const { recipe } = await storyRecipe(p.story);
      const bad = captionProblem(p.caption, recipe);
      if (bad) throw new Error(bad);
      const folder = this.folder(id);
      const origin = (process.env.PUBLIC_URL || String((this.db.prepare('SELECT origin FROM kid_posts WHERE id = ?').get(id) as Row).origin)).replace(/\/$/, '');
      this.checkOrigin(origin);
      if (process.env.KEEPALIVE === '1') stop = keepAwake(origin);
      await this.ig.startReel({
        // 게시 작업은 콘텐츠 번호로 구분한다. 아기 영상은 콘텐츠가 아니라 음수를 쓴다
        projectId: -id,
        renderId: 0,
        videoFile: path.join(POSTS_DIR, folder, 'video.mp4'),
        coverFile: path.join(POSTS_DIR, folder, 'cover.jpg'),
        caption: p.caption,
        publicOrigin: origin,
        requireAiLabel: true,
        beforePublish: () => undefined,
        onPublished: (permalink) => {
          stop();
          this.finish(id, 'posted', '', permalink);
          this.drop(folder);
        },
        onFailed: (message) => {
          stop();
          this.finish(id, 'failed', message);
        },
      });
    } catch (e) {
      stop();
      this.finish(id, 'failed', (e as Error).message);
    }
  }

  /** 시각이 된 예약 하나를 올린다 (autoPilot.ts가 1분마다 부른다) */
  async postDue(now: Date, limit: (now: Date) => Promise<string | null>): Promise<string | null> {
    const due = this.open()
      .filter((p) => p.status === 'scheduled' && Date.parse(p.at) <= now.getTime() && (!p.notBefore || Date.parse(p.notBefore) <= now.getTime()))
      .sort((a, b) => a.at.localeCompare(b.at));
    if (!due.length) return null;
    const why = await limit(now);
    if (why) {
      for (const p of due) this.db.prepare("UPDATE kid_posts SET not_before = ?, reason = ?, updated_at = ? WHERE id = ? AND status = 'scheduled'").run(iso(now.getTime() + HOUR), why, iso(now), p.id);
      return why;
    }
    await this.post(due[0]!.id, now);
    return `아기 영상을 올리기 시작했어요: ${due[0]!.title}`;
  }

  /** 서버가 올리는 도중 꺼졌던 것: 결과를 모르니 다시 올리지 않는다 */
  recoverInterrupted(): number {
    // 서버가 꺼지기 전에 하던 시험의 임시 복사본도 지운다
    const keep = new Set((this.db.prepare("SELECT folder FROM kid_posts WHERE status NOT IN ('posted', 'canceled')").all() as { folder: string }[]).map((r) => r.folder));
    if (fs.existsSync(POSTS_DIR)) for (const f of fs.readdirSync(POSTS_DIR)) if (!keep.has(f)) this.drop(f);
    return Number(
      this.db
        .prepare("UPDATE kid_posts SET status = 'failed', reason = ?, updated_at = ? WHERE status = 'posting'")
        .run('올리는 도중 서버가 다시 켜져 결과를 확인하지 못했어요. 인스타그램 앱에서 올라갔는지 먼저 보고, 안 올라갔을 때만 다시 올려 주세요.', iso()).changes,
    );
  }

  /** 올리기 시험: 영상을 인스타그램에 보내 처리까지만 시키고 게시하지 않는다 */
  async rehearse(input: { run: string; file: string; origin: string }): Promise<void> {
    if (this.rehearsing || activeIgJob(-1_000_000_000)) throw new HttpError(409, '이미 시험하고 있어요.');
    this.checkOrigin(input.origin);
    this.rehearsing = true;
    let folder = '';
    let stop: () => void = () => undefined;
    const end = (ok: boolean, message: string) => {
      stop();
      if (folder) this.drop(folder);
      this.rehearsing = false;
      this.db.prepare("INSERT INTO kid_post_state (key, value) VALUES ('rehearsal', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify({ at: iso(), ok, message: message.slice(0, 300) } satisfies KidRehearsal));
    };
    try {
      const v = await kidVideoFile(input.run, input.file);
      const { title, recipe } = await storyRecipe(v.story);
      const st = await this.ig.status();
      if (!st.connected) throw new HttpError(409, st.problem || '인스타그램 계정을 먼저 연결해 주세요.');
      folder = await this.prepare(v.path);
      if (process.env.KEEPALIVE === '1') stop = keepAwake(input.origin);
      await this.ig.startReel({
        projectId: -1_000_000_000,
        renderId: 0,
        videoFile: path.join(POSTS_DIR, folder, 'video.mp4'),
        coverFile: path.join(POSTS_DIR, folder, 'cover.jpg'),
        caption: kidCaption(title, recipe),
        publicOrigin: input.origin,
        requireAiLabel: true,
        rehearsal: true,
        beforePublish: () => undefined,
        onPublished: () => end(true, ''),
        onFailed: (message) => end(false, message),
      });
    } catch (e) {
      stop();
      if (folder) this.drop(folder);
      this.rehearsing = false;
      throw e;
    }
  }
}

interface Deps {
  poster: KidPoster;
  ig: Instagram;
  autoPost: () => boolean;
  limit: (now: Date) => Promise<string | null>;
  canApprove: (res: Response) => boolean;
}

export function mountKidPostApi(api: Router, { poster, ig, autoPost, limit, canApprove }: Deps) {
  const need = (res: Response) => {
    if (!canApprove(res)) throw new HttpError(403, '올리기는 연구자 계정만 할 수 있어요.');
  };
  const who = (res: Response) => (res.locals.user as { displayName?: string } | undefined)?.displayName ?? '';
  const id = (req: Request) => {
    const n = Number(req.params.id);
    if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, '잘못된 번호입니다.');
    return n;
  };
  api.get('/kids/posts', async (_req, res) => {
    const st = await ig.status();
    res.json({
      instagram: { configured: st.configured, connected: st.connected, username: st.username, problem: st.problem },
      autoPost: autoPost(),
      canApprove: canApprove(res),
      rehearsal: poster.rehearsal(),
      rehearsing: poster.isRehearsing(),
      posts: poster.list(),
    } satisfies KidPostOverview);
  });
  api.get('/kids/posts/draft', async (req, res) => {
    res.json(await poster.draft(String(req.query.run ?? ''), String(req.query.file ?? '')));
  });
  api.post('/kids/posts', async (req, res) => {
    need(res);
    const b = req.body ?? {};
    if (b.watched !== true || b.recipeOk !== true) throw new HttpError(400, '영상을 끝까지 보고 두 가지를 확인해 주세요.');
    if (b.confirm !== true) throw new HttpError(400, '실제로 올릴지 확인이 필요해요.');
    res.status(201).json(await poster.approve({ run: String(b.run ?? ''), file: String(b.file ?? ''), caption: String(b.caption ?? ''), at: b.at === undefined ? undefined : String(b.at), again: b.again === true, origin: publicOrigin(req), by: who(res) }, limit));
  });
  api.delete('/kids/posts/:id', (req, res) => {
    need(res);
    res.json(poster.cancel(id(req)));
  });
  api.post('/kids/posts/:id/retry', async (req, res) => {
    need(res);
    res.json(await poster.retry(id(req), limit));
  });
  api.post('/kids/rehearse', async (req, res) => {
    need(res);
    const b = req.body ?? {};
    if (b.confirm !== true) throw new HttpError(400, '인스타그램에 영상을 보내는 일이라 확인이 필요해요.');
    await poster.rehearse({ run: String(b.run ?? ''), file: String(b.file ?? ''), origin: publicOrigin(req) });
    res.status(202).json({ ok: true });
  });
}

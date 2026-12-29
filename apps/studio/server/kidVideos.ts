import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Express, Router } from 'express';
import { DATA_DIR, ROOT } from './config.ts';
import { HttpError } from './repo.ts';

/**
 * 아기 영상 (#/kids): 자동 제작(tools/kid-lab/produce.py)이 만든 영상·첫 그림을 스튜디오에서 본다.
 * 이 파일은 읽기만 한다 (만들기 버튼은 kidMake.ts, 승인·인스타그램 올리기는 kidPosts.ts).
 * 클라우드에서는 제작 저장소(kidlab-outputs)를 읽기 전용으로 붙인 폴더를 본다 (deploy/modal/app.py의 KIDS_DIR).
 */
const kidsDir = () => path.resolve(process.env.KIDS_DIR ?? path.join(DATA_DIR, 'kids'));
/** 제작 저장소가 연결돼 있는지 (배포 확인용) */
export const kidsConnected = () => existsSync(path.join(kidsDir(), 'runs'));
const STORIES_DIR = path.join(ROOT, 'tools/kid-lab/stories');

const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;
const VIDEO = /^kids_[a-z0-9_]+\.mp4$/;
const FRAME = /^kf(\d{1,2})\.png$/;

export interface KidLine {
  speaker: 'girl' | 'boy' | null;
  line: string;
}
export interface KidRun {
  id: string;
  /** 만든 때 (완성본이나 첫 그림 파일이 저장된 때) */
  madeAt: string;
  /** 완성 영상. 첫 그림만 있으면 빈 목록 */
  videos: { url: string; silent: boolean }[];
  /** 장면별 첫 그림 (장면 순서) */
  frames: string[];
  seconds: number | null;
  /** 만드는 데 든 크레딧 추정 (달러) */
  costUsd: number | null;
  /** 자동 검사가 짚은 곳 */
  warnings: string[];
}
export interface KidStory {
  id: string;
  title: string;
  dishName: string;
  topic: string;
  ingredients: { name: string; amount: string }[];
  steps: string[];
  lines: KidLine[];
  /** 새것부터 */
  runs: KidRun[];
}
export interface KidOverview {
  /** 제작 저장소가 연결돼 있는지 (아니면 이야기만 보인다) */
  connected: boolean;
  stories: KidStory[];
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

async function readJson(file: string): Promise<Record<string, unknown> | null> {
  try {
    const v: unknown = JSON.parse(await fs.readFile(file, 'utf8'));
    return isObj(v) ? v : null;
  } catch {
    return null; // 없거나 쓰는 중인 파일
  }
}

async function readStories(): Promise<KidStory[]> {
  const files = (await fs.readdir(STORIES_DIR).catch(() => [])).filter((f) => f.endsWith('.json')).sort();
  const out: KidStory[] = [];
  for (const f of files) {
    const s = await readJson(path.join(STORIES_DIR, f));
    if (!s) continue;
    const recipe = isObj(s.recipe) ? s.recipe : {};
    out.push({
      id: f.replace(/\.json$/, ''),
      title: str(s.title) || str(recipe.dishName),
      dishName: str(recipe.dishName),
      topic: str(recipe.topic),
      ingredients: list(recipe.ingredients).filter(isObj).map((i) => ({ name: str(i.name), amount: str(i.amount) })),
      steps: list(recipe.steps).map(str).filter(Boolean),
      lines: list(s.beats)
        .filter(isObj)
        .filter((b) => str(b.line))
        .map((b) => ({ speaker: b.speaker === 'girl' || b.speaker === 'boy' ? b.speaker : null, line: str(b.line) })),
      runs: [],
    });
  }
  return out;
}

async function readRun(id: string): Promise<{ story: string; run: KidRun } | null> {
  const dir = path.join(kidsDir(), 'runs', id);
  const files = await fs.readdir(dir).catch(() => []);
  const videos = files.filter((f) => VIDEO.test(f)).sort((a, b) => a.length - b.length || a.localeCompare(b));
  const frames = files.filter((f) => FRAME.test(f)).sort((a, b) => Number(FRAME.exec(a)![1]) - Number(FRAME.exec(b)![1]));
  const newest = videos[0] ?? frames.at(-1);
  if (!newest) return null; // 아직 볼 것이 없는 실행
  const [summary, stat] = await Promise.all([readJson(path.join(dir, 'summary.json')), fs.stat(path.join(dir, newest)).catch(() => null)]);
  const cost = isObj(summary?.cost) ? summary.cost : {};
  const gpu = num(cost.gpu_est_usd);
  const url = (f: string) => `/media/kids/${id}/${f}`;
  return {
    // 자동으로 붙는 이름은 '이야기-번호'. 요약에 이야기 이름이 있으면 그것을 믿는다
    story: str(summary?.story) || id.split('-')[0]!,
    run: {
      id,
      madeAt: (stat?.mtime ?? new Date(0)).toISOString(),
      videos: videos.map((f) => ({ url: url(f), silent: /_silent\.mp4$/.test(f) })),
      frames: frames.map(url),
      seconds: num(summary?.duration),
      costUsd: gpu === null ? null : Math.round((gpu + (num(cost.judge_usd) ?? 0)) * 100) / 100,
      warnings: list(summary?.warnings).map(str).filter(Boolean),
    },
  };
}

export async function kidOverview(): Promise<KidOverview> {
  const [stories, names] = await Promise.all([readStories(), fs.readdir(path.join(kidsDir(), 'runs')).catch(() => null)]);
  const runs = (await Promise.all((names ?? []).filter((n) => RUN_ID.test(n)).map(readRun))).filter((r) => r !== null);
  for (const { story, run } of runs) stories.find((s) => s.id === story)?.runs.push(run);
  for (const s of stories) s.runs.sort((a, b) => b.madeAt.localeCompare(a.madeAt));
  // 최근에 만든 이야기부터, 아직 안 만든 이야기는 뒤로
  stories.sort((a, b) => (b.runs[0]?.madeAt ?? '').localeCompare(a.runs[0]?.madeAt ?? '') || a.id.localeCompare(b.id));
  return { connected: names !== null, stories };
}

/** 이야기 파일 원본 (레시피 포함). 이름이 이상하거나 없으면 null */
export async function kidStoryFile(id: string): Promise<Record<string, unknown> | null> {
  return /^[a-z0-9_]+$/.test(id) ? readJson(path.join(STORIES_DIR, `${id}.json`)) : null;
}

/** 완성 영상 하나의 실제 파일과 이야기 이름 */
export async function kidVideoFile(run: string, file: string): Promise<{ path: string; story: string }> {
  const full = path.join(kidsDir(), 'runs', run, file);
  if (!RUN_ID.test(run) || !VIDEO.test(file) || !existsSync(full)) throw new HttpError(404, '영상 파일을 찾을 수 없어요. 새로고침해 주세요.');
  const r = await readRun(run);
  if (!r) throw new HttpError(404, '영상 파일을 찾을 수 없어요. 새로고침해 주세요.');
  return { path: full, story: r.story };
}

/** 완성 영상과 첫 그림만 보낸다 (제작 중간 파일·판정 기록은 열 수 없다). 로그인 확인(authGuard) 뒤에 붙인다 */
export function mountKidMedia(app: Express) {
  app.get('/media/kids/:run/:file', (req, res, next) => {
    const { run, file } = req.params;
    if (!RUN_ID.test(run) || !(VIDEO.test(file) || FRAME.test(file))) return next(new HttpError(404, '없는 파일이에요.'));
    if (req.query.download !== undefined) res.attachment(`${run}-${file}`);
    // 서버가 정한 폴더라 숨은 폴더(.으로 시작) 안에 있어도 보낸다
    res.sendFile(path.join(kidsDir(), 'runs', run, file), { dotfiles: 'allow', headers: { 'cache-control': 'private, max-age=3600' } }, (e) => {
      if (!e || res.headersSent) return; // 재생을 멈춰 끊긴 연결은 오류가 아니다
      res.removeHeader('Content-Disposition');
      next(new HttpError(404, '없는 파일이에요.'));
    });
  });
}

export function mountKidApi(api: Router) {
  api.get('/kids', async (_req, res) => {
    res.json(await kidOverview());
  });
}

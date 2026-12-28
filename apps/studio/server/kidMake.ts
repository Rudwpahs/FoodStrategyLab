import type { Router } from 'express';
import { kidOverview } from './kidVideos.ts';
import { HttpError } from './repo.ts';

/**
 * 아기 영상 만들기 버튼 (#/kids): GitHub 작업 kid-produce.yml을 대신 눌러 준다.
 * 제작은 전처럼 그 작업에서만 돈다. 무료 크레딧이 모자라면 작업 안의 예산 확인(budget_check.py)이 시작 전에 멈춘다.
 * 그래서 여기서는 예산을 줄이는 입력(reserve·takes 등)을 받지도 보내지도 않는다.
 *
 * 열쇠 KIDS_GITHUB_TOKEN은 사용자가 Modal의 KIDS_GITHUB_TOKEN 묶음에 직접 넣는다 (이 저장소의 Actions 읽기·쓰기 권한만).
 * 열쇠 값과 GitHub의 오류 본문은 화면·로그에 내보내지 않는다.
 */
const WORKFLOW = 'kid-produce.yml';
const MODES = ['frames', 'video', 'continue'] as const;
/** frames: 첫 그림만, video: 처음부터 영상까지, continue: 이미 만든 첫 그림으로 영상까지 */
export type KidMakeMode = (typeof MODES)[number];

export interface KidJob {
  id: number;
  /** 이야기 이름들 (예전 작업은 알 수 없어 빈 목록) */
  stories: string[];
  framesOnly: boolean;
  startedAt: string;
  state: 'waiting' | 'checking' | 'making' | 'done' | 'no-credit' | 'failed' | 'canceled';
}
export interface KidMakeStatus {
  configured: boolean;
  /** 지금 도는 작업 (예약·다른 곳에서 시작한 것도 포함) */
  active: KidJob | null;
  /** 가장 최근에 끝난 작업 */
  last: KidJob | null;
  /** GitHub에서 상태를 읽지 못한 이유 */
  problem: string;
}

const config = () => ({
  token: (process.env.KIDS_GITHUB_TOKEN ?? '').trim(),
  repo: process.env.KIDS_GITHUB_REPO || 'Rudwpahs/FoodStrategyLab',
  api: (process.env.KIDS_GITHUB_API || 'https://api.github.com').replace(/\/$/, ''),
});
export const kidMakeConfigured = () => Boolean(config().token);

interface GhRun {
  id: number;
  status: string | null;
  conclusion: string | null;
  display_title?: string;
  created_at: string;
}
interface GhStep {
  name: string;
  status: string;
  conclusion: string | null;
}

/** 실패 이유 (사용자가 할 수 있는 일로) */
function ghProblem(status: number): string {
  if (status === 401) return 'GitHub 열쇠가 틀렸거나 기한이 지났어요. 새로 만들어 Modal 설정에 다시 넣어 주세요.';
  if (status === 403 || status === 404) return 'GitHub 열쇠에 권한이 없어요. 저장소는 FoodStrategyLab, 권한은 Actions를 Read and write로 골라 다시 만들어 주세요.';
  return `GitHub가 잠시 답하지 않아요 (${status}). 잠시 뒤 다시 해 주세요.`;
}

async function gh<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  const c = config();
  let r: Response;
  try {
    r = await fetch(`${c.api}/repos/${c.repo}/actions${path}`, {
      method,
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${c.token}`,
        'user-agent': 'matlab-studio',
        // 이 버전부터 작업 시작 응답에 작업 번호가 들어온다
        'x-github-api-version': '2026-03-10',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new HttpError(502, method === 'POST' ? 'GitHub의 답을 받지 못했어요. 이미 시작됐을 수 있으니 새로고침해서 확인해 주세요.' : 'GitHub에 연결하지 못했어요. 잠시 뒤 다시 해 주세요.');
  }
  if (!r.ok) throw new HttpError(502, ghProblem(r.status));
  const text = await r.text();
  try {
    return (text ? JSON.parse(text) : {}) as T;
  } catch {
    throw new HttpError(502, 'GitHub의 답을 읽지 못했어요. 잠시 뒤 새로고침해 주세요.');
  }
}

/** 작업 제목 'Kid produce: jeon,walnut (frames)' (kid-produce.yml의 run-name) */
const TITLE = /^Kid produce: ([a-z0-9_,-]+) \((frames|video)\)$/;
const jobOf = (r: GhRun, state: KidJob['state']): KidJob => {
  const m = TITLE.exec(r.display_title ?? '');
  return { id: r.id, stories: m ? m[1]!.split(',').filter(Boolean) : [], framesOnly: m?.[2] === 'frames', startedAt: r.created_at, state };
};

/** 단계 이름은 kid-produce.yml과 같아야 한다 (kidMake.test.ts가 확인) */
export const STEP_BUDGET = '예산 확인 (무료 크레딧)';
export const STEP_MAKE = '제작';

async function describe(r: GhRun): Promise<KidJob> {
  const done = r.status === 'completed';
  if (done && r.conclusion === 'success') return jobOf(r, 'done');
  if (done && r.conclusion === 'cancelled') return jobOf(r, 'canceled');
  if (!done && r.status !== 'in_progress') return jobOf(r, 'waiting');
  const { jobs = [] } = await gh<{ jobs?: { steps?: GhStep[] }[] }>('GET', `/runs/${r.id}/jobs`);
  const steps = jobs[0]?.steps ?? [];
  const step = (name: string) => steps.find((s) => s.name === name);
  if (done) return jobOf(r, step(STEP_BUDGET)?.conclusion === 'failure' ? 'no-credit' : 'failed');
  const making = step(STEP_MAKE);
  return jobOf(r, making && making.status !== 'queued' && making.status !== 'pending' ? 'making' : 'checking');
}

export class KidMaker {
  /** 방금 시작해 GitHub 목록에 아직 안 보일 수 있는 작업 */
  private fresh: KidJob | null = null;
  private starting = false;
  private cache: { at: number; value: Omit<KidMakeStatus, 'configured' | 'problem'> } | null = null;

  /** GitHub에서 읽은 상태. 여러 화면이 자주 물어도 GitHub에는 10초에 한 번만 간다 */
  private async read(force = false) {
    if (!force && this.cache && Date.now() - this.cache.at < 10_000) return this.cache.value;
    const { workflow_runs: runs = [] } = await gh<{ workflow_runs?: GhRun[] }>('GET', `/workflows/${WORKFLOW}/runs?per_page=10`);
    if (this.fresh && (runs.some((r) => r.id === this.fresh!.id) || Date.now() - Date.parse(this.fresh.startedAt) > 180_000)) this.fresh = null;
    // 도는 것이 줄 서 있는 것보다 먼저
    const open = runs.filter((r) => r.status !== 'completed');
    const running = open.find((r) => r.status === 'in_progress') ?? open[0];
    const finished = runs.find((r) => r.status === 'completed');
    const value = { active: running ? await describe(running) : this.fresh, last: finished ? await describe(finished) : null };
    this.cache = { at: Date.now(), value };
    return value;
  }

  async status(): Promise<KidMakeStatus> {
    if (!kidMakeConfigured()) return { configured: false, active: null, last: null, problem: '' };
    try {
      return { configured: true, problem: '', ...(await this.read()) };
    } catch (e) {
      if (!(e instanceof HttpError)) throw e;
      return { configured: true, active: this.fresh, last: null, problem: e.message };
    }
  }

  async start(input: { story?: unknown; mode?: unknown; confirm?: unknown }): Promise<KidJob> {
    if (!kidMakeConfigured()) throw new HttpError(409, '아직 만들기 열쇠가 없어요. Modal 설정에 GitHub 열쇠를 넣으면 쓸 수 있어요.');
    if (input.confirm !== true) throw new HttpError(400, '크레딧을 쓰는 일이라 확인이 필요해요.');
    const mode = MODES.find((m) => m === input.mode);
    if (!mode) throw new HttpError(400, '무엇을 만들지 다시 골라 주세요.');
    if (this.starting) throw new HttpError(409, '이미 시작하는 중이에요.');
    this.starting = true;
    try {
      const story = (await kidOverview()).stories.find((s) => s.id === input.story);
      if (!story) throw new HttpError(404, '없는 이야기예요.');
      // 이어서 만들기: 완성본보다 새로 만든 첫 그림이 있을 때만 (같은 이름으로 돌리면 끝난 그림은 다시 만들지 않는다)
      const preview = story.runs[0] && story.runs[0].videos.length === 0 ? story.runs[0] : null;
      if (mode === 'continue' && !preview) throw new HttpError(409, '이어서 만들 첫 그림이 없어요. 새로고침해 주세요.');
      // 크레딧이 두 번 나가지 않게: 예약이나 다른 곳에서 시작한 것까지 포함해 한 번에 하나만
      if ((await this.read(true)).active) throw new HttpError(409, '이미 만들고 있는 영상이 있어요. 끝난 뒤에 다시 눌러 주세요.');
      this.cache = null;
      const r = await gh<{ workflow_run_id?: number }>('POST', `/workflows/${WORKFLOW}/dispatches`, {
        ref: 'main',
        inputs: { story: story.id, keyframes_only: mode === 'frames' ? 'true' : 'false', ...(mode === 'continue' ? { run_id: preview!.id } : {}) },
      });
      this.fresh = { id: Number(r.workflow_run_id) || 0, stories: [story.id], framesOnly: mode === 'frames', startedAt: new Date().toISOString(), state: 'waiting' };
      return this.fresh;
    } finally {
      this.starting = false;
    }
  }

  /** 지금 도는 작업 멈추기 (화면에서 본 바로 그 작업만) */
  async cancel(id: unknown): Promise<void> {
    if (!kidMakeConfigured()) throw new HttpError(409, '아직 만들기 열쇠가 없어요.');
    const { active } = await this.read(true);
    if (!active || !active.id || active.id !== id) throw new HttpError(409, '이미 끝났거나 다른 작업이에요. 새로고침해 주세요.');
    await gh('POST', `/runs/${active.id}/cancel`);
    this.fresh = null;
    this.cache = null;
  }
}

export function mountKidMakeApi(api: Router, maker = new KidMaker()) {
  api.get('/kids/make', async (_req, res) => {
    res.json(await maker.status());
  });
  api.post('/kids/make', async (req, res) => {
    res.status(202).json(await maker.start(req.body ?? {}));
  });
  api.post('/kids/make/cancel', async (req, res) => {
    await maker.cancel(req.body?.id);
    res.json({ ok: true });
  });
}

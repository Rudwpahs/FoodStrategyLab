import express from 'express';

/**
 * 시험 전용 가짜 GitHub Actions (kidMake.test.ts, e2e/server.ts). 운영 코드에서는 쓰지 않는다.
 * 실제 GitHub에는 아무것도 보내지 않는다.
 */
export const FAKE_GH_TOKEN = 'fake-github-token-not-real';
export interface FakeGithubState {
  runs: { id: number; status: string; conclusion: string | null; display_title: string; created_at: string }[];
  /** 작업 번호별 단계 */
  steps: Record<number, { name: string; status: string; conclusion: string | null }[]>;
  dispatches: { ref: string; inputs: Record<string, string> }[];
  canceled: number[];
  /** 0이 아니면 모든 요청에 이 오류를 돌려준다 */
  fail: number;
  /** true면 시작한 작업이 목록에 아직 안 보인다 */
  lag: boolean;
}
export const newFakeGithubState = (): FakeGithubState => ({ runs: [], steps: {}, dispatches: [], canceled: [], fail: 0, lag: false });

export function fakeGithubRouter(s: FakeGithubState) {
  const r = express.Router();
  r.use(express.json());
  r.use((req, res, next) => {
    if (s.fail) return void res.status(s.fail).json({ message: 'secret detail from github' });
    if (req.headers.authorization !== `Bearer ${FAKE_GH_TOKEN}`) return void res.status(401).json({ message: 'Bad credentials' });
    next();
  });
  const base = '/repos/:owner/:repo/actions';
  r.get(`${base}/workflows/kid-produce.yml/runs`, (_req, res) => void res.json({ workflow_runs: s.runs }));
  r.get(`${base}/runs/:id/jobs`, (req, res) => void res.json({ jobs: [{ steps: s.steps[Number(req.params.id)] ?? [] }] }));
  r.post(`${base}/workflows/kid-produce.yml/dispatches`, (req, res) => {
    s.dispatches.push(req.body);
    const id = 9000 + s.dispatches.length;
    const { story, keyframes_only } = req.body.inputs;
    if (!s.lag) s.runs.unshift({ id, status: 'queued', conclusion: null, display_title: `Kid produce: ${story} (${keyframes_only === 'true' ? 'frames' : 'video'})`, created_at: new Date().toISOString() });
    res.json({ workflow_run_id: id });
  });
  r.post(`${base}/runs/:id/cancel`, (req, res) => {
    const run = s.runs.find((x) => x.id === Number(req.params.id));
    if (run) Object.assign(run, { status: 'completed', conclusion: 'cancelled' });
    s.canceled.push(Number(req.params.id));
    res.status(202).json({});
  });
  return r;
}

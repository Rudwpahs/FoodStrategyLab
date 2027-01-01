import { request } from './api.ts';
import type { KidLine, KidOverview, KidRun, KidStory } from '../../server/kidVideos.ts';
import type { KidJob, KidMakeMode, KidMakeStatus } from '../../server/kidMake.ts';

import type { KidPost, KidPostOverview } from '../../server/kidPosts.ts';

export type { KidPost, KidPostOverview };
export type { KidJob, KidMakeMode, KidMakeStatus };
export type { KidLine, KidOverview, KidRun, KidStory };

export const kidsApi = {
  overview: () => request<KidOverview>('GET', '/kids'),
  makeStatus: () => request<KidMakeStatus>('GET', '/kids/make'),
  make: (story: string, mode: KidMakeMode) => request<KidJob>('POST', '/kids/make', { story, mode, confirm: true }),
  cancel: (id: number) => request<{ ok: true }>('POST', '/kids/make/cancel', { id }),
  posts: () => request<KidPostOverview>('GET', '/kids/posts'),
  postDraft: (run: string, file: string) => request<{ caption: string }>('GET', `/kids/posts/draft?${new URLSearchParams({ run, file })}`),
  /** at이 없으면 지금 올린다. 화면에서 두 가지를 확인하고 누른 뒤에만 부른다 */
  post: (p: { run: string; file: string; caption: string; at?: string; again: boolean }) => request<KidPost>('POST', '/kids/posts', { ...p, watched: true, recipeOk: true, confirm: true }),
  cancelPost: (id: number) => request<KidPost>('DELETE', `/kids/posts/${id}`),
  retryPost: (id: number) => request<KidPost>('POST', `/kids/posts/${id}/retry`),
  rehearse: (run: string, file: string) => request<{ ok: true }>('POST', '/kids/rehearse', { run, file, confirm: true }),
};

export const SPEAKER: Record<'girl' | 'boy', string> = { girl: '동생', boy: '오빠' };

/** 이야기 하나의 판들을 화면에 놓을 자리로 나눈다: 가장 최근 완성본, 그 뒤에 만든 첫 그림 미리보기, 예전 완성본 */
export function splitRuns(runs: KidRun[]): { latest: KidRun | null; preview: KidRun | null; older: KidRun[] } {
  const done = runs.filter((r) => r.videos.length > 0);
  const latest = done[0] ?? null;
  // runs는 새것부터: 완성본보다 앞에 있는 '첫 그림만 있는 판'이 다음 판 미리보기
  const preview = runs[0] && runs[0].videos.length === 0 ? runs[0] : null;
  return { latest, preview, older: done.slice(1) };
}

/** 만들기 종류. 드는 크레딧은 kid-produce.yml의 예산 확인이 잡는 값과 같게 */
export const MAKE_MODES: Record<KidMakeMode, { label: string; detail: string }> = {
  frames: { label: '첫 그림만 먼저 보기', detail: '10분쯤 · 크레딧 최대 1.2달러. 마음에 들면 이어서 영상을 만들어요.' },
  continue: { label: '지금 보이는 첫 그림으로 영상 만들기', detail: '1시간쯤 · 크레딧 약 3달러. 미리보기 그림을 그대로 써요.' },
  video: { label: '처음부터 영상까지 만들기', detail: '1시간쯤 · 크레딧 약 3.5달러. 첫 그림도 새로 그려요.' },
};

/** 고를 수 있는 것 (첫 번째가 추천): 새 첫 그림이 있으면 이어서 만들기부터 */
export const makeChoices = (hasPreview: boolean): KidMakeMode[] => (hasPreview ? ['continue', 'frames', 'video'] : ['frames', 'video']);

const STATE: Record<KidJob['state'], string> = {
  waiting: '차례를 기다리고 있어요',
  checking: '무료 크레딧을 확인하고 있어요',
  making: '만들고 있어요',
  done: '다 만들었어요',
  'no-credit': '무료 크레딧이 모자라 시작하지 않았어요. 크레딧은 매달 1일에 다시 채워져요',
  failed: '만들다가 문제가 생겨 멈췄어요. 다시 만들어 보고, 또 멈추면 알려 주세요',
  canceled: '만들기를 멈췄어요',
};
/** 작업 한 줄 설명 (titles: 이야기 이름 → 제목) */
export function jobText(job: KidJob, titles: Record<string, string>): string {
  const what = job.stories.map((s) => titles[s] ?? s).join(', ') || '아기 영상';
  return `${what}${job.framesOnly ? ' 첫 그림' : ''}: ${STATE[job.state]}`;
}

export const KID_POST_STATUS: Record<KidPost['status'], string> = { scheduled: '예약됨', posting: '올리는 중', posted: '올림', failed: '실패', canceled: '취소' };

/** 자동 업로드 준비 네 단계 */
export function readySteps(p: KidPostOverview): { key: 'app' | 'account' | 'rehearsal' | 'auto'; label: string; detail: string; done: boolean }[] {
  const { instagram: ig, rehearsal } = p;
  return [
    { key: 'app', label: '인스타그램 앱 정보', done: ig.configured, detail: ig.configured ? '서버에 들어 있어요.' : ig.problem || '서버에 아직 없어요. 관리자 설정이 필요해요.' },
    { key: 'account', label: '인스타그램 계정 연결', done: ig.connected, detail: ig.connected ? `@${ig.username}` : (ig.configured && ig.problem) || '공개로 된 프로페셔널 계정으로 로그인하고 콘텐츠 게시를 허용해요.' },
    {
      key: 'rehearsal',
      label: '올리기 시험',
      done: ig.connected && Boolean(rehearsal?.ok),
      detail: p.rehearsing ? '영상을 보내서 확인하고 있어요. 1~3분 걸려요.' : rehearsal ? (rehearsal.ok ? '올리기 직전까지 잘 됐어요.' : rehearsal.message) : '영상을 보내 보고, 게시하지 않고 멈춰요.',
    },
    { key: 'auto', label: '예약 게시 켜기', done: p.autoPost, detail: p.autoPost ? '켜져 있어요.' : '켜야 예약한 시각에 올라가요.' },
  ];
}

const pad = (n: number) => String(n).padStart(2, '0');
/** 예약 기본값: 아직 예약이 없는 가장 가까운 날 저녁 6시 (하루에 하나) */
export function nextSlot(posts: Pick<KidPost, 'at' | 'status'>[], now = new Date()): string {
  const day = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const taken = new Set(posts.filter((p) => p.status === 'scheduled' || p.status === 'posting' || p.status === 'posted').map((p) => day(new Date(p.at))));
  const d = new Date(now);
  d.setHours(18, 0, 0, 0);
  while (d.getTime() < now.getTime() + 15 * 60_000 || taken.has(day(d))) d.setDate(d.getDate() + 1);
  return `${day(d)}T18:00`;
}

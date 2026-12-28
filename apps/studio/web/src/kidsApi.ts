import { request } from './api.ts';
import type { KidLine, KidOverview, KidRun, KidStory } from '../../server/kidVideos.ts';

export type { KidLine, KidOverview, KidRun, KidStory };

export const kidsApi = {
  overview: () => request<KidOverview>('GET', '/kids'),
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

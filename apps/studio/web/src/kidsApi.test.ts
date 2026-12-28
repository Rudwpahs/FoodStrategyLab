import { describe, expect, it } from 'vitest';
import { jobText, makeChoices, splitRuns, type KidJob, type KidRun } from './kidsApi.ts';

const run = (id: string, done: boolean): KidRun => ({ id, madeAt: '', videos: done ? [{ url: id, silent: false }] : [], frames: [], seconds: null, costUsd: null, warnings: [] });

describe('splitRuns', () => {
  it('완성본보다 새 첫 그림만 미리보기로 보여 준다', () => {
    const r = splitRuns([run('p2', false), run('d2', true), run('p1', false), run('d1', true)]);
    expect([r.latest?.id, r.preview?.id, r.older.map((o) => o.id)]).toEqual(['d2', 'p2', ['d1']]);
  });
  it('완성본이 가장 새것이면 미리보기는 없다', () => {
    expect(splitRuns([run('d1', true), run('p1', false)]).preview).toBeNull();
  });
  it('아무 판도 없으면 모두 비어 있다', () => {
    expect(splitRuns([])).toEqual({ latest: null, preview: null, older: [] });
  });
});

describe('만들기', () => {
  it('새 첫 그림이 있을 때만 이어서 만들기를 권한다', () => {
    expect(makeChoices(true)[0]).toBe('continue');
    expect(makeChoices(false)).toEqual(['frames', 'video']);
  });
  it('작업을 제목과 쉬운 말로 보여 준다', () => {
    const job: KidJob = { id: 1, stories: ['jeon'], framesOnly: true, startedAt: '', state: 'making' };
    expect(jobText(job, { jeon: '전 지킴이 오빠' })).toBe('전 지킴이 오빠 첫 그림: 만들고 있어요');
    expect(jobText({ ...job, stories: [], framesOnly: false, state: 'no-credit' }, {})).toMatch(/^아기 영상: 무료 크레딧이 모자라/);
  });
});

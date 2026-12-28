import { describe, expect, it } from 'vitest';
import { splitRuns, type KidRun } from './kidsApi.ts';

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

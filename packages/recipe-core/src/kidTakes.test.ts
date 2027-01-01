// 아기 영상 조각을 몇 번 다시 만들지 정하는 규칙(tools/kid-lab/take_plan.py)의 파이썬 시험을 같이 돌린다.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const file = path.resolve(import.meta.dirname, '../../../tools/kid-lab/take_plan_test.py');
const python = ['python3', 'python'].find((p) => spawnSync(p, ['--version']).status === 0);

describe('아기 영상 다시 만들기 규칙', () => {
  it.skipIf(!python)('파이썬 시험이 모두 통과한다', () => {
    const r = spawnSync(python!, ['-B', file], { encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
  });
});

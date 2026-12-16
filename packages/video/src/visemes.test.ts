import { describe, expect, it } from 'vitest';
import { SAMPLE_RECIPES, generateTemplateScript } from '@mat-lab/recipe-core';
import { buildTimeline, wordTimings } from './timeline.ts';
import { mouthShapeAt, syllableVisemes, visemeTrack } from './visemes.ts';

const shapes = (ch: string) => syllableVisemes(ch)?.parts.map(([v]) => v).join('');

describe('한글 음절 → 입 모양', () => {
  it('모음으로 모양을 정한다: 아 크게, 이 납작, 우 동그랗게, 오, 에', () => {
    expect(shapes('아')).toBe('A');
    expect(shapes('이')).toBe('I');
    expect(shapes('으')).toBe('I');
    expect(shapes('우')).toBe('U');
    expect(shapes('오')).toBe('O');
    expect(shapes('에')).toBe('E');
    expect(shapes('어')).toBe('E');
  });

  it('ㅁ·ㅂ·ㅍ 첫소리는 입을 다물었다 열고, 받침은 다물며 끝난다', () => {
    expect(shapes('마')).toBe('MA');
    expect(shapes('바')).toBe('MA');
    expect(shapes('파')).toBe('MA');
    expect(shapes('밥')).toBe('MAM');
    expect(shapes('음')).toBe('IM');
    // 다른 받침은 닫지 않는다
    expect(shapes('간')).toBe('A');
  });

  it('와·워·위처럼 입술을 모았다 여는 모음은 앞을 U로', () => {
    expect(shapes('와')).toBe('UA');
    expect(shapes('워')).toBe('UE');
    expect(shapes('위')).toBe('UI');
  });

  it('문장부호는 소리가 없고, 영문·숫자는 중간 입', () => {
    expect(syllableVisemes('!')).toBeUndefined();
    expect(syllableVisemes('~')).toBeUndefined();
    expect(shapes('5')).toBe('E');
  });

  it('구간 비율의 합은 1', () => {
    for (const ch of ['밥', '와', '마', '아']) {
      const sum = syllableVisemes(ch)!.parts.reduce((a, [, w]) => a + w, 0);
      expect(sum).toBeCloseTo(1, 6);
    }
  });
});

describe('대사 → 프레임별 입 모양', () => {
  it('어절 시간 안에 음절을 고르게 놓고, 어절 밖은 쉼', () => {
    // "아이 우" : 아이 = 0~10프레임, 우 = 14~20프레임
    const t = visemeTrack('아이 우', [{ from: 0, to: 10 }, { from: 14, to: 20 }], 22);
    expect(t).toHaveLength(22);
    expect(t.slice(0, 5)).toBe('AAAAA');
    expect(t.slice(5, 10)).toBe('IIIII');
    expect(t.slice(10, 14)).toBe('XXXX');
    expect(t.slice(14, 20)).toBe('UUUUUU');
    expect(t.slice(20)).toBe('XX');
  });

  it('짧은 음절의 입 닫힘도 최소 1프레임은 보인다', () => {
    const t = visemeTrack('마마마', [{ from: 0, to: 6 }], 6);
    expect(t.split('').filter((c) => c === 'M').length).toBeGreaterThanOrEqual(3);
  });

  it('"음~ 고소해!"는 닫힌 입으로 끝나는 첫 어절, 오·오·에 순서', () => {
    const line = '음~ 고소해!';
    const t = visemeTrack(line, wordTimings(line, 30), 30);
    const runs = t.replace(/(.)\1+/g, '$1');
    expect(runs).toMatch(/^IMX?OOE|^IMOE|^IM.*O.*E/);
    expect(t).toContain('M');
  });
});

describe('프레임의 입 모양', () => {
  it('쉼·기록 없음은 둥근 입(undefined), 닫힘은 closed', () => {
    expect(mouthShapeAt(undefined, 3)).toBeUndefined();
    expect(mouthShapeAt('XXA', 0)).toBeUndefined();
    expect(mouthShapeAt('XAM', 2)).toEqual({ w: expect.any(Number), h: 0, closed: true });
  });

  it('이는 아보다 납작하고 넓다, 우는 좁다', () => {
    const a = mouthShapeAt('AAAA', 2)!;
    const i = mouthShapeAt('IIII', 2)!;
    const u = mouthShapeAt('UUUU', 2)!;
    expect(i.h).toBeLessThan(a.h);
    expect(i.w).toBeGreaterThan(a.w);
    expect(u.w).toBeLessThan(a.w);
  });

  it('모양이 바뀌는 프레임은 앞 모양과 섞인다', () => {
    const mid = mouthShapeAt('AAII', 2)!;
    const i = mouthShapeAt('IIII', 2)!;
    const a = mouthShapeAt('AAAA', 2)!;
    expect(mid.h).toBeLessThan(a.h);
    expect(mid.h).toBeGreaterThan(i.h);
  });
});

describe('타임라인에 입 모양이 들어간다', () => {
  it('장면마다 대사 길이만큼 입 모양 글자열이 생긴다', () => {
    const script = generateTemplateScript(SAMPLE_RECIPES[0]!);
    const timings = buildTimeline(script, script.scenes.map(() => 2));
    for (const t of timings) {
      expect(t.viseme).toHaveLength(t.speechFrames);
      expect(t.viseme).toMatch(/^[XAEIOUM]*$/);
      expect(t.viseme!.replace(/X/g, '').length).toBeGreaterThan(0);
    }
  });
});

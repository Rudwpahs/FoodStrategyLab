// 아이 영상 자동 제작(tools/kid-lab/produce.py)의 이야기 파일이 원칙 1을 지키는지 확인한다:
// 레시피 카드의 재료·분량·순서·원리는 원본(SAMPLE_RECIPES)과 글자 하나까지 같아야 한다.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { SAMPLE_RECIPES } from './samples.ts';
import { findEfficacyClaims } from './wordLists.ts';

const dir = path.resolve(import.meta.dirname, '../../../tools/kid-lab/stories');
const files = readdirSync(dir).filter((f) => f.endsWith('.json'));

interface Beat {
  sec: number;
  start: 'keyframe' | 'continue';
  scene?: string;
  end_edit?: string;
  motion: string;
  speaker?: 'girl' | 'boy';
  line?: string;
  lipsync?: boolean;
  sticker?: string;
  sfx?: string;
  skip_start?: number;
  sfx_at?: number;
  crop?: [number, number, number];
}

describe('아이 영상 이야기 파일', () => {
  it('하나 이상 있다', () => {
    expect(files.length).toBeGreaterThan(0);
  });

  for (const f of files) {
    const st = JSON.parse(readFileSync(path.join(dir, f), 'utf8'));
    describe(f, () => {
      it('파일 이름과 id가 같다', () => {
        expect(st.id).toBe(f.replace(/\.json$/, ''));
      });

      it('레시피 카드가 원본과 똑같다 (재료·분량·순서·원리)', () => {
        const src = SAMPLE_RECIPES.find((r) => r.dishName === st.recipe.dishName);
        expect(src, `원본에 없는 요리: ${st.recipe.dishName}`).toBeDefined();
        expect(st.recipe.topic).toBe(src!.topic);
        expect(st.recipe.ingredients).toEqual(src!.ingredients.map((i) => ({ name: i.name, amount: i.amount })));
        expect(st.recipe.steps).toEqual(src!.steps);
        expect(st.recipe.principle).toBe(src!.principle);
        if (st.recipe.tips) expect(st.recipe.tips).toEqual(src!.tips);
        if (st.card_photo !== undefined) expect(st.beats[st.card_photo]?.start).toBe('keyframe');
      });

      it('비트 규칙: 첫 비트는 그림에서 시작, 길이 3~5초, 대사는 말하는 아이 한 명', () => {
        const beats: Beat[] = st.beats;
        expect(beats.length).toBeGreaterThan(0);
        expect(beats[0]!.start).toBe('keyframe');
        for (const b of beats) {
          expect([3, 5]).toContain(b.sec);
          if (b.start === 'keyframe') expect(b.scene?.length ?? 0).toBeGreaterThan(20);
          expect(b.motion.length).toBeGreaterThan(20);
          if (b.line) expect(['girl', 'boy']).toContain(b.speaker);
          if (b.lipsync) expect(b.line).toBeTruthy();
        }
      });

      // 시금치는 이 규칙 전에 확정한 완성작이라 뺀다
      it.skipIf(f === 'spinach.json')('입 맞추는 장면은 말하는 아이 입을 음식·손이 가리지 않는다 (가리면 입이 깨짐)', () => {
        for (const b of st.beats as Beat[]) {
          if (!b.lipsync) continue;
          const shot = `${b.scene ?? ''} ${b.motion}`.replace(/nothing in front of (her|his|their) mouths?/gi, '');
          expect(shot).not.toMatch(
            /\b(bit(e|es|ing)|chew\w*|munch\w*|eats?|eating)\b|(to|near|over|front of) (her|his|their) mouths?/i,
          );
        }
      });

      it('대사·화면 글자에 식품 효능 주장이 없다 (키·두뇌·면역 등)', () => {
        for (const b of st.beats as Beat[]) {
          expect(findEfficacyClaims(b.line ?? '')).toEqual([]);
          expect(findEfficacyClaims(b.sticker ?? '')).toEqual([]);
        }
      });

      it('대사·화면 설명에 분량·숫자를 넣지 않는다 (분량은 카드에서만)', () => {
        for (const b of st.beats as Beat[]) {
          expect(b.line ?? '').not.toMatch(/\d/);
        }
      });

      it('대사 없는 판(ab): 스티커는 짧고 숫자 없이, 효과음은 있는 파일', () => {
        for (const b of st.beats as Beat[]) {
          if (b.sticker) {
            expect(b.sticker.length).toBeLessThanOrEqual(10);
            expect(b.sticker).not.toMatch(/\d/);
          }
          if (b.sfx) {
            const wav = path.resolve(import.meta.dirname, `../../video/assets/sfx/${b.sfx}.wav`);
            expect(() => readFileSync(wav)).not.toThrow();
          }
        }
        if (st.ab) expect((st.beats as Beat[]).some((b) => b.sticker)).toBe(true);
      });

      it('장면 손질(skip_start·crop)은 립싱크 없는 장면에만, 화면 안쪽으로', () => {
        for (const b of st.beats as Beat[]) {
          if (b.skip_start !== undefined || b.crop) expect(b.lipsync ?? false).toBe(false);
          if (b.skip_start !== undefined) {
            expect(b.skip_start).toBeGreaterThan(0);
            expect(b.skip_start).toBeLessThanOrEqual(b.sec / 3);
          }
          if (b.crop) {
            const [x, y, w] = b.crop;
            expect(w).toBeGreaterThanOrEqual(0.5);
            expect(x).toBeGreaterThanOrEqual(0);
            expect(y).toBeGreaterThanOrEqual(0);
            expect(x + w).toBeLessThanOrEqual(1);
            expect(y + w).toBeLessThanOrEqual(1); // 9:16에서 높이 비율 = 너비 비율
          }
        }
      });

      it('연출: 효과음 시각은 장면 안, 음악 비우기는 장면 길이 안', () => {
        const beats = st.beats as Beat[];
        for (const b of beats) {
          if (b.sfx_at !== undefined) {
            expect(b.sfx).toBeTruthy();
            expect(b.sfx_at).toBeGreaterThanOrEqual(0);
            expect(b.sfx_at).toBeLessThan(b.sec);
          }
        }
        const scene = beats.reduce((a, b) => a + b.sec, 0);
        for (const [a, z] of (st.hush ?? []) as [number, number][]) {
          expect(a).toBeLessThan(z);
          expect(a).toBeGreaterThanOrEqual(0);
          expect(z).toBeLessThanOrEqual(scene);
        }
      });

      it('배경음 파일이 있다', () => {
        const bgm = path.resolve(import.meta.dirname, `../../video/assets/bgm/${st.bgm}.mp3`);
        expect(() => readFileSync(bgm)).not.toThrow();
      });
    });
  }
});

/**
 * 입 모양 종류(비셈) 맞추기 (순수 함수, 브라우저·테스트에서도 사용).
 *
 * lipSync.ts는 목소리 크기로 입을 '얼마나' 벌릴지만 정한다. 그래서 "음~"도 "아!"도 같은 동그라미였다.
 * 입 맞추기 모델(LatentSync 등)은 프레임마다 앞뒤 말소리를 보고 입 모양을 정한다. 맛조수는 대사 글을 알고
 * 어절 시간도 재 두었으므로(wordAlign.ts), 같은 일을 글자로 한다: 어절 시간 안에 음절을 고르게 놓고,
 * 음절의 모음으로 입 모양을, 받침·첫소리의 ㅁ·ㅂ·ㅍ으로 입 닫힘을 정한다.
 * 크기(벌림)는 지금처럼 실제 목소리 크기를 따르고, 이 모듈은 모양(너비·높이 비율)만 준다.
 *
 * 저장 형식: 프레임마다 한 글자 (장면 시작 기준). X 쉼, A 아, E 에·어, I 이·으, O 오, U 우, M 입 닫힘(ㅁㅂㅍ)
 */

export type Viseme = 'X' | 'A' | 'E' | 'I' | 'O' | 'U' | 'M';

const HANGUL_BASE = 0xac00;
const HANGUL_LAST = 0xd7a3;
/** 첫소리 ㅁ ㅂ ㅃ ㅍ (입술을 닫았다 여는 소리) */
const BILABIAL_ONSET = new Set([6, 7, 8, 17]);
/** 받침 ㅁ ㅂ ㅄ ㅍ (입술을 닫으며 끝나는 소리). ㄻ·ㄼ·ㄿ은 실제로 앞 자음으로 읽는 일이 많아 넣지 않는다 */
const BILABIAL_CODA = new Set([16, 17, 18, 26]);
/** 모음(21개, 유니코드 순서) → 입 모양 */
const VOWEL: Viseme[] = [
  'A', // ㅏ
  'E', // ㅐ
  'A', // ㅑ
  'E', // ㅒ
  'E', // ㅓ
  'E', // ㅔ
  'E', // ㅕ
  'E', // ㅖ
  'O', // ㅗ
  'A', // ㅘ
  'E', // ㅙ
  'E', // ㅚ
  'O', // ㅛ
  'U', // ㅜ
  'E', // ㅝ
  'E', // ㅞ
  'I', // ㅟ
  'U', // ㅠ
  'I', // ㅡ
  'I', // ㅢ
  'I', // ㅣ
];
/** 입술을 둥글게 모았다가 벌리는 모음 (ㅘ ㅙ ㅚ ㅝ ㅞ ㅟ): 앞부분을 U로 */
const W_GLIDE = new Set([9, 10, 11, 14, 15, 16]);

interface Syllable {
  /** 음절 안 구간별 모양 (비율 합 1) */
  parts: [Viseme, number][];
}

/** 한 글자 → 입 모양 구간. 소리 없는 글자(문장부호 등)는 undefined */
export function syllableVisemes(ch: string): Syllable | undefined {
  const code = ch.codePointAt(0) ?? 0;
  if (code >= HANGUL_BASE && code <= HANGUL_LAST) {
    const i = code - HANGUL_BASE;
    const onset = Math.floor(i / 588);
    const vowel = Math.floor((i % 588) / 28);
    const coda = i % 28;
    const parts: [Viseme, number][] = [];
    if (BILABIAL_ONSET.has(onset)) parts.push(['M', 0.22]);
    if (W_GLIDE.has(vowel)) parts.push(['U', 0.25]);
    parts.push([VOWEL[vowel]!, 1]);
    if (BILABIAL_CODA.has(coda)) parts.push(['M', 0.3]);
    const sum = parts.reduce((a, [, w]) => a + w, 0);
    return { parts: parts.map(([v, w]) => [v, w / sum]) };
  }
  // 영문·숫자는 모음 모양을 모르니 중간쯤 벌린 입으로 (예: "TV", "500g")
  if (/[\p{L}\p{N}]/u.test(ch)) return { parts: [['E', 1]] };
  return undefined;
}

/**
 * 장면 대사의 입 모양 글자열 (장면 시작부터 speechFrames까지).
 * @param words 어절별 [시작, 끝] 프레임 (timeline.ts wordTimings). 어절 밖은 쉼(X)
 */
export function visemeTrack(line: string, words: { from: number; to: number }[], speechFrames: number): string {
  const out: Viseme[] = Array.from({ length: Math.max(0, speechFrames) }, () => 'X');
  const tokens = line.trim().split(/\s+/).filter(Boolean);
  tokens.forEach((token, k) => {
    const w = words[k];
    if (!w) return;
    const syl = [...token.normalize('NFC')].map(syllableVisemes).filter((s): s is Syllable => !!s);
    const from = Math.max(0, w.from);
    const to = Math.min(out.length, w.to);
    if (!syl.length || to <= from) return;
    const per = (to - from) / syl.length;
    // next: 아직 채우지 않은 첫 프레임 (앞 구간이 늘어난 만큼 뒤 구간이 밀린다)
    let next = from;
    syl.forEach((s, j) => {
      let start = from + j * per;
      for (const [v, frac] of s.parts) {
        const end = start + frac * per;
        const a = Math.max(next, Math.round(start));
        // 짧은 닫힘(M)도 최소 1프레임은 보이게
        const b = Math.min(to, Math.max(v === 'M' ? a + 1 : a, Math.round(end)));
        for (let f = a; f < b; f++) out[f] = v;
        next = Math.max(next, b);
        start = end;
      }
    });
  });
  return out.join('');
}

/** 입 모양별 너비·높이 비율 (기본 둥근 입 = 1) */
export const SHAPE: Record<Viseme, { w: number; h: number }> = {
  X: { w: 1, h: 1 },
  A: { w: 1.1, h: 1.05 },
  E: { w: 1.25, h: 0.7 },
  I: { w: 1.4, h: 0.38 },
  O: { w: 0.85, h: 0.95 },
  U: { w: 0.6, h: 0.62 },
  M: { w: 1.05, h: 0 },
};

export interface MouthShape {
  /** 너비 비율 */
  w: number;
  /** 높이 비율 (0이면 입술을 다문 상태) */
  h: number;
  /** 입술을 다무는 프레임 (ㅁ·ㅂ·ㅍ) */
  closed: boolean;
}

/**
 * 프레임의 입 모양. 앞 프레임과 조금 섞어 모양이 툭툭 바뀌지 않게 한다 (애니메이션의 '모양 사이 넘어가기').
 * 기록이 없거나 쉼(X)이면 undefined → 예전처럼 둥근 입.
 */
export function mouthShapeAt(track: string | undefined, frame: number): MouthShape | undefined {
  if (!track) return undefined;
  const f = Math.floor(frame);
  const cur = track[f] as Viseme | undefined;
  if (!cur || cur === 'X') return undefined;
  if (cur === 'M') return { ...SHAPE.M, closed: true };
  const prev = (track[f - 1] as Viseme | undefined) ?? cur;
  const p = SHAPE[prev === 'M' || prev === 'X' ? cur : prev];
  const c = SHAPE[cur];
  const k = 0.7;
  return { w: c.w * k + p.w * (1 - k), h: c.h * k + p.h * (1 - k), closed: false };
}

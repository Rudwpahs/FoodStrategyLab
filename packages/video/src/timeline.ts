import type { RecipeInput, Script } from '@mat-lab/recipe-core';
import { estimateSpeechSeconds } from '@mat-lab/recipe-core';
import type { SceneMediaItem } from './realFootage.ts';
import { visemeTrack } from './visemes.ts';

export const FPS = 30;
/** 대사 뒤 여유 (음성이 있든 없든 말하는 시간에 더한다) */
const PAD_SECONDS = 0.45;
const MIN_SCENE_SECONDS = 1.8;
const MIN_INTRO_SECONDS = 2.4;
const OUTRO_EXTRA_SECONDS = 1.6;
/** 펀치라인(팁·실수) 뒤에 두는 짧은 쉼 */
const PUNCH_BEAT_SECONDS = 0.35;
/**
 * 핵심 원리(첫 explain 장면) 바로 앞에만 쉼을 더 둔다 (장면 끝 기본 쉼 0.45초 + 이만큼).
 * 근거: 단어 바로 앞의 조용한 쉼이 그 단어를 더 잘 기억하게 했다 (MacGregor·Corley·Donaldson 2010). 쉼이 잦으면 역효과라 영상당 한 번만.
 */
const KEY_PAUSE_SECONDS = 0.35;
/** 화면 카드를 읽는 데 필요한 최소 시간 (초당 약 16자, 최대 5초) */
const READ_CHARS_PER_SECOND = 16;
const MAX_READ_SECONDS = 5;

export function readingSeconds(scene: Pick<Script['scenes'][number], 'type' | 'cardItems'>): number {
  if (scene.type !== 'ingredients' && scene.type !== 'steps') return 0;
  const chars = (scene.cardItems ?? []).join('').replace(/\s/g, '').length;
  return Math.min(MAX_READ_SECONDS, 1 + chars / READ_CHARS_PER_SECOND);
}

export interface SceneTiming {
  sceneId: string;
  from: number;
  durationInFrames: number;
  /** 대사가 나오는 구간 (입 모양·자막용) */
  speechFrames: number;
  audioUrl?: string;
  /** 음성 파일 앞의 무음을 건너뛰는 프레임 수 */
  audioTrimFrames?: number;
  /** 실제 음성에서 잰 어절별 [시작, 끝] 프레임 (장면 시작 기준) */
  words?: [number, number][];
  /** 입 벌림: 프레임마다 '0'~'9' 한 글자 (장면 시작 기준, 실제 목소리 크기에서. lipSync.ts) */
  mouth?: string;
  /** 입 모양 종류: 프레임마다 한 글자 (장면 시작 기준, 대사 글자와 어절 시간에서. visemes.ts) */
  viseme?: string;
}

/** 음성 파일 분석 결과 (초 단위) */
export interface SpeechExtra {
  /** 말이 시작되는 시각 — 앞 무음을 잘라낸다 */
  trimStart?: number;
  /** 어절별 [시작, 끝] (원본 파일 기준 초) */
  words?: [number, number][];
  /** 입 벌림 글자열 (원본 파일 맨 앞부터, FPS 기준: lipSync.ts mouthTrack) */
  mouth?: string;
}

export interface VideoProps {
  script: Script;
  timings: SceneTiming[];
  /** 연구자 승인 여부. false면 '검수 전 미리보기' 워터마크를 표시한다. */
  reviewed: boolean;
  /** 승인한 사람 (서명 카드 문구용) */
  reviewer?: string;
  /**
   * 승인 전 검수용 제작: 워터마크를 굽지 않고, '검토'·'초안' 같은 상태 문구도 넣지 않는다.
   * (승인 뒤에도 거짓이 되지 않는 영상 → 다시 렌더하지 않아도 된다)
   */
  cleanDraft?: boolean;
  /** 원본 레시피 (3D 음식·재료 소품을 만들 때 사용) */
  recipe: RecipeInput;
  /** 완성 사진 URL과 사진의 대표 색 (있으면 음식 색에 반영) */
  photoUrl?: string;
  photoColor?: string;
  /** 장면별 실제 촬영 영상·사진 (생성 AI 클립 포함). 있으면 그 묶음은 3D 대신 이것이 화면을 채우고 맛조수는 구석에서 말한다 */
  sceneMedia?: Record<string, SceneMediaItem>;
  /** 배경 음악 주소 (브라우저 미리보기에서만 넘긴다. 서버 렌더는 검사 뒤 따로 섞는다) */
  musicSrc?: string;
  /** 촬영 소리를 화면에서 바로 튼다 (브라우저 미리보기에서만. 서버 렌더는 품질 검사 뒤 따로 섞는다, clipSound.ts) */
  liveClipSound?: boolean;
  [key: string]: unknown;
}

/**
 * 장면별 음성 길이(초)로 타임라인을 만든다.
 * 음성이 없으면(null) 글자 수로 길이를 추정한다.
 */
export function buildTimeline(
  script: Script,
  speechSeconds: (number | null)[],
  audioUrls: (string | undefined)[] = [],
  extras: (SpeechExtra | undefined)[] = [],
  fps = FPS,
): SceneTiming[] {
  let cursor = 0;
  const keyIndex = script.scenes.findIndex((s) => s.type === 'explain');
  return script.scenes.map((scene, i) => {
    const speech = speechSeconds[i] ?? estimateSpeechSeconds(scene.line);
    let seconds = Math.max(speech + PAD_SECONDS, readingSeconds(scene), scene.type === 'intro' ? MIN_INTRO_SECONDS : MIN_SCENE_SECONDS);
    if (scene.type === 'outro') seconds += OUTRO_EXTRA_SECONDS;
    // 농담 장면도 대사 뒤에 잠깐 쉰다: 엉뚱한 그림을 볼 틈 (태연한 침묵이 웃음 자리다)
    if (scene.type === 'tip' || scene.type === 'mistake' || scene.type === 'gag') seconds += PUNCH_BEAT_SECONDS;
    if (keyIndex > 0 && i === keyIndex - 1) seconds += KEY_PAUSE_SECONDS;
    const durationInFrames = Math.ceil(seconds * fps);
    const extra = extras[i];
    const trim = extra?.trimStart ?? 0;
    const timing: SceneTiming = {
      sceneId: scene.id,
      from: cursor,
      durationInFrames,
      speechFrames: Math.min(durationInFrames, Math.ceil(speech * fps)),
      audioUrl: audioUrls[i],
    };
    // 음성은 프레임 단위로 잘라 재생하므로(trimBefore), 어절 시간·입 모양도 실제로 잘린 자리(프레임으로 반올림한 값)를 기준으로 옮긴다
    const trimFrames = trim > 0 ? Math.round(trim * fps) : 0;
    if (trimFrames > 0) timing.audioTrimFrames = trimFrames;
    const played = trimFrames / fps;
    if (extra?.words?.length) timing.words = extra.words.map(([a, b]) => [Math.max(0, Math.round((a - played) * fps)), Math.max(0, Math.round((b - played) * fps))]);
    // 말소리가 끝나면(페이드 끝) 입을 닫는다
    if (extra?.mouth) timing.mouth = extra.mouth.slice(trimFrames, trimFrames + timing.speechFrames + 1);
    timing.viseme = visemeTrack(scene.line, wordTimings(scene.line, timing.speechFrames, timing.words), timing.speechFrames);
    cursor += durationInFrames;
    return timing;
  });
}

export function totalFrames(timings: SceneTiming[]): number {
  const last = timings.at(-1);
  return last ? last.from + last.durationInFrames : 1;
}

/** 화면에 적는 영상 길이(초). 재생 막대(Remotion Player)가 보여 주는 값과 같게 버림한다. */
export function videoSeconds(timings: SceneTiming[], fps = FPS): number {
  return Math.floor(totalFrames(timings) / fps);
}

export interface WordTiming {
  text: string;
  from: number;
  to: number;
}

export interface CaptionGroup {
  words: WordTiming[];
  from: number;
  to: number;
}

/**
 * 어절별 시간. 실제 음성에서 잰 시간(measured)이 어절 수와 맞으면 그것을 쓰고,
 * 아니면 글자 수 비율로 대사 구간을 나눈다.
 */
export function wordTimings(line: string, speechFrames: number, measured?: [number, number][]): WordTiming[] {
  const words = line.trim().split(/\s+/).filter(Boolean);
  if (measured && measured.length === words.length) {
    return words.map((text, i) => ({
      text,
      from: i === 0 ? 0 : measured[i]![0],
      to: i === words.length - 1 ? Math.max(speechFrames, measured[i]![1]) : measured[i + 1]![0],
    }));
  }
  const weights = words.map((w) => Math.max(1, w.replace(/[^\p{L}\p{N}]/gu, '').length) + 0.6);
  const total = weights.reduce((a, b) => a + b, 0);
  let cursor = 0;
  return words.map((text, i) => {
    const len = (weights[i]! / total) * speechFrames;
    const t = { text, from: Math.round(cursor), to: i === words.length - 1 ? speechFrames : Math.round(cursor + len) };
    cursor += len;
    return t;
  });
}

/**
 * 화면 자막 묶음: 1~3어절씩 (최대 13자), 문장이 끝나면 끊는다.
 * 숏폼 자막 규칙: 짧게, 말하는 단어 강조.
 */
export function captionGroups(line: string, speechFrames: number, measured?: [number, number][], maxWords = 3, maxChars = 13): CaptionGroup[] {
  const groups: CaptionGroup[] = [];
  let cur: WordTiming[] = [];
  const flush = () => {
    if (cur.length) groups.push({ words: cur, from: cur[0]!.from, to: cur.at(-1)!.to });
    cur = [];
  };
  for (const w of wordTimings(line, speechFrames, measured)) {
    const chars = [...cur, w].map((x) => x.text).join(' ').length;
    if (cur.length && (cur.length >= maxWords || chars > maxChars)) flush();
    cur.push(w);
    if (/[.!?…,]$/.test(w.text)) flush();
  }
  flush();
  return groups;
}

export interface CaptionChunk {
  text: string;
  /** 장면 시작 기준 프레임 */
  from: number;
  to: number;
}

/**
 * SRT(유튜브 자막 파일)용 조각: 영상에 굽는 자막과 같은 묶음·시간(captionGroups)을 글자로 바꾼 것.
 * 잰 어절 시간(timing.words)을 넘기면 영상 자막처럼 그 시간을 따른다.
 */
export function captionChunks(line: string, speechFrames: number, measured?: [number, number][]): CaptionChunk[] {
  return captionGroups(line, speechFrames, measured).map((g) => ({ text: g.words.map((w) => w.text).join(' '), from: g.from, to: g.to }));
}

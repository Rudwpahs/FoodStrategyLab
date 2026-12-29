import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { RenderInternals } from '@remotion/renderer';

/**
 * (ffmpeg는 자기 폴더에서 실행되므로 경로는 모두 절대 경로로 넘긴다)
 * Remotion에 들어 있는 ffmpeg로 소리를 다룬다 (따로 설치할 필요 없음).
 * - 음성 앞뒤 무음 구간 찾기 → 영상에서 잘라 쓴다
 * - 최종 영상 음량을 숏폼 기준(-14 LUFS)으로 맞춘다
 * - 자막 확인용 프레임 추출
 */
async function ff(args: string[]): Promise<Buffer> {
  const res = await RenderInternals.callFf({
    bin: 'ffmpeg',
    args,
    indent: false,
    logLevel: 'error',
    binariesDirectory: null,
    cancelSignal: undefined,
    // 표준 출력을 바이트 그대로 받는다
    options: { encoding: null as unknown as string, maxBuffer: 512 * 1024 * 1024 },
  });
  return Buffer.from(res.stdout as unknown as Uint8Array);
}

const RATE = 16000;

/** 음성 파일을 16kHz 모노 PCM으로 읽는다 (WAV로 받아 'data' 부분만 쓴다) */
export async function decodePcm(file: string): Promise<Int16Array> {
  const wav = await ff(['-hide_banner', '-i', path.resolve(file), '-f', 'wav', '-acodec', 'pcm_s16le', '-ac', '1', '-ar', String(RATE), '-']);
  const data = wav.indexOf('data', 12, 'latin1');
  const start = data === -1 ? 44 : data + 8;
  const body = wav.subarray(start);
  const copy = new Uint8Array(body.byteLength - (body.byteLength % 2));
  copy.set(body.subarray(0, copy.byteLength));
  return new Int16Array(copy.buffer);
}

export { speechBounds, type SpeechBounds } from './speech.ts';
import { speechBounds, speechPauses, type SpeechBounds } from './speech.ts';
import { QA_STEP, rmsDb } from './qa.ts';
import { mouthTrack } from './lipSync.ts';
import { FPS } from './timeline.ts';

/** 음성 파일의 크기·수정 시각 (옆에 저장한 분석 결과가 이 파일 것인지 확인용) */
export function fileStamp(file: string): string {
  const st = fs.statSync(file);
  return `${st.size}:${Math.round(st.mtimeMs)}`;
}

/** 옆에 저장한 분석 결과가 지금 파일 것일 때만 돌려준다 */
export function readFreshCache<T>(cacheFile: string, file: string): T | undefined {
  if (!fs.existsSync(cacheFile)) return undefined;
  try {
    const c = JSON.parse(fs.readFileSync(cacheFile, 'utf8')) as { stamp?: string; value?: T };
    return c && c.stamp === fileStamp(file) ? c.value : undefined;
  } catch {
    return undefined;
  }
}

export function writeCache<T>(cacheFile: string, file: string, value: T) {
  fs.writeFileSync(cacheFile, JSON.stringify({ stamp: fileStamp(file), value }));
}

/**
 * 음성 파일과 옆에 저장한 분석 결과를 함께 지운다 (다시 만든 파일에 옛 길이가 붙지 않게).
 * .bounds2/.words/.words2는 예전 버전이 만든 캐시 이름이다. 서버 데이터 폴더에 남아 있을 수 있어 함께 지운다.
 */
export function removeAudioWithCache(file: string) {
  fs.rmSync(file, { force: true });
  removeAudioCaches(file);
}

/** 음성 파일 옆의 분석 결과만 지운다 (음성 파일은 그대로. 새 파일로 바꿔치기하기 직전에 쓴다) */
export function removeAudioCaches(file: string) {
  for (const f of [`${file}.bounds3.json`, `${file}.shape1.json`, `${file}.bounds2.json`, `${file}.words.json`, `${file}.words2.json`, `${file}.asr.json`]) fs.rmSync(f, { force: true });
}

/**
 * 결과를 음성 파일 옆에 저장해 두고 다시 쓴다.
 * 파일 크기·수정 시각을 같이 적어 두고, 다르면 다시 잰다
 * (예전에는 빈 음성을 지우고 다시 만들어도 빈 음성의 짧은 길이가 남아, 영상에서 대사 끝이 잘렸다).
 */
export async function cachedSpeechBounds(file: string): Promise<SpeechBounds> {
  const meta = `${file}.bounds3.json`;
  const cached = readFreshCache<SpeechBounds>(meta, file);
  if (cached && !cached.silent) return cached;
  const bounds = speechBounds(await decodePcm(file));
  writeCache(meta, file, bounds);
  return bounds;
}

/** 음성 파일의 모양: 프레임별 입 벌림(lipSync.ts)과 말 사이 쉼(초, speech.ts speechPauses) */
export interface SpeechShape {
  fps: number;
  mouth: string;
  pauses: [number, number][];
}

/** 음성 파일의 입 벌림·쉼. 결과는 음성 파일 옆에 저장해 두고 다시 쓴다 (한 번 풀어서 둘 다 잰다) */
export async function cachedSpeechShape(file: string, fps = FPS): Promise<SpeechShape> {
  const meta = `${file}.shape1.json`;
  const cached = readFreshCache<SpeechShape>(meta, file);
  if (cached && cached.fps === fps) return cached;
  const pcm = await decodePcm(file);
  const shape: SpeechShape = { fps, mouth: mouthTrack(pcm, RATE, fps), pauses: speechPauses(pcm, RATE) };
  writeCache(meta, file, shape);
  return shape;
}

/** 최종 영상 음량을 -14 LUFS로 맞춘다 (화면은 다시 인코딩하지 않음) */
export async function normalizeLoudness(input: string, output: string): Promise<void> {
  await ff(['-hide_banner', '-y', '-i', path.resolve(input), '-c:v', 'copy', '-af', 'loudnorm=I=-14:TP=-1.5:LRA=11', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-movflags', '+faststart', path.resolve(output)]);
}

/** 영상·음성의 소리 크기(dB)를 QA_STEP 간격으로 (자동 품질 검사용) */
export async function audioDb(file: string): Promise<number[]> {
  return rmsDb(await decodePcm(file), RATE, QA_STEP);
}

/** 화면 평균 밝기(0~255)를 일정 간격으로 (검은 화면 검사용). 아주 작게 줄여서 빠르게 본다 */
export async function frameBrightness(video: string, step = 0.5): Promise<number[]> {
  const w = 16;
  const h = 28;
  // Remotion에 든 ffmpeg에는 rawvideo·bmp 출력이 없어서, 흑백 PNG를 이어 받아 직접 푼다
  const buf = await ff(['-hide_banner', '-i', path.resolve(video), '-an', '-vf', `scale=${w}:${h},format=gray`, '-r', String(1 / step), '-c:v', 'png', '-f', 'image2pipe', '-']);
  return splitPngs(buf).map((png) => {
    const px = decodeGrayPng(png);
    return px.length ? px.reduce((a, b) => a + b, 0) / px.length : 0;
  });
}

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** 이어 붙은 PNG들을 하나씩 나눈다 */
export function splitPngs(buf: Buffer): Buffer[] {
  const out: Buffer[] = [];
  let i = buf.indexOf(PNG_SIG);
  while (i !== -1) {
    const next = buf.indexOf(PNG_SIG, i + 8);
    out.push(buf.subarray(i, next === -1 ? buf.length : next));
    i = next;
  }
  return out;
}

/** 8비트 흑백 PNG(비월 없음)를 화소 배열로 푼다 */
export function decodeGrayPng(png: Buffer): Uint8Array {
  let pos = 8;
  let width = 0;
  let height = 0;
  const idat: Buffer[] = [];
  while (pos + 8 <= png.length) {
    const len = png.readUInt32BE(pos);
    const type = png.toString('latin1', pos + 4, pos + 8);
    const data = png.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      if (data[8] !== 8 || data[9] !== 0 || data[12] !== 0) return new Uint8Array();
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const out = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (width + 1)]!;
    for (let x = 0; x < width; x++) {
      const v = raw[y * (width + 1) + 1 + x]!;
      const a = x > 0 ? out[y * width + x - 1]! : 0;
      const b = y > 0 ? out[(y - 1) * width + x]! : 0;
      const c = x > 0 && y > 0 ? out[(y - 1) * width + x - 1]! : 0;
      const p = a + b - c;
      const pa = Math.abs(p - a);
      const pb = Math.abs(p - b);
      const pc = Math.abs(p - c);
      const paeth = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      out[y * width + x] = (v + (f === 1 ? a : f === 2 ? b : f === 3 ? (a + b) >> 1 : f === 4 ? paeth : 0)) & 0xff;
    }
  }
  return out;
}

/** PNG → JPEG (인스타그램 표지·이미지는 JPEG만 받는다) */
export async function toJpeg(input: string, output: string): Promise<void> {
  await ff(['-hide_banner', '-y', '-i', path.resolve(input), '-q:v', '2', path.resolve(output)]);
}

/** 영상의 특정 시각 프레임을 작은 이미지로 저장 (자막 확인용) */
export async function extractFrame(video: string, seconds: number, output: string, width = 360): Promise<void> {
  await ff(['-hide_banner', '-y', '-ss', seconds.toFixed(3), '-i', path.resolve(video), '-frames:v', '1', '-vf', `scale=${width}:-2`, path.resolve(output)]);
}

/**
 * 말 빠르기 바꾸기 (음높이는 그대로): 0.5~2.0배. MP3로 저장한다.
 * 목소리 엔진(VoxCPM2)의 속도 설정은 요청한 만큼 정확히 바뀌지 않아서, 만든 뒤에 맞춘다.
 */
export async function changeTempo(input: string, output: string, tempo: number): Promise<void> {
  const t = Math.min(2, Math.max(0.5, tempo));
  await ff(['-hide_banner', '-y', '-i', path.resolve(input), '-af', `atempo=${t.toFixed(3)}`, '-codec:a', 'libmp3lame', '-b:a', '128k', '-f', 'mp3', path.resolve(output)]);
}

/** 배경 음악 파일 (packages/video/assets/bgm, CC0) */
export function musicFile(track: string): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../assets/bgm', `${path.basename(track)}.mp3`);
}

/**
 * 완성 영상에 배경 음악을 섞는다 (화면은 다시 인코딩하지 않음).
 * 곡은 영상 길이만큼 되풀이하고, volumeExpr(music.ts의 musicVolumeExpr)로 대사 중에는 줄이고 끝에서 작아지게 한다.
 */
export async function mixMusic(input: string, music: string, output: string, volumeExpr: string): Promise<void> {
  await ff([
    '-hide_banner', '-y',
    '-i', path.resolve(input),
    '-stream_loop', '-1', '-i', path.resolve(music),
    '-filter_complex', `[1:a]aresample=48000,aformat=channel_layouts=stereo,volume='${volumeExpr}':eval=frame[m];[0:a][m]amix=inputs=2:duration=first:normalize=0[a]`,
    '-map', '0:v', '-map', '[a]',
    '-c:v', 'copy', '-c:a', 'aac', '-b:a', '128k', '-ar', '48000', '-shortest', '-movflags', '+faststart',
    path.resolve(output),
  ]);
}

/**
 * 촬영 영상 정보: 길이(초), 소리가 있는지, 소리의 평균 크기(dBFS). 촬영 소리를 깔기 전에 잰다 (clipSound.ts).
 * 소리가 없거나 읽지 못하면 hasAudio false.
 */
export async function mediaInfo(file: string): Promise<{ seconds?: number; hasAudio: boolean; meanDb?: number }> {
  let seconds: number | undefined;
  let hasAudio = true;
  try {
    const res = await RenderInternals.callFf({
      bin: 'ffprobe',
      args: ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type', '-of', 'json', path.resolve(file)],
      indent: false,
      logLevel: 'error',
      binariesDirectory: null,
      cancelSignal: undefined,
    });
    const info = JSON.parse(String(res.stdout)) as { format?: { duration?: string }; streams?: { codec_type?: string }[] };
    const d = Number(info.format?.duration);
    seconds = d > 0 ? d : undefined;
    hasAudio = (info.streams ?? []).some((s) => s.codec_type === 'audio');
  } catch {
    // 길이를 몰라도 소리는 읽어 본다
  }
  if (!hasAudio) return { seconds, hasAudio: false };
  try {
    const pcm = await decodePcm(file);
    if (pcm.length === 0) return { seconds, hasAudio: false };
    let sum = 0;
    for (let i = 0; i < pcm.length; i++) sum += pcm[i]! * pcm[i]!;
    const rms = Math.sqrt(sum / pcm.length) / 32768;
    return { seconds: seconds ?? pcm.length / RATE, hasAudio: true, meanDb: rms > 0 ? 20 * Math.log10(rms) : -100 };
  } catch {
    return { seconds, hasAudio: false };
  }
}

/** 완성 영상에 촬영 소리를 섞는다 (화면은 다시 인코딩하지 않음). filter는 clipSound.ts의 clipSoundFilter로 만든다 */
export async function mixClipSound(input: string, clips: string[], output: string, filter: string): Promise<void> {
  await ff([
    '-hide_banner', '-y',
    '-i', path.resolve(input),
    ...clips.flatMap((c) => ['-stream_loop', '-1', '-i', path.resolve(c)]),
    '-filter_complex', filter,
    '-map', '0:v', '-map', '[a]',
    '-c:v', 'copy', '-c:a', 'aac', '-b:a', '128k', '-ar', '48000', '-movflags', '+faststart',
    path.resolve(output),
  ]);
}

/**
 * 인스타그램에 보낼 영상으로 다시 담는다 (화질·소리는 그대로, 다시 인코딩하지 않음).
 * 릴스 규격: 정보(moov)가 파일 맨 앞, edit list 없음.
 * https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-user/media (Reel Specifications)
 */
export async function reelFile(input: string, output: string): Promise<void> {
  await ff(['-hide_banner', '-y', '-i', path.resolve(input), '-map', '0:v:0', '-map', '0:a:0?', '-c', 'copy', '-use_editlist', '0', '-movflags', '+faststart+negative_cts_offsets', path.resolve(output)]);
}

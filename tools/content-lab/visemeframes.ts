// 입 모양 확인용: 첫 장면에서 맛조수가 같은 입 모양(아·에·이·오·우·닫힘)을 할 때의 프레임을 한 장으로 붙인다.
// 사용: npx tsx tools/content-lab/visemeframes.ts <출력폴더> [장면번호=1] [장면 안 프레임=20]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { SAMPLE_RECIPES, contentCandidates } from '@mat-lab/recipe-core';
import { buildTimeline, type VideoProps } from '@mat-lab/video/timeline';
import { renderStillImage } from '@mat-lab/video/render';

const outDir = process.argv[2];
const sceneIndex = Number(process.argv[3] ?? 1);
const at = Number(process.argv[4] ?? 20);
if (!outDir) {
  console.error('사용: npx tsx tools/content-lab/visemeframes.ts <출력폴더>');
  process.exit(1);
}
const recipe = SAMPLE_RECIPES[0]!;
const pick = contentCandidates(recipe, { count: 5 }).candidates[0]!;
fs.mkdirSync(outDir, { recursive: true });
const files: string[] = [];
console.log(pick.script.scenes.map((sc, i) => `${i}:${sc.type}`).join(' '));
for (const v of (process.env.VIS ?? 'X,A,E,I,O,U,M').split(',')) {
  const timings = buildTimeline(pick.script, pick.script.scenes.map(() => 3));
  const t = timings[sceneIndex]!;
  t.viseme = v.repeat(t.speechFrames);
  t.mouth = '7'.repeat(t.speechFrames);
  const props: VideoProps = { script: pick.script, timings, reviewed: false, cleanDraft: true, recipe };
  const file = path.join(outDir, `v${files.length}_${v}.png`);
  await renderStillImage('ShortVideo', props as unknown as Record<string, unknown>, file, t.from + at);
  files.push(file);
  console.log(v, file);
}
execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-pattern_type', 'glob', '-i', path.join(outDir, 'v*.png'), '-vf', `crop=iw*0.3:ih*0.14:iw*0.25:ih*0.68,scale=240:-1,tile=${files.length}x1`, '-frames:v', '1', path.join(outDir, 'sheet.png')]);
console.log(`→ ${path.join(outDir, 'sheet.png')}`);
process.exit(0);

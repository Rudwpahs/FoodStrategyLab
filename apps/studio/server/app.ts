import fs from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import { ZodError } from 'zod';
import { HOOK_INFO, SAMPLE_RECIPES, findEfficacyClaims, STYLE_INFO, applyHook, buildAiPrompt, buildReelPromptPack, buildStyledScript, canRender, checkScript, estimateScriptSeconds, finalizeStory, generateTemplateScript, storyBlocked, storyTypeLabel, contentCandidates, instagramCaption, isHookType, isStyleId, parseAiScript, repetitionWarning, scriptForCandidate, suggestHooks, type Script } from '@mat-lab/recipe-core';
import { BLOG_STYLES, BLOG_STYLE_INFO, EXPERT_QUESTIONS, IM_NOT_AI_COMMIT, blogQuantityIssues, buildBlogPost, buildExpertBlog, buildSocialCopy, blogStylePair, checkConsistency, findAiTells, isPolishableLine, lintBlog, polishPost, polishableBlogLines, type BlogStyle, type ExpertNotes } from '@mat-lab/publishing';
import { BRAND } from '@mat-lab/recipe-core';
import { Humanizer, verifyRewrites } from './humanize.ts';
import { StoryWriter } from './storyWriter.ts';
import { ScriptReviser } from './scriptReviser.ts';
import { mountPlanApi } from './planApi.ts';
import { kidsConnected, mountKidApi, mountKidMedia } from './kidVideos.ts';
import { mountKidPostApi } from './kidPosts.ts';
import { kidMakeConfigured, mountKidMakeApi, type KidMaker } from './kidMake.ts';
import { DATA_DIR } from './config.ts';
import { FPS, type SceneTiming } from '@mat-lab/video/timeline';
import { musicFile, toJpeg } from '@mat-lab/video/audio';
import { isMusicTrack } from '@mat-lab/video/music';
import type { IgCheck } from '@mat-lab/recipe-core';
import { AUDIO_DIR, approvedRender, cancelRender, candidateVoiceJob, exportPackage, generateVoice, instagramText, keepAwake, previewTimeline, removeProject, startCandidateVoices, startRender } from './pipeline.ts';
import { Instagram, activeIgJob, checkCaption, getIgJob, igAppProblem, igConfig, resolvePublicLink } from './instagram.ts';
import { AutoPilot, autoRoutes } from './autoPilot.ts';
import { MAX_FILES, RecipeReader, type UploadFile } from './recipeReader.ts';
import { DEFAULT_MODEL, aiConfigured, monthSpentUsd, monthlyBudgetUsd, recentCostByPurpose } from './claudeUsage.ts';
import { METRIC_KEYS, formatInsights } from './insights.ts';
import { auditFacts, buildAudit, collectAuditInput } from './audit.ts';
import { AuditSummarizer, lastAuditSummary } from './auditSummary.ts';
import { Auth, authGuard, clientIp, isDirectLocal, publicOrigin, readCookie, sessionCookie, setupCode, type User } from './auth.ts';
import { HttpError, creditedReviewer, publicRender, type ProjectDetail, type Publication, type Repo, type Review } from './repo.ts';
import { describeVoice, lastVoice, resetTtsDetection, synthesize, ttsProvider, voiceTempo, voicestudioVoice } from './tts.ts';
import { VOICE_TEMPOS, isVoiceTempo, presetById, presetByVoiceName, voicePresets } from './voicePresets.ts';

/** 목소리 후보를 같은 문장으로 들어 보기 (목소리마다 결과 또는 이유) */
type VoiceSampleResult = { url: string; seconds: number } | { error: string };
interface VoiceSamplesJob {
  status: 'running' | 'done';
  text: string;
  tempo: number;
  items: Record<string, VoiceSampleResult | null>;
}
import { engineInfo, findVoiceStudio, listProfiles, writeVoiceSettings } from './voicestudio.ts';

const id = (req: Request) => {
  const n = Number(req.params.id);
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, '잘못된 번호입니다.');
  return n;
};

const latestOrThrow = (repo: Repo, projectId: number) => {
  const latest = repo.latestScript(projectId);
  if (!latest) throw new HttpError(400, '먼저 대본을 만드세요.');
  return latest;
};

/**
 * 새 대본에서 내용이 바뀐 장면 번호에 붙어 있던 클립 연결을 푼다 (파일은 지우지 않는다).
 * 예전 장면용 클립이 다른 장면에 잘못 붙어 나오는 것을 막는다.
 */
function detachChangedMedia(repo: Repo, pid: number, before: Script | undefined, after: Script): string[] {
  const media = repo.getSceneMedia(pid);
  const notes: string[] = [];
  for (const sceneId of Object.keys(media)) {
    const oldLine = before?.scenes.find((s) => s.id === sceneId)?.line;
    const newLine = after.scenes.find((s) => s.id === sceneId)?.line;
    if (oldLine !== newLine) {
      repo.deleteSceneMedia(pid, sceneId);
      notes.push(`장면 ${sceneId}에 올려 둔 클립은 장면 내용이 바뀌어 연결을 풀었어요. 필요하면 다시 올려 주세요.`);
    }
  }
  return notes;
}

export interface AppDeps {
  /** 영상 제작 시작 (테스트에서는 가짜로 바꿔 실제 렌더를 돌리지 않는다) */
  startRender: typeof startRender;
  auth?: Auth;
  /** 인스타그램 연결 (테스트에서는 가짜 Meta 서버로 바꾼다) */
  instagram?: Instagram;
  /** 레시피 사진·파일 읽기 (테스트에서는 가짜 Claude로 바꾼다) */
  recipeReader?: RecipeReader;
  /** im-not-ai 윤문 (테스트에서는 가짜 Claude로 바꾼다) */
  humanizer?: Humanizer;
  /** AI 이야기 대본 작가 (테스트에서는 가짜 Claude로 바꾼다) */
  storyWriter?: StoryWriter;
  /** 계정 진단 요약 (테스트에서는 가짜 Claude로 바꾼다) */
  auditSummarizer?: AuditSummarizer;
  /** 자동 게시(예약)·댓글 답장 (테스트에서 시각을 정해 직접 돌린다) */
  autoPilot?: AutoPilot;
  /** 쉬운 말 수정 요청 반영 (테스트에서는 가짜 Claude로 바꾼다) */
  scriptReviser?: ScriptReviser;
  /** 아기 영상 만들기 버튼 (테스트에서는 가짜 GitHub로 바꾼다) */
  kidMaker?: KidMaker;
}

/** 연구자 답변 원문 (윤문하지 않는다 — 원칙 4) */
const answerTexts = (notes: ExpertNotes) => Object.values(notes.answers).filter((a): a is string => Boolean(a && a.trim()));

const FROM_FILES = '/api/projects/from-files';

/** 인스타그램 표지: 렌더 때 만든 cover.png를 JPEG로 (인스타그램 표지는 JPEG). 없으면 표지 없이 올린다 */
async function coverJpeg(dir: string): Promise<string | undefined> {
  const jpg = path.join(dir, 'cover.jpg');
  if (fs.existsSync(jpg)) return jpg;
  const png = path.join(dir, 'cover.png');
  if (!fs.existsSync(png)) return undefined;
  try {
    await toJpeg(png, jpg);
    return jpg;
  } catch {
    return undefined;
  }
}

const CAROUSEL_NOTE = '레시피 카드 캐러셀';
/** 렌더 때 만든 레시피 카드 묶음 (carousel-01.jpg …) */
function carouselFiles(dir: string): string[] {
  if (!dir || !fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => /^carousel-\d+\.jpg$/.test(f))
    .sort()
    .map((f) => path.join(dir, f));
}
/** 인스타그램 캐러셀은 10장까지. 넘으면 말없이 자르지 않고 올리지 않는다 (마지막 단계·팁이 빠지므로) */
const MAX_CAROUSEL_CARDS = 10;

/** 올리기 전 점검 중 영상·표지에 관한 것 (설명 글 점검은 화면에서 instagramCaptionChecks로 바로 한다) */
function reelChecks(render: { outputDir: string }, approval: Review): IgCheck[] {
  // approvedRender를 거친 뒤에만 부른다: 승인된 최신 대본의 영상인 것은 확인됐다. 연구자 계정의 승인인지는 따로 본다
  const out: IgCheck[] = [
    approval.byResearcher
      ? { level: 'ok', text: `연구자 계정(${approval.reviewer})이 승인한 최신 대본의 영상이에요` }
      : { level: 'warn', text: `승인한 최신 대본의 영상이에요 (승인: ${approval.reviewer}). 연구자 계정이 아닌 계정이 승인해서, 공개 문구에는 연구자 이름 없이 '조리 정보 검토'로 나가요.` },
  ];
  const hasVideo = fs.existsSync(path.join(render.outputDir, 'video.mp4'));
  if (!hasVideo) out.push({ level: 'error', text: '영상 파일이 없어요. 영상을 다시 만들어 주세요.' });
  try {
    const timings = JSON.parse(fs.readFileSync(path.join(render.outputDir, 'timeline.json'), 'utf8')) as SceneTiming[];
    const secs = timings.reduce((m, t) => Math.max(m, t.from + t.durationInFrames), 0) / FPS;
    out.push(secs < 3 ? { level: 'error', text: `영상이 ${secs.toFixed(1)}초예요 (3초 이상이어야 해요).` } : secs > 90 ? { level: 'warn', text: `영상이 ${Math.round(secs)}초예요. 인스타그램은 90초 이하 짧은 릴스를 더 권해요.` } : { level: 'ok', text: `영상 길이 ${Math.round(secs)}초 (90초 이하)` });
  } catch {
    /* 길이를 모르면 점검하지 않는다 */
  }
  const hasCover = fs.existsSync(path.join(render.outputDir, 'cover.png')) || fs.existsSync(path.join(render.outputDir, 'cover.jpg'));
  out.push(hasCover ? { level: 'ok', text: '표지 이미지를 함께 보내요 (프로필 3:4 안쪽에 제목)' } : { level: 'warn', text: '표지 이미지가 없어요. 인스타그램이 영상 첫 장면을 표지로 써요.' });
  // 파일을 직접 분석하지는 않는다: 스튜디오 렌더 설정(세로 1080×1920 화면, H.264)으로 만든 파일이 있을 때만 적는다
  if (hasVideo) out.push({ level: 'ok', text: '1080×1920 · H.264 (스튜디오 렌더 설정으로 만든 영상)' });
  return out;
}

/** /media로 보낼 수 있는 폴더와 파일 종류 (렌더 폴더의 zip·md·txt·json 등은 빠짐) */
const MEDIA_TYPES = new Map<string, RegExp>([
  ['audio', /\.(mp3|wav)$/i],
  ['photos', /\.(jpe?g|png|webp)$/i],
  ['clips', /\.(mp4|mov|webm|jpe?g|png|webp)$/i],
  ['renders', /\.(mp4|jpe?g|png|webp)$/i],
  ['sources', /\.(jpe?g|png|webp|gif|pdf|txt)$/i],
]);

/** 올린 원본 자료의 확장자: 사진·PDF는 그 형식으로, 나머지(글)는 모두 txt (HTML·SVG처럼 실행되는 형식으로 저장하지 않는다) */
const SOURCE_EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'application/pdf': 'pdf' };
const sourceExt = (type: string) => (Object.hasOwn(SOURCE_EXT, type.toLowerCase()) ? SOURCE_EXT[type.toLowerCase()]! : 'txt');

const esc = (t: string) => t.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** 인스타그램 로그인 뒤 돌아오는 화면 (외부 브라우저에서 열릴 수 있어 간단한 페이지로 보여 준다) */
function igResultPage(ok: boolean, message: string): string {
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>인스타그램 연결</title>
<body style="font-family:sans-serif;max-width:420px;margin:48px auto;padding:0 16px;line-height:1.6">
<h2>${ok ? '✅ 인스타그램 연결 완료' : '⚠️ 인스타그램 연결 실패'}</h2><p>${esc(message)}</p>
<p>이 창을 닫고 스튜디오(맛 연구소 앱)로 돌아가세요.</p><p><a href="/">스튜디오 열기</a></p></body>`;
}

const PLATFORM_URL: Record<Publication['platform'], RegExp> = {
  instagram: /^https:\/\/(www\.)?instagram\.com\/(reel|p)\/[\w-]+/,
  naver: /^https:\/\/(m\.)?blog\.naver\.com\/[\w-]+\/\d+/,
  youtube: /^https:\/\/((www\.)?youtube\.com\/shorts\/|youtu\.be\/)[\w-]+/,
};

export function createApp(repo: Repo, deps: AppDeps = { startRender }) {
  const app = express();
  app.disable('x-powered-by');
  // 모든 응답 공통 보안 헤더: 파일 종류를 짐작해 실행하지 않게, 다른 사이트 안에 끼워 넣지 못하게, 주소를 바깥에 흘리지 않게
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'same-origin');
    next();
  });
  // 레시피 사진·파일 올리기만 큰 요청(최대 40MB)을 받는다. 나머지는 2MB
  const smallJson = express.json({ limit: '2mb' });
  app.use((req, res, next) => (req.path === FROM_FILES ? next() : smallJson(req, res, next)));
  const auth = deps.auth ?? new Auth(repo.db);
  const ig = deps.instagram ?? new Instagram(repo.db);
  const reader = deps.recipeReader ?? new RecipeReader(repo.db);
  const humanizer = deps.humanizer ?? new Humanizer(repo.db);
  const storyWriter = deps.storyWriter ?? new StoryWriter(repo.db);
  /** 이야기 대본을 쓰고 있는 콘텐츠 (두 번 눌러 두 번 결제되지 않게) */
  const writingStories = new Set<number>();
  /** 블로그·SNS 문구에 넣을 승인 정보 (승인 전이면 null) */
  const reviewOf = (project: ProjectDetail) => (project.approval ? { reviewer: creditedReviewer(project.approval), reviewedAt: project.approval.createdAt } : null);
  /** 최근 다른 콘텐츠의 연출·훅: 같은 상황이 반복되지 않도록 추천 순위에 반영 */
  const recentFormats = (pid: number) =>
    repo
      .listProjects()
      .filter((p) => p.id !== pid)
      .slice(0, 5)
      .map((p) => repo.latestScript(p.id)?.script)
      .filter((sc): sc is NonNullable<typeof sc> => Boolean(sc?.style || sc?.hookType))
      .map((sc) => ({ style: sc.style, hookType: sc.hookType }));
  /** 윤문하기 전 원래 블로그 원고 (style이 없으면 기본 자동 원고) */
  const rawBlog = (pid: number, styleParam: unknown) => {
    const project = repo.getProject(pid);
    const review = reviewOf(project);
    const style = (BLOG_STYLES as readonly string[]).includes(String(styleParam)) ? (String(styleParam) as BlogStyle) : null;
    const notes = repo.getExpertNotes(pid);
    const expert = style ? buildExpertBlog({ recipe: project.recipe, style, notes, review }) : null;
    const post = expert ?? buildBlogPost({ recipe: project.recipe, review });
    return { project, review, style, notes, expert, post };
  };
  /** 윤문해도 빠지면 안 되는 말 */
  const keepWords = (r: { dishName: string; topic: string }) => [r.dishName, BRAND.researcher, BRAND.labName, BRAND.character].filter(Boolean);
  // 윤문에서 원문에 있던 재료 이름이 빠지면 채택하지 않는다 (원칙 1)
  const ingredientNames = (r: { ingredients: { name: string }[] }) => r.ingredients.map((i) => i.name.trim()).filter(Boolean);

  // 살아 있는지 확인 (로그인 없이). 클라우드에서 제작 중 서버가 잠들지 않게 스스로 부를 때도 쓴다.
  app.get('/api/health', (_req, res) => {
    // public: 공개 주소(PUBLIC_URL)를 알고 있는지, ai: 레시피 읽기 열쇠가 있는지, kids: 아기 영상 저장소가 붙어 있는지, kidsMake: 만들기 열쇠가 있는지, instagram: 앱 정보 없음(off)·계정 연결 전(ready)·연결됨(connected) (배포 확인용, 비밀값 자체는 내보내지 않음)
    res.json({ ok: true, public: Boolean(process.env.PUBLIC_URL), ai: aiConfigured(), kids: kidsConnected(), kidsMake: kidMakeConfigured(), instagram: ig.connectedAccount() ? 'connected' : igConfig() ? 'ready' : (igAppProblem()?.code ?? 'off') });
  });

  // Meta가 게시할 영상을 내려받는 임시 주소 (추측할 수 없는 열쇠, 2시간 뒤·게시 후 만료). 로그인 없이 열린다.
  app.get('/public/reels/:file', (req, res, next) => {
    const file = resolvePublicLink(String(req.params.file).replace(/\.(?:mp4|jpg)$/, ''));
    if (!file) return next(new HttpError(404, '없는 주소예요.'));
    // 서버가 정한 파일 경로라 숨은 폴더(.으로 시작) 안에 데이터 폴더가 있어도 보낸다
    res.sendFile(file, { headers: { 'cache-control': 'no-store' }, dotfiles: 'allow' });
  });
  // 인스타그램 로그인에서 돌아오는 곳: 휴대폰 앱 밖(브라우저)에서 열릴 수 있어 로그인 대신 1회용 state로 확인한다
  app.get('/api/instagram/callback', async (req, res) => {
    const q = req.query as Record<string, string | undefined>;
    if (q.error) return res.status(400).send(igResultPage(false, '인스타그램에서 연결을 취소했어요. 스튜디오에서 다시 시도해 주세요.'));
    try {
      const { username } = await ig.completeLogin(String(q.code ?? ''), String(q.state ?? ''));
      res.send(igResultPage(true, `@${username} 계정이 연결됐어요.`));
    } catch (e) {
      res.status(e instanceof HttpError ? e.status : 500).send(igResultPage(false, (e as Error).message));
    }
  });

  // ── 로그인 (이 경로만 로그인 없이 열림) ──
  app.post('/api/auth/login', (req, res) => {
    const { username, password } = req.body ?? {};
    const { token, user } = auth.login(String(username ?? ''), String(password ?? ''), clientIp(req));
    res.setHeader('Set-Cookie', sessionCookie(req, token));
    res.json({ user });
  });
  app.post('/api/auth/logout', (req, res) => {
    auth.logout(readCookie(req));
    res.setHeader('Set-Cookie', sessionCookie(req, '', 0));
    res.json({ ok: true });
  });
  app.get('/api/auth/me', (req, res) => {
    const local = auth.userCount() === 0;
    // 계정이 없을 때: 설정 코드가 있으면 화면에서 첫 계정 만들기, 없으면 이 PC 전용
    const mode = !local ? 'login' : setupCode() ? 'setup' : 'local';
    res.json({ mode, allowed: local ? isDirectLocal(req) : Boolean(auth.sessionUser(readCookie(req))), user: local ? null : auth.sessionUser(readCookie(req)), researcherSet: auth.researcherCount() > 0, canReset: !local && Boolean(setupCode()) });
  });
  app.post('/api/auth/setup', (req, res) => {
    const { code, username, displayName, password, researcher } = req.body ?? {};
    const { token, user } = auth.setupFirstUser(
      { code: String(code ?? ''), username: String(username ?? ''), displayName: String(displayName ?? ''), password: String(password ?? ''), researcher: researcher === true },
      clientIp(req),
    );
    res.setHeader('Set-Cookie', sessionCookie(req, token));
    res.json({ user });
  });
  // 비밀번호를 잊었을 때: 설정 코드로 새 비밀번호 (틀린 횟수 제한은 첫 계정 만들기와 같다)
  app.post('/api/auth/reset', (req, res) => {
    const { code, username, password } = req.body ?? {};
    auth.resetPassword({ code: String(code ?? ''), username: String(username ?? ''), password: String(password ?? '') }, clientIp(req));
    res.json({ ok: true });
  });
  // 그 밖의 모든 API·미디어는 로그인 확인
  app.use(['/api', '/media'], authGuard(auth));
  mountKidMedia(app);
  // 정해 둔 미디어 폴더의 정해 둔 파일 종류만 보낸다 (DB·설정 파일 등은 보내지 않음). 확인은 디코딩한 주소로 한다
  app.use('/media', (req, res, next) => {
    let file: string;
    try {
      file = decodeURIComponent(req.path);
    } catch {
      return next(new HttpError(400, '잘못된 주소예요.'));
    }
    const [, dir = '', ...rest] = file.split('/');
    const allowed = MEDIA_TYPES.get(dir);
    if (!allowed || !rest.length || rest.some((p) => !p || p.startsWith('.'))) return next(new HttpError(404, '없는 파일이에요.'));
    // 렌더 폴더의 글·묶음 파일은 직접 열 수 없다: 승인 확인을 거치는 내보내기 API로만 받는다
    if (!allowed.test(file)) return next(dir === 'renders' ? new HttpError(403, '승인 후 내보내기에서 받을 수 있어요.') : new HttpError(404, '없는 파일이에요.'));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // 올린 원본 자료는 문서로 열려도 스크립트가 돌지 않게 한다
    if (dir === 'sources') {
      res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
      if (/\.pdf$/i.test(file)) res.setHeader('Content-Disposition', 'attachment');
    }
    next();
  });
  for (const dir of MEDIA_TYPES.keys()) app.use(`/media/${dir}`, express.static(path.join(DATA_DIR, dir), { fallthrough: false, dotfiles: 'deny' }));

  // 목소리 후보 들어 보기 작업 (한 번에 하나)
  let samplesJob: VoiceSamplesJob | null = null;
  const api = express.Router();

  // 연구자 계정이 아직 없을 때만: 로그인한 계정을 연구자 계정으로 정한다 (클라우드에서는 명령을 칠 수 없어서 화면에서 한 번 정한다).
  // 한 번 정해지면 더는 바꿀 수 없다 (바꾸려면 서버에서 npm run user:add -- 아이디 --researcher)
  // 계정 추가 (도와주는 사람용 일반 계정). 연구자 계정이 정해져 있으면 연구자만 추가할 수 있다
  api.post('/auth/users', (req, res) => {
    const me = res.locals.user as User | undefined;
    if (!me) throw new HttpError(400, '로그인한 계정이 없어요.');
    if (auth.researcherCount() > 0 && me.role !== 'researcher') throw new HttpError(403, '계정 추가는 연구자 계정만 할 수 있어요.');
    const { username, displayName, password } = req.body ?? {};
    if (auth.hasUser(String(username ?? '').trim())) throw new HttpError(409, '이미 있는 아이디예요.');
    try {
      const user = auth.addUser(String(username ?? ''), String(displayName ?? ''), String(password ?? ''));
      res.status(201).json({ user });
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
  });
  api.get('/auth/users', (_req, res) => {
    res.json({ users: auth.listUsers() });
  });
  // 내 비밀번호 바꾸기
  api.post('/auth/password', (req, res) => {
    const me = res.locals.user as User | undefined;
    if (!me) throw new HttpError(400, '로그인한 계정이 없어요.');
    const token = auth.changePassword(me, String(req.body?.current ?? ''), String(req.body?.password ?? ''), clientIp(req));
    res.setHeader('Set-Cookie', sessionCookie(req, token));
    res.json({ ok: true });
  });
  api.post('/auth/claim-researcher', (_req, res) => {
    const user = res.locals.user as User | undefined;
    if (!user) throw new HttpError(400, '로그인한 계정이 없어요.');
    if (auth.researcherCount() > 0) throw new HttpError(409, '연구자 계정이 이미 정해져 있어요.');
    auth.setRole(user.username, 'researcher');
    res.json({ user: { ...user, role: 'researcher' } });
  });

  /** 배경 음악 파일 (미리보기 재생용, CC0 — packages/video/assets/bgm) */
  api.get('/music/:name', (req, res) => {
    const name = String(req.params.name).replace(/\.mp3$/, '');
    if (!isMusicTrack(name)) throw new HttpError(404, '없는 음악이에요.');
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.sendFile(musicFile(name), { dotfiles: 'allow' });
  });

  api.get('/meta', async (_req, res) => {
    const provider = await ttsProvider().catch(() => 'none' as const);
    res.json({ tts: { provider, voice: describeVoice(provider) }, samples: SAMPLE_RECIPES });
  });

  // ---- 음성 설정 (VoiceStudio) ----
  api.get('/voice', async (_req, res) => {
    const vs = await findVoiceStudio();
    const profiles = vs.state === 'ok' ? await listProfiles(vs.url).catch(() => []) : [];
    const engines = vs.state === 'ok' ? await engineInfo(vs.url).catch(() => null) : null;
    const provider = await ttsProvider().catch(() => 'none' as const);
    res.json({
      voicestudio: vs,
      profiles,
      engines,
      selected: voicestudioVoice(),
      selectedPreset: presetByVoiceName(voicestudioVoice())?.id ?? null,
      presets: voicePresets().map((p) => ({ id: p.id, label: p.label, note: p.note, voiceName: p.voiceName })),
      tempo: voiceTempo(),
      tempos: VOICE_TEMPOS,
      provider,
      describe: describeVoice(provider),
      lastVoice: lastVoice(),
    });
  });

  /** 목소리 고르기 (저장소에 기준 녹음이 있는 목소리 중 하나) */
  api.put('/voice/preset', (req, res) => {
    const preset = presetById(String(req.body?.id ?? ''));
    if (!preset) throw new HttpError(400, '모르는 목소리예요.');
    writeVoiceSettings({ voicestudioVoice: preset.voiceName });
    resetTtsDetection();
    res.json({ selected: preset.voiceName, selectedPreset: preset.id });
  });

  /** 말 빠르기 (음높이는 그대로) */
  api.put('/voice/tempo', (req, res) => {
    const tempo = Number(req.body?.tempo);
    if (!isVoiceTempo(tempo)) throw new HttpError(400, '고를 수 있는 빠르기가 아니에요.');
    writeVoiceSettings({ tempo });
    resetTtsDetection();
    res.json({ tempo: voiceTempo() });
  });

  /**
   * 모든 목소리로 같은 문장을 만들어 비교해 듣는다 (설정은 바꾸지 않는다).
   * 클라우드 GPU가 깨어나는 데 몇 분 걸릴 수 있어 뒤에서 만들고, 화면은 몇 초마다 결과를 확인한다.
   */
  api.post('/voice/samples', (req, res) => {
    if (samplesJob?.status === 'running') return res.json(samplesJob);
    const text = String(req.body?.text ?? '').trim().slice(0, 200) || '이희재의 맛 연구소, 오늘 노트를 펼칠게요.';
    const tempo = isVoiceTempo(Number(req.body?.tempo)) ? Number(req.body.tempo) : voiceTempo();
    const presets = voicePresets();
    if (!presets.length) throw new HttpError(409, '고를 수 있는 목소리 목록이 없어요.');
    const job: VoiceSamplesJob = { status: 'running', text, tempo, items: Object.fromEntries(presets.map((p) => [p.id, null])) };
    samplesJob = job;
    const stopKeepAlive = process.env.KEEPALIVE === '1' ? keepAwake(publicOrigin(req)) : () => undefined;
    void (async () => {
      // 여러 목소리를 동시에 (클라우드에서는 GPU 여러 대가 나눠 맡는다)
      const parallel = Math.max(1, Number(process.env.VOICE_PARALLEL) || 1);
      let next = 0;
      const worker = async () => {
        while (next < presets.length) {
          const p = presets[next++]!;
          try {
            const a = await synthesize(text, AUDIO_DIR, { voice: p.voiceName, tempo });
            job.items[p.id] = { url: `/media/audio/${path.basename(a.file)}`, seconds: Math.round(a.seconds * 10) / 10 };
          } catch (e) {
            job.items[p.id] = { error: (e as Error).message || '만들지 못했어요.' };
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(parallel, presets.length) }, worker));
      job.status = 'done';
      stopKeepAlive();
    })();
    res.status(202).json(job);
  });
  api.get('/voice/samples', (_req, res) => res.json(samplesJob));

  /** 목소리 이름으로 고르기: 저장소에 기준 녹음이 있는 목록의 목소리만 (원칙 5) */
  api.put('/voice', (req, res) => {
    const preset = presetByVoiceName(String(req.body?.voice ?? '').trim());
    if (!preset) throw new HttpError(400, '고를 수 있는 목소리 목록에 없는 목소리예요.');
    writeVoiceSettings({ voicestudioVoice: preset.voiceName });
    resetTtsDetection();
    res.json({ selected: voicestudioVoice() });
  });

  api.get('/projects', (_req, res) => res.json(repo.listProjects()));

  api.post('/projects', (req, res) => res.status(201).json({ id: repo.createProject(req.body?.recipe) }));

  // ── 레시피 사진·파일로 새 콘텐츠 (Claude가 적힌 그대로 옮기고, 없는 칸은 'AI 제안'으로 표시) ──
  api.post('/projects/:id/source/confirm', (req, res) => {
    const pid = id(req);
    if (!repo.getSource(pid)?.aiFields.length) throw new HttpError(400, '확인할 AI 제안 내용이 없어요.');
    const by = (res.locals.user as { displayName?: string } | undefined)?.displayName || String(req.body?.by ?? '').trim() || '연구자';
    res.json(repo.confirmAiFields(pid, by));
  });
  api.get('/ai', (_req, res) => {
    res.json({
      configured: aiConfigured(),
      model: process.env.CLAUDE_MODEL || DEFAULT_MODEL,
      spentUsd: monthSpentUsd(repo.db),
      budgetUsd: monthlyBudgetUsd(),
      maxFiles: MAX_FILES,
      // 최근 30일 실제 사용 기록의 기능별 1회 평균 (화면이 추정 대신 보여 준다)
      measured: recentCostByPurpose(repo.db),
    });
  });
  api.post('/projects/from-files', express.json({ limit: '40mb' }), async (req, res) => {
    const body = req.body ?? {};
    const files: UploadFile[] = Array.isArray(body.files)
      ? body.files.map((f: Record<string, unknown>) => ({ name: String(f?.name ?? 'recipe').slice(0, 120), type: String(f?.type ?? ''), data: String(f?.data ?? '') }))
      : [];
    const memo = String(body.memo ?? '').slice(0, 2000);
    const { recipe, aiFields, problems, suggestions, costUsd } = await reader.read(files, memo);
    const pid = repo.createProject(recipe);
    // 원본 자료를 그대로 보관한다 (연구자가 읽은 결과와 대조할 수 있게)
    const dir = path.join(DATA_DIR, 'sources', String(pid));
    fs.mkdirSync(dir, { recursive: true });
    const saved = files.map((f, i) => {
      const rel = `sources/${pid}/${i + 1}.${sourceExt(f.type)}`;
      fs.writeFileSync(path.join(DATA_DIR, rel), Buffer.from(f.data, 'base64'));
      return { name: f.name, type: f.type, file: rel };
    });
    repo.setSource(pid, { files: saved, aiFields, problems, suggestions });
    const spent = costUsd.toFixed(4);
    const grounded = suggestions.filter((x) => x.grounded).length;
    repo.logEvent(
      pid,
      'recipe',
      `레시피를 자료 ${files.length}개에서 읽음 (Claude, 약 ${spent}달러)` + (aiFields.length ? ` · AI 제안: ${aiFields.join(', ')} · 주제 후보 ${suggestions.length}개 중 근거 확인 ${grounded}개` : ''),
    );
    res.status(201).json({ id: pid, aiFields, problems });
  });

  api.get('/projects/:id', (req, res) => res.json(repo.getProject(id(req))));

  api.delete('/projects/:id', (req, res) => {
    removeProject(repo, id(req));
    res.status(204).end();
  });

  api.put('/projects/:id/recipe', (req, res) => {
    repo.updateRecipe(id(req), req.body?.recipe);
    res.json(repo.getProject(id(req)));
  });

  api.post('/projects/:id/script/template', (req, res) => {
    const pid = id(req);
    repo.addScriptVersion(pid, generateTemplateScript(repo.getRecipe(pid)), 'template');
    res.json(repo.getProject(pid));
  });

  /** 연출 유형 목록 + 이 레시피로 만들 수 있는 훅 후보 (추천 순서, 이유 포함) */
  api.get('/projects/:id/hooks', (req, res) => {
    const pid = id(req);
    const style = isStyleId(req.query.style) ? req.query.style : undefined;
    const recent = recentFormats(pid);
    res.json({
      styles: STYLE_INFO,
      hookInfo: HOOK_INFO,
      hooks: suggestHooks(repo.getRecipe(pid), { preferred: style ? STYLE_INFO[style].hooks : undefined, recent }),
      repetition: style ? repetitionWarning(recent, style) : null,
    });
  });

  /** 연출 유형 + 훅으로 새 대본 (새 버전, 승인 해제) */
  api.post('/projects/:id/script/styled', (req, res) => {
    const pid = id(req);
    const { style, hookType } = req.body ?? {};
    if (!isStyleId(style)) throw new HttpError(400, '연출 유형을 고르세요.');
    if (hookType !== undefined && !isHookType(hookType)) throw new HttpError(400, '알 수 없는 훅 유형입니다.');
    let result;
    try {
      result = buildStyledScript(repo.getRecipe(pid), { style, hookType });
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    const detached = detachChangedMedia(repo, pid, repo.latestScript(pid)?.script, result.script);
    repo.addScriptVersion(pid, result.script, 'template', `연출: ${STYLE_INFO[style].label} · 훅: ${result.hook.label}`);
    res.json({ project: repo.getProject(pid), notes: [...result.notes, ...detached] });
  });

  /** 지금 대본의 훅(첫 장면)만 바꾼다. 나머지 장면과 음성은 그대로. */
  api.post('/projects/:id/script/hook', (req, res) => {
    const pid = id(req);
    const { hookType } = req.body ?? {};
    if (!isHookType(hookType)) throw new HttpError(400, '훅 유형을 고르세요.');
    const latest = latestOrThrow(repo, pid);
    let result;
    try {
      result = applyHook(latest.script, repo.getRecipe(pid), hookType);
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    const detached = detachChangedMedia(repo, pid, latest.script, result.script);
    repo.addScriptVersion(pid, result.script, 'edit', `훅 변경: ${result.hook.label}`);
    res.json({ project: repo.getProject(pid), notes: [...result.hook.needsReview, ...detached] });
  });

  api.get('/projects/:id/ai-prompt', (req, res) => res.json({ prompt: buildAiPrompt(repo.getRecipe(id(req))) }));

  api.post('/projects/:id/script/ai', (req, res) => {
    const pid = id(req);
    const result = parseAiScript(String(req.body?.text ?? ''), repo.getRecipe(pid));
    if (!result.ok) throw new HttpError(400, result.error);
    repo.addScriptVersion(pid, result.script, 'ai-paste', result.notes.join(' '));
    res.json(repo.getProject(pid));
  });

  api.put('/projects/:id/script', (req, res) => {
    const pid = id(req);
    repo.addScriptVersion(pid, req.body?.script, 'edit', String(req.body?.note ?? ''));
    res.json(repo.getProject(pid));
  });

  api.post('/projects/:id/versions/:version/restore', (req, res) => {
    const pid = id(req);
    const v = Number(req.params.version);
    const old = repo.getScript(pid, v);
    repo.addScriptVersion(pid, old.script, 'edit', `v${v} 복원`);
    res.json(repo.getProject(pid));
  });

  api.get('/projects/:id/check', (req, res) => {
    const pid = id(req);
    const latest = latestOrThrow(repo, pid);
    res.json({
      version: latest.version,
      issues: checkScript(repo.getRecipe(pid), latest.script),
      estimatedSeconds: Math.round(estimateScriptSeconds(latest.script)),
    });
  });

  api.post('/projects/:id/reviews', (req, res) => {
    const pid = id(req);
    const body = req.body ?? {};
    // 로그인한 경우 검수자는 로그인한 사람 (다른 사람 이름으로 승인하지 못하게)
    const reviewer = res.locals.user ? String(res.locals.user.displayName) : String(body.reviewer ?? '');
    const notes = [String(body.note ?? '').trim()];
    let warning: string | undefined;
    if (String(body.decision) === 'approved') {
      // 연구자 계정이 정해져 있으면 연구자 계정만 승인한다. 아직 없으면 예전처럼 받되 화면에 알린다
      if (auth.researcherCount() > 0) {
        if ((res.locals.user as User | undefined)?.role !== 'researcher') throw new HttpError(403, '승인은 연구자 계정만 할 수 있어요. 연구자 계정으로 로그인해 주세요.');
      } else {
        warning = '연구자 계정이 아직 정해지지 않아 누구나 승인할 수 있어요. 연구자 본인이 로그인해 검수 화면의 [이 계정을 연구자 계정으로 정하기]를 눌러 주세요.';
      }
      // 이 대본으로 만든 최신 영상이 자동 검사에서 오류(대사 잘림·목소리 없음·검은 화면 등)를 냈으면, 확인 없이 승인하지 않는다
      const render = repo
        .getProject(pid)
        .renders.filter((r) => r.status === 'done' && r.scriptVersion === Number(body.version))
        .sort((a, b) => b.id - a.id)[0];
      const errs = render?.qa?.issues.filter((i) => i.level === 'error') ?? [];
      if (errs.length && body.acceptQa !== true) {
        throw new HttpError(409, `영상 자동 검사에서 고쳐야 할 문제가 ${errs.length}건 있어요: ${errs[0]!.message} 영상을 다시 만들거나, 직접 보고 괜찮다면 확인 후 승인할 수 있어요.`);
      }
      // 검사 오류를 직접 보고 넘긴 승인은 검수 기록·작업 기록에 남긴다
      if (errs.length) notes.push(`자동 검사 오류 ${errs.length}건을 직접 확인하고 승인 (${errs.map((e) => e.message).join(' / ').slice(0, 300)})`);
    }
    repo.addReview(pid, { version: Number(body.version), reviewer, checklist: body.checklist, decision: String(body.decision), note: notes.filter(Boolean).join(' — '), byResearcher: (res.locals.user as User | undefined)?.role === 'researcher' });
    plan.sync(pid);
    res.json({ ...repo.getProject(pid), ...(warning ? { warning } : {}) });
  });

  api.post('/projects/:id/voice', async (req, res) => {
    const pid = id(req);
    const result = await generateVoice(latestOrThrow(repo, pid).script);
    if (result.generated > 0) repo.logEvent(pid, 'voice', `음성 ${result.generated}개 생성`);
    res.json(result);
  });

  api.get('/projects/:id/preview', async (req, res) => {
    const pid = id(req);
    const latest = latestOrThrow(repo, pid);
    const state = repo.versionState(pid);
    const photo = repo.getPhoto(pid);
    const { timings, voiced } = await previewTimeline(latest.script);
    res.json({
      version: latest.version,
      voiced,
      props: {
        script: latest.script,
        timings,
        reviewed: state.approvedScriptVersion === latest.version,
        reviewer: state.approvedScriptVersion === latest.version ? repo.lastReview(pid, latest.version)?.reviewer : undefined,
        recipe: repo.getRecipe(pid),
        photoUrl: photo?.url,
        photoColor: photo?.color || undefined,
        sceneMedia: repo.getSceneMedia(pid),
      },
    });
  });

  // 장면별 실제 촬영 영상(휴대폰 MP4·MOV)·사진, 또는 생성 AI 클립(?source=ai: 소리를 끈다)
  api.put('/projects/:id/scenes/:sceneId/media', express.raw({ type: ['video/mp4', 'video/webm', 'video/quicktime', 'image/jpeg', 'image/png', 'image/webp'], limit: '300mb' }), (req, res) => {
    const pid = id(req);
    const sceneId = String(req.params.sceneId);
    if (!/^[\w-]{1,40}$/.test(sceneId)) throw new HttpError(400, '잘못된 장면 번호입니다.');
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) throw new HttpError(400, 'MP4·MOV·WEBM 영상이나 JPG·PNG·WEBP 사진을 올려 주세요.');
    const type = String(req.headers['content-type'] ?? '');
    const kind = type.startsWith('video/') ? 'video' : 'image';
    const ext = type.includes('webm') ? '.webm' : type.includes('quicktime') ? '.mov' : type.includes('mp4') ? '.mp4' : type.includes('png') ? '.png' : type.includes('webp') ? '.webp' : '.jpg';
    const ai = req.query.source === 'ai' ? '.ai' : '';
    const dir = path.join(DATA_DIR, 'clips', String(pid));
    fs.mkdirSync(dir, { recursive: true });
    const old = repo.deleteSceneMedia(pid, sceneId);
    if (old) fs.rmSync(path.join(DATA_DIR, old), { force: true });
    const file = `clips/${pid}/${sceneId}${ai}${ext}`;
    fs.writeFileSync(path.join(DATA_DIR, file), req.body);
    repo.setSceneMedia(pid, sceneId, file, kind);
    res.json(repo.getProject(pid));
  });

  api.delete('/projects/:id/scenes/:sceneId/media', (req, res) => {
    const pid = id(req);
    const old = repo.deleteSceneMedia(pid, String(req.params.sceneId));
    if (old) fs.rmSync(path.join(DATA_DIR, old), { force: true });
    res.json(repo.getProject(pid));
  });

  // 완성 사진: 영상 속 '완성 사진' 카드와 3D 음식 색에 쓴다
  api.put('/projects/:id/photo', express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: '12mb' }), (req, res) => {
    const pid = id(req);
    repo.getRecipe(pid);
    const type = String(req.headers['content-type'] ?? '');
    const ext = type.includes('png') ? '.png' : type.includes('webp') ? '.webp' : '.jpg';
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) throw new HttpError(400, 'JPG·PNG·WEBP 사진을 올려 주세요.');
    const color = String(req.query.color ?? '');
    if (color && !/^#[0-9a-fA-F]{6}$/.test(color)) throw new HttpError(400, '색상 형식이 잘못되었습니다.');
    const dir = path.join(DATA_DIR, 'photos');
    fs.mkdirSync(dir, { recursive: true });
    for (const old of fs.readdirSync(dir).filter((f) => f.startsWith(`${pid}.`))) fs.rmSync(path.join(dir, old));
    fs.writeFileSync(path.join(dir, `${pid}${ext}`), req.body);
    repo.setPhoto(pid, `photos/${pid}${ext}`, color);
    res.json(repo.getProject(pid));
  });

  api.delete('/projects/:id/photo', (req, res) => {
    const pid = id(req);
    const photo = repo.getPhoto(pid);
    if (photo) fs.rmSync(path.join(DATA_DIR, photo.file), { force: true });
    repo.setPhoto(pid, '', '');
    res.json(repo.getProject(pid));
  });

  api.get('/projects/:id/blog', (req, res) => {
    const pid = id(req);
    // style이 없으면 기존 자동 원고(A), 있으면 연구자 답변을 반영한 원고(B). 적용한 윤문(im-not-ai)이 있으면 반영한다
    const { project, review, style, notes, expert, post: raw } = rawBlog(pid, req.query.style);
    const post = polishPost(raw, repo.getPolish(pid), answerTexts(notes));
    const social = buildSocialCopy(project.recipe, Boolean(review), post.tags);
    if (project.latest?.script.scenes.some((s) => s.hook)) social.instagram = instagramCaption(project.recipe, project.latest.script, Boolean(review), post.tags);
    const consistency = project.latest
      ? checkConsistency({ recipe: project.recipe, script: project.latest.script, blogMarkdown: post.markdown, social: social.instagram, reviewed: Boolean(review), notes })
      : [];
    const lint = lintBlog(post.markdown, { dish: project.recipe.dishName || project.recipe.topic, notes });
    for (const t of findAiTells(social.instagram)) lint.push({ level: 'warning', message: `SNS 문구 AI 티 [${t.rule}] ${t.found} — ${t.fix}` });
    // 빨간 오류(일관성·문체)가 하나라도 있으면 게시 준비가 아니다
    const errors = consistency.filter((c) => c.level === 'error').length + lint.filter((l) => l.level === 'error').length;
    const blockers = expert ? [...expert.blockers, ...(errors ? [`고쳐야 할 오류가 ${errors}개 있어요 (아래 빨간 표시).`] : [])] : [];
    res.json({ post, social, consistency, lint, polished: post.polished, expert: expert ? { style, pending: expert.pending, ready: blockers.length === 0, blockers } : null, styles: BLOG_STYLE_INFO });
  });

  // ── im-not-ai 윤문: 진단(0원) → Claude 1콜 → 게이트. 결과는 [적용]을 눌러야 저장된다 ──
  api.get('/projects/:id/ai-tells', (req, res) => {
    const pid = id(req);
    const script = repo.getProject(pid).latest?.script;
    res.json({ scenes: (script?.scenes ?? []).map((s) => ({ id: s.id, tells: findAiTells(s.line) })), source: `im-not-ai ${IM_NOT_AI_COMMIT}` });
  });
  api.post('/projects/:id/humanize', async (req, res) => {
    const pid = id(req);
    const target = req.body?.target === 'script' ? 'script' : 'blog';
    const force = Boolean(req.body?.force);
    if (target === 'script') {
      const project = repo.getProject(pid);
      if (!project.latest) throw new HttpError(400, '대본이 아직 없어요.');
      const items = project.latest.script.scenes.map((s) => ({ id: s.id, text: s.line }));
      const result = await humanizer.run('script', items, { keep: keepWords(project.recipe), ingredients: ingredientNames(project.recipe), force });
      if (result.costUsd) repo.logEvent(pid, 'script', `대사 AI 티 다듬기 (im-not-ai, 약 ${result.costUsd.toFixed(3)}달러)`);
      return res.json({ ...result, version: project.latest.version });
    }
    const { project, notes, post } = rawBlog(pid, req.body?.style);
    const lines = polishableBlogLines(post.markdown, answerTexts(notes));
    const result = await humanizer.run('blog', lines.map((t, i) => ({ id: `p${i + 1}`, text: t })), { keep: keepWords(project.recipe), ingredients: ingredientNames(project.recipe), force });
    if (result.costUsd) repo.logEvent(pid, 'blog', `블로그 AI 티 다듬기 (im-not-ai, 약 ${result.costUsd.toFixed(3)}달러)`);
    res.json(result);
  });
  api.post('/projects/:id/humanize/apply', (req, res) => {
    const pid = id(req);
    const target = req.body?.target === 'script' ? 'script' : 'blog';
    const raw: unknown[] = Array.isArray(req.body?.items) ? req.body.items : [];
    const pairs = raw
      .map((x) => x as Record<string, unknown>)
      .map((x) => ({ id: String(x?.id ?? ''), before: String(x?.before ?? '').trim(), after: String(x?.after ?? '').trim() }))
      .filter((p) => p.before && p.after && p.before !== p.after);
    if (!pairs.length) throw new HttpError(400, '적용할 문장이 없어요.');
    const project = repo.getProject(pid);
    // 화면에서 받은 결과도 게이트를 다시 통과해야 저장한다
    const checked = verifyRewrites(target, pairs, keepWords(project.recipe), ingredientNames(project.recipe));
    const ok = checked.filter((c) => !c.reasons.length);
    const rejected = checked.filter((c) => c.reasons.length).map((c) => ({ id: c.id, reasons: c.reasons }));
    if (!ok.length) throw new HttpError(400, `적용할 수 있는 문장이 없어요: ${rejected[0]?.reasons.join(' / ') ?? ''}`);
    if (target === 'script') {
      const latest = project.latest;
      if (!latest || latest.version !== Number(req.body?.version)) throw new HttpError(409, '그 사이 대본이 바뀌었어요. 다시 다듬어 주세요.');
      let n = 0;
      const scenes = latest.script.scenes.map((s) => {
        const hit = ok.find((p) => p.id === s.id && p.before === s.line.trim());
        if (!hit) return s;
        n++;
        return { ...s, line: hit.after };
      });
      if (!n) throw new HttpError(409, '그 사이 대사가 바뀌었어요. 다시 다듬어 주세요.');
      repo.addScriptVersion(pid, { ...latest.script, scenes }, 'edit', `AI 티 다듬기 (im-not-ai) 대사 ${n}개`);
      return res.json({ project: repo.getProject(pid), applied: n, rejected });
    }
    const { notes, post } = rawBlog(pid, req.body?.style);
    const protectedTexts = answerTexts(notes);
    const current = new Set(polishableBlogLines(post.markdown, protectedTexts));
    const map = { ...repo.getPolish(pid) };
    let n = 0;
    for (const p of ok) {
      if (!current.has(p.before) || !isPolishableLine(p.before, protectedTexts)) continue;
      map[p.before] = p.after;
      n++;
    }
    if (!n) throw new HttpError(409, '그 사이 원고가 바뀌었어요. 다시 다듬어 주세요.');
    repo.setPolish(pid, map, `블로그 AI 티 다듬기 적용 (im-not-ai) 문단 ${n}개`);
    res.json({ applied: n, rejected });
  });
  api.delete('/projects/:id/polish', (req, res) => {
    const pid = id(req);
    repo.setPolish(pid, {}, '블로그 윤문을 원래 문장으로 되돌림');
    res.json({ ok: true });
  });

  api.get('/projects/:id/expert-notes', (req, res) => {
    res.json({ notes: repo.getExpertNotes(id(req)), questions: EXPERT_QUESTIONS, styles: BLOG_STYLE_INFO });
  });

  api.put('/projects/:id/expert-notes', (req, res) => {
    const pid = id(req);
    const body = { ...(req.body ?? {}) };
    if (res.locals.user && body.confirmBy) body.confirmBy = String(res.locals.user.displayName);
    res.json({ notes: repo.setExpertNotes(pid, body) });
  });

  // 선택: 이미지·영상 생성 AI용 프롬프트 팩 (승인된 대본만)
  api.get('/projects/:id/reel-prompts', (req, res) => {
    const pid = id(req);
    const gate = canRender(repo.versionState(pid));
    if (!gate.ok) throw new HttpError(409, gate.reason);
    res.json(buildReelPromptPack(repo.getRecipe(pid), latestOrThrow(repo, pid).script));
  });

  api.post('/projects/:id/renders', (req, res) => {
    // 렌더러는 이 서버 안에서 돈다: 휴대폰이 접속한 주소(Tailscale 등)가 아니라 서버 내부 주소로 파일을 가져간다
    const origin = `http://127.0.0.1:${req.socket.localPort}`;
    // 클라우드(KEEPALIVE=1): 제작하는 동안 공개 주소로 스스로를 불러 서버가 잠들지 않게 한다
    const keepAlive = process.env.KEEPALIVE === '1' ? publicOrigin(req) : undefined;
    res.status(202).json({ renderId: deps.startRender(repo, id(req), origin, keepAlive) });
  });

  api.post('/renders/:id/cancel', (req, res) => {
    const r = repo.getRender(id(req));
    cancelRender(repo, r.id);
    res.json(publicRender(repo.getRender(r.id)));
  });

  api.get('/renders/:id', (req, res) => {
    const r = repo.getRender(id(req));
    const files = r.status === 'done' && fs.existsSync(r.outputDir) ? fs.readdirSync(r.outputDir).filter((f) => f.includes('.')) : [];
    const checkDir = path.join(r.outputDir, 'caption-check');
    const captionChecks = r.status === 'done' && fs.existsSync(checkDir) ? fs.readdirSync(checkDir).sort() : [];
    res.json({ ...publicRender(r), files, captionChecks, baseUrl: `/media/renders/${r.id}` });
  });

  // ── 인스타그램 공식 게시 ──
  const igRedirect = (req: Request) => `${publicOrigin(req)}/api/instagram/callback`;
  api.get('/instagram', async (req, res) => {
    res.json({ ...(await ig.status()), redirectUri: igRedirect(req) });
  });
  api.post('/instagram/connect', (req, res) => {
    res.json({ url: ig.authorizeUrl(igRedirect(req)) });
  });
  api.post('/instagram/disconnect', (_req, res) => {
    ig.disconnect();
    res.json({ ok: true });
  });
  api.get('/instagram/jobs/:job', (req, res) => {
    const job = getIgJob(String(req.params.job));
    if (!job) throw new HttpError(404, '게시 작업을 찾을 수 없어요. 서버가 다시 켜졌다면 게시 이력에서 확인해 주세요.');
    res.json(job);
  });
  api.get('/renders/:id/instagram', (req, res) => {
    const { render, approval } = approvedRender(repo, id(req));
    res.json({ caption: instagramText(repo, render.id), job: activeIgJob(render.projectId), checks: reelChecks(render, approval), cards: carouselFiles(render.outputDir).length });
  });
  /**
   * 실제 게시. 연구자가 승인한 최신 대본의 영상만, 화면에서 '올리기'를 다시 확인했을 때만.
   * 같은 대본을 이미 올렸으면 따로 확인해야 다시 올린다.
   */
  api.post('/renders/:id/instagram', async (req, res) => {
    const body = req.body ?? {};
    if (body.confirm !== true) throw new HttpError(400, '실제로 올릴지 확인이 필요해요.');
    const { render } = approvedRender(repo, id(req));
    const pid = render.projectId;
    if (activeIgJob(pid)) throw new HttpError(409, '이미 올리고 있어요. 끝날 때까지 기다려 주세요.');
    // 릴스와 레시피 카드(캐러셀)는 따로 센다
    const carousel = body.kind === 'carousel';
    const imageFiles = carousel ? carouselFiles(render.outputDir) : undefined;
    if (carousel && (imageFiles?.length ?? 0) < 2) throw new HttpError(409, '레시피 카드 묶음이 없어요. 영상을 다시 만들면 함께 만들어져요.');
    if (carousel && imageFiles!.length > MAX_CAROUSEL_CARDS) {
      throw new HttpError(409, `레시피 카드가 ${imageFiles!.length}장이라 인스타그램 캐러셀(10장까지)로 올릴 수 없어요. 카드를 잘라 내면 뒤쪽 단계·팁이 빠져서 막았어요.`);
    }
    const dup = repo.listPublications(pid).find((p) => p.platform === 'instagram' && p.status === 'published' && p.scriptVersion === render.scriptVersion && p.note.includes(CAROUSEL_NOTE) === carousel);
    if (dup && !body.confirmDuplicate) throw new HttpError(409, `이 콘텐츠는 이미 인스타그램에 ${carousel ? '레시피 카드로 ' : ''}올렸어요 (${dup.url || '주소 없음'}). 다시 올리려면 확인이 필요해요.`, 'duplicate');
    const caption = String(body.caption ?? '').trim();
    const bad = checkCaption(caption);
    if (bad) throw new HttpError(400, bad);
    const efficacy = findEfficacyClaims(caption);
    if (efficacy.length) throw new HttpError(400, `설명 글에 식품 효능 주장(${efficacy.join(', ')})이 있어요. 부당 광고가 될 수 있어 빼 주세요.`);
    // 설명 글을 고쳤어도 원본 레시피(또는 연구자 답변)에 없는 분량은 올릴 수 없다
    const wrongAmounts = blogQuantityIssues(repo.getRecipe(pid), repo.getExpertNotes(pid), caption);
    if (wrongAmounts.length) throw new HttpError(409, `설명 글에 ${wrongAmounts.join(', ')}이(가) 있어요. 원본 레시피의 분량만 쓸 수 있어요.`);
    const origin = publicOrigin(req);
    if (!origin.startsWith('https://') && process.env.IG_ALLOW_HTTP !== '1') {
      throw new HttpError(409, '인스타그램은 공개 https 주소의 영상만 가져갈 수 있어요. 클라우드(Modal) 주소에서 올려 주세요.');
    }
    const script = repo.getScript(pid, render.scriptVersion).script;
    let stopKeepAlive: () => void = () => undefined;
    const job = await ig.startReel({
      projectId: pid,
      renderId: render.id,
      videoFile: path.join(render.outputDir, 'video.mp4'),
      coverFile: await coverJpeg(render.outputDir),
      trial: !carousel && body.trial === true,
      imageFiles,
      caption,
      publicOrigin: origin,
      // 인스타그램 처리를 기다리는 동안 대본이 바뀌거나 승인이 풀렸으면 여기서 멈춘다
      beforePublish: () => {
        approvedRender(repo, render.id);
      },
      onPublished: (permalink) => {
        stopKeepAlive();
        repo.addPublication(pid, {
          renderId: render.id,
          scriptVersion: render.scriptVersion,
          platform: 'instagram',
          status: 'published',
          url: permalink,
          scheduledAt: '',
          publishedAt: new Date().toISOString(),
          style: script.style ?? '',
          hookType: script.hookType ?? '',
          note: carousel ? `인스타그램 API로 게시 (${CAROUSEL_NOTE})` : body.trial === true ? '인스타그램 API로 게시 (체험용 릴스: 팔로워가 아닌 사람에게 먼저)' : '인스타그램 API로 게시',
        });
        repo.logEvent(pid, 'publish', `인스타그램 게시 (작업 #${render.id}) ${permalink}`);
      },
      onFailed: (message) => {
        stopKeepAlive();
        repo.logEvent(pid, 'error', `인스타그램 게시 실패 (작업 #${render.id}): ${message.slice(0, 300)}`);
      },
    });
    // 작업이 실제로 시작된 뒤에만 서버를 깨워 둔다 (시작 전 오류로 타이머가 남지 않게)
    if (process.env.KEEPALIVE === '1' && (job.status === 'uploading' || job.status === 'processing' || job.status === 'publishing')) stopKeepAlive = keepAwake(origin);
    res.status(202).json(job);
  });

  api.get('/renders/:id/download', (req, res) => {
    const r = repo.getRender(id(req));
    const file = exportPackage(repo, r.id);
    res.download(file, `matlab-${r.projectId}-v${r.scriptVersion}.zip`, { dotfiles: 'allow' });
  });

  // ── 콘텐츠 후보 ──
  // 사진에서 읽은 레시피는 영상 주제를 먼저 고른다 (AI가 고른 주제로 바로 후보 영상을 만들지 않는다)
  api.put('/projects/:id/topic', (req, res) => {
    const pid = id(req);
    const by = (res.locals.user as { displayName?: string } | undefined)?.displayName || '연구자';
    const body = req.body ?? {};
    repo.chooseTopic(pid, { topic: String(body.topic ?? ''), principle: String(body.principle ?? ''), category: body.category }, by);
    res.json(repo.getProject(pid));
  });
  // 다른 주제 더 보기: 이미 읽은 레시피로 주제 후보만 새로 받는다 (Claude, 월 한도 공유)
  api.post('/projects/:id/topics/more', async (req, res) => {
    const pid = id(req);
    const recipe = repo.getRecipe(pid);
    const source = repo.getSource(pid);
    const existing = (source?.suggestions ?? []).map((s) => s.topic);
    // AI가 지어 넣은 흔한 실수는 근거로 치지 않는다 (자료·연구자가 쓴 글만)
    const aiMistake = Boolean(source?.aiFields.includes('commonMistake'));
    const { suggestions, costUsd } = await reader.moreTopics(recipe, { exclude: [...existing, recipe.topic], direction: String(req.body?.direction ?? ''), aiMistake });
    if (!suggestions.length) throw new HttpError(502, '새 주제를 받지 못했어요. 다시 눌러 주세요.');
    repo.addSuggestions(pid, suggestions, `AI 주제 후보 ${suggestions.length}개 더 받음 (약 ${costUsd.toFixed(3)}달러)`);
    res.json(repo.getProject(pid));
  });
  const requireTopic = (pid: number) => {
    if (repo.needsTopic(pid)) throw new HttpError(409, '영상 주제를 먼저 골라 주세요.');
  };

  api.get('/projects/:id/candidates', async (req, res) => {
    requireTopic(id(req));
    const pid = id(req);
    const exclude = String(req.query.exclude ?? '').split(',').filter(Boolean);
    const count = Math.min(5, Math.max(1, Number(req.query.count) || 3));
    const result = contentCandidates(repo.getRecipe(pid), { exclude, recent: recentFormats(pid), count });
    // 미리보기 타임라인: 목소리를 만들어 둔 문장은 실제 목소리 길이·파일로, 아니면 예상 길이로
    const previews = await Promise.all(result.candidates.map((c) => previewTimeline(c.script).catch(() => null)));
    res.json({
      ...result,
      candidates: result.candidates.map((c, i) => ({ ...c, timings: previews[i]?.timings ?? null, voiced: previews[i]?.voiced ?? false })),
      voiceJob: candidateVoiceJob(pid),
      insights: formatInsights(repo.allPublications()),
    });
  });

  /** 후보들의 대사에 목소리 넣기 (미리보기용, 영상은 만들지 않음) */
  api.post('/projects/:id/candidates/voice', (req, res) => {
    const pid = id(req);
    requireTopic(pid);
    const recipe = repo.getRecipe(pid);
    const keys: string[] = Array.isArray(req.body?.keys) ? req.body.keys.map(String).slice(0, 5) : [];
    const scripts = keys.flatMap((k) => {
      const [style, hookType] = k.split(':');
      if (!isStyleId(style) || !isHookType(hookType)) return [];
      try {
        return [scriptForCandidate(recipe, style, hookType).script];
      } catch {
        return [];
      }
    });
    if (!scripts.length) throw new HttpError(400, '목소리를 넣을 후보가 없어요.');
    const keepAlive = process.env.KEEPALIVE === '1' ? publicOrigin(req) : undefined;
    res.status(202).json(startCandidateVoices(pid, scripts, keepAlive));
  });
  api.get('/projects/:id/candidates/voice', (req, res) => {
    res.json(candidateVoiceJob(id(req)));
  });

  /** 이 후보로 만들기: 대본을 고르고 바로 영상(검수용) 만들기를 시작한다 */
  api.post('/projects/:id/candidates/make', (req, res) => {
    const pid = id(req);
    requireTopic(pid);
    const { style, hookType } = req.body ?? {};
    if (!isStyleId(style) || !isHookType(hookType)) throw new HttpError(400, '후보를 다시 골라 주세요.');
    // 만들고 있는 영상이 있으면 새 대본 버전을 만들기 전에 멈춘다 (버전이 생기면 승인이 풀리므로)
    const busy = repo.getProject(pid).renders.find((r) => r.status === 'queued' || r.status === 'running');
    if (busy) throw new HttpError(409, `이미 만들고 있는 영상이 있어요 (작업 #${busy.id}). 끝나거나 취소한 뒤 다시 눌러 주세요.`);
    let built;
    try {
      built = scriptForCandidate(repo.getRecipe(pid), style, hookType);
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    const detached = detachChangedMedia(repo, pid, repo.latestScript(pid)?.script, built.script);
    repo.addScriptVersion(pid, built.script, 'template', `후보 선택: ${built.title} (${STYLE_INFO[style].label} · ${HOOK_INFO[hookType].label})`);
    const origin = `http://127.0.0.1:${req.socket.localPort}`;
    const keepAlive = process.env.KEEPALIVE === '1' ? publicOrigin(req) : undefined;
    const renderId = deps.startRender(repo, pid, origin, keepAlive);
    res.status(202).json({ project: repo.getProject(pid), renderId, notes: [...built.notes, ...detached] });
  });

  // ── AI 이야기 대본: Claude가 이야기가 서로 다른 대본을 쓰고, 원본 대조를 통과한 것만 만들 수 있다 ──
  /** 저장된 초안을 지금 레시피로 다시 대조한다 (레시피를 고친 뒤에도 원본과 어긋나지 않게) */
  const storyList = (pid: number) => {
    const recipe = repo.getRecipe(pid);
    // 연구자 답변: '사연 한 통'의 '선생님이 받은 질문' 카드가 답변 원문 그대로인지 대조한다
    const expertAnswers = answerTexts(repo.getExpertNotes(pid));
    return repo.getStories(pid).map((st) => {
      const c = finalizeStory(recipe, st.draft, st.id, { expertAnswers });
      if ('error' in c) return { id: st.id, createdAt: st.createdAt, error: c.error };
      return { ...c, createdAt: st.createdAt, label: storyTypeLabel(c.storyType), blocked: storyBlocked(c) };
    });
  };
  api.get('/projects/:id/stories', (req, res) => {
    const pid = id(req);
    const current = repo.latestScript(pid)?.script;
    res.json({ available: storyWriter.available(), writing: writingStories.has(pid), stories: storyList(pid), currentTitle: current?.style === 'ai-story' ? current.title : null });
  });
  api.post('/projects/:id/stories', async (req, res) => {
    const pid = id(req);
    requireTopic(pid);
    if (writingStories.has(pid)) throw new HttpError(409, '이야기 대본을 쓰고 있어요. 잠시만 기다려 주세요.');
    const project = repo.getProject(pid);
    writingStories.add(pid);
    try {
      const avoidTitles = repo.getStories(pid).map((s) => s.draft.title).slice(0, 6);
      // 계정 전체의 최근 대본 (다른 콘텐츠 것 포함, 새것부터 12개): 영상마다 같은 구도·소재가 되풀이되지 않게
      const recent = repo
        .listProjects()
        .flatMap((p) => repo.getStories(p.id))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, 12)
        .map((st) => ({ storyType: st.draft.storyType, title: st.draft.title, firstLine: st.draft.scenes[0]?.line ?? '', lines: st.draft.scenes.map((sc) => sc.line) }));
      // 연구자가 올린 실제 촬영 장면 수 (생성 AI 클립 '.ai.'은 빼고): 2개 이상이면 '두 방법 비교' 형식을 쓸 수 있다
      const realClips = Object.values(project.sceneMedia ?? {}).filter((m) => !/\.ai\./.test(m.url)).length;
      // 최근에 실제로 만든 영상의 형식 (다른 콘텐츠, 새것부터 10개): 웃음 형식 돌려쓰기(10편 중 3~4편, 연달아 금지)는 쓴 초안이 아니라 만든 영상으로 센다
      const recentVideos = repo
        .listProjects()
        .filter((p) => p.id !== pid)
        .map((p) => repo.latestScript(p.id))
        .filter((v): v is NonNullable<typeof v> => Boolean(v))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, 10)
        .map((v) => (v.script.style === 'ai-story' ? (v.script.hookType ?? 'ai-story') : (v.script.style ?? v.source)));
      const { drafts, costUsd } = await storyWriter.write(project.recipe, { avoidTitles, recent, recentVideos, realClips, expertAnswers: answerTexts(repo.getExpertNotes(pid)) });
      const added = new Set(repo.addStories(pid, drafts, costUsd).map((s) => s.id));
      res.json({ stories: storyList(pid), added: [...added], costUsd });
    } finally {
      writingStories.delete(pid);
    }
  });
  api.post('/projects/:id/stories/:sid/make', (req, res) => {
    const pid = id(req);
    requireTopic(pid);
    const story = storyList(pid).find((s) => s.id === req.params.sid);
    if (!story) throw new HttpError(404, '이야기 대본을 찾을 수 없어요.');
    if ('error' in story) throw new HttpError(400, `이 대본은 쓸 수 없어요: ${story.error}`);
    if (story.blocked) throw new HttpError(400, `원본 레시피와 다른 부분이 있어 만들 수 없어요: ${story.issues.filter((i) => i.level === 'error').map((i) => i.message).join(' / ')}`);
    const busy = repo.getProject(pid).renders.find((r) => r.status === 'queued' || r.status === 'running');
    if (busy) throw new HttpError(409, `이미 만들고 있는 영상이 있어요 (작업 #${busy.id}). 끝나거나 취소한 뒤 다시 눌러 주세요.`);
    const detached = detachChangedMedia(repo, pid, repo.latestScript(pid)?.script, story.script);
    repo.addScriptVersion(pid, story.script, 'ai-story', `AI 이야기 대본 선택: ${story.script.title} (${story.label})`);
    const origin = `http://127.0.0.1:${req.socket.localPort}`;
    const keepAlive = process.env.KEEPALIVE === '1' ? publicOrigin(req) : undefined;
    const renderId = deps.startRender(repo, pid, origin, keepAlive);
    res.status(202).json({ project: repo.getProject(pid), renderId, notes: [...story.notes, ...detached] });
  });

  // ── 블로그 문체 후보 2개 비교·선택 ──
  api.get('/projects/:id/blog/compare', (req, res) => {
    const pid = id(req);
    const project = repo.getProject(pid);
    const review = reviewOf(project);
    const notes = repo.getExpertNotes(pid);
    const dish = project.recipe.dishName || project.recipe.topic;
    const options = blogStylePair(project.recipe).map((style) => {
      const post = polishPost(buildExpertBlog({ recipe: project.recipe, style, notes, review }), repo.getPolish(pid), answerTexts(notes));
      return { style, info: BLOG_STYLE_INFO[style], post, pending: post.pending, lint: lintBlog(post.markdown, { dish, notes }) };
    });
    res.json({ options, selected: project.blogStyle });
  });

  api.put('/projects/:id/blog-style', (req, res) => {
    const pid = id(req);
    const style = String(req.body?.style ?? '');
    if (style && !(BLOG_STYLES as readonly string[]).includes(style)) throw new HttpError(400, '알 수 없는 글 유형입니다.');
    repo.setBlogStyle(pid, style);
    res.json(repo.getProject(pid));
  });

  // ── 게시 기록·성과 ──
  api.post('/projects/:id/publications', (req, res) => {
    const pid = id(req);
    const body = req.body ?? {};
    const platform = String(body.platform) as Publication['platform'];
    if (!(platform in PLATFORM_URL)) throw new HttpError(400, '플랫폼을 고르세요.');
    const status = body.status === 'scheduled' ? 'scheduled' : 'published';
    const state = repo.versionState(pid);
    const version = state.latestScriptVersion;
    // 승인되지 않은 콘텐츠는 게시(기록)하지 않는다
    if (version === null || state.approvedScriptVersion !== version) throw new HttpError(409, '이희재 연구자의 승인을 받은 최신 콘텐츠만 게시할 수 있어요.');
    const render = repo.getProject(pid).renders.find((r) => r.status === 'done' && r.scriptVersion === version);
    if (platform === 'naver') {
      // 고른 블로그 원고에 '답변 대기' 칸이 남았거나 연구자 확인이 없으면 발행 기록을 막는다
      const style = repo.getBlogStyle(pid);
      if ((BLOG_STYLES as readonly string[]).includes(style)) {
        const approval = repo.lastReview(pid, version)!;
        const post = buildExpertBlog({ recipe: repo.getRecipe(pid), style: style as BlogStyle, notes: repo.getExpertNotes(pid), review: { reviewer: creditedReviewer(approval), reviewedAt: approval.createdAt } });
        if (!post.ready) throw new HttpError(409, `블로그 원고가 아직 준비되지 않았어요: ${post.blockers.join(' ')}`);
      }
    }
    if (platform !== 'naver' && !render) throw new HttpError(409, '승인된 대본으로 만든 영상이 없어요. 영상을 먼저 만들어 주세요.');
    const url = String(body.url ?? '').trim();
    if (status === 'published' && !PLATFORM_URL[platform].test(url)) throw new HttpError(400, '게시물 주소를 확인해 주세요. (예: 인스타그램 https://www.instagram.com/reel/…)');
    const scheduledAt = status === 'scheduled' ? String(body.scheduledAt ?? '') : '';
    if (status === 'scheduled' && Number.isNaN(Date.parse(scheduledAt))) throw new HttpError(400, '예약 시각을 입력해 주세요.');
    const dup = repo.listPublications(pid).find((p) => p.platform === platform && p.status === 'published' && p.scriptVersion === version);
    if (dup && status === 'published' && !body.confirmDuplicate) throw new HttpError(409, `이 콘텐츠는 이미 ${platform}에 게시됐어요 (${dup.url}). 다시 기록하려면 확인이 필요해요.`, 'duplicate');
    // AI로 만든 실사풍 장면이 든 영상은 플랫폼 AI 표시를 켰다고 확인해야 기록한다 (인스타: 표시 없으면 추천 제외, 2026-12)
    const aiLabel = body.aiLabel === true;
    if (status === 'published' && platform !== 'naver' && repo.hasAiClips(pid) && !aiLabel) {
      throw new HttpError(409, 'AI로 만든 장면이 들어간 영상이에요. 앱에서 올릴 때 AI 표시(인스타그램 \'AI 정보\', 유튜브 \'변경되거나 합성된 콘텐츠\')를 켜고 확인 칸에 체크해 주세요.');
    }
    const script = repo.getScript(pid, version).script;
    const pub = repo.addPublication(pid, {
      renderId: render?.id ?? null,
      scriptVersion: version,
      platform,
      status,
      url,
      scheduledAt,
      publishedAt: status === 'published' ? new Date().toISOString() : '',
      style: script.style ?? '',
      hookType: script.hookType ?? '',
      note: String(body.note ?? '').slice(0, 500),
      aiLabel,
    });
    res.status(201).json(pub);
  });

  api.put('/publications/:id/metrics', (req, res) => {
    const raw = (req.body ?? {}) as Record<string, unknown>;
    const metrics: Record<string, number> = {};
    for (const k of METRIC_KEYS) {
      const v = raw[k];
      if (v === undefined || v === '' || v === null) continue;
      const n = Number(v);
      if (!Number.isFinite(n) || n < 0) throw new HttpError(400, `${k} 값이 올바르지 않아요.`);
      metrics[k] = n;
    }
    res.json(repo.setPublicationMetrics(id(req), metrics));
  });

  // ── 계정 진단: 규칙으로 센 진단(0원) + Claude 요약 한 문단(버튼을 눌렀을 때만) ──
  const auditSummarizer = deps.auditSummarizer ?? new AuditSummarizer(repo.db);
  const auditResponse = () => {
    const audit = buildAudit(collectAuditInput(repo));
    const last = lastAuditSummary(repo.db);
    return {
      audit,
      summary: last ? { text: last.text, createdAt: last.createdAt, costUsd: last.costUsd, stale: last.facts !== auditFacts(audit) } : null,
      ai: { available: auditSummarizer.available(), writing: auditSummarizer.writing() },
    };
  };
  api.get('/audit', (_req, res) => {
    res.json(auditResponse());
  });
  api.post('/audit/summary', async (_req, res) => {
    await auditSummarizer.summarize(auditFacts(buildAudit(collectAuditInput(repo))));
    res.json(auditResponse());
  });
  // ── 자동 게시(예약)·댓글 답장 (autoPilot.ts). 기본은 꺼짐, 켜기·규칙은 연구자 계정만 ──
  const autoPilot = deps.autoPilot ?? new AutoPilot(repo, ig);
  app.locals.autoPilot = autoPilot;
  const canControl = (res: Response) => auth.researcherCount() === 0 || (res.locals.user as User | undefined)?.role === 'researcher';
  api.use('/auto', autoRoutes(autoPilot, ig, canControl));
  // ── 주간 계획·승인 대기열·쉬운 말 수정 요청 (planApi.ts) ──
  mountKidApi(api);
  mountKidMakeApi(api, deps.kidMaker);
  mountKidPostApi(api, { poster: autoPilot.kids, ig, autoPost: () => autoPilot.settings().autoPost, limit: (now) => autoPilot.limitReason(now), canApprove: canControl });
  const plan = mountPlanApi(api, { repo, reviser: deps.scriptReviser ?? new ScriptReviser(repo.db), startRender: deps.startRender, detachChangedMedia, expertAnswers: (pid) => answerTexts(repo.getExpertNotes(pid)) });

  app.use('/api', api);
  app.use('/api', (_req, _res, next) => next(new HttpError(404, '없는 API입니다.')));

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) return res.status(err.status).json(err.code ? { error: err.message, code: err.code } : { error: err.message });
    if (err instanceof ZodError) {
      const first = err.issues[0];
      return res.status(400).json({ error: `${first?.path.join('.') || '입력'}: ${first?.message ?? '형식 오류'}` });
    }
    const e = err as Error & { status?: number; code?: unknown };
    const status = e.status && e.status >= 400 && e.status < 600 ? e.status : 500;
    if (status >= 500) console.error(err);
    // 파일 경로·SQL 같은 시스템 오류 내용(code가 있는 오류)은 화면에 보내지 않고 로그에만 남긴다
    const system = typeof e.code === 'string';
    res.status(status).json({ error: system ? (status === 404 ? '없는 파일이에요.' : '서버 오류가 났어요. 잠시 뒤 다시 시도해 주세요.') : e.message || '서버 오류' });
  });
  return app;
}

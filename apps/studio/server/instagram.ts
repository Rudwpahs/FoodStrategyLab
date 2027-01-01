import crypto from 'node:crypto';
import fs from 'node:fs';
import type { Db } from './db.ts';
import { HttpError } from './repo.ts';

/**
 * 인스타그램 공식 게시 (Instagram API with Instagram Login).
 * 근거: Meta 공식 문서 (2026-11-04 확인)
 * - 로그인: https://www.instagram.com/oauth/authorize → 코드(1시간, 1회용)
 * - 코드 교환: POST https://api.instagram.com/oauth/access_token → 짧은 토큰(1시간)
 * - 장기 토큰: GET https://graph.instagram.com/access_token?grant_type=ig_exchange_token (60일)
 * - 갱신: GET https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token (24시간 지난 토큰, 다시 60일)
 * - 릴스: POST /<IG_ID>/media (media_type=REELS, video_url: Meta가 공개 주소에서 내려받음)
 *   → GET /<컨테이너>?fields=status_code (1분에 한 번 정도, FINISHED까지) → POST /<IG_ID>/media_publish
 * - Instagram Login 방식에서는 '재개 가능한 업로드'를 쓸 수 없어 공개 주소(video_url)가 꼭 필요하다.
 * - 게시 한도: 문서마다 24시간에 50건/100건으로 다르게 적혀 있어(2026-11-19 확인), 자동 게시는 실제 남은 한도를
 *   GET /<IG_ID>/content_publishing_limit 로 읽고, 읽지 못하면 더 낮은 50건으로 본다 (publishingQuota 참고).
 */

export const IG_SCOPES = ['instagram_business_basic', 'instagram_business_content_publish'];

/**
 * 댓글 답장·DM(비공개 답장)에 더 필요한 권한. 기본 연결에는 넣지 않고, 사용자가 [댓글 권한까지 다시 연결]을 눌렀을 때만 요청한다.
 * - instagram_business_manage_comments: 댓글 읽기·답글 (https://developers.facebook.com/docs/instagram-platform/comment-moderation ,
 *   https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-comment)
 * - instagram_business_manage_messages: 댓글 단 사람에게 비공개 답장 DM (https://developers.facebook.com/docs/instagram-platform/private-replies)
 * 권한 이름 목록: https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/business-login
 */
export const IG_COMMENT_SCOPES = ['instagram_business_manage_comments', 'instagram_business_manage_messages'];

/** 최근 게시물 (댓글을 볼 대상) */
export interface IgMedia {
  id: string;
  timestamp: string;
  permalink: string;
  commentsCount: number | null;
}
/** 게시물의 댓글 */
export interface IgComment {
  id: string;
  text: string;
  timestamp: string;
  username: string;
  fromId: string;
}

/** 한도를 읽지 못했을 때 쓰는 24시간 게시 한도 (공식 문서에 적힌 두 숫자 50·100 중 낮은 쪽) */
export const IG_DAILY_LIMIT = 50;

export interface IgConfig {
  appId: string;
  appSecret: string;
  version: string;
  /** 시험용으로 바꿀 수 있는 주소들 */
  graph: string;
  oauth: string;
  authorize: string;
}

/** 복사할 때 딸려 온 공백·줄바꿈·따옴표·보이지 않는 글자를 지운다 */
const cleanKey = (v: string | undefined) => (v ?? '').replace(/[\s\u200B-\u200D\u2060\uFEFF"'`]/g, '');
const appKeys = () => ({ appId: cleanKey(process.env.INSTAGRAM_APP_ID), appSecret: cleanKey(process.env.INSTAGRAM_APP_SECRET) });

/**
 * 앱 정보가 들어 있는데 모양이 틀렸는지. 앱 번호는 숫자만이다.
 * 숫자가 아닌 번호로 로그인 창을 열면 인스타그램이 "페이지를 사용할 수 없습니다"만 보여 줘서 이유를 알 수 없다 (2027-01-01 확인).
 */
export function igAppProblem(): { code: 'swapped' | 'bad-app-id'; message: string } | null {
  const { appId, appSecret } = appKeys();
  if (!appId || !appSecret || /^\d+$/.test(appId)) return null;
  if (/^\d+$/.test(appSecret)) return { code: 'swapped', message: '인스타그램 앱 ID와 앱 비밀값이 서로 바뀌어 들어 있어요. 두 칸을 바꿔 넣고 다시 배포해 주세요.' };
  return { code: 'bad-app-id', message: '인스타그램 앱 ID가 잘못 들어 있어요. 앱 ID는 숫자로만 되어 있어요. Meta 화면의 Instagram App ID를 다시 넣고 배포해 주세요.' };
}

/** 환경 변수의 Meta 앱 정보. 없거나 모양이 틀리면 인스타그램 자동 게시는 '설정 전' */
export function igConfig(): IgConfig | null {
  const e = process.env;
  const { appId, appSecret } = appKeys();
  if (!appId || !appSecret || igAppProblem()) return null;
  return {
    appId,
    appSecret,
    version: e.INSTAGRAM_API_VERSION || 'v26.0',
    graph: (e.INSTAGRAM_GRAPH_URL || 'https://graph.instagram.com').replace(/\/$/, ''),
    oauth: (e.INSTAGRAM_OAUTH_URL || 'https://api.instagram.com').replace(/\/$/, ''),
    authorize: (e.INSTAGRAM_AUTHORIZE_URL || 'https://www.instagram.com/oauth/authorize').replace(/\/$/, ''),
  };
}

// ───────────── 토큰 암호화 저장 (AES-256-GCM, 열쇠는 앱 비밀값에서 만든다) ─────────────

const keyFrom = (cfg: IgConfig) => crypto.createHash('sha256').update(`matlab-instagram-token:${cfg.appSecret}`).digest();

export function sealToken(cfg: IgConfig, token: string): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', keyFrom(cfg), iv);
  const enc = Buffer.concat([c.update(token, 'utf8'), c.final()]);
  return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), enc.toString('base64')].join('.');
}

export function openToken(cfg: IgConfig, sealed: string): string | null {
  const [v, iv, tag, enc] = sealed.split('.');
  if (v !== 'v1' || !iv || !tag || !enc) return null;
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', keyFrom(cfg), Buffer.from(iv, 'base64'));
    d.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([d.update(Buffer.from(enc, 'base64')), d.final()]).toString('utf8');
  } catch {
    return null; // 앱 비밀값이 바뀌면 다시 연결해야 한다
  }
}

// ───────────── Meta가 내려받을 임시 공개 영상 주소 ─────────────

const links = new Map<string, { file: string; expires: number }>();

/** 추측할 수 없는 임시 주소 열쇠 (기본 2시간 뒤 만료) */
export function issuePublicLink(file: string, ttlMs = 2 * 3600_000): string {
  const token = crypto.randomBytes(24).toString('base64url');
  links.set(token, { file, expires: Date.now() + ttlMs });
  return token;
}

export function resolvePublicLink(token: string): string | null {
  const l = links.get(token);
  if (!l) return null;
  if (Date.now() > l.expires) {
    links.delete(token);
    return null;
  }
  return l.file;
}

export function revokePublicLink(token: string) {
  links.delete(token);
}

// ───────────── 게시 작업 상태 ─────────────

/** rehearsed: 게시 직전까지 해 보고 멈춘 시험 */
export type IgJobStatus = 'uploading' | 'processing' | 'publishing' | 'published' | 'rehearsed' | 'failed';
export interface IgJob {
  id: string;
  projectId: number;
  renderId: number;
  status: IgJobStatus;
  message: string;
  permalink: string;
  startedAt: string;
  /** 체험용 릴스로 올렸는지 */
  trial?: boolean;
  /** 참고할 점 (예: AI 라벨을 앱에서 켜야 함) */
  note?: string;
}

const jobs = new Map<string, IgJob>();
export const getIgJob = (id: string) => jobs.get(id) ?? null;
export const activeIgJob = (projectId: number) => [...jobs.values()].find((j) => j.projectId === projectId && !['published', 'rehearsed', 'failed'].includes(j.status)) ?? null;

/** 인스타그램 설명 글 한도 (2,200자, 해시태그 30개 — 5개 넘으면 화면 점검에서 경고만 한다) */
export function checkCaption(caption: string): string | null {
  if (!caption.trim()) return '설명 글을 넣어 주세요.';
  if (caption.length > 2200) return `설명 글은 2,200자까지예요 (지금 ${caption.length}자).`;
  const tags = caption.match(/#[^\s#]+/g) ?? [];
  if (tags.length > 30) return `해시태그는 30개까지예요 (지금 ${tags.length}개).`;
  return null;
}

// ───────────── 연결 요청 표 (state) ─────────────

function signState(cfg: IgConfig, payload: string): string {
  return crypto.createHmac('sha256', `matlab-instagram-state:${cfg.appSecret}`).update(payload).digest('base64url');
}

function readState(cfg: IgConfig, state: string): { redirectUri: string; expires: number } | null {
  const [payload, sig] = state.split('.');
  if (!payload || !sig) return null;
  const want = Buffer.from(signState(cfg, payload));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return null;
  try {
    const d = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { r?: string; e?: number };
    return typeof d.r === 'string' && typeof d.e === 'number' ? { redirectUri: d.r, expires: d.e } : null;
  } catch {
    return null;
  }
}

// ───────────── 연결·게시 ─────────────

interface Account {
  igUserId: string;
  username: string;
  token: string;
  expiresAt: string;
  refreshedAt: string;
}

export interface IgStatus {
  configured: boolean;
  connected: boolean;
  username: string;
  expiresAt: string;
  /** 연결이 끊겼다면 이유 */
  problem: string;
}

type Fetch = typeof fetch;

export class Instagram {
  /** 이미 쓴 state (같은 서버 안에서 두 번 쓰지 못하게) */
  private usedStates = new Set<string>();

  constructor(
    private db: Db,
    private http: Fetch = fetch,
  ) {
    // 연결할 때 허용받은 권한 목록 (댓글 답장 기능이 다시 연결이 필요한지 알려 주려고). 예전 DB에는 열이 없다
    const cols = new Set((db.prepare('PRAGMA table_info(instagram_account)').all() as { name: string }[]).map((c) => c.name));
    if (cols.size && !cols.has('permissions')) db.exec("ALTER TABLE instagram_account ADD COLUMN permissions TEXT NOT NULL DEFAULT ''");
  }

  private cfg(): IgConfig {
    const c = igConfig();
    if (!c) throw new HttpError(409, igAppProblem()?.message ?? '인스타그램 앱 정보가 아직 설정되지 않았어요. docs/INSTAGRAM_SETUP.md를 보세요.');
    return c;
  }

  private account(): Account | null {
    const cfg = igConfig();
    const r = this.db.prepare('SELECT * FROM instagram_account WHERE id = 1').get() as Record<string, unknown> | undefined;
    if (!cfg || !r) return null;
    const token = openToken(cfg, String(r.token_sealed));
    if (!token) return null;
    return { igUserId: String(r.ig_user_id), username: String(r.username), token, expiresAt: String(r.expires_at), refreshedAt: String(r.refreshed_at) };
  }

  private save(a: Account) {
    const cfg = this.cfg();
    this.db
      .prepare(
        `INSERT INTO instagram_account (id, ig_user_id, username, token_sealed, expires_at, refreshed_at, connected_at) VALUES (1, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET ig_user_id = excluded.ig_user_id, username = excluded.username, token_sealed = excluded.token_sealed,
           expires_at = excluded.expires_at, refreshed_at = excluded.refreshed_at`,
      )
      .run(a.igUserId, a.username, sealToken(cfg, a.token), a.expiresAt, a.refreshedAt, new Date().toISOString());
  }

  disconnect() {
    this.db.prepare('DELETE FROM instagram_account WHERE id = 1').run();
  }

  async status(): Promise<IgStatus> {
    const configured = igConfig() !== null;
    let a = this.account();
    let problem = igAppProblem()?.message ?? '';
    if (a && Date.parse(a.expiresAt) < Date.now()) {
      problem = '연결 기간(60일)이 지났어요. 다시 연결해 주세요.';
      a = null;
    } else if (a) {
      const current = a;
      a = await this.refreshIfNeeded(current).catch(() => this.account());
    }
    return { configured, connected: Boolean(a), username: a?.username ?? '', expiresAt: a?.expiresAt ?? '', problem };
  }

  /**
   * 로그인 창 주소. state는 앱 비밀값으로 서명한 10분짜리 표 (다른 사이트의 위조 요청 방지).
   * 서버 메모리에만 두면 로그인하는 사이 서버가 다시 켜질 때(배포·잠들기) '만료'로 실패해서, 서명으로 확인한다.
   */
  authorizeUrl(redirectUri: string, extraScopes: string[] = []): string {
    const cfg = this.cfg();
    const payload = Buffer.from(JSON.stringify({ r: redirectUri, e: Date.now() + 10 * 60_000, n: crypto.randomBytes(9).toString('base64url') })).toString('base64url');
    const state = `${payload}.${signState(cfg, payload)}`;
    const scope = [...IG_SCOPES, ...extraScopes.filter((x) => IG_COMMENT_SCOPES.includes(x))].join(',');
    const q = new URLSearchParams({ client_id: cfg.appId, redirect_uri: redirectUri, response_type: 'code', scope, state });
    return `${cfg.authorize}?${q}`;
  }

  /** 로그인 창에서 돌아온 코드로 장기 토큰을 받아 저장한다 */
  async completeLogin(code: string, state: string): Promise<{ username: string }> {
    const cfg = this.cfg();
    const s = this.usedStates.has(state) ? null : readState(cfg, state);
    if (!s || Date.now() > s.expires) throw new HttpError(400, '연결 요청이 만료됐어요. 스튜디오에서 다시 "인스타그램 연결"을 눌러 주세요.');
    this.usedStates.add(state);
    const form = new URLSearchParams({ client_id: cfg.appId, client_secret: cfg.appSecret, grant_type: 'authorization_code', redirect_uri: s.redirectUri, code: code.replace(/#_$/, '') });
    const short = await this.json(`${cfg.oauth}/oauth/access_token`, { method: 'POST', body: form });
    // 문서 예시는 { data: [ { access_token, user_id, permissions } ] }, 실제로는 평평한 형태도 있다
    const first = (Array.isArray(short.data) ? short.data[0] : short) as Record<string, unknown>;
    const shortToken = String(first?.access_token ?? '');
    if (!shortToken) throw new Error('인스타그램이 토큰을 주지 않았어요.');
    const perms = String(first.permissions ?? '');
    if (perms && !perms.includes('instagram_business_content_publish')) throw new HttpError(400, '게시 권한을 허용하지 않았어요. 다시 연결하면서 "콘텐츠 게시"를 허용해 주세요.');
    const long = await this.json(`${cfg.graph}/access_token?${new URLSearchParams({ grant_type: 'ig_exchange_token', client_secret: cfg.appSecret, access_token: shortToken })}`);
    const token = String(long.access_token ?? '');
    if (!token) throw new Error('인스타그램 장기 토큰을 받지 못했어요.');
    const me = await this.json(`${cfg.graph}/${cfg.version}/me?fields=user_id,username`, { headers: { authorization: `Bearer ${token}` } });
    const igUserId = String(me.user_id ?? me.id ?? first.user_id ?? '');
    if (!igUserId) throw new Error('인스타그램 계정 번호를 알 수 없어요.');
    const now = new Date();
    this.save({ igUserId, username: String(me.username ?? ''), token, expiresAt: new Date(now.getTime() + Number(long.expires_in ?? 5_184_000) * 1000).toISOString(), refreshedAt: now.toISOString() });
    this.db.prepare('UPDATE instagram_account SET permissions = ? WHERE id = 1').run(perms);
    return { username: String(me.username ?? '') };
  }

  /** 받은 지 24시간 넘었고 만료 10일 전이면 다시 60일로 늘린다 */
  private async refreshIfNeeded(a: Account): Promise<Account> {
    const age = Date.now() - Date.parse(a.refreshedAt);
    const left = Date.parse(a.expiresAt) - Date.now();
    if (age < 24 * 3600_000 || left > 10 * 86400_000) return a;
    const cfg = this.cfg();
    const r = await this.json(`${cfg.graph}/refresh_access_token?${new URLSearchParams({ grant_type: 'ig_refresh_token', access_token: a.token })}`, {}, true);
    if (!r.access_token) return a;
    const next = { ...a, token: String(r.access_token), expiresAt: new Date(Date.now() + Number(r.expires_in ?? 5_184_000) * 1000).toISOString(), refreshedAt: new Date().toISOString() };
    this.save(next);
    return next;
  }

  /**
   * 릴스 게시 작업을 시작한다 (승인·중복 확인은 부르는 쪽에서 끝낸 뒤).
   * - 작업은 기다림 없이 바로 등록한다: 두 번 눌러도 하나만 진행된다.
   * - 실제 게시 직전에 beforePublish()로 승인 상태를 다시 확인한다 (그사이 대본이 바뀌면 멈춤).
   * - media_publish는 자동으로 다시 시도하지 않는다. 응답이 불확실하면 컨테이너 상태로 실제 게시 여부를 확인한다.
   */
  async startReel(input: {
    projectId: number;
    renderId: number;
    videoFile: string;
    /** 표지 이미지 (JPEG). 있으면 cover_url로 보낸다 (thumb_offset보다 우선) */
    coverFile?: string;
    /** 체험용 릴스: 팔로워가 아닌 사람에게 먼저 보여 준다 (trial_params) */
    trial?: boolean;
    /** 있으면 릴스 대신 이 이미지들(JPEG, 2~10장)을 캐러셀로 올린다 (레시피 카드) */
    imageFiles?: string[];
    /** true면 AI 정보 라벨 없이는 올리지 않는다 (진짜 사람처럼 보이는 AI 영상). IG_AI_LABEL=0도 따르지 않는다 */
    requireAiLabel?: boolean;
    /** true면 인스타그램이 영상을 다 처리한 것까지만 확인하고 게시하지 않는다. 끝나면 onPublished('')를 부른다 */
    rehearsal?: boolean;
    caption: string;
    publicOrigin: string;
    beforePublish: () => void;
    onPublished: (permalink: string) => void;
    onFailed?: (message: string) => void;
  }): Promise<IgJob> {
    if (activeIgJob(input.projectId)) throw new HttpError(409, '이미 올리고 있어요. 끝날 때까지 기다려 주세요.');
    const job: IgJob = { id: crypto.randomUUID(), projectId: input.projectId, renderId: input.renderId, status: 'uploading', message: '인스타그램에 영상을 보내는 중', permalink: '', startedAt: new Date().toISOString(), ...(input.trial ? { trial: true } : {}) };
    jobs.set(job.id, job);
    let a: Account;
    let cfg: IgConfig;
    try {
      cfg = this.cfg();
      const status = await this.status();
      if (!status.connected) throw new HttpError(409, status.problem || '인스타그램 계정을 먼저 연결해 주세요.');
      const acc = this.account();
      if (!acc) throw new HttpError(409, '인스타그램 계정을 먼저 연결해 주세요.');
      a = acc;
      if (input.imageFiles) {
        if (input.imageFiles.length < 2 || input.imageFiles.length > 10 || !input.imageFiles.every((f) => fs.existsSync(f))) throw new HttpError(404, '레시피 카드 이미지를 찾을 수 없어요. 영상을 다시 만들어 주세요.');
      } else if (!fs.existsSync(input.videoFile)) throw new HttpError(404, '영상 파일을 찾을 수 없어요. 영상을 다시 만들어 주세요.');
    } catch (e) {
      jobs.delete(job.id);
      throw e;
    }
    const link = input.imageFiles ? '' : issuePublicLink(input.videoFile);
    const coverLink = !input.imageFiles && input.coverFile && fs.existsSync(input.coverFile) ? issuePublicLink(input.coverFile) : '';
    const imageLinks = (input.imageFiles ?? []).map((f) => issuePublicLink(f));
    // AI 정보 라벨 (맛조수는 AI 캐릭터, 음성은 AI 합성). 끄려면 IG_AI_LABEL=0
    const aiLabel = input.requireAiLabel || process.env.IG_AI_LABEL !== '0';
    const auth = { authorization: `Bearer ${a.token}`, 'content-type': 'application/json' };
    const api = (p: string) => `${cfg.graph}/${cfg.version}/${p}`;
    const pollMs = Number(process.env.IG_POLL_MS) || 30_000;
    const tries = Number(process.env.IG_POLL_TRIES) || 10;
    const set = (s: IgJobStatus, message: string) => Object.assign(job, { status: s, message });
    const published = (permalink: string, message = '게시했어요') => {
      job.permalink = permalink;
      set('published', message);
      // 기록이 실패해도 '게시됨' 상태는 바꾸지 않는다 (다시 올리는 일을 막기 위해)
      try {
        input.onPublished(permalink);
      } catch (e) {
        job.message = `게시는 됐지만 기록하지 못했어요: ${(e as Error).message}. 게시 이력에 주소를 직접 기록해 주세요.`;
      }
    };

    void (async () => {
      let containerId = '';
      let publishing = false;
      try {
        const container: Record<string, unknown> = {
          media_type: 'REELS',
          video_url: `${input.publicOrigin}/public/reels/${link}.mp4`,
          caption: input.caption,
          share_to_feed: !input.trial,
          ...(coverLink ? { cover_url: `${input.publicOrigin}/public/reels/${coverLink}.jpg` } : {}),
          ...(input.trial ? { trial_params: { graduation_strategy: 'MANUAL' } } : {}),
        };
        const create = (body: Record<string, unknown>) => this.json(api(`${a.igUserId}/media`), { method: 'POST', headers: auth, body: JSON.stringify(body) }, true);
        let created: Record<string, unknown>;
        if (input.imageFiles) {
          // 캐러셀: 이미지마다 항목 컨테이너 → 묶음 컨테이너 (공식 순서)
          set('uploading', '레시피 카드를 보내는 중');
          const children: string[] = [];
          for (const l of imageLinks) {
            const c = await create({ image_url: `${input.publicOrigin}/public/reels/${l}.jpg`, is_carousel_item: true });
            children.push(String(c.id ?? ''));
          }
          created = await create({ media_type: 'CAROUSEL', children: children.join(','), caption: input.caption });
        } else try {
          created = await create(aiLabel ? { ...container, is_ai_generated: true } : container);
        } catch (e) {
          if (input.trial && e instanceof HttpError && /trial/i.test(e.message)) {
            throw new Error('이 계정은 지금 API로 체험용 릴스를 올릴 수 없어요 (계정 조건이 안 맞을 수 있어요). [체험용으로 올리기]를 끄고 다시 올려 주세요.');
          }
          // AI 라벨 항목을 이 계정·버전에서 받지 않으면 라벨 없이 한 번만 다시 보낸다 (체험용 설정은 빼지 않는다: 팔로워에게 잘못 공개되지 않게)
          if (!aiLabel || !(e instanceof HttpError) || e.status === 409 || !/is_ai_generated|param/i.test(e.message)) throw e;
          if (input.requireAiLabel) throw new Error(`인스타그램이 'AI 정보' 표시를 받지 않아서 올리지 않았어요. (${e.message})`);
          created = await create(container);
          job.note = 'AI 정보 라벨은 API로 붙지 않았어요. 인스타그램 앱에서 게시물의 "AI 정보" 라벨을 켜 주세요.';
        }
        containerId = String(created.id ?? '');
        if (!containerId) throw new Error('인스타그램이 업로드 번호를 주지 않았어요.');
        set('processing', input.imageFiles ? '인스타그램이 레시피 카드를 처리하는 중' : '인스타그램이 영상을 처리하는 중 (보통 1~3분)');
        let code = 'IN_PROGRESS';
        for (let i = 0; i < tries && code === 'IN_PROGRESS'; i++) {
          await new Promise((r) => setTimeout(r, pollMs));
          const st = await this.json(`${api(containerId)}?fields=status_code,status`, { headers: auth }, true);
          code = String(st.status_code ?? 'IN_PROGRESS');
          if (code === 'ERROR' || code === 'EXPIRED') throw new Error(`인스타그램이 영상을 처리하지 못했어요 (${code}${st.status ? `: ${String(st.status)}` : ''}).`);
        }
        if (code !== 'FINISHED') throw new Error('인스타그램 처리가 오래 걸려요. 몇 분 뒤 인스타그램 앱에서 올라갔는지 확인하고, 안 올라갔으면 다시 시도해 주세요.');
        if (input.rehearsal) {
          set('rehearsed', '올리기 직전까지 잘 됐어요');
          input.onPublished('');
          return;
        }
        // 처리를 기다리는 동안 대본이 바뀌었거나 승인이 풀렸으면 올리지 않는다
        input.beforePublish();
        set('publishing', '게시하는 중');
        publishing = true;
        const pub = await this.json(api(`${a.igUserId}/media_publish`), { method: 'POST', headers: auth, body: JSON.stringify({ creation_id: containerId }) }, true);
        const mediaId = String(pub.id ?? '');
        const info = mediaId ? await this.json(`${api(mediaId)}?fields=permalink`, { headers: auth }, true).catch(() => ({}) as Record<string, unknown>) : {};
        published(String((info as Record<string, unknown>).permalink ?? ''));
      } catch (e) {
        const message = (e as Error).message || '인스타그램 게시에 실패했어요.';
        // 게시 요청이 끝을 모르게 실패했으면, 실제로 올라갔는지 먼저 확인한다 (두 번 올리지 않게)
        if (publishing && containerId) {
          const st = await this.json(`${api(containerId)}?fields=status_code`, { headers: auth }, true).catch(() => null);
          if (st?.status_code === 'PUBLISHED') {
            published('', '게시됐어요. 릴스 주소는 인스타그램 앱에서 확인해 게시 이력에 기록해 주세요.');
            return;
          }
        }
        set('failed', message);
        input.onFailed?.(message);
      } finally {
        if (link) revokePublicLink(link);
        if (coverLink) revokePublicLink(coverLink);
        for (const l of imageLinks) revokePublicLink(l);
      }
    })();
    return job;
  }

  /** 연결할 때 허용받은 권한 (모르면 빈 목록: 예전 연결이거나 Meta가 알려 주지 않음) */
  grantedScopes(): string[] {
    const r = this.db.prepare('SELECT permissions FROM instagram_account WHERE id = 1').get() as { permissions?: string } | undefined;
    return String(r?.permissions ?? '')
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean);
  }

  /** 연결된 계정 (번호·이름). 연결이 없으면 null */
  connectedAccount(): { igUserId: string; username: string } | null {
    const a = this.account();
    return a ? { igUserId: a.igUserId, username: a.username } : null;
  }

  private authed(): { a: Account; cfg: IgConfig; api: (p: string) => string; headers: Record<string, string> } {
    const cfg = this.cfg();
    const a = this.account();
    if (!a) throw new HttpError(409, '인스타그램 계정을 먼저 연결해 주세요.');
    return { a, cfg, api: (p) => `${cfg.graph}/${cfg.version}/${p}`, headers: { authorization: `Bearer ${a.token}`, 'content-type': 'application/json' } };
  }

  /**
   * 24시간 게시 한도와 지금까지 쓴 양.
   * GET /<IG_ID>/content_publishing_limit?fields=quota_usage,config
   * https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-user/content_publishing_limit
   * https://developers.facebook.com/docs/instagram-platform/content-publishing/ (Rate limit)
   */
  async publishingQuota(): Promise<{ usage: number; total: number }> {
    const { a, api, headers } = this.authed();
    const r = await this.json(`${api(`${a.igUserId}/content_publishing_limit`)}?fields=quota_usage,config`, { headers }, true);
    const d = ((Array.isArray(r.data) ? r.data[0] : r) ?? {}) as { quota_usage?: number; config?: { quota_total?: number } };
    return { usage: Number(d.quota_usage ?? 0), total: Number(d.config?.quota_total ?? IG_DAILY_LIMIT) };
  }

  /** 최근 게시물 (instagram_business_basic). GET /<IG_ID>/media?fields=id,timestamp,permalink,comments_count */
  async recentMedia(limit = 10): Promise<IgMedia[]> {
    const { a, api, headers } = this.authed();
    const r = await this.json(`${api(`${a.igUserId}/media`)}?${new URLSearchParams({ fields: 'id,timestamp,permalink,comments_count', limit: String(limit) })}`, { headers }, true);
    return ((r.data ?? []) as Record<string, unknown>[]).map((m) => ({
      id: String(m.id ?? ''),
      timestamp: String(m.timestamp ?? ''),
      permalink: String(m.permalink ?? ''),
      commentsCount: m.comments_count === undefined ? null : Number(m.comments_count),
    }));
  }

  /**
   * 게시물의 댓글 (instagram_business_manage_comments). GET /<IG_MEDIA_ID>/comments?fields=id,text,timestamp,username,from
   * https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-media/comments
   */
  async mediaComments(mediaId: string, limit = 50): Promise<IgComment[]> {
    const { api, headers } = this.authed();
    const r = await this.json(`${api(`${encodeURIComponent(mediaId)}/comments`)}?${new URLSearchParams({ fields: 'id,text,timestamp,username,from', limit: String(limit) })}`, { headers }, true);
    return ((r.data ?? []) as Record<string, unknown>[]).map((c) => {
      const from = (c.from ?? {}) as { id?: string; username?: string };
      return { id: String(c.id ?? ''), text: String(c.text ?? ''), timestamp: String(c.timestamp ?? ''), username: String(c.username ?? from.username ?? ''), fromId: String(from.id ?? '') };
    });
  }

  /**
   * 댓글에 공개 답글 (instagram_business_manage_comments). POST /<IG_COMMENT_ID>/replies { message }
   * https://developers.facebook.com/docs/instagram-platform/comment-moderation
   */
  async replyToComment(commentId: string, message: string): Promise<string> {
    const { api, headers } = this.authed();
    const r = await this.json(api(`${encodeURIComponent(commentId)}/replies`), { method: 'POST', headers, body: JSON.stringify({ message }) }, true);
    return String(r.id ?? '');
  }

  /**
   * 댓글 단 사람에게 비공개 답장 DM (instagram_business_manage_messages + instagram_business_manage_comments).
   * POST /<IG_ID>/messages { recipient: { comment_id }, message: { text } } — 댓글 하나에 한 번, 댓글이 달린 지 7일 안에만.
   * https://developers.facebook.com/docs/instagram-platform/private-replies
   */
  async privateReply(commentId: string, text: string): Promise<void> {
    const { a, api, headers } = this.authed();
    await this.json(api(`${a.igUserId}/messages`), { method: 'POST', headers, body: JSON.stringify({ recipient: { comment_id: commentId }, message: { text } }) }, true);
  }

  /**
   * Meta API 호출: 오류는 쉬운 문장으로 바꾼다 (토큰은 메시지에 넣지 않는다).
   * stored=true(저장된 토큰을 쓰는 호출)일 때만, 토큰이 무효하면 연결을 지운다.
   */
  private async json(url: string, init: RequestInit = {}, stored = false): Promise<Record<string, unknown>> {
    const res = await this.http(url, { ...init, signal: AbortSignal.timeout(60_000) });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      const err = (body.error ?? {}) as Record<string, unknown>;
      const msg = String(err.message ?? body.error_message ?? `HTTP ${res.status}`);
      if (stored && (res.status === 401 || err.code === 190)) {
        this.disconnect();
        throw new HttpError(409, '인스타그램 연결이 끊겼어요. 다시 연결해 주세요.');
      }
      throw new HttpError(502, `인스타그램 오류: ${msg.slice(0, 200)}`);
    }
    return body;
  }
}

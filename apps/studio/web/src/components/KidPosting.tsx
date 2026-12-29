import React, { useEffect, useState } from 'react';
import { api } from '../api.ts';
import { autoApi, whenKst } from '../autoApi.ts';
import { useApp } from '../App.tsx';
import { KID_POST_STATUS, kidsApi, nextSlot, readySteps, type KidPost, type KidPostOverview, type KidRun, type KidStory } from '../kidsApi.ts';
import { Sheet } from './Sheet.tsx';

const fileOf = (url: string) => url.split('/').at(-1)!;

/** 인스타그램 자동 업로드 준비: 네 가지가 모두 되면 예약한 시각에 저절로 올라간다 */
export const KidPostSetup: React.FC<{ posts: KidPostOverview; sample: { run: string; url: string } | null; onChange: () => void }> = ({ posts, sample, onChange }) => {
  const { run } = useApp();
  const steps = readySteps(posts);
  const ready = steps.every((s) => s.done);
  const { instagram: ig, rehearsal, rehearsing, canApprove } = posts;
  const act: Record<string, React.ReactNode> = {
    account: ig.configured && (
      <button className="btn small primary" onClick={async () => {
        const r = await run(() => api.instagramConnect());
        if (r) window.location.href = r.url;
      }}>
        인스타그램 계정 연결
      </button>
    ),
    rehearsal: ig.connected && sample && canApprove && (
      <button className="btn small primary" disabled={rehearsing} onClick={async () => {
        if (!confirm(`완성 영상 하나를 @${ig.username} 계정으로 보내 봐요. 게시하지 않고 올리기 직전에 멈춰요. 시험할까요?`)) return;
        if (await run(() => kidsApi.rehearse(sample.run, fileOf(sample.url)), '시험을 시작했어요. 1~3분 걸려요')) onChange();
      }}>
        {rehearsing ? '시험하는 중…' : rehearsal ? '다시 시험하기' : '올리기 시험'}
      </button>
    ),
    auto: ig.connected && canApprove && (
      <button className="btn small primary" onClick={async () => {
        if (!confirm(`예약한 시각이 되면 승인한 영상을 실제 인스타그램 계정(@${ig.username})에 올려요. 켤까요?`)) return;
        if (await run(() => autoApi.setSettings({ autoPost: true, confirm: true }), '켰어요')) onChange();
      }}>
        예약 게시 켜기
      </button>
    ),
  };
  return (
    <section className="card stack" aria-label="인스타그램 올리기">
      <div className="card-head">
        <h2>인스타그램 올리기</h2>
        {ig.connected && <span className="muted">@{ig.username}</span>}
      </div>
      {ready ? (
        <div className="issue ok">준비가 끝났어요. 영상을 보고 승인하면 예약한 시각에 저절로 올라가요.</div>
      ) : (
        <ol className="kid-ready">
          {steps.map((s, i) => (
            <li key={s.key} className={s.done ? 'done' : ''}>
              <span className="mark" aria-hidden="true">{s.done ? '✓' : i + 1}</span>
              <span>
                <b>{s.label}</b>
                <span className="sr-only">{s.done ? ' (완료)' : ' (아직)'}</span>
                <span className="small muted">{s.detail}</span>
              </span>
              {!s.done && act[s.key]}
            </li>
          ))}
        </ol>
      )}
      {posts.posts.length > 0 && (
        <div className="stack" style={{ gap: 8 }}>
          {posts.posts.slice(0, 6).map((p) => (
            <PostRow key={p.id} post={p} canApprove={canApprove} onChange={onChange} />
          ))}
        </div>
      )}
    </section>
  );
};

const PostRow: React.FC<{ post: KidPost; canApprove: boolean; onChange: () => void }> = ({ post: p, canApprove, onChange }) => {
  const { run } = useApp();
  return (
    <div className="panel stack small kid-post" style={{ gap: 6 }}>
      <div className="row" style={{ gap: 8 }}>
        <span className={`badge${p.status === 'failed' ? ' error' : p.status === 'posted' ? ' approved' : p.status === 'canceled' ? '' : ' review'}`}>{KID_POST_STATUS[p.status]}</span>
        <b>{p.title}</b>
        <span className="muted">{whenKst(p.status === 'posted' ? p.updatedAt : p.at)}</span>
        <div className="spacer" />
        {p.permalink && <a href={p.permalink} target="_blank" rel="noreferrer">릴스 보기</a>}
        {p.status === 'scheduled' && canApprove && (
          <button className="btn small ghost" onClick={async () => {
            if (confirm('이 예약을 취소할까요?') && (await run(() => kidsApi.cancelPost(p.id), '예약을 취소했어요'))) onChange();
          }}>
            예약 취소
          </button>
        )}
        {p.status === 'failed' && canApprove && (
          <button className="btn small" onClick={async () => {
            if (!confirm('인스타그램 앱에서 이미 올라가지 않았는지 먼저 확인해 주세요. 지금 바로 다시 올릴까요?')) return;
            if (await run(() => kidsApi.retryPost(p.id), '다시 올리고 있어요')) onChange();
          }}>
            다시 올리기
          </button>
        )}
      </div>
      {p.reason && <div className={p.status === 'failed' ? 'issue error' : 'muted'}>{p.reason}</div>}
    </div>
  );
};

/** 영상 하나를 승인하고 예약하거나 지금 올린다 */
export const KidPostSheet: React.FC<{ story: KidStory; kidRun: KidRun; url: string; posts: KidPostOverview; onClose: () => void; onDone: () => void }> = ({ story, kidRun, url, posts, onClose, onDone }) => {
  const { run } = useApp();
  const file = fileOf(url);
  const [caption, setCaption] = useState('');
  const [watched, setWatched] = useState(false);
  const [recipeOk, setRecipeOk] = useState(false);
  const [now, setNow] = useState(false);
  const [when, setWhen] = useState(() => nextSlot(posts.posts));
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void run(() => kidsApi.postDraft(kidRun.id, file)).then((d) => d && setCaption(d.caption));
  }, [run, kidRun.id, file]);

  const send = async () => {
    const before = posts.posts.find((p) => p.story === story.id && ['scheduled', 'posting', 'posted'].includes(p.status));
    if (before && !confirm(before.status === 'posted' ? `「${story.title}」은(는) 이미 올렸어요. 한 번 더 올릴까요?` : `「${story.title}」은(는) 이미 예약돼 있어요. 하나 더 올릴까요?`)) return;
    if (now && !confirm(`지금 실제 인스타그램 계정(@${posts.instagram.username})에 올릴까요? 올린 뒤에는 인스타그램 앱에서만 지울 수 있어요.`)) return;
    setBusy(true);
    const at = now ? undefined : new Date(when).toISOString();
    const ok = await run(() => kidsApi.post({ run: kidRun.id, file, caption, at, again: Boolean(before) }), at ? `${whenKst(at)}에 올리도록 예약했어요` : '올리고 있어요. 1~3분 걸려요');
    setBusy(false);
    if (ok) onDone();
  };
  const blocked = !watched || !recipeOk || !caption.trim() || (now ? !posts.instagram.connected : !when);
  return (
    <Sheet title={`「${story.title}」 올리기`} onClose={onClose} busy={busy}>
      {kidRun.warnings.length > 0 && (
        <div className="issue warning small">
          자동 검사가 짚은 곳이 있어요. 영상에서 확인해 주세요.
          <ul className="kid-warnings">{kidRun.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
        </div>
      )}
      <div className="stack" style={{ gap: 8 }}>
        <label className={`check${watched ? ' on' : ''}`}>
          <input type="checkbox" checked={watched} onChange={(e) => setWatched(e.target.checked)} />
          <span>영상을 끝까지 봤고, 얼굴·입·손·음식이 자연스러워요</span>
        </label>
        <label className={`check${recipeOk ? ' on' : ''}`}>
          <input type="checkbox" checked={recipeOk} onChange={(e) => setRecipeOk(e.target.checked)} />
          <span>레시피의 재료·분량·순서가 맞아요</span>
        </label>
      </div>
      <fieldset className="kid-modes" disabled={busy}>
        <legend className="sr-only">언제 올릴까요?</legend>
        <label className={now ? '' : 'on'}>
          <input type="radio" name="kid-when" checked={!now} onChange={() => setNow(false)} />
          <span><b>예약하기</b><span className="small muted">그 시각에 저절로 올라가요. 스튜디오를 열어 두지 않아도 돼요.</span></span>
        </label>
        <label className={now ? 'on' : ''}>
          <input type="radio" name="kid-when" checked={now} onChange={() => setNow(true)} />
          <span><b>지금 올리기</b><span className="small muted">1~3분 걸려요.</span></span>
        </label>
      </fieldset>
      {!now && (
        <label className="field small">
          올릴 날짜와 시간
          <input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} />
        </label>
      )}
      {!posts.instagram.connected ? (
        <div className="issue warning small">인스타그램 계정이 아직 연결되지 않았어요. 예약은 해 둘 수 있지만, 연결해야 올라가요.</div>
      ) : (
        !now && !posts.autoPost && <div className="issue warning small">예약 게시가 꺼져 있어요. 아기 영상 화면 위쪽에서 켜야 올라가요.</div>
      )}
      <label className="field small">
        설명 글 ({caption.length}/2200자)
        <textarea rows={8} value={caption} onChange={(e) => setCaption(e.target.value)} />
      </label>
      <div className="small muted">‘AI 정보’ 표시를 붙여서 올려요. 인스타그램이 표시를 받지 않으면 올리지 않아요.</div>
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button className="btn primary" disabled={busy || blocked} onClick={() => void send()}>{busy ? '영상을 준비하는 중…' : now ? '승인하고 지금 올리기' : '승인하고 예약하기'}</button>
      </div>
    </Sheet>
  );
};

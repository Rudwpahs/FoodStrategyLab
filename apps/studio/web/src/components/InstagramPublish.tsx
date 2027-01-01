import React, { useCallback, useEffect, useState } from 'react';
import { instagramCaptionChecks, type IgCheck } from '@mat-lab/recipe-core';
import { api, isDuplicateError, type InstagramJob, type InstagramStatus } from '../api.ts';
import { poll } from '../poll.ts';
import { ConnectionNote } from './ConnectionNote.tsx';
import { useApp } from '../App.tsx';

const STEP: Record<InstagramJob['status'], string> = {
  uploading: '영상 보내는 중',
  processing: '인스타그램이 처리하는 중',
  publishing: '게시하는 중',
  published: '게시 완료',
  failed: '실패',
};

/**
 * 인스타그램 공식 게시 (Instagram API with Instagram Login).
 * - 승인된 최신 대본의 영상만, '올리기'를 누르고 한 번 더 확인해야 실제로 올라간다.
 * - 연결·설정이 안 됐으면 무엇을 해야 하는지 알려 준다.
 */
export const InstagramPublish: React.FC<{ renderId: number | null; approved: boolean; onPublished: () => Promise<void> }> = ({ renderId, approved, onPublished }) => {
  const { run, notify } = useApp();
  const [st, setSt] = useState<InstagramStatus | null>(null);
  const [caption, setCaption] = useState('');
  const [job, setJob] = useState<InstagramJob | null>(null);
  const [busy, setBusy] = useState(false);
  const [checks, setChecks] = useState<IgCheck[]>([]);
  // 체험용 릴스: 팔로워가 아닌 사람에게 먼저 보여 주고, 반응을 보고 공개를 정한다
  const [trial, setTrial] = useState(false);
  // 레시피 카드(캐러셀) 장수: 영상과 따로 '넘겨 보는 레시피' 게시물로 올릴 수 있다
  const [cards, setCards] = useState(0);
  const [failures, setFailures] = useState(0);

  const load = useCallback(() => api.instagram().then(setSt).catch(() => setSt(null)), []);
  useEffect(() => {
    void load();
  }, [load]);

  // 승인된 영상이 있으면 설명 글 초안과 진행 중인 작업을 불러온다
  useEffect(() => {
    if (!renderId || !approved || !st?.connected) return;
    api
      .instagramDraft(renderId)
      .then((d) => {
        setCaption((c) => c || d.caption);
        setChecks(d.checks ?? []);
        setCards(d.cards ?? 0);
        if (d.job) setJob(d.job);
      })
      .catch((e: Error) => notify(`설명 글 초안을 불러오지 못했어요: ${e.message}`, true));
  }, [renderId, approved, st?.connected]);

  // 게시 작업 진행 상황 (3초마다, 요청이 실패해도 멈추지 않고 다시 확인)
  const jobId = job && job.status !== 'published' && job.status !== 'failed' ? job.id : null;
  useEffect(() => {
    if (!jobId) return;
    return poll(() => api.instagramJob(jobId), 3000, {
      onData: (next) => {
        setJob(next);
        if (next.status === 'published') {
          notify('인스타그램에 올렸어요');
          void onPublished();
        }
        return next.status !== 'published' && next.status !== 'failed';
      },
      onFailures: setFailures,
    });
  }, [jobId, notify, onPublished]);

  if (!st) return null;

  if (!st.configured) {
    return (
      <div className="issue info stack" style={{ gap: 8 }}>
        <div>
          {st.problem || '인스타그램 자동 게시는 아직 준비 전이에요.'} 지금은 인스타그램 앱에서 올린 뒤 아래에 게시물 주소를 기록해 주세요.
        </div>
        <details className="small">
          <summary>관리자용: 자동 게시 설정에 필요한 주소</summary>
          Meta 개발자 앱의 OAuth redirect URI에 이 주소를 넣어요 (안내 문서: INSTAGRAM_SETUP.md):
          <div className="row" style={{ marginTop: 4 }}>
            <code style={{ overflowWrap: 'anywhere', userSelect: 'all' }}>{st.redirectUri}</code>
            <button
              className="btn small"
              onClick={() => {
                navigator.clipboard?.writeText(st.redirectUri).then(
                  () => notify('주소를 복사했어요'),
                  () => notify('주소를 길게 눌러 복사해 주세요'),
                );
              }}
            >
              복사
            </button>
          </div>
        </details>
      </div>
    );
  }

  if (!st.connected) {
    return (
      <div className="stack">
        {st.problem && <div className="issue warning">{st.problem}</div>}
        <div className="row">
          <button
            className="btn primary small"
            onClick={async () => {
              const r = await run(() => api.instagramConnect());
              if (r) window.location.href = r.url;
            }}
          >
            인스타그램 계정 연결
          </button>
          <button className="btn small ghost" onClick={() => load()}>
            연결 확인
          </button>
        </div>
        <div className="muted small">
          인스타그램 로그인 화면이 열려요. 올릴 인스타그램 계정(프로페셔널 계정)으로 로그인하고 <b>콘텐츠 게시</b>를 허용한 뒤, 연결 완료 화면이 나오면 이 화면으로 돌아와 <b>연결 확인</b>을 누르세요.
        </div>
      </div>
    );
  }

  const running = job && job.status !== 'published' && job.status !== 'failed';
  const publish = async (confirmDuplicate = false, kind: 'reel' | 'carousel' = 'reel'): Promise<void> => {
    if (!renderId) return;
    const what = kind === 'carousel' ? `레시피 카드 ${cards}장을 넘겨 보는 게시물로` : trial ? '이 영상을 체험용 릴스로(팔로워가 아닌 사람에게 먼저)' : '이 영상을';
    if (!confirmDuplicate && !confirm(`@${st.username} 계정에 ${what} 실제로 게시합니다.\n올린 뒤에는 인스타그램 앱에서만 지울 수 있어요. 올릴까요?`)) return;
    setBusy(true);
    try {
      setJob(await api.instagramPublish(renderId, caption, confirmDuplicate, kind === 'reel' && trial, kind));
    } catch (e) {
      const msg = (e as Error).message;
      if (!confirmDuplicate && isDuplicateError(e) && confirm(`${msg}\n\n그래도 한 번 더 올릴까요?`)) {
        setBusy(false);
        return publish(true, kind);
      }
      notify(msg, true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      <div className="row small">
        <span className="badge">@{st.username} 연결됨</span>
        <span className="muted">연결 기간: {new Date(st.expiresAt).toLocaleDateString('ko-KR')}까지 (쓰는 동안 자동 연장)</span>
        <button
          className="btn small ghost"
          onClick={async () => {
            if (!confirm('인스타그램 연결을 끊을까요?')) return;
            await run(() => api.instagramDisconnect(), '연결을 끊었어요');
            await load();
          }}
        >
          연결 끊기
        </button>
      </div>
      {!approved || !renderId ? (
        <div className="muted small">승인된 최신 대본으로 영상을 만들면 여기서 바로 올릴 수 있어요.</div>
      ) : (
        <>
          <label className="field">
            설명 글 ({caption.length}/2200자)
            <textarea rows={6} value={caption} onChange={(e) => setCaption(e.target.value)} disabled={Boolean(running)} />
          </label>
          <div className="stack check-list">
            <b className="small">올리기 전 점검</b>
            {[...checks, ...instagramCaptionChecks(caption)].map((c, i) => (
              <div key={i} className={`small check-item ${c.level}`}>
                {c.level === 'ok' ? '✓' : c.level === 'warn' ? '!' : '✕'} {c.text}
              </div>
            ))}
          </div>
          {/* 계정 단위 설정 (게시물마다가 아니라 한 번): 2026-08-31부터 AI 인물이 나오는 프로필에 'AI 생성 프로필' 표시가 없으면
              비팔로워 추천에서 빠진다. 만화 캐릭터가 대상인지는 공식 설명이 없어, 켜 두는 편이 안전하다 (켠 계정은 도달 변화 없음).
              근거: docs/research/content-strategy/instagram/reels-quality-2026-11.md */}
          <details className="plain small">
            <summary>계정 설정 한 번 확인 (처음 올리기 전)</summary>
            <ul className="small" style={{ margin: '6px 0 0', paddingLeft: 18 }}>
              <li>인스타그램 앱의 프로필 설정에서 <b>‘AI 생성 프로필’ 표시</b>를 켜 주세요. 맛조수처럼 AI 캐릭터가 나오는 계정은 표시가 없으면 추천에서 빠질 수 있고, 표시를 켜도 도달은 줄지 않는다고 해요.</li>
              <li>설정 → <b>계정 상태</b>에서 ‘추천 가능’인지 가끔 확인해 주세요. 막혔으면 거기서 이의 신청을 할 수 있어요.</li>
            </ul>
          </details>
          <label className="check small">
            <input type="checkbox" checked={trial} onChange={(e) => setTrial(e.target.checked)} disabled={Boolean(running)} /> 체험용 릴스로 올리기 — 팔로워가 아닌 사람에게 먼저 보여 주고, 반응이 좋으면 인스타그램 앱에서 전체 공개로 바꿔요 (첫 장면 시험용)
          </label>
          <div className="row">
            <button className="btn primary" disabled={busy || Boolean(running) || !caption.trim() || instagramCaptionChecks(caption).some((c) => c.level === 'error')} onClick={() => publish()}>
              인스타그램에 올리기
            </button>
            {cards >= 2 && (
              <button className="btn" disabled={busy || Boolean(running) || !caption.trim() || instagramCaptionChecks(caption).some((c) => c.level === 'error')} onClick={() => publish(false, 'carousel')} title="영상과 따로, 넘겨 보는 레시피 카드 게시물로 올려요 (같은 설명 글)">
                레시피 카드 {cards}장 올리기
              </button>
            )}
            {job && (
              <span className={`badge${job.status === 'failed' ? ' error' : ''}`}>
                {STEP[job.status]}
                {running ? '…' : ''}
              </span>
            )}
          </div>
          {job?.status === 'failed' && <div className="issue error">{job.message}</div>}
          {job?.note && <div className="issue warning small">{job.note}</div>}
          {job?.status === 'published' && job.trial && <div className="muted small">체험용 릴스예요. 인스타그램 앱의 릴스 → 체험용에서 반응을 보고 전체 공개로 바꿀 수 있어요.</div>}
          {job?.status === 'published' && job.permalink && (
            <a href={job.permalink} target="_blank" rel="noreferrer">
              올린 릴스 보기
            </a>
          )}
          {running && <div className="muted small">{job.message}. 화면을 닫아도 서버에서 계속 진행돼요.</div>}
          {running && <ConnectionNote failures={failures} />}
        </>
      )}
    </div>
  );
};

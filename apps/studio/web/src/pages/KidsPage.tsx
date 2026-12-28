import React, { useCallback, useEffect, useState } from 'react';
import { useApp } from '../App.tsx';
import { whenKst } from '../autoApi.ts';
import { SPEAKER, kidsApi, splitRuns, type KidOverview, type KidRun, type KidStory } from '../kidsApi.ts';

/**
 * 아기 영상 (#/kids): 동생·오빠가 나오는 자동 제작 영상을 보고 내려받는다.
 * 보기만 한다. 제작은 무료 크레딧을 쓰므로 여기서 시작하지 않고, 스튜디오 승인·게시 흐름과도 이어지지 않는다.
 */
export const KidsPage: React.FC = () => {
  const { run } = useApp();
  const [data, setData] = useState<KidOverview | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(() => {
    setFailed(false);
    void run(kidsApi.overview).then((r) => (r ? setData(r) : setFailed(true)));
  }, [run]);
  useEffect(load, [load]);

  const made = data?.stories.filter((s) => s.runs.length > 0) ?? [];
  const waiting = data?.stories.filter((s) => s.runs.length === 0) ?? [];

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>아기 영상</h1>
          <div className="lead">동생과 오빠가 나오는 영상을 보고 내려받아요. 아직 승인 전인 영상이라, 올리기 전에 끝까지 한 번 봐 주세요.</div>
        </div>
        <div className="spacer" />
        <button className="btn" onClick={load}>새로고침</button>
      </div>

      {failed && !data ? (
        <div className="card empty">
          <h2>아기 영상을 불러오지 못했어요</h2>
          <div>인터넷 연결을 확인하고 다시 불러와 주세요.</div>
          <button className="btn primary" onClick={load}>다시 불러오기</button>
        </div>
      ) : !data ? (
        <div className="loading">아기 영상을 불러오는 중…</div>
      ) : (
        <div className="stack">
          {!data.connected && <div className="issue warning">영상 저장소가 연결되지 않아 이야기만 보여요. 클라우드 스튜디오에서 열면 영상이 나와요.</div>}
          {made.length > 0 && <div className="issue info">인스타그램에 올릴 때는 ‘AI로 만든 영상’ 표시를 꼭 켜 주세요. 진짜 아이처럼 보이는 영상이에요.</div>}
          {made.map((s) => (
            <StoryCard key={s.id} story={s} />
          ))}
          {waiting.length > 0 && (
            <section className="group" aria-label="아직 안 만든 이야기">
              <h2 className="group-title">
                아직 안 만든 이야기 <span className="count">{waiting.length}</span>
              </h2>
              <div className="stack">
                {waiting.map((s) => (
                  <StoryCard key={s.id} story={s} />
                ))}
              </div>
            </section>
          )}
        </div>
      )}
    </div>
  );
};

const StoryCard: React.FC<{ story: KidStory }> = ({ story }) => {
  const { latest, preview, older } = splitRuns(story.runs);
  return (
    <section className="card stack" aria-label={story.title}>
      <div className="card-head">
        <h2>{story.title}</h2>
        <span className="muted">{story.dishName}</span>
      </div>
      <div className="kid-main">
        {latest && <RunVideos run={latest} />}
        <div className="stack">
          {story.topic && <div>{story.topic}</div>}
          <ol className="kid-lines" aria-label="대사">
            {story.lines.map((l, i) => (
              <li key={i}>
                {l.speaker && <span className={`kid-who ${l.speaker}`}>{SPEAKER[l.speaker]}</span>}
                <span>{l.line}</span>
              </li>
            ))}
          </ol>
          {latest && <div className="small muted">대사는 지금 이야기 기준이에요. 예전에 만든 영상과 다를 수 있어요.</div>}
        </div>
      </div>
      {preview && (
        <details open={!latest}>
          <summary>다음 판 첫 그림 미리보기 ({whenKst(preview.madeAt)})</summary>
          <Frames run={preview} title={story.title} />
        </details>
      )}
      {latest && latest.frames.length > 0 && (
        <details>
          <summary>장면별 첫 그림 {latest.frames.length}장</summary>
          <Frames run={latest} title={story.title} />
        </details>
      )}
      <details>
        <summary>레시피</summary>
        <div className="kid-recipe">
          <ul>
            {story.ingredients.map((i, n) => (
              <li key={n}>{[i.name, i.amount].filter(Boolean).join(' ')}</li>
            ))}
          </ul>
          <ol>
            {story.steps.map((t, n) => (
              <li key={n}>{t}</li>
            ))}
          </ol>
        </div>
      </details>
      {older.length > 0 && (
        <details>
          <summary>예전 판 {older.length}개</summary>
          <div className="kid-older">
            {older.map((r) => (
              <RunVideos key={r.id} run={r} />
            ))}
          </div>
        </details>
      )}
    </section>
  );
};

const RunVideos: React.FC<{ run: KidRun }> = ({ run }) => (
  <div className="kid-run">
    {run.videos.map((v) => (
      <div key={v.url} className="stack" style={{ gap: 8 }}>
        <video className="kid-video" src={v.url} poster={run.frames[0]} controls playsInline preload="none" />
        <a className="btn small" href={`${v.url}?download`} download>
          {v.silent ? '말 없는 영상 내려받기' : '영상 내려받기'}
        </a>
      </div>
    ))}
    <div className="small muted num">
      {[whenKst(run.madeAt), run.seconds !== null && `${Math.round(run.seconds)}초`, run.costUsd !== null && `크레딧 약 $${run.costUsd.toFixed(2)}`].filter(Boolean).join(' · ')}
    </div>
    {run.warnings.length > 0 && (
      <details className="small">
        <summary>자동 검사가 짚은 곳 {run.warnings.length}개</summary>
        <ul className="kid-warnings">
          {run.warnings.map((w, i) => (
            <li key={i}>{w}</li>
          ))}
        </ul>
      </details>
    )}
  </div>
);

const Frames: React.FC<{ run: KidRun; title: string }> = ({ run, title }) => (
  <div className="kid-frames">
    {run.frames.map((f, i) => (
      <a key={f} href={f} target="_blank" rel="noreferrer">
        <img src={f} alt={`${title} ${i + 1}번째 장면 첫 그림`} loading="lazy" />
      </a>
    ))}
  </div>
);

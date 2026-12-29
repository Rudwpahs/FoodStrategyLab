import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useApp } from '../App.tsx';
import { whenKst } from '../autoApi.ts';
import { KidPostSetup, KidPostSheet } from '../components/KidPosting.tsx';
import { Sheet } from '../components/Sheet.tsx';
import { MAKE_MODES, SPEAKER, jobText, kidsApi, makeChoices, splitRuns, type KidMakeMode, type KidMakeStatus, type KidOverview, type KidPostOverview, type KidRun, type KidStory } from '../kidsApi.ts';

/**
 * 아기 영상 (#/kids): 동생·오빠가 나오는 자동 제작 영상을 만들고, 보고, 승인해서 인스타그램에 올린다.
 * 무료 크레딧을 쓰는 만들기와 실제 계정에 올리기는 확인창을 거친다.
 */
export const KidsPage: React.FC = () => {
  const { run } = useApp();
  const [data, setData] = useState<KidOverview | null>(null);
  const [failed, setFailed] = useState(false);
  const [make, setMake] = useState<KidMakeStatus | null>(null);
  const [choosing, setChoosing] = useState<KidStory | null>(null);

  const [posts, setPosts] = useState<KidPostOverview | null>(null);
  const [posting, setPosting] = useState<{ story: KidStory; run: KidRun; url: string } | null>(null);

  const loadPosts = useCallback(() => kidsApi.posts().then(setPosts, () => undefined), []);
  const loadMake = useCallback(() => kidsApi.makeStatus().then(setMake, () => undefined), []);
  const load = useCallback(() => {
    setFailed(false);
    void run(kidsApi.overview).then((r) => (r ? setData(r) : setFailed(true)));
    void loadMake();
    void loadPosts();
  }, [run, loadMake, loadPosts]);
  useEffect(load, [load]);

  // 올리거나 시험하는 동안 5초마다 상태를 본다
  const sending = Boolean(posts?.rehearsing || posts?.posts.some((p) => p.status === 'posting'));
  useEffect(() => {
    if (!sending) return;
    const poll = setInterval(() => void loadPosts(), 5_000);
    return () => clearInterval(poll);
  }, [sending, loadPosts]);

  // 만드는 동안 20초마다 상태를 본다
  const active = Boolean(make?.active);
  useEffect(() => {
    if (!active) return;
    const poll = setInterval(() => void loadMake(), 20_000);
    return () => clearInterval(poll);
  }, [active, loadMake]);
  // 끝나면 목록을 새로 읽는다. 저장소 새로고침이 1분 간격이라 조금 뒤에 한 번 더
  const wasActive = useRef(false);
  useEffect(() => {
    const ended = wasActive.current && !active;
    wasActive.current = active;
    if (!ended) return;
    load();
    const again = setTimeout(load, 75_000);
    return () => clearTimeout(again);
  }, [active, load]);

  const titles = Object.fromEntries((data?.stories ?? []).map((s) => [s.id, s.title]));
  const stop = async () => {
    if (!make?.active || !confirm('만들기를 멈출까요? 그때까지 쓴 크레딧은 돌아오지 않아요.')) return;
    await run(() => kidsApi.cancel(make.active!.id), '멈추라고 했어요. 1분쯤 걸려요');
    void loadMake();
  };

  const made = data?.stories.filter((s) => s.runs.length > 0) ?? [];
  const sampleRun = data?.stories.map((s) => splitRuns(s.runs).latest).find((r) => r !== null);
  const sample = sampleRun ? { run: sampleRun.id, url: sampleRun.videos[0]!.url } : null;
  const openPost = (story: KidStory): OnPost => (posts?.canApprove ? (r, url) => setPosting({ story, run: r, url }) : null);
  const waiting = data?.stories.filter((s) => s.runs.length === 0) ?? [];

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>아기 영상</h1>
          <div className="lead">동생과 오빠가 나오는 영상을 만들고, 끝까지 본 뒤 승인하면 인스타그램에 올려요.</div>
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
          {make?.problem && <div className="issue warning">{make.problem}</div>}
          {make?.active ? (
            <div className="issue info row" role="status">
              <span style={{ flex: '1 1 200px' }}>
                <b>{jobText(make.active, titles)}</b>
                <br />
                {whenKst(make.active.startedAt)} 시작. 앱을 닫아도 계속 만들어요.
              </span>
              {make.active.id > 0 && <button className="btn small" onClick={() => void stop()}>멈추기</button>}
            </div>
          ) : (
            make?.last && ['no-credit', 'failed', 'canceled'].includes(make.last.state) && (
              <div className={`issue ${make.last.state === 'canceled' ? 'info' : 'warning'}`}>
                {jobText(make.last, titles)}. ({whenKst(make.last.startedAt)})
              </div>
            )
          )}
          {posts && <KidPostSetup posts={posts} sample={sample} onChange={() => void loadPosts()} />}
          {made.length > 0 && (
            <div className="issue info">
              진짜 아이처럼 보이지만 AI로 만든 영상이에요. 여기서 올리면 ‘AI 정보’ 표시가 붙어요. 내려받아 직접 올릴 때는 표시를 꼭 켜 주세요. 인스타그램 프로필 편집에서 ‘AI 생성 프로필’ 표시도 한 번 켜 주세요. 표시가 없으면 새로운 사람에게 추천되지 않을 수 있어요.
            </div>
          )}
          {made.map((s) => (
            <StoryCard key={s.id} story={s} busy={Boolean(make?.active)} onMake={() => setChoosing(s)} onPost={openPost(s)} />
          ))}
          {waiting.length > 0 && (
            <section className="group" aria-label="아직 안 만든 이야기">
              <h2 className="group-title">
                아직 안 만든 이야기 <span className="count">{waiting.length}</span>
              </h2>
              <div className="stack">
                {waiting.map((s) => (
                  <StoryCard key={s.id} story={s} busy={Boolean(make?.active)} onMake={() => setChoosing(s)} onPost={openPost(s)} />
                ))}
              </div>
            </section>
          )}
        </div>
      )}
      {posting && posts && (
        <KidPostSheet
          story={posting.story}
          kidRun={posting.run}
          url={posting.url}
          posts={posts}
          onClose={() => setPosting(null)}
          onDone={() => {
            setPosting(null);
            void loadPosts();
            scrollTo({ top: 0 }); // 예약 목록은 맨 위에 있다
          }}
        />
      )}
      {choosing && (
        <MakeSheet
          story={choosing}
          configured={make?.configured ?? null}
          onClose={() => setChoosing(null)}
          onStarted={() => {
            setChoosing(null);
            void loadMake();
            scrollTo({ top: 0 }); // 진행 상황은 맨 위에 있다
          }}
        />
      )}
    </div>
  );
};

/** GitHub 열쇠 만들기 화면 (이름·기한·권한이 채워져 열린다. 저장소는 직접 고른다) */
const TOKEN_URL = 'https://github.com/settings/personal-access-tokens/new?name=matlab-kids&description=Kids+video+button&expires_in=366&actions=write';

const MakeSheet: React.FC<{ story: KidStory; configured: boolean | null; onClose: () => void; onStarted: () => void }> = ({ story, configured, onClose, onStarted }) => {
  const { run } = useApp();
  const choices = makeChoices(splitRuns(story.runs).preview !== null);
  const [mode, setMode] = useState<KidMakeMode>(choices[0]!);
  const [busy, setBusy] = useState(false);
  const start = async () => {
    setBusy(true);
    const job = await run(() => kidsApi.make(story.id, mode), '만들기를 시작했어요');
    setBusy(false);
    if (job) onStarted();
  };
  return (
    <Sheet title={`${story.title} 만들기`} onClose={onClose} busy={busy}>
      {configured === null ? (
        <div>만들 수 있는지 확인하지 못했어요. 창을 닫고 새로고침해 주세요.</div>
      ) : !configured ? (
        <div className="stack small">
          <div>처음 한 번만 열쇠를 넣으면 이 버튼으로 만들 수 있어요. 열쇠는 비밀번호와 같으니 채팅이나 다른 곳에 붙여 넣지 마세요.</div>
          <ol className="kid-steps">
            <li>
              <a href={TOKEN_URL} target="_blank" rel="noreferrer">GitHub 열쇠 만들기</a>를 열어요. 이름과 권한은 채워져 있어요.
            </li>
            <li>Repository access에서 <b>Only select repositories</b>를 누르고 <b>FoodStrategyLab</b>을 골라요.</li>
            <li>맨 아래 <b>Generate token</b>을 누르고 나온 열쇠를 복사해요.</li>
            <li>
              <a href="https://modal.com/secrets" target="_blank" rel="noreferrer">Modal의 Secrets</a>에서 <b>KIDS_GITHUB_TOKEN</b> 묶음을 고쳐요. 안의 이름도 <b>KIDS_GITHUB_TOKEN</b>, 값은 복사한 열쇠예요.
            </li>
            <li>스튜디오를 20분쯤 닫아 두었다가 다시 열면 적용돼요.</li>
          </ol>
        </div>
      ) : (
        <>
          <fieldset className="kid-modes" disabled={busy}>
            <legend className="sr-only">무엇을 만들까요?</legend>
            {choices.map((m, i) => (
              <label key={m} className={m === mode ? 'on' : ''}>
                <input type="radio" name="kid-mode" checked={m === mode} onChange={() => setMode(m)} />
                <span>
                  <b>{MAKE_MODES[m].label}</b>
                  {i === 0 && <span className="badge approved">추천</span>}
                  <span className="small muted">{MAKE_MODES[m].detail}</span>
                </span>
              </label>
            ))}
          </fieldset>
          <div className="small muted">시작하기 전에 이번 달 무료 크레딧을 확인하고, 모자라면 만들지 않아요.</div>
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button className="btn primary" onClick={() => void start()} disabled={busy}>{busy ? '시작하는 중…' : '크레딧 쓰고 만들기'}</button>
          </div>
        </>
      )}
    </Sheet>
  );
};

type OnPost = ((run: KidRun, url: string) => void) | null;

const StoryCard: React.FC<{ story: KidStory; busy: boolean; onMake: () => void; onPost: OnPost }> = ({ story, busy, onMake, onPost }) => {
  const { latest, preview, older } = splitRuns(story.runs);
  return (
    <section className="card stack" aria-label={story.title}>
      <div className="card-head">
        <h2>{story.title}</h2>
        <span className="muted">{story.dishName}</span>
        <div className="spacer" />
        <button className="btn small" onClick={onMake} disabled={busy}>{latest ? '새로 만들기' : '영상 만들기'}</button>
      </div>
      <div className="kid-main">
        {latest && <RunVideos run={latest} onPost={onPost} />}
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
              <RunVideos key={r.id} run={r} onPost={onPost} />
            ))}
          </div>
        </details>
      )}
    </section>
  );
};

const RunVideos: React.FC<{ run: KidRun; onPost: OnPost }> = ({ run, onPost }) => (
  <div className="kid-run">
    {run.videos.map((v) => (
      <div key={v.url} className="stack" style={{ gap: 8 }}>
        <video className="kid-video" src={v.url} poster={run.frames[0]} controls playsInline preload="none" />
        {onPost && <button className="btn small primary" onClick={() => onPost(run, v.url)}>인스타그램에 올리기</button>}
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

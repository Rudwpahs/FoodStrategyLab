import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { BRAND } from '@mat-lab/recipe-core';
import { api, type AuthState, type Meta } from './api.ts';
import { LoginPage } from './pages/LoginPage.tsx';
import { CharacterPage } from './pages/CharacterPage.tsx';
import { AccountPage } from './pages/AccountPage.tsx';
import { AutoPage } from './pages/AutoPage.tsx';
import { NewProjectPage } from './pages/NewProjectPage.tsx';
import { ProjectList } from './pages/ProjectList.tsx';
import { ProjectPage } from './pages/ProjectPage.tsx';
import { AuditPage } from './pages/AuditPage.tsx';
import { PlanPage } from './pages/PlanPage.tsx';
import { KidsPage } from './pages/KidsPage.tsx';
import { LogoMark } from './components/LogoMark.tsx';

type Toast = { text: string; error?: boolean } | null;
interface Ctx {
  notify: (text: string, error?: boolean) => void;
  /** 비동기 작업을 실행하고 오류를 알림으로 보여준다 */
  run: <T>(fn: () => Promise<T>, success?: string) => Promise<T | undefined>;
  meta: Meta | null;
  /** 로그인한 사람 (이 컴퓨터 전용 모드면 null) */
  user: AuthState['user'];
  /** 연구자 계정이 정해졌는지 */
  researcherSet: boolean;
  /** 로그인 정보 다시 읽기 */
  checkAuth: () => void;
}
const AppContext = createContext<Ctx>(null as unknown as Ctx);
export const useApp = () => useContext(AppContext);

function useHash() {
  const [hash, setHash] = useState(location.hash || '#/');
  useEffect(() => {
    const on = () => setHash(location.hash || '#/');
    addEventListener('hashchange', on);
    return () => removeEventListener('hashchange', on);
  }, []);
  return hash;
}

export function navigate(to: string) {
  location.hash = to;
}

export const App: React.FC = () => {
  const hash = useHash();
  const [toast, setToast] = useState<Toast>(null);
  const [meta, setMeta] = useState<Meta | null>(null);
  const [auth, setAuth] = useState<AuthState | null>(null);
  // 로그인 확인 요청 자체가 실패했을 때(연결 끊김·서버 깨어나는 중): 로그인 화면으로 착각시키지 않는다
  const [authError, setAuthError] = useState('');
  const checkAuth = useCallback(
    () =>
      api.me().then(
        (a) => {
          setAuth(a);
          setAuthError('');
        },
        (e: Error) => setAuthError(e.message),
      ),
    [],
  );
  useEffect(() => {
    checkAuth();
    const on = () => checkAuth();
    addEventListener('matlab:logged-out', on);
    return () => removeEventListener('matlab:logged-out', on);
  }, [checkAuth]);

  const notify = useCallback((text: string, error = false) => {
    setToast({ text, error });
    setTimeout(() => setToast((t) => (t?.text === text ? null : t)), error ? 6000 : 2600);
  }, []);

  const run = useCallback(
    async <T,>(fn: () => Promise<T>, success?: string) => {
      try {
        const r = await fn();
        if (success) notify(success);
        return r;
      } catch (e) {
        notify((e as Error).message, true);
        return undefined;
      }
    },
    [notify],
  );

  useEffect(() => {
    // 실패하면 meta가 비어 있고, 화면은 '모름'으로 다룬다 (목소리 엔진이 없다고 단정하지 않음)
    if (auth?.allowed) api.meta().then(setMeta).catch(() => undefined);
  }, [auth?.allowed]);

  if (authError && !auth?.allowed) {
    return (
      <div className="loading stack" style={{ alignItems: 'center' }}>
        <div>스튜디오에 연결하지 못했어요.</div>
        <div className="small">{authError}</div>
        <button className="btn primary" onClick={() => void checkAuth()}>
          다시 시도
        </button>
      </div>
    );
  }
  if (!auth) return <div className="loading">스튜디오를 여는 중…</div>;
  if (!auth.allowed) return <LoginPage auth={auth} onLoggedIn={checkAuth} />;

  const project = hash.match(/^#\/p\/(\d+)/);
  let page: React.ReactNode;
  if (project) page = <ProjectPage key={project[1]} id={Number(project[1])} />;
  else if (hash.startsWith('#/new')) page = <NewProjectPage />;
  else if (hash.startsWith('#/character')) page = <CharacterPage />;
  else if (hash.startsWith('#/account')) page = <AccountPage />;
  else if (hash.startsWith('#/audit')) page = <AuditPage />;
  else if (hash.startsWith('#/auto')) page = <AutoPage />;
  else if (hash.startsWith('#/plan')) page = <PlanPage />;
  else if (hash.startsWith('#/kids')) page = <KidsPage />;
  else page = <ProjectList />;

  const tab = hash.startsWith('#/new') ? 'new' : hash.startsWith('#/character') ? 'character' : hash.startsWith('#/account') ? 'account' : hash.startsWith('#/audit') ? 'audit' : hash.startsWith('#/plan') ? 'plan' : hash.startsWith('#/kids') ? 'kids' : 'list';
  // 콘텐츠 한 편을 연 동안 '콘텐츠'는 지금 화면(page)이 아니라 지금 있는 묶음(true)
  const listCurrent = tab === 'list' ? (project ? 'true' : 'page') : undefined;
  const logout = async () => {
    await api.logout().catch(() => undefined);
    checkAuth();
  };

  return (
    <AppContext.Provider value={{ notify, run, meta, user: auth.user, researcherSet: auth.researcherSet !== false, checkAuth }}>
      <header className="topbar">
        <a className="brand" href="#/" aria-label={`${BRAND.labName} 스튜디오 처음 화면`}>
          <LogoMark size={32} />
          <span>{BRAND.labName} 스튜디오</span>
        </a>
        <nav aria-label="주요 메뉴">
          <a href="#/" className={tab === 'list' ? 'active' : ''} aria-current={listCurrent}>콘텐츠</a>
          <a href="#/kids" className={tab === 'kids' ? 'active' : ''} aria-current={tab === 'kids' ? 'page' : undefined}>아기 영상</a>
          <a href="#/plan" className={tab === 'plan' ? 'active' : ''} aria-current={tab === 'plan' ? 'page' : undefined}>계획</a>
          <a href="#/new" className={tab === 'new' ? 'active' : ''} aria-current={tab === 'new' ? 'page' : undefined}>새로 만들기</a>
          <a href="#/character" className={tab === 'character' ? 'active' : ''} aria-current={tab === 'character' ? 'page' : undefined}>맛조수·목소리</a>
          <a href="#/audit" className={tab === 'audit' ? 'active' : ''} aria-current={tab === 'audit' ? 'page' : undefined}>계정 진단</a>
        </nav>
        {auth.user && (
          <div className="who">
            {/* 계정(비밀번호 바꾸기·도우미 계정·연구자 계정)은 휴대폰에서도 보이게 이름 옆 버튼으로 */}
            <a className={`btn small ghost${tab === 'account' ? ' active' : ''}`} href="#/account" aria-current={tab === 'account' ? 'page' : undefined}>
              <span className="hide-mobile">{auth.user.displayName} · </span>계정
            </a>
            <button className="btn small ghost" onClick={logout}>로그아웃</button>
          </div>
        )}
      </header>
      <main>{page}</main>
      <nav className="tabbar" aria-label="주요 메뉴">
        <a href="#/" className={tab === 'list' ? 'active' : ''} aria-current={listCurrent}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden><rect x="4" y="4" width="16" height="16" rx="3" /><path d="M8 9h8M8 13h8M8 17h5" /></svg>
          콘텐츠
        </a>
        <a href="#/kids" className={tab === 'kids' ? 'active' : ''} aria-current={tab === 'kids' ? 'page' : undefined}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden><circle cx="12" cy="13" r="8" /><path d="M12 5c0-2 2-2.5 3-1.5M9 12h.01M15 12h.01M9.5 16c1.5 1.3 3.5 1.3 5 0" /></svg>
          아기 영상
        </a>
        <a href="#/plan" className={tab === 'plan' ? 'active' : ''} aria-current={tab === 'plan' ? 'page' : undefined}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden><rect x="4" y="5" width="16" height="15" rx="3" /><path d="M4 10h16M9 3v4M15 3v4M8 14h3M8 17h6" /></svg>
          계획
        </a>
        <a href="#/new" className={`make ${tab === 'new' ? 'active' : ''}`} aria-current={tab === 'new' ? 'page' : undefined}>
          <span className="bubble"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden><path d="M12 6v12M6 12h12" /></svg></span>
          새로 만들기
        </a>
        <a href="#/character" className={tab === 'character' ? 'active' : ''} aria-current={tab === 'character' ? 'page' : undefined}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden><path d="M9 3h6M10 3v5l-5 10a2 2 0 0 0 1.8 3h10.4a2 2 0 0 0 1.8-3L14 8V3" /><path d="M7.5 15h9" /></svg>
          맛조수
        </a>
        <a href="#/audit" className={tab === 'audit' ? 'active' : ''} aria-current={tab === 'audit' ? 'page' : undefined}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden><path d="M4 20V10M10 20V4M16 20v-7M22 20H2" /></svg>
          계정 진단
        </a>
      </nav>
      <div aria-live="polite" role="status">
        {toast && <div className={`toast ${toast.error ? 'error' : ''}`}>{toast.text}</div>}
      </div>
    </AppContext.Provider>
  );
};

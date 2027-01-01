# AGENTS.md — 이희재의 맛 연구소 스튜디오

코딩 에이전트(Codex, Claude Code 등)가 이 저장소에서 일할 때 지킬 규칙이다. 현재 인계 작업은 [docs/handoff/CODEX_LOCAL_HANDOFF.md](docs/handoff/CODEX_LOCAL_HANDOFF.md)에 있다.

## 프로젝트 한 줄

요리 연구자(조리기능장 이희재)의 레시피로 AI 캐릭터 '맛조수'가 진행하는 세로 숏폼(MP4)과 네이버 블로그 원고를 만들고, 연구자 검수·승인 뒤 게시를 기록하는 웹 스튜디오. 최종 사용자는 웹(휴대폰)만 쓴다.

## 구조

| 경로 | 역할 |
| --- | --- |
| `packages/recipe-core` | 규칙·순수 함수: 레시피 모델, 원본 대조(`fidelity.ts`), 훅 15종(`hooks.ts`), 연출 6종(`styles.ts`), 후보 5개(`candidates.ts`), AI 이야기 대본 프롬프트·검사(`generator/story.ts`), 웃음 형식 7가지·돌려쓰기(10편 중 3~4편, `generator/humor.ts`) |
| `packages/video` | Remotion + Three.js 렌더: 3D 무대 5곳(주방·시장·식탁·찬장·연구실, `three/places.ts`·`Sets.tsx`)·맛조수·음식(`foodShapes.ts`, 만화풍 재질 `toon.ts`), 실제 촬영 영상 모드(`realFootage.ts`·`clipSound.ts`·`components/Narrator.tsx`, 촬영 목록은 recipe-core `shotList.ts`), 자막, 자막 강조·줄 나누기(`captionStyle.ts`), 자막 어절 시간을 받아쓰기·실제 쉼에 맞추기(`wordAlign.ts`), 입 모양을 목소리 크기에 맞추기(`lipSync.ts`)·한글 발음(모음·ㅁㅂㅍ)에 맞춘 입 모양 7가지(`visemes.ts`, 확인 도구 `tools/content-lab/visemeframes.ts`), 농담 장면 2D 그림 17가지(`gags/`, 진지한 엉뚱 가이드 14 + 글자 그대로 3: 우체통·부채·재우기), 사연 편지 카드(`SceneCard` `LetterCard`), 효과음(`sfx.ts`), 배경 음악·더킹(`music.ts`, CC0 곡은 `assets/bgm`), 렌더러(`render.ts`), 완성 영상 자동 품질 검사(`qa.ts`: 대사 잘림·무음·검은 화면·받아쓰기 대조) |
| `packages/publishing` | 블로그(자동·전문가 답변형), SNS 문구, 일관성 검사, 문체 점검(AI 티: im-not-ai 규칙, `aiTells.ts`), im-not-ai 윤문 룰북·요청문·게이트(`imNotAi/`), ZIP |
| `apps/studio/server` | Express 5 + node:sqlite: API, 로그인(`auth.ts`), 제작 파이프라인(`pipeline.ts`), VoiceStudio 연동(`voicestudio.ts`, `tts.ts`), 레시피 읽기(`recipeReader.ts`)·AI 티 다듬기(`humanize.ts`)·AI 이야기 대본(`storyWriter.ts`)·쉬운 말 수정 요청(`scriptReviser.ts`)·계정 진단(`audit.ts`, `auditSummary.ts`) (Claude API·월 한도 공유), 주간 계획·승인 대기열(`planSlots.ts`, `planApi.ts`), 예약 게시·댓글 답장(`autoPilot.ts`, `commentRules.ts`, 기본 꺼짐), 아기 영상 보기(`kidVideos.ts`, 읽기 전용: 제작 저장소 `kidlab-outputs`를 `KIDS_DIR`로 본다)·만들기 버튼(`kidMake.ts`: GitHub 작업을 대신 시작, 예산 확인은 그 작업 안에서)·인스타그램 올리기(`kidPosts.ts`: 사람이 보고 승인한 영상만, AI 표시가 거절되면 올리지 않음, 예약은 `autoPilot.ts`와 함께 돎. 잠든 서버는 `deploy/modal/app.py`의 `wake_for_post`가 `next-post.json`을 보고 깨움) |
| `apps/studio/web` | React 19 화면 (Vite) |
| `apps/android` | 스튜디오를 여는 안드로이드 WebView 앱 |
| `deploy/modal/` | 기본 배포: Modal 클라우드(`app.py` 웹+GPU 목소리, `voice_proxy.py`), `.github/workflows/modal-deploy.yml`, 안내 `docs/MODAL_SETUP.md` |
| `deploy/oracle/install.sh` | 대안: 오라클(Ubuntu) 한 번에 설치 |
| `docs/brand` | 브랜드 색·로고·보고서 받는 방식. 보고서나 정리 페이지를 만들 때 따른다 |
| `tools/kid-lab` | 아기 영상 자동 제작(`produce.py`, 다시 만들기 규칙 `take_plan.py`, GitHub 작업 `kid-produce.yml`), 이야기 `stories/*.json`. 완성본은 스튜디오 [아기 영상] 화면(`#/kids`)에 보이고, 거기서 만들기도 시작한다. 작업 제목·단계 이름은 `kidMake.ts`가 읽으니 함께 바꾼다 |
| `tools/content-lab`, `tools/setup` | 파일럿 렌더·검증 도구, 서버 목소리 자동 준비 |

## 명령

```
npm ci            # 설치 (Node 22.13 이상)
npm test          # Vitest 전체 (현재 898개 통과, 화면 로직 테스트는 apps/studio/web/src/*.test.ts)
npm run typecheck # tsc (tools 포함)
npm run dev       # 개발 서버 http://localhost:5178
npm run start     # 화면 묶음을 만든 뒤 빠른 실행 모드
npm run user:add -- 아이디 이름   # 로그인 계정 (비밀번호는 입력창에서). --researcher를 붙이면 연구자 계정
npm run e2e       # E2E: 시험 서버(가짜 렌더러·가짜 Claude)를 띄워 휴대폰·PC 화면으로 전체 흐름 (CI·배포 전에도 돎)
npm run e2e:live  # 배포된 실제 서버 읽기 점검 (배포 뒤 자동)
npm run e2e:render # 진짜 렌더 1개 (10~30분, 영상 패키지를 바꾼 뒤 손으로)
```

변경 후에는 `npm test`와 `npm run typecheck`가 통과해야 한다. 화면·서버 흐름을 바꿨으면 `npm run e2e`도 (계획서: `docs/testing/E2E_PLAN.md`).

- 클라우드(Modal) 설정은 두 묶음이다: `matlab-studio`(GitHub 비밀값에서 배포 때마다 다시 씀)와 `matlab-settings`(사람이 Modal 화면에서 고침, 배포가 덮어쓰지 않음). `docs/MODAL_SETUP.md` 참고.
- 계정: 연구자 계정이 하나라도 있으면 승인은 연구자 계정만 한다. 클라우드에서는 화면의 [계정]에서 계정 추가·비밀번호 변경, 로그인 화면에서 설정 코드로 비밀번호 재설정.

## 반드시 지킬 원칙 (코드와 테스트로 강제됨 — 약하게 만들지 말 것)

1. **원본 레시피의 재료·분량·순서는 AI·엔진이 바꾸지 않는다.** 재료·순서 카드는 원본에서만 만든다. 원본에 없는 분량이 대본에 있으면 승인할 수 없다.
2. **승인은 대본 버전에 묶인다.** 대본·원본·훅을 바꾸면 새 버전이 되고 승인이 풀린다. 내보내기(ZIP)·게시 기록은 승인된 최신 버전의 영상만 가능하다.
3. **"검토/검증" 문구는 이희재가 승인한 결과물에만.** 승인 전 영상은 상태 문구 없이(`cleanDraft`) 만든다. 연구자 이름은 연구자 계정이 승인했을 때만 쓰고(`creditedReviewer`), 승인자 표시 이름은 공개 문구에 쓰지 않는다.
4. **연구자의 실제 경험은 연구자 답변 원문만 쓴다.** 블로그에 경험을 지어 넣지 않는다. 답이 없으면 "답변 대기"로 남긴다.
5. **비상업 라이선스 음성 모델(OmniVoice 등)은 쓰지 않는다.** VoxCPM2·MOSS-TTS-Nano 등 상업 이용 가능한 엔진만. 기본은 VoxCPM2 맛조수 목소리. 고를 수 있는 목소리도 모두 VoxCPM2이고 저장소의 기준 녹음으로 고정한다(`tools/setup/voices.json`, `voicePresets.ts`, 출처 `tools/setup/README.md`). 기준 녹음 문장은 평서문으로 끝난다(질문으로 끝나면 대사 끝도 올라감). 녹음을 바꾸면 목소리 이름 지문이 바뀌어 프로필·음성 캐시를 새로 만든다.
6. **비밀값(비밀번호·토큰·API 키)을 저장소·로그·채팅에 남기지 않는다.**

## 사용자 승인이 필요한 일 (먼저 묻기)

- 유료 API 사용, 실제 인스타그램 등 외부 계정 연결·게시, 인터넷 공개(터널 공개 주소 등), main 병합
- 작업은 브랜치에서 하고, main에는 사용자가 허락할 때만 합친다.

## 커밋

- 짧은 영어 제목 + 필요하면 본문. AI 모델 이름(제품명)을 커밋 메시지·주석·문서에 넣지 않는다. 예외: 코드가 실제로 부르는 API 모델 ID(가격표·기본값)와 커밋 끝의 필수 Co-Authored-By 줄.
- 사용자에게 보고할 때는 한국어로, 쉬운 말로.

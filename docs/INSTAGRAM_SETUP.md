# 인스타그램 공식 게시 연결

스튜디오의 [게시] 단계에서 승인된 릴스를 **버튼 한 번(+확인)**으로 어머니 인스타그램에 올리기 위한 설정입니다. Meta의 공식 방식(Instagram API with Instagram Login)만 씁니다. 비공식 자동화는 쓰지 않습니다.

- 근거: Meta 공식 문서 (2026-11-04 확인) — [Business Login for Instagram](https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/business-login), [Content Publishing](https://developers.facebook.com/docs/instagram-platform/content-publishing), [Meta 앱 만들기](https://developers.facebook.com/docs/instagram-platform/create-an-instagram-app)
- 비용: 없음 (Meta API는 무료). 계정당 24시간에 100건까지 게시 가능.
- 먼저 [Modal 배포](MODAL_SETUP.md)가 끝나 **스튜디오 주소**(`https://…modal.run`)가 있어야 합니다. Meta가 그 주소에서 영상을 내려받습니다.

## 1. 어머니 인스타그램을 프로페셔널 계정으로 (휴대폰 인스타그램 앱)

설정 → 계정 유형 및 도구 → **프로페셔널 계정으로 전환** → 크리에이터 또는 비즈니스. 계정은 **공개**여야 합니다.

## 2. Meta 개발자 앱 만들기 (PC 권장)

1. https://developers.facebook.com → 로그인 → **내 앱 → 앱 만들기**
2. 사용 사례에서 **기타(Other)** → 다음, 앱 유형은 **비즈니스(Business)** → 다음 (2026-12-29 공식 문서 기준)
3. 앱 이름(예: 맛 연구소 스튜디오), 연락 이메일 입력 → 만들기
4. 앱 대시보드에서 **Instagram** 제품 추가 → **API setup with Instagram login**

## 3. 스튜디오 주소 등록과 앱 정보 복사

**Instagram → API setup with Instagram login → 3. Set up Instagram business login → Business login settings**

1. **OAuth redirect URIs**에 아래 주소를 그대로 넣고 저장 (스튜디오 [게시] 화면에도 나옵니다):
   ```
   https://(스튜디오 주소)/api/instagram/callback
   ```
   끝에 `/`가 자동으로 붙으면 지우고 저장하세요. 한 글자라도 다르면 연결이 거절됩니다.
2. 같은 화면의 **Instagram App ID**와 **Instagram app secret**을 복사해 둡니다(페이스북 앱 ID와 다른 값입니다).

## 4. 어머니 계정을 앱에 추가 (테스터)

**App roles → Roles**(또는 Instagram → API setup with Instagram login의 계정 추가)에서 어머니 인스타그램 계정을 추가하고, 어머니 계정으로 로그인해 초대를 수락합니다.

> 앱 심사(App Review): 내가 소유하거나 관리하는 계정만 쓰면 **필요 없습니다** (Standard Access, [공식 표](https://developers.facebook.com/docs/instagram-platform/app-review), 2026-12-29 확인). 실제로 게시까지 되는지는 스튜디오 [아기 영상] 화면의 **올리기 시험**으로 확인하세요(게시하지 않고 직전에 멈춤). 연결이나 게시가 권한 오류로 막히면 앱 대시보드의 **App Review**에서 `instagram_business_basic`, `instagram_business_content_publish` 심사를 요청해야 합니다.

## 5. 앱 정보를 서버에 넣기

GitHub 저장소 → **Settings → Secrets and variables → Actions → New repository secret**

| 이름 | 값 |
| --- | --- |
| `INSTAGRAM_APP_ID` | Instagram App ID |
| `INSTAGRAM_APP_SECRET` | Instagram app secret |

그다음 **Actions → Deploy to Modal → Run workflow**로 다시 배포합니다(몇 분).
이 값은 채팅·메모에 붙여넣지 마세요. 서버는 앱 비밀값으로 토큰을 암호화해 저장합니다.

## 6. 스튜디오에서 연결

1. 스튜디오 → 콘텐츠 → [게시] → 인스타그램 릴스 → **인스타그램 계정 연결**
2. 인스타그램 로그인 화면에서 어머니 계정으로 로그인 → **콘텐츠 게시 허용**
3. "인스타그램 연결 완료" 화면이 나오면 스튜디오로 돌아와 **연결 확인**
4. 연결은 60일 동안 유지되고, 그 안에 스튜디오를 열면 자동으로 다시 60일 연장됩니다. 60일 넘게 쓰지 않으면 다시 연결하세요.

## 7. 올리기

승인된 최신 대본으로 만든 영상만 올릴 수 있습니다.

1. 설명 글(자동으로 채워짐)을 확인·수정 → **인스타그램에 올리기** → 확인 창에서 **확인**
2. 진행: 영상 보내는 중 → 인스타그램이 처리하는 중(보통 1~3분) → 게시 완료
3. 완료되면 게시 이력에 릴스 주소가 자동으로 기록됩니다. 성과 숫자는 하루 이틀 뒤 직접 적어 주세요.

안전장치:
- 같은 콘텐츠를 이미 올렸으면 한 번 더 확인해야 다시 올라갑니다.
- 게시 단계는 자동으로 다시 시도하지 않습니다(두 번 올라가는 것 방지). "처리가 오래 걸려요"가 나오면 인스타그램 앱에서 먼저 확인하세요.
- Meta가 영상을 내려받는 주소는 추측할 수 없는 임시 주소이며, 게시가 끝나거나 2시간이 지나면 닫힙니다.

## 8. (선택) 예약 게시 · 댓글 답장 — 스튜디오 [계정] → 자동 게시 · 댓글 답장 (`#/auto`)

둘 다 **처음에는 꺼져 있어요.** 켜면 스튜디오가 실제 인스타그램 계정에서 직접 올리고 답글을 달아요. 켤 때 확인창이 한 번 더 나오고, 연구자 계정이 있으면 연구자 계정만 켤 수 있어요. 켜기 전에 같은 화면의 **먼저 시험**으로 무엇이 일어날지 보세요(인스타그램에는 아무것도 보내지 않아요).

- **예약 게시**: 콘텐츠의 [게시] 화면에서 “예약 게시”로 날짜·시간을 고릅니다. 그 시각에 서버가 올리기 직전에 다시 확인해요 — 연구자가 승인한 **최신 대본**의 영상인지, 예약한 뒤 대본이 바뀌지 않았는지, 설명 글에 원본에 없는 분량이 없는지, 이미 올린 콘텐츠가 아닌지. 하나라도 안 맞으면 올리지 않고 이유를 남겨요. 주간 계획에서 승인된 칸도 같은 방식으로 올라가요.
  - 인스타그램 게시 한도: 계정당 24시간에 API 게시 50건(문서에 따라 100건). 스튜디오는 올리기 전에 실제 남은 한도(`content_publishing_limit`)를 읽고, 다 썼으면 한 시간씩 미뤄요. 스튜디오 자체 하루 최대(기본 3건)도 있어요.
  - 서버는 20분 동안 요청이 없으면 잠들지만, 작은 예약 작업(`deploy/modal/app.py`의 `wake_for_post`, 10분마다)이 다음 게시 시각을 보고 깨웁니다. 몇 분 늦을 수 있어요. 6시간 넘게 지난 예약은 늦게 올리지 않고 ‘실패’로 남겨요.
- **댓글 답장**: 단어(예: 레시피) → 공개 답글 + DM 문구·링크를 사람이 직접 적어 둡니다(AI가 쓰지 않아요). 켠 뒤에 달린 새 댓글에만, 한 댓글에 한 번만 답해요(5분마다 확인). DM(비공개 답장)은 댓글이 달린 지 7일 안에만 보낼 수 있어요.
  - **권한을 더해 다시 연결해야 해요.** 처음 연결에는 게시 권한만 있어서, 화면의 **[댓글 권한까지 다시 연결]**을 눌러 `instagram_business_manage_comments`(댓글 읽기·답글)와 `instagram_business_manage_messages`(DM)를 허용해 주세요.
  - Meta 앱 대시보드에서 이 두 권한도 켜져 있어야 하고, 테스터가 아닌 계정까지 쓰려면 **App Review**에서 두 권한 심사를 받아야 합니다.
  - 참고 문서: [댓글 관리](https://developers.facebook.com/docs/instagram-platform/comment-moderation), [비공개 답장](https://developers.facebook.com/docs/instagram-platform/private-replies), [게시 한도](https://developers.facebook.com/docs/instagram-platform/content-publishing/)

## 9. 아기 영상 올리기 — 스튜디오 [아기 영상] (`#/kids`)

위쪽 **인스타그램 올리기** 칸에서 네 가지(앱 정보·계정 연결·올리기 시험·예약 게시 켜기)를 마치면, 영상마다 **인스타그램에 올리기** → 두 가지 확인 → **승인하고 예약하기**로 예약합니다. 만들기가 끝났다고 저절로 올라가지는 않습니다.

- 승인하면 그 영상을 복사해 두고 **바로 그 영상**만 올립니다. 연구자 계정이 있으면 연구자 계정만 승인할 수 있습니다.
- 진짜 아이처럼 보이는 AI 영상이라 **AI 정보 표시(`is_ai_generated`)를 인스타그램이 받지 않으면 올리지 않습니다.** 설명 글에도 AI로 만들었다는 말이 있어야 합니다.
- 인스타그램 앱의 프로필 편집에서 **AI 생성 프로필** 표시도 한 번 켜 주세요. 표시 없는 실사 AI 영상은 추천에서 빠질 수 있습니다 ([2026-12-02 기사](https://techcrunch.com/2026/12/02/instagram-cracks-down-on-undisclosed-realistic-ai-generated-content/), [프로필 표시 기사](https://techcrunch.com/2026/08/31/instagram-puts-new-limits-on-undisclosed-ai-profiles/)). API로 붙인 표시가 이 규칙에 인정되는지는 공식 문서에서 확인하지 못했으니, 첫 게시물은 앱에서 표시가 보이는지 확인하세요.

## 문제가 생기면

| 메시지 | 할 일 |
| --- | --- |
| 설정 전 | 5단계(앱 정보 넣고 다시 배포) |
| 연결 요청이 만료됐어요 | 스튜디오에서 다시 "인스타그램 계정 연결" (10분 안에 로그인 마치기) |
| 연결을 눌렀더니 인스타그램에 "페이지를 사용할 수 없습니다" | 앱 ID(숫자만)가 잘못 들어간 경우예요. 5단계의 `INSTAGRAM_APP_ID`를 다시 넣고 배포. 공백·줄바꿈은 서버가 알아서 지워요 |
| redirect_uri 관련 오류 | 3단계 주소가 스튜디오 [게시] 화면의 주소와 똑같은지 확인 |
| 인스타그램 연결이 끊겼어요 | 다시 연결 (비밀번호 변경·권한 해제·60일 경과 등) |
| 영상을 처리하지 못했어요 (ERROR) | 영상을 다시 만들어 보고, 계속되면 오류 문구를 Claude/Codex에게 보여 주기 |
| 권한(permission) 오류 | 4단계 테스터 수락 확인, 필요하면 앱 심사 |

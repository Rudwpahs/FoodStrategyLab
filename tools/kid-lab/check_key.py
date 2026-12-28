"""아기 영상 만들기 열쇠(KIDS_GITHUB_TOKEN)가 Modal 설정에 제대로 들어갔는지 확인한다.

작업 기록이 공개이므로 이름·값은 찍지 않고 맞다/아니다만 찍는다 (이름 칸에 열쇠를 잘못 넣은 경우에도 새지 않게).
실행: GitHub Actions 'Modal logs' (버튼)
"""

import os

import modal

NAME = "KIDS_GITHUB_TOKEN"
app = modal.App("matlab-check-key")
image = modal.Image.debian_slim(python_version="3.12")


def _looks_like_key(s: str) -> bool:
    return "github_pat_" in s or "ghp_" in s


def _check() -> dict:
    import urllib.error
    import urllib.request

    env = dict(os.environ)
    value = env.get(NAME, "")
    # 스튜디오가 읽는 설정 이름 (docs/MODAL_SETUP.md). 값은 찍지 않고 어느 묶음에 있는지만 본다
    known = ("CLAUDE_EFFORT", "CLAUDE_MODEL", "CLAUDE_MONTHLY_BUDGET_USD", "IG_AI_LABEL", "PUBLIC_URL", "VOICE_PARALLEL")
    out = {
        "스튜디오 설정 수": sum(n in env for n in known),
        "이름이 정확히 있음": NAME in env,
        "값이 비어 있지 않음": bool(value.strip()),
        "값이 GitHub 열쇠 모양": _looks_like_key(value),
        "대소문자·빈칸만 다른 이름이 있음": any(n != NAME and n.strip().upper().replace("-", "_").replace(" ", "_") == NAME for n in env),
        "비슷한 이름(GITHUB·KIDS)이 있음": any(n != NAME and ("GITHUB" in n.upper() or "KIDS" in n.upper()) for n in env),
        "다른 이름에 GitHub 열쇠가 들어 있음": any(n != NAME and _looks_like_key(v) for n, v in env.items()),
        "이름 칸에 열쇠가 들어 있음": any(_looks_like_key(n) for n in env),
    }
    if value.strip():
        req = urllib.request.Request(
            "https://api.github.com/repos/Rudwpahs/FoodStrategyLab/actions/workflows/kid-produce.yml/runs?per_page=1",
            headers={"authorization": f"Bearer {value.strip()}", "accept": "application/vnd.github+json", "user-agent": "matlab-studio"},
        )
        try:
            with urllib.request.urlopen(req, timeout=20) as r:
                out["GitHub 응답 코드"] = r.status
        except urllib.error.HTTPError as e:
            out["GitHub 응답 코드"] = e.code
        except Exception as e:
            out["GitHub 응답 코드"] = type(e).__name__
    return out


@app.function(image=image, secrets=[modal.Secret.from_name("matlab-settings")])
def settings() -> dict:
    return _check()


@app.function(image=image, secrets=[modal.Secret.from_name("matlab-studio")])
def studio() -> dict:
    return _check()


# 설정 묶음(matlab-settings)에 넣는 대신 같은 이름의 새 묶음으로 만든 경우
@app.function(image=image, secrets=[modal.Secret.from_name("KIDS_GITHUB_TOKEN")])
def own_group() -> dict:
    return _check()


@app.local_entrypoint()
def main() -> None:
    for title, fn in (("KIDS_GITHUB_TOKEN 묶음", own_group), ("matlab-settings (여기에 있어야 함)", settings), ("matlab-studio (배포 때 지워지는 곳)", studio)):
        print(f"[{title}]")
        for k, v in fn.remote().items():
            print(f"  {k}: {v}")

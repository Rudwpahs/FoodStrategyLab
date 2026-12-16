"""자동 제작 전 예산 확인: 이번 달 Modal 무료 크레딧이 충분할 때만 통과한다.

`modal billing summary --for "this month" --json`의 adjustments.credits(쓴 무료 크레딧, 음수)를 읽는다.
남은 크레딧 = 월 무료 크레딧 - 쓴 크레딧. 남은 크레딧이 (이번에 쓸 추정액 + 남겨 둘 몫)보다 작으면 멈춘다.
남겨 둘 몫은 스튜디오 웹·목소리 서버가 같은 크레딧을 쓰기 때문이다 (다 쓰면 스튜디오도 멈춤).
--paid-cap: 이번 달 카드 결제를 허용할 금액 (사용자가 Modal 사용 한도를 올린 만큼, 기본 0).
청구액(billed_cost)이 paid-cap을 넘으면 무조건 멈추고, 쓸 수 있는 돈 = 무료 크레딧 + paid-cap - 이미 쓴 것.

사용: python3 budget_check.py --videos 1 [--per-video 3.5] [--reserve 5] [--monthly 30] [--paid-cap 0]
"""

import argparse
import json
import subprocess
import sys


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--videos", type=int, default=1)
    ap.add_argument("--per-video", type=float, default=3.5)
    ap.add_argument("--reserve", type=float, default=5.0)
    ap.add_argument("--monthly", type=float, default=30.0)
    ap.add_argument("--paid-cap", type=float, default=0.0)
    ap.add_argument("--summary-json", default="", help="시험용: 명령 대신 이 파일을 읽는다")
    a = ap.parse_args()
    if a.summary_json:
        raw = open(a.summary_json).read()
    else:
        r = subprocess.run(["modal", "billing", "summary", "--for", "this month", "--json"], capture_output=True,
                           text=True)
        if r.returncode:
            print("사용량을 읽지 못해 멈춥니다:", r.stderr[-500:])
            return 1
        raw = r.stdout
    s = json.loads(raw[raw.find("{"): raw.rfind("}") + 1])
    used = abs(float(s.get("adjustments", {}).get("credits", "0")))
    billed = float(s.get("billed_cost", "0"))
    remaining = a.monthly + a.paid_cap - used - billed
    need = a.videos * a.per_video + a.reserve
    print(json.dumps({"used_credit": round(used, 2), "remaining": round(remaining, 2), "need": need,
                      "billed": billed, "paid_cap": a.paid_cap}, ensure_ascii=False))
    if billed > a.paid_cap:
        print(f"청구 금액(${billed:.2f})이 허용한 결제(${a.paid_cap:.2f})를 넘었어요. 자동 제작을 멈춥니다.")
        return 1
    if remaining < need:
        print(f"예산이 모자라요 (남음 ${remaining:.2f} < 필요 ${need:.2f}). 다음 달에 다시 돌립니다.")
        return 1
    print("예산 확인 통과")
    return 0


if __name__ == "__main__":
    sys.exit(main())

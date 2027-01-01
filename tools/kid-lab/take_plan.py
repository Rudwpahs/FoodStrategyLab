"""어느 장면을 다시 만들지 정하는 규칙 (GPU·네트워크 없이 시험할 수 있게 produce.py에서 떼어 냄).

2027-01-01 두 편을 만들며 13장면에 39조각(다시 만들기 23번)이 들었다. 기록을 보니:
  - 7장면은 세 번 다 떨어졌다. 동작이 글대로 안 나오거나 카메라가 너무 다가가는 문제라 같은 글로 더 뽑아도 같았다.
  - 첫 조각을 떨어뜨리고 두 조각 더 만든 뒤 결국 첫 조각을 쓴 장면이 여럿이다. 같은 조각의 점수가 5→8로 뒤집혔다.
  - 심사를 기다리는 동안 H100이 쉬었다 (세 번 합쳐 9분).
그래서:
  1) 모든 장면의 첫 조각을 먼저 이어서 만든다. 심사는 그동안 옆에서 한다.
  2) 조각은 한 번씩 따로 심사하고 점수를 바꾸지 않는다.
  3) 눈에 띄는 흠(다시 뽑으면 나아질 수 있음)은 두 번까지, 글·구도에서 오는 문제는 한 번만 다시 만든다.
  4) 다시 만들 돈은 편마다 정해 두고, 덜 만들어 본 장면 → 눈에 띄는 흠이 있는 장면 → 점수가 낮은 장면 순서로 쓴다.
"""

from __future__ import annotations

# 뽑을 때마다 달라지는 흠: 다시 만들면 나아질 수 있다
VISIBLE = ("mouth", "face", "mark", "food", "object", "hands", "extra", "unsafe")
# 장면 글이나 첫 그림에서 오는 문제: 여러 번 뽑아도 비슷하다
SCRIPT = ("action", "camera", "hat")
CODES = VISIBLE + SCRIPT
MAX_RETAKES = {"visible": 2, "script": 1}
RETAKE_USD_PER_BEAT = 0.10  # 다시 만들기에 쓸 수 있는 돈 = 장면 수 × 이 값 (보통 속도의 H100에서 3초 조각 하나가 약 0.08달러)


def clean_verdict(raw: dict) -> dict:
    """심사 답을 정해진 모양으로. 모르는 흠 이름은 'object'로 본다 (놓치는 것보다 낫다)."""
    codes = []
    for c in raw.get("defects") or []:
        c = str(c).strip().lower()
        c = c if c in CODES else "object"
        if c not in codes:
            codes.append(c)
    try:
        score = max(0.0, min(10.0, float(raw.get("score", 0))))
    except (TypeError, ValueError):
        score = 0.0
    return {"ok": not codes, "defects": codes, "score": score, "problems": str(raw.get("problems", ""))}


def kind(v: dict) -> str:
    return "visible" if any(c in VISIBLE for c in v["defects"]) else "script"


def needs_second_look(v: dict) -> bool:
    """눈에 띄는 흠 없이 연기·구도만 아쉽다면 한 번 더 본다: 심사 한 번(약 0.02달러)이 조각 하나보다 싸다."""
    return not v["ok"] and kind(v) == "script"


def rank(v: dict) -> tuple:
    """클수록 좋은 조각: 합격 → 눈에 띄는 흠이 적음 → 점수."""
    return (v["ok"], -sum(c in VISIBLE for c in v["defects"]), v["score"])


class Plan:
    """다음에 만들 조각을 고른다. waits: 앞 장면이 확정돼야 시작할 수 있는 장면('continue')."""

    def __init__(self, beats: list[int], waits: set[int] | None = None, takes: int = 1):
        self.beats = beats
        self.waits = waits or set()
        self.takes = max(1, takes)
        self.budget = RETAKE_USD_PER_BEAT * len(beats) * self.takes
        self.spent = 0.0  # 다시 만들기에 쓴 돈
        self.last_usd = 0.0
        self.closed: set[int] = set()
        self.made = {b: 0 for b in beats}
        self.verdicts: dict[int, dict[int, dict]] = {b: {} for b in beats}

    def close(self, b: int) -> None:
        """고른 조각을 저장했다: 돈이 남아도 더 만들지 않는다 (저장한 것과 고른 것이 달라지지 않게)."""
        self.closed.add(b)

    def started(self, b: int) -> int:
        """조각 하나를 만들기 시작한다고 적고 그 번호를 돌려준다."""
        self.made[b] += 1
        return self.made[b] - 1

    def cost(self, take: int, usd: float) -> None:
        self.last_usd = usd
        if take > 0:
            self.spent += usd

    def judged(self, b: int, take: int, v: dict) -> None:
        self.verdicts[b][take] = v

    def pending(self, b: int) -> bool:
        return len(self.verdicts[b]) < self.made[b]

    def best(self, b: int) -> int:
        """가장 나은 조각 번호. 똑같으면 먼저 만든 것."""
        return max(self.verdicts[b], key=lambda k: (rank(self.verdicts[b][k]), -k))

    def _retakable(self, b: int) -> bool:
        vs = self.verdicts[b]
        if b in self.closed or not vs or self.pending(b) or any(v["ok"] for v in vs.values()):
            return False
        return self.made[b] - 1 < MAX_RETAKES[kind(vs[self.best(b)])] * self.takes

    def _affordable(self) -> bool:
        return self.spent + self.last_usd <= self.budget + 1e-9

    def final(self, b: int) -> bool:
        """더 만들 일이 없는 장면인가 (합격했거나, 더 뽑아도 소용없거나, 돈을 다 씀)."""
        return bool(self.verdicts[b]) and not self.pending(b) and not (self._retakable(b) and self._affordable())

    def _ready(self, b: int) -> bool:
        return b not in self.waits or (b - 1) not in self.made or self.final(b - 1)

    def next(self) -> int | None:
        """지금 만들 장면 번호. 없으면 None (심사를 기다리거나 끝)."""
        for b in self.beats:
            if self.made[b] == 0 and self._ready(b):
                return b
        todo = [b for b in self.beats if self._retakable(b)]
        if not todo or not self._affordable():
            return None
        return min(todo, key=lambda b: (self.made[b], kind(self.verdicts[b][self.best(b)]) != "visible",
                                        self.verdicts[b][self.best(b)]["score"], b))

    def done(self) -> bool:
        return all(self.made[b] and self.final(b) for b in self.beats)

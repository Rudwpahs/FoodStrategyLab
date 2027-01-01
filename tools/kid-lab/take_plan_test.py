"""take_plan.py 시험. Vitest(packages/recipe-core/src/kidTakes.test.ts)가 같이 돌린다.
직접: python3 tools/kid-lab/take_plan_test.py   (지난 기록 비교표까지: --replay)"""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from take_plan import Plan, clean_verdict, needs_second_look  # noqa: E402


def V(score, *defects):
    return clean_verdict({"score": score, "defects": list(defects)})


# 2027-01-01 실제 심사 기록 39조각. 흠 이름은 심사 글을 읽고 사람이 붙였다. 첫 조각이 나중 심사에서 합격으로 바뀐 것은 합격으로 적음
LOG = {
    "jeon": [[V(3, "object", "hands", "hat"), V(5, "hat"), V(4, "hat", "action")],
             [V(5, "object"), V(3, "object"), V(7)],
             [V(4, "action"), V(4, "action"), V(5, "action")],
             [V(5, "action"), V(7)],
             [V(4, "object", "action"), V(3, "object", "hat"), V(5, "object", "hat")],
             [V(7)]],
    "walnut": [[V(4, "food", "object"), V(3, "food", "object"), V(2, "object")],
               [V(3, "action", "camera"), V(4, "action", "camera"), V(6, "camera")],
               [V(8)],
               [V(8), V(2, "object")],
               [V(5, "action"), V(7)],
               [V(5, "action"), V(6, "action"), V(2, "object", "camera")],
               [V(4, "action", "object"), V(3, "hands", "action"), V(5, "action")]],
    "walnut-redo": [[V(6), V(5, "hat"), V(5, "camera")], [V(7), V(3, "action")], [V(7), V(3, "object", "action")]],
}
# 첫 심사에서는 떨어졌던 네 조각. 두 번째 눈이 하나도 못 살리는 나쁜 경우를 따로 셈한다
FIRST_LOOK = {("walnut", 3): V(5, "action"), ("walnut-redo", 0): V(5, "action"), ("walnut-redo", 1): V(5, "action"),
              ("walnut-redo", 2): V(3, "action")}
WORST = {n: [[FIRST_LOOK.get((n, b), t[0]), *t[1:]] for b, t in enumerate(log)] for n, log in LOG.items()}
TAKE_USD = {"jeon": 68 * 0.001192, "walnut": 129 * 0.001192, "walnut-redo": 70 * 0.001192}


def simulate(log, usd, waits=None):
    """조각을 만들자마자 심사가 끝난다고 보고 돌린다."""
    p = Plan(list(range(len(log))), waits)
    order = []
    while (b := p.next()) is not None:
        k = p.started(b)
        order.append((b, k))
        p.cost(k, usd)
        p.judged(b, k, log[b][k])
    return p, order


class TakePlan(unittest.TestCase):
    def test_first_takes_come_first(self):
        _, order = simulate([[V(3, "object")] * 3, [V(8)], [V(8)]], 0.08)
        self.assertEqual(order[:3], [(0, 0), (1, 0), (2, 0)])

    def test_pass_is_never_remade(self):
        p, order = simulate([[V(8)], [V(7)]], 0.08)
        self.assertEqual(len(order), 2)
        self.assertTrue(p.done())

    def test_script_problem_gets_one_retake_visible_defect_two(self):
        p, _ = simulate([[V(4, "action")] * 3, [V(4, "hands")] * 3, [V(8)], [V(8)]], 0.08)
        self.assertEqual((p.made[0], p.made[1]), (2, 3))

    def test_hard_defects_always_fail(self):
        for c in ("mouth", "mark", "food", "face", "이상한이름"):
            v = V(9, c)
            self.assertFalse(v["ok"])
            self.assertFalse(needs_second_look(v))
        self.assertTrue(needs_second_look(V(5, "action")))

    def test_best_prefers_fewer_visible_defects_then_score(self):
        p = Plan([0])
        for k, v in enumerate([V(8, "mouth"), V(4, "action"), V(5, "action")]):
            p.started(0)
            p.judged(0, k, v)
        self.assertEqual(p.best(0), 2)

    def test_retake_money_is_capped(self):
        for usd in (0.08, 0.16, 0.5):
            p, _ = simulate([[V(2, "object")] * 3] * 7, usd)
            self.assertLessEqual(p.spent, p.budget + 1e-9)
            self.assertTrue(p.done())

    def test_waits_for_judging(self):
        p = Plan([0])
        p.started(0)
        self.assertIsNone(p.next())
        self.assertFalse(p.done())
        p.judged(0, 0, V(3, "hands"))
        self.assertEqual(p.next(), 0)

    def test_continue_beat_waits_for_the_one_before(self):
        p, order = simulate([[V(3, "hands"), V(8)], [V(8)], [V(8)]], 0.08, {1})
        self.assertEqual(order, [(0, 0), (2, 0), (0, 1), (1, 0)])
        self.assertTrue(p.done())

    def test_replay_makes_fewer_takes_without_losing_a_passing_scene(self):
        new = 0
        for name, log in LOG.items():
            p, order = simulate(log, TAKE_USD[name])
            new += len(order)
            for b, takes in enumerate(log):
                if any(v["ok"] for v in takes):
                    self.assertTrue(p.verdicts[b][p.best(b)]["ok"], f"{name} {b}")
        self.assertLessEqual(new, 27)
        worst = sum(len(simulate(log, TAKE_USD[name])[1]) for name, log in WORST.items())
        self.assertLessEqual(worst, 31)

    def test_saved_scene_is_closed(self):
        p = Plan([0, 1])
        p.started(0)
        p.judged(0, 0, V(3, "hands"))
        p.close(0)
        self.assertTrue(p.final(0))
        self.assertEqual(p.next(), 1)


if __name__ == "__main__":
    if "--replay" in sys.argv:
        for name, log in [*LOG.items(), *((n, w) for n, w in WORST.items() if w != LOG[n])]:
            p, order = simulate(log, TAKE_USD[name])
            old = sum(len(t) for t in log)
            print(f"{name}: {old} → {len(order)}조각, ${old * TAKE_USD[name]:.2f} → ${len(order) * TAKE_USD[name]:.2f}",
                  [(b, p.made[b], p.best(b), "합격" if p.verdicts[b][p.best(b)]["ok"] else "불합격") for b in p.beats])
    else:
        unittest.main()

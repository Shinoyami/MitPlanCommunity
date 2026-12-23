"""python -m unittest"""
import base64
import gzip
import json
import pathlib
import tempfile
import unittest

from plan import MARK, Bad, read
from sync import sync

GOOD = {"name": "My plan", "cfc": 1100, "level": 100, "phases": [{"name": "P1"}, {"name": "P2", "start": 100}],
        "timeline": [{"t": 5, "name": "Hit", "type": "Cast", "ids": ["B4D7"]}],
        "entries": [{"id": "a", "t": 5, "end": 5, "mech": "Hit", "skill": "reprisal", "who": {"slots": ["MT"]}}]}


def pack(plan):
    return MARK + base64.b64encode(gzip.compress(plan if isinstance(plan, bytes) else json.dumps(plan).encode())).decode()


def body(plan, about="_No response_"):
    return f"### Plan\n\n```text\n{pack(plan)}\n```\n\n### About this plan\n\n{about}"


class Plans(unittest.TestCase):
    def test_good(self):
        plan, about = read(body(GOOD, "For the\r\nuptime strat"))
        self.assertEqual("For the\nuptime strat", about)
        self.assertEqual(GOOD["entries"], plan["entries"])
        self.assertEqual("", read(body(GOOD))[1])

    def test_unknown_fields_are_dropped(self):
        plan, _ = read(body(GOOD | {"evil": 1, "name": "a\x00\nb", "phases": [{"name": "P1", "x": 2}]}))
        self.assertEqual("a b", plan["name"])
        self.assertNotIn("evil", plan)
        self.assertEqual([{"name": "P1"}], plan["phases"])

    def test_bad(self):
        for change in ({"name": ""}, {"name": 5}, {"cfc": 0}, {"cfc": "1"}, {"cfc": True}, {"phases": []}, {"phases": {}}, {"entries": []}, {"entries": [1]},
                       {"entries": [{"t": -1}]}, {"entries": [{"t": float("nan")}]}, {"entries": [{"t": 1e400}]}, {"entries": [{"skill": "../x"}]},
                       {"entries": [{"who": 1}]}, {"entries": [{"who": {"jobs": ["<b>"]}}]}, {"timeline": [{"type": "X"}]}, {"timeline": [{"type": []}]},
                       {"timeline": [{"ids": ["zz"]}]}, {"entries": [{"t": 1}] * 5001}):
            with self.subTest(str(change)[:60]), self.assertRaises(Bad):
                read(body(GOOD | change))
        for text in (None, "", "hello", MARK, MARK + "abc", MARK + "aGVsbG8=", pack(GOOD)[:-20], pack(b"[]"), pack(b"\xff"), pack(b"[" * 200000), pack(b" " * 9_000_000)):
            with self.subTest(str(text)[:30]), self.assertRaises(Bad):
                read(text)


class Lists(unittest.TestCase):
    def test_life_of_a_post(self):
        with tempfile.TemporaryDirectory() as name:
            root, said = pathlib.Path(name), []

            def run(*posts):
                said.clear()
                sync(posts, lambda *x: said.append((x[0], "could not" in x[1])), root)
                return json.loads((root / "index.json").read_text("utf8"))["plans"]

            def post(number, plan, user="someone", day="2026-12-23"):
                return {"number": number, "body": plan if isinstance(plan, str) else body(plan), "user": {"login": user}, "updated_at": day + "T10:00:00Z"}

            self.assertEqual([1], [x["id"] for x in run(post(1, GOOD), post(2, "junk"))])
            self.assertEqual([(1, False), (2, True)], said)
            run(post(1, GOOD), post(2, "junk"))
            self.assertEqual([], said)
            self.assertEqual(2, len(run(post(1, GOOD), post(2, GOOD))))
            self.assertEqual([(2, False)], said)
            # A comment changes the date of a post, not its plan.
            self.assertEqual("2026-12-23", run(post(1, GOOD, day="2026-12-24"))[0]["updated"])
            self.assertEqual([], said)
            changed = run(post(1, GOOD | {"name": "New"}, day="2026-12-25"))
            self.assertEqual(("New", "2026-12-25"), (changed[0]["name"], changed[0]["updated"]))
            self.assertEqual("New", json.loads((root / "plans/1.json").read_text("utf8"))["name"])
            self.assertEqual([], said)
            self.assertEqual([], run())
            self.assertFalse((root / "plans/1.json").exists())
            self.assertEqual(50, len(run(*[post(i, GOOD) for i in range(1, 53)])))


if __name__ == "__main__":
    unittest.main()

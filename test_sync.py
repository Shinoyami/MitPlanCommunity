"""python -m unittest"""
import base64
import datetime
import gzip
import json
import pathlib
import tempfile
import unittest

from plan import MARK, Bad, read
from sync import quoted, sync

GOOD = {"name": "My plan", "cfc": 1100, "level": 100, "phases": [{"name": "P1"}, {"name": "P2", "start": 100}],
        "timeline": [{"t": 5, "name": "Hit", "type": "Cast", "ids": ["B4D7"]}],
        "entries": [{"id": "a", "t": 5, "end": 5, "mech": "Hit", "skill": "reprisal", "who": {"slots": ["MT"]}}]}


def pack(plan):
    return MARK + base64.b64encode(gzip.compress(plan if isinstance(plan, bytes) else json.dumps(plan).encode())).decode()


def body(plan, **said):
    meta = "\n<!-- MITMETA1:" + base64.b64encode(json.dumps(said).encode()).decode() + " -->" if said else ""
    return f"```text\n{pack(plan)}\n```{meta}"


class Plans(unittest.TestCase):
    def test_good(self):
        plan, about = read(body(GOOD, about="For the\nuptime strat", by="Bob\n@x", fight="FRU"))
        self.assertEqual({"by": "Bob @x", "about": "For the\nuptime strat", "fight": "FRU"}, about)
        self.assertEqual(GOOD["entries"], plan["entries"])
        self.assertEqual("", read(body(GOOD))[1]["by"])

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


class Hub:
    """GitHub, as far as sync uses it."""
    def __init__(self):
        self.all, self.said = {}, {}

    def add(self, number, text, user="owner", day=1):
        self.all[number] = {"number": number, "body": text, "user": {"login": user}, "labels": [], "comments": 0, "state": "open",
                            "created_at": f"2026-12-{day:02}T10:00:00Z"}
        self.said[number] = []

    def names(self, number):
        return [x["name"] for x in self.all[number]["labels"]]

    def posts(self):
        return [json.loads(json.dumps(x)) for x in self.all.values() if x["state"] == "open"]

    def comments(self, number):
        return self.said[number]

    def comment(self, number, text, user="github-actions[bot]"):
        self.said[number].append({"body": text, "user": {"login": user}})
        self.all[number]["comments"] += 1

    def label(self, number, name):
        self.all[number]["labels"].append({"name": name})

    def unlabel(self, number, name):
        self.all[number]["labels"].remove({"name": name})

    def close(self, number):
        self.all[number]["state"] = "closed"


class Lists(unittest.TestCase):
    def setUp(self):
        name = tempfile.TemporaryDirectory()
        self.addCleanup(name.cleanup)
        self.root, self.hub = pathlib.Path(name.name), Hub()

    def run_on(self, day, hour=12):
        sync(self.hub, "owner", datetime.datetime(2026, 12, day, hour, tzinfo=datetime.timezone.utc), self.root)
        plans = json.loads((self.root / "index.json").read_text("utf8"))["plans"]
        self.assertEqual({f"{x['id']}.json" for x in plans}, {x.name for x in (self.root / "plans").glob("*.json")})
        return plans

    def test_listed_at_once_and_the_owner_is_told_once(self):
        self.hub.add(1, body(GOOD, by="Bob", fight="FRU"))
        plans = self.run_on(1)
        self.assertEqual([("Bob", False, "2026-12-01")], [(x["author"], x["official"], x["updated"]) for x in plans])
        self.assertEqual(plans, self.run_on(20))
        self.assertEqual(1, len(self.hub.said[1]))
        for part in ("@owner", "`Bob`", "`FRU`", "`remove`"):
            self.assertIn(part, self.hub.said[1][0]["body"])

    def test_no_name(self):
        self.hub.add(1, body(GOOD))
        self.assertEqual("Anonymous", self.run_on(1)[0]["author"])

    def test_removed_by_reply(self):
        self.hub.add(1, body(GOOD))
        self.run_on(1)
        self.hub.comment(1, "remove", "stranger")
        self.hub.comment(1, "Do not remove", "owner")
        self.assertEqual(1, len(self.run_on(1)))
        self.hub.comment(1, "**Remove**\n\nOn Tue, github-actions wrote:\n> hi", "owner")
        self.assertEqual([], self.run_on(2))
        self.assertEqual("closed", self.hub.all[1]["state"])
        self.hub.all[1]["state"] = "open"
        self.assertEqual([], self.run_on(3))

    def test_closed(self):
        self.hub.add(1, body(GOOD))
        self.run_on(1)
        self.hub.all[1]["state"] = "closed"
        self.assertEqual([], self.run_on(2))

    def test_edited(self):
        self.hub.add(1, body(GOOD, by="Bob"))
        self.run_on(1)
        self.hub.all[1]["body"] = body(GOOD | {"name": "New"}, by="Bob")
        self.assertEqual([("New", "2026-12-04")], [(x["name"], x["updated"]) for x in self.run_on(4)])
        self.assertEqual(1, len(self.hub.said[1]))

    def test_downvoted_tells_the_owner_each_time(self):
        self.hub.add(1, body(GOOD))
        self.run_on(1)
        for told in (2, 3):
            self.hub.label(1, "downvoted")
            self.run_on(1)
            self.assertEqual(1, len(self.run_on(1)))
            self.assertEqual((told, []), (len(self.hub.said[1]), self.hub.names(1)))
            self.assertIn("@owner many players downvoted", self.hub.said[1][-1]["body"])

    def test_official(self):
        self.hub.add(1, body(GOOD))
        self.run_on(1)
        self.hub.label(1, "official")
        self.assertTrue(self.run_on(1)[0]["official"])
        self.hub.unlabel(1, "official")
        self.assertFalse(self.run_on(1)[0]["official"])

    def test_junk_and_strangers(self):
        self.hub.add(1, "junk")
        self.hub.add(2, body(GOOD), "stranger")
        self.hub.add(3, body(GOOD))
        self.assertEqual([3], [x["id"] for x in self.run_on(1)])
        self.assertEqual("closed", self.hub.all[1]["state"])
        self.assertEqual([], self.hub.said[2])

    def test_trouble_with_github_keeps_the_list(self):
        self.hub.add(1, body(GOOD))
        self.run_on(1)
        self.hub.label(1, "downvoted")
        self.hub.unlabel = lambda *x: 1 / 0
        self.assertEqual(1, len(self.run_on(1)))

        def broken(*x):
            raise OSError("no")
        self.hub.comment = broken
        self.hub.add(2, body(GOOD))
        self.assertEqual(2, len(self.run_on(1)))

    def test_quoted(self):
        self.assertEqual("`a 'b @c`", quoted("a `b\n@c"))
        self.assertEqual("-", quoted(" "))


if __name__ == "__main__":
    unittest.main()

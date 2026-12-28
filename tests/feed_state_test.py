import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import fanqie_preferences as feed


class FeedState(unittest.TestCase):
    def setUp(self):
        root = self.enterContext(tempfile.TemporaryDirectory())
        self.data = Path(root)
        self.enterContext(patch.object(feed, "DATA", self.data))
        self.enterContext(patch.object(feed, "LEASES", {}))
        self.clock = self.enterContext(patch.object(feed.time, "time", return_value=2_000_000_000))

    def send(self, op="snapshot", owner="one", **fields):
        return feed.call(dict(op=op, owner=owner, **fields))

    def test_old_decisions_both_histories_and_backup(self):
        row = dict(ref="fanqie:1", action="like", category="历史")
        state = dict(fanqieFeed=dict(signals=[row], recent=["fanqie:2"], premiumRecent=["fanqie:2", "fanqie:3"]),
                     positions={"book": {"progress": .4}})
        (self.data / "state.json").write_text(json.dumps(state))
        (self.data / "library.json").write_text(json.dumps({"books": [{"id":"book","sourceRef":"fanqie:1"}]}))
        old = self.send()
        self.assertEqual(len(old["history"]), 2)
        self.assertEqual(old["reading"][0]["progress"], .4)
        self.clock.return_value += 1000
        self.assertEqual(old, self.send())
        self.send("signals", row={"ref":"fanqie:4", "action":"hide"})
        backup = feed.backup_state(state)
        self.assertNotIn("reserved", backup["fanqieFeed"])
        (self.data / "state.json").write_text(json.dumps(backup))
        (self.data / "fanqie-feed.sqlite").unlink()
        self.assertEqual(self.send()["signals"], backup["fanqieFeed"]["signals"])

    def test_reservations_are_atomic_scoped_and_temporary(self):
        a, b, c = refs = ["fanqie:1", "fanqie:2", "fanqie:3"]
        self.send("reserve", refs=refs[:2])
        self.assertEqual(self.send("reserve", "two", refs=[b,c])["unavailable"], [b])
        self.assertEqual(self.send()["reserved"], [])
        self.assertEqual(self.send(owner="two")["reserved"], [a,b])
        self.send("release", refs=[a])
        self.assertEqual(self.send("reserve", "two", refs=refs)["unavailable"], [b])
        self.clock.return_value += 901
        self.assertFalse(self.send(owner="two")["reserved"])
        self.assertFalse(self.send()["history"])

    def test_impressions_cooldown_and_interaction(self):
        ref = "fanqie:4"
        for count in (1,2,3):
            self.send("seen", rows=[dict(ref=ref)]*2)
            seen, = self.send()["history"]
            self.assertEqual(seen["count"], count)
            self.assertEqual(seen["until"]-seen["at"], (180 if count == 3 else 90)*feed.DAY)
            self.assertEqual(self.send("reserve", refs=[ref])["unavailable"], [ref])
            self.clock.return_value += 91*86400
        self.send("signals", row=dict(ref=ref, action="view"))
        self.assertEqual(self.send()["history"][0]["count"], 0)

    def test_decision_precedence_and_stale_undo(self):
        ref = "fanqie:1"
        self.send("signals", row=dict(ref=ref, action="hide", event="x"))
        self.send("signals", row=dict(ref=ref, action="view"))
        self.assertEqual(self.send()["signals"][0]["action"], "hide")
        self.send("signals", row=dict(ref=ref, action="like", event="y"))
        with self.assertRaises(ValueError):
            self.send("signals", row=dict(ref=ref), remove=True, expected="x")
        self.send("signals", row=dict(ref=ref), remove=True, expected="y")
        self.assertFalse(self.send()["signals"])

    def test_only_distinct_read_chapters_and_expiry(self):
        self.send("rules", row=dict(kind="category",name="科幻",until=self.clock.return_value*1000+30*feed.DAY))
        self.send("rules", row=dict(kind="author",name="甲"))
        for index in (98,98,2):
            self.send("reading", row=dict(ref="fanqie:7",index=index,total=100))
        self.assertEqual(self.send()["reading"][0]["progress"], .02)
        self.assertNotIn("read", self.send()["reading"][0])
        self.assertEqual(feed.backup_state({})["fanqieFeed"]["reading"][0]["read"], [98, 2])
        self.clock.return_value += 31*86400
        self.assertEqual([r["name"] for r in self.send()["rules"]], ["甲"])

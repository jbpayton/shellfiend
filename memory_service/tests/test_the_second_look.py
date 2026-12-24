"""A retired fact comes back when what retired it was wrong, or when the lines say that it is still true. Nobody has to approve it."""
import re
import time

from associative_memory.sleep import SleepRunner

OWNS = ("Ada owns a kiln.", "Ada | owns | a kiln | {w} | asserted | -")
SOLD = ("Ada sold her kiln.", "Ada | sold | her kiln | {w} | asserted | -")
GAVE = ("Ada gave the kiln to a school.", "Ada | gave away | the kiln | {w} | asserted | -")
TRAM = ("The tram is late.", "tram | is | late | {w} | asserted | -")


class Nights:
    """Days and nights with one store. `still_true` is the answer of the model to the question of the second look."""

    def __init__(self, engine, fake):
        self.e, self.fake, self.facts, self.at, self.still_true, self.asked = engine, fake, {}, time.time() - 86400, False, 0
        fake.chat_fn = self.read

        def readout(prompt):
            second_look = '"statement"' in prompt
            self.asked += second_look
            fake.says(self.still_true if second_look else "kiln" in prompt)
            answer, fake.readout = fake.readout(prompt), readout
            return answer
        fake.readout = readout

    def read(self, prompt):
        if not prompt.startswith("Extract facts"):
            return ""
        lines = re.findall(r"^w(\d+) \(.*?TEXT: (.*)$", prompt.split("Lines:\n")[-1], re.M)
        return "\n".join(self.facts[text].format(w="w" + i) for i, text in lines if text in self.facts)

    def day(self, *said):
        for text, fact in said:
            self.facts[text] = fact
            self.at += 60
            self.e.capture_turn(f"s{self.at}", "", "", [{"role": "user", "content": text, "timestamp": self.at}])
        time.sleep(1.1 if self.e.store.get_meta("last_sleep") else 0)          # a night has the second in its name
        assert SleepRunner(self.e, model="fake-9b", max_wait_s=0).run()["status"] == "complete"
        return self.status("owns")

    def status(self, relation):
        return self.e.store.one("SELECT status FROM facts WHERE relation=?", (relation,))["status"]

    def id(self, relation):
        return self.e.store.one("SELECT id FROM facts WHERE relation=?", (relation,))["id"]


def test_a_retired_fact_comes_back_when_its_successor_was_wrong(engine, fake):
    n = Nights(engine, fake)
    n.day(OWNS)
    assert n.day(SOLD) == "superseded"
    engine.store.retract_fact(n.id("sold"), "that was a different Ada", by="agent")
    assert n.day(TRAM) == "active"


def test_it_stays_retired_when_something_else_ends_it_too(engine, fake):
    n = Nights(engine, fake)
    n.day(OWNS)
    n.day(SOLD)
    assert n.day(GAVE) == "superseded"
    engine.store.retract_fact(n.id("sold"), "wrong", by="agent")
    assert n.day(TRAM) == "superseded"
    assert engine.store.one("SELECT superseded_by FROM facts WHERE relation='owns'")["superseded_by"] == n.id("gave away")


def test_the_night_after_brings_back_what_is_still_true_and_does_not_retire_it_again(engine, fake):
    n = Nights(engine, fake)
    n.day(OWNS)
    assert n.day(SOLD) == "superseded" and n.asked == 0
    n.still_true = True
    assert n.day(TRAM) == "active"
    assert n.day(SOLD) == "active"
    engine.store.undo_journal(engine.store.one("SELECT id FROM journal WHERE kind='still_true'")["id"])
    assert n.status("owns") == "superseded"


def test_a_retired_fact_is_looked_at_one_time_and_again_when_something_new_comes_in(engine, fake):
    n = Nights(engine, fake)
    n.day(OWNS)
    n.day(SOLD)
    n.day(TRAM)
    after_the_first_look = n.asked
    assert after_the_first_look > 0
    n.day(("The tram is on time.", "tram | is | on time | {w} | asserted | -"))
    assert n.asked == after_the_first_look
    n.day(GAVE)
    assert n.asked > after_the_first_look


def test_what_the_user_undid_is_not_done_again(engine, fake):
    n = Nights(engine, fake)
    n.day(OWNS)
    n.day(SOLD)
    engine.store.undo_journal(engine.store.one("SELECT id FROM journal WHERE kind='superseded'")["id"])
    assert n.day(SOLD) == "active"


def test_the_facts_of_a_dropped_line_go_and_come_back_with_it(engine, fake):
    n = Nights(engine, fake)
    n.day(OWNS)
    n.day(SOLD)
    line = engine.store.one("SELECT id FROM windows WHERE text=?", (SOLD[0],))["id"]
    engine.store.drop_windows([line], "a joke")
    assert n.day(TRAM) == "active" and n.status("sold") == "unsourced"
    engine.store.undo_journal(engine.store.one("SELECT id FROM journal WHERE kind='windows_dropped'")["id"])
    assert n.day(TRAM) == "superseded" and n.status("sold") == "active"


def test_a_line_that_somebody_else_said_is_read_again(engine, fake):
    n = Nights(engine, fake)
    likes = ("I like rye bread.", "Joey | likes | rye bread | {w} | asserted | -")
    n.day(OWNS, likes)
    line = engine.store.one("SELECT id FROM windows WHERE text=?", (likes[0],))["id"]
    engine.store.relabel_speaker([line], "Maria", "Maria wrote it")
    n.facts[likes[0]] = "Maria | likes | rye bread | {w} | asserted | -"
    n.day(TRAM)
    assert {f["subject"]: f["status"] for f in engine.store.q("SELECT subject, status FROM facts WHERE relation='likes'")} == {"Joey": "unsourced", "Maria": "active"}

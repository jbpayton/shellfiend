"""A fact that says that something is not so keeps its "not" in its words, and things can change back."""
import json
import re
import time

import pytest

from associative_memory.sleep import SleepRunner
from associative_memory.sleep.runner import with_its_not


SAID = "Not that, we said."


@pytest.mark.parametrize("relation, object, said", [
    ("writes reports in", "Celsius", "does not writes reports in"),
    ("is allergic to", "cats", "is not allergic to"),
    ("can enter", "the vault", "can not enter"),
    ("has", "a key", "does not has"),
])
def test_a_negated_fact_says_not(relation, object, said):
    assert with_its_not(relation, object, SAID) == said


@pytest.mark.parametrize("relation, object", [("does not eat", "nuts"), ("never visits", "Lyon"), ("no longer owns", "a car"),
                                              ("cannot reach", "the shelf"), ("eats", "no nuts")])
def test_a_not_that_is_there_is_not_said_twice(relation, object):
    assert with_its_not(relation, object, SAID) == relation


def test_a_verb_that_says_no_by_itself_gets_no_second_not():
    assert with_its_not("refuses", "stamps", "The machine takes coins. It refuses stamps.") == "refuses"


def nights(engine, fake, *days):
    """One night after each day. A day is a list of (what was said, the fact that the model reads in it)."""
    facts = {said: fact for day in days for said, fact in day}

    def chat(prompt):
        if not prompt.startswith("Extract facts"):
            return ""
        lines = prompt.split("Lines:\n")[-1]
        return "\n".join(f"{facts[text].format(w='w' + i)}" for i, text in re.findall(r"^w(\d+) \(.*?TEXT: (.*)$", lines, re.M) if text in facts)
    fake.chat_fn = chat
    fake.says(True)
    at = engine.store.one("SELECT max(said) AS last FROM windows")["last"] or time.time() - 86400
    for n, day in enumerate(days):
        for said, _ in day:
            at += 60
            engine.capture_turn(f"s{at}", "", "", [{"role": "user", "content": said, "timestamp": at}])
        assert SleepRunner(engine, model="fake-9b", max_wait_s=0).run()["status"] == "complete"
    return {f"{f['relation']} {f['object']}": f["status"] for f in engine.store.q("SELECT relation, object, status FROM facts")}


OPEN = ("The bakery opens on Sundays.", "bakery | opens on | Sundays | {w} | asserted | -")
NOT = ("The bakery is not open on Sundays from now on.", "bakery | opens on | Sundays | {w} | negated | -")
AGAIN = ("Good news, the bakery opens on Sundays again.", "bakery | opens on | Sundays | {w} | asserted | -")
IS_SO, IS_NOT_SO = "opens on Sundays", "does not opens on Sundays"


def test_a_not_retires_what_was_so(engine, fake):
    assert nights(engine, fake, [OPEN], [NOT]) == {IS_SO: "superseded", IS_NOT_SO: "active"}


@pytest.mark.parametrize("days", [([OPEN], [NOT], [AGAIN]), ([OPEN, NOT, AGAIN],), ([OPEN], [NOT, AGAIN]), ([OPEN, NOT], [AGAIN])])
def test_what_is_so_again_is_active_again(engine, fake, days):
    assert nights(engine, fake, *days) == {IS_SO: "active", IS_NOT_SO: "superseded"}


def test_a_value_can_come_back(engine, fake):
    lives = lambda city, words: (words, f"Ines | lives in | {city} | {{w}} | asserted | -")
    days = [lives("Lyon", "Ines lives in Lyon.")], [lives("Ghent", "Ines moved to Ghent.")], [lives("Lyon", "Ines moved back to Lyon.")]
    assert nights(engine, fake, *days) == {"lives in Lyon": "active", "lives in Ghent": "superseded"}


def test_a_change_in_other_words_is_found_and_what_is_so_again_can_be_undone(engine, fake):
    paints = ("Ada paints landscapes.", "Ada | paints | landscapes | {w} | asserted | -")
    stopped = ("Ada threw away her brushes.", "Ada | threw away | her brushes | {w} | asserted | -")
    assert nights(engine, fake, [paints], [stopped])["paints landscapes"] == "superseded"
    assert nights(engine, fake, [("Ada paints landscapes again.", paints[1])])["paints landscapes"] == "active"
    engine.store.undo_journal(engine.store.one("SELECT id FROM journal WHERE kind='so_again'")["id"])
    assert engine.store.one("SELECT status FROM facts WHERE relation='paints'")["status"] == "superseded"


def test_a_plan_ends_what_is_so_when_its_day_has_come(engine, fake):
    said = time.time() - 40 * 86400
    day = lambda n: time.strftime("%Y-%m-%d", time.localtime(said + n * 86400))
    facts = {"I live in Lyon.": "Joey | lives in | Lyon | w1 | asserted | -",
             "I move to Ghent soon.": f"Joey | moves to | Ghent | w1 | asserted | {day(20)}",
             "The tram is late.": "tram | is | late | w1 | asserted | -", "The tram is red.": "tram | is painted | red | w1 | asserted | -"}
    fake.chat_fn = lambda prompt: next((f for text, f in facts.items() if text in prompt), "") if prompt.startswith("Extract facts") else ""
    fake.says(True)
    status = []
    for n, text in ((0, "I live in Lyon."), (5, "I move to Ghent soon."), (10, "The tram is late."), (22, "The tram is red.")):
        engine.capture_turn(f"s{n}", "", "", [{"role": "user", "content": text, "timestamp": said + n * 86400}])
        SleepRunner(engine, model="fake-9b", max_wait_s=0, now=said + n * 86400 + 3600).run()
        status.append(engine.store.one("SELECT status FROM facts WHERE object='Lyon'")["status"])
    assert status == ["active", "active", "active", "superseded"]


def test_a_no_of_the_model_keeps_the_old_fact(engine, fake):
    fake_says, fake.says = fake.says, lambda _: fake_says(False)
    paints = ("Ada paints landscapes.", "Ada | paints | landscapes | {w} | asserted | -")
    cooks = ("Ada cooks soup.", "Ada | cooks | soup | {w} | asserted | -")
    assert nights(engine, fake, [paints], [cooks]) == {"paints landscapes": "active", "cooks soup": "active"}


def test_an_agent_that_looks_it_up_sees_the_not(engine, fake):
    nights(engine, fake, [NOT])
    recalled = json.loads(engine.tools.dispatch("sophia_recall", {"query": "bakery Sundays"}))
    assert [fact for item in recalled["items"] for fact in item["facts"] or []] == ["bakery | does not opens on | Sundays"]


def test_a_fact_from_before_gets_its_not_in_the_next_night(engine, fake):
    nights(engine, fake, [NOT])
    engine.store.x("UPDATE facts SET relation='opens on', relation_norm='opens on'")
    assert nights(engine, fake, [("The tram is late.", "tram | is | late | {w} | asserted | -")]) == {IS_NOT_SO: "active", "is late": "active"}
    assert "not" in engine.store.one("SELECT text FROM fts WHERE kind='fact' AND item_id=(SELECT id FROM facts WHERE modality='negated')")["text"]

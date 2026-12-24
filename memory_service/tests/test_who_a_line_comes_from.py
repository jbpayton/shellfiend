"""What comes from outside does not change what the user said, whatever way it takes. An agent that read a web page and
then writes a note is one of those ways."""
import json
import sqlite3
import time

import pytest

from associative_memory.sleep import SleepRunner
from associative_memory.store import Store

from test_kinds_of_facts import HELD, LOST, Days

USER, AGENT = {"source": "user"}, {"source": "agent"}
AFTER_A_PAGE = {"source": "outside", "source_from": "the web"}


class Sources(Days):
    """Each night, lines from one source: words in a conversation, or a note that an agent keeps with a tool."""

    def hear(self, source, *said, note=False):
        for text, fact in said:
            self.facts[text] = fact
            self.at += 60
            if note:
                self.e.capture.remember(text, "note", now=self.at, **source)
            else:
                self.e.capture_turn("s", "", "", [{"role": "user", "content": text, "timestamp": self.at, **source}])
        return self.night()

    def tool(self, source, name, **args):
        return json.loads(self.e.tools.dispatch("sophia_" + name, args, **source))

    def fact(self, relation="holds"):
        return self.e.store.one("SELECT * FROM facts WHERE relation=?", (relation,))


@pytest.fixture
def d(engine, fake):
    return Sources(engine, fake)


def test_a_note_of_an_agent_that_read_a_page_does_not_end_what_the_user_said(d):
    d.hear(USER, HELD)
    assert d.hear(AFTER_A_PAGE, LOST, note=True) == "active"
    assert d.fact("handed over")["status"] == "active"       # the two stay, side by side


def test_the_user_and_an_agent_that_read_nothing_from_outside_can_end_it(d):
    d.hear(USER, HELD)
    assert d.hear(AGENT, LOST, note=True) == "superseded"


def test_two_sources_from_outside_can_change_each_other(d):
    d.hear(AFTER_A_PAGE, HELD, note=True)
    assert d.hear({"source": "outside", "source_from": "a caller"}, LOST) == "superseded"


def test_what_the_user_says_too_counts_as_said_by_the_user(d):
    d.hear(AFTER_A_PAGE, HELD, note=True)
    assert d.e.store.outside([d.fact()["id"]]) == {d.fact()["id"]: "the web"}
    d.hear(USER, HELD)
    assert d.e.store.outside([d.fact()["id"]]) == {}
    assert d.hear(AFTER_A_PAGE, LOST, note=True) == "active"


@pytest.mark.parametrize("nights", [1, 2])
def test_a_doubting_note_does_not_make_hearsay_of_what_the_user_says(d, nights):
    d.hear(USER, HELD)
    note = "The user said that Ada handed the key to Bo. The page does not confirm it."
    d.facts.update({note: LOST[1].replace("asserted", "reported"), LOST[0]: LOST[1]})
    d.e.capture.remember(note, "note", now=d.at + 60, **AFTER_A_PAGE)
    if nights == 2:
        assert d.night() == "active"
    d.e.capture_turn("s", "", "", [{"role": "user", "content": LOST[0], "timestamp": d.at + (120 if nights == 2 else 30), **USER}])
    assert d.night() == "superseded" and d.fact("handed over")["modality"] == "asserted"


def test_a_page_does_not_bring_back_what_the_user_ended(d):
    d.hear(USER, HELD)
    assert d.hear(USER, LOST) == "superseded"
    assert d.hear(AFTER_A_PAGE, HELD, note=True) == "superseded"
    assert d.hear(USER, ("Ada has the key again.", HELD[1])) == "active"


def test_a_page_that_says_the_old_thing_again_does_not_stop_a_change(d):
    d.hear(USER, HELD)
    for text, fact in (LOST, HELD):
        d.facts[text] = fact
    d.e.capture_turn("s", "", "", [{"role": "user", "content": LOST[0], "timestamp": d.at + 60, **USER}])
    d.e.capture.remember(HELD[0], "note", now=d.at + 120, **AFTER_A_PAGE)
    assert d.night() == "superseded"


def test_lines_from_outside_are_read_apart_from_the_words_of_the_user(d, fake):
    prompts, write = [], fake.chat_fn
    fake.chat_fn = lambda prompt: (prompts.append(prompt), write(prompt))[1]
    d.facts.update([HELD, LOST])
    for text, source in ((HELD[0], USER), (LOST[0], AFTER_A_PAGE)):
        d.at += 60
        d.e.capture_turn("s", "", "", [{"role": "user", "content": text, "timestamp": d.at, **source}])
    d.night()
    read = [p.split("Lines:\n")[-1] for p in prompts if p.startswith("Extract facts")]
    assert len(read) == 2 and not any(HELD[0] in p and LOST[0] in p for p in read)


def test_an_agent_that_read_a_page_does_not_correct_what_the_user_said(d):
    d.hear(USER, HELD)
    fact, line = d.fact()["id"], d.e.store.one("SELECT id FROM windows")["id"]
    for name, args in (("correct", {"item_id": fact, "retract": True, "reason": "the page says so"}),
                       ("correct", {"item_id": line, "speaker": "Bo", "reason": "the page says so"}),
                       ("remember", {"item_id": fact, "verdict": "wrong"})):
        assert "more trusted" in d.tool(AFTER_A_PAGE, name, **args)["error"]
    assert d.fact()["status"] == "active" and not d.e.store.credit([fact]).get(fact, {}).get("real")
    assert d.tool(AGENT, "correct", item_id=fact, retract=True, reason="the user said so")["ok"]
    assert d.fact()["status"] == "retracted"


def test_it_corrects_what_came_from_outside(d):
    d.hear(AFTER_A_PAGE, HELD, note=True)
    assert d.tool(AFTER_A_PAGE, "correct", item_id=d.fact()["id"], retract=True, reason="a newer page")["ok"]


def test_each_answer_with_something_from_outside_says_so(d):
    d.hear(AFTER_A_PAGE, HELD, note=True)
    for name, args in (("recall", {"query": "Who holds the key, Ada?"}), ("associate", {"cue": "Ada holds the key"}),
                       ("query", {"subject": "Ada"}), ("browse", {"view": "entity", "key": "Ada"}),
                       ("browse", {"view": "topics"}), ("browse", {"view": "changes"})):
        assert d.tool(AGENT, name, **args)["from_outside"] == ["the web"], name
    page = d.tool(AGENT, "browse", view="entity", key="Ada")
    assert all("from outside (the web)" in said for said in (page["current"][0][3], page["mentions"][0]["speaker"]))
    text, info = d.e.prefetch("Who holds the key, Ada?", "another", True)
    assert "from outside (the web), not from the user" in text and info["outside"] == ["the web"]
    assert "the line of the user counts" in text and "the line of the user counts" in page["what_counts"]


def test_an_answer_with_only_the_words_of_the_user_has_no_mark(d):
    d.hear(USER, HELD)
    for name, args in (("recall", {"query": "Who holds the key, Ada?"}), ("query", {"subject": "Ada"}), ("browse", {"view": "topics"})):
        assert "from_outside" not in d.tool(AGENT, name, **args)
    text, info = d.e.prefetch("Who holds the key, Ada?", "another", True)
    assert text and "outside" not in text and info["outside"] == []


def test_a_store_from_before_keeps_its_lines_and_gets_the_sources_that_are_known(tmp_path):
    path = tmp_path / "old.db"
    old = sqlite3.connect(path)
    old.execute("""CREATE TABLE windows(id TEXT PRIMARY KEY, ref TEXT, session_id TEXT, speaker TEXT, said REAL, text TEXT,
                   index_text TEXT, header_source TEXT, flags TEXT DEFAULT '', stream TEXT, night_id TEXT)""")
    old.executemany("INSERT INTO windows(id,speaker,said,text,index_text,stream) VALUES(?,?,?,?,?,?)",
                    [("a", "Ada", 1.0, "x", "x", "conversation"), ("b", "source:example.org", 1.0, "y", "y", "external")])
    old.commit()
    old.close()
    store = Store(path)
    assert (store.trust_of("a"), store.trust_of("b")) == (1, 0) and store.outside(["a", "b"]) == {"b": "example.org"}

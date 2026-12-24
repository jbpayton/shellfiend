"""What happened stays true and can only have been a mistake. What is so can end. A page does not end what a person said."""
import re
import time

from associative_memory.sleep import SleepRunner
from associative_memory.sleep.runner import parse_facts

HELD = ("Ada holds the key.", "Ada | holds | the key | {w} | asserted | -")
LOST = ("Ada handed the key to Bo.", "Ada | handed over | the key to Bo | {w} | asserted | -")


class Days:
    """`can_end` and `mistake` are the answers of the model to those two questions. To "does it end?" it says yes."""

    def __init__(self, engine, fake, can_end=True, mistake=False):
        self.e, self.facts, self.at, self.asked, self.link = engine, {}, time.time() - 86400, {"can_end": 0, "mistake": 0, "ends": 0}, ""

        def readout(prompt):
            kind = "can_end" if "can stop being" in prompt else "mistake" if "was a mistake" in prompt else "ends"
            self.asked[kind] += "old_fact" in prompt or kind == "can_end"
            fake.says({"can_end": can_end, "mistake": mistake, "ends": '"statement"' not in prompt}[kind])
            answer, fake.readout = fake.readout(prompt), readout
            return answer
        fake.readout, fake.chat_fn = readout, self.write

    def write(self, prompt):
        lines = re.findall(r"^w(\d+) \(.*?(?: TEXT: |\): )(.*)$", prompt.split("Lines:\n")[-1], re.M)
        if prompt.startswith("Extract facts"):
            return "\n".join(self.facts[text].format(w="w" + i) for i, text in lines if text in self.facts)
        return self.link if prompt.startswith("You are indexing") else ""

    def night(self, *said, page=False):
        for text, fact in said:
            self.facts[text] = fact
            self.at += 60
            if page:
                self.e.capture.ingest_document(text, "https://example.org", "A page")
                self.e.store.x("UPDATE windows SET said=? WHERE stream='external'", (self.at,))
                self.e.store.x("UPDATE chunks SET headroom='novel'")
            else:
                self.e.capture_turn("s", "", "", [{"role": "user", "content": text, "timestamp": self.at}])
        time.sleep(1.1 if self.e.store.get_meta("last_sleep") else 0)
        steps = ["settle", "contextualize", "relate", "integrate", "second_look", "index", "tidy"]
        assert SleepRunner(self.e, model="fake-9b", max_wait_s=0, steps=steps).run()["status"] == "complete"
        return self.e.store.one("SELECT status FROM facts WHERE relation='holds'")["status"]


def test_what_is_so_can_end_and_each_fact_is_sorted_one_time(engine, fake):
    d = Days(engine, fake)
    d.night(HELD)
    assert d.night(LOST) == "superseded"
    n = d.asked["can_end"]
    d.night(("Ada left.", "Ada | left | the hall | {w} | asserted | -"))
    assert d.asked["can_end"] <= n + 1


def test_what_happened_does_not_end(engine, fake):
    d = Days(engine, fake, can_end=False)
    d.night(HELD)
    assert d.night(LOST) == "active" and d.asked["mistake"] > 0


def test_what_happened_can_have_been_a_mistake(engine, fake):
    d = Days(engine, fake, can_end=False, mistake=True)
    d.night(HELD)
    assert d.night(LOST) == "corrected"
    text, _ = engine.recall.prefetch("Who holds the key, Ada?", "another")
    assert "was a mistake, corrected on" in text and "How it changed" not in text


def test_a_line_that_corrects_another_one_is_asked_about_as_a_mistake(engine, fake):
    d = Days(engine, fake, mistake=True)
    d.link = "w1 | Ada holds the key | -\nw2 | not Ada but Cy | corrects w1"
    assert d.night(HELD, ("Sorry, Cy has it.", "Cy | keeps | it | {w} | asserted | -")) == "corrected"


def test_a_page_does_not_end_what_a_person_said(engine, fake):
    d = Days(engine, fake)
    d.night(HELD)
    assert d.night(LOST, page=True) == "active"


def test_how_it_changed_comes_with_a_message_about_it(engine, fake):
    d = Days(engine, fake)
    d.night(HELD)
    text, _ = engine.recall.prefetch("Does Ada hold the key?", "another")
    assert "How it changed" not in text
    d.night(LOST)
    text, _ = engine.recall.prefetch("Does Ada hold the key?", "another")
    assert re.search(r"How it changed, by date:\n- [\d-]+ until [\d-]+: Ada holds the key\n- [\d-]+: Ada handed over the key to Bo", text)
    assert len(text) <= engine.cfg["inject_chars"]


def test_what_is_done_to_nothing_is_a_fact_too():
    facts = parse_facts("Viktor | retired | - | w1 | asserted | last week\nThe boiler | broke down | - | w1 | asserted | -", 1)
    assert [(f["subject"], f["relation"], f["object"]) for f in facts] == [("Viktor", "has", "retired"), ("The boiler", "has", "broke down")]

"""A batch of lines that got no answer from the model is not marked as done. The next night reads it again."""
import time

from associative_memory.sleep import SleepRunner

from test_the_second_look import OWNS, TRAM, Nights


def _night(engine):
    time.sleep(1.1)                                   # a night has the second in its name
    return SleepRunner(engine, model="fake-9b", max_wait_s=0).run()


def _say(engine, n, session, said):
    text, fact = said
    n.facts[text] = fact
    engine.capture_turn(session, "", "", [{"role": "user", "content": text, "timestamp": n.at}])


def test_lines_with_no_answer_are_read_the_next_night(engine, fake):
    n = Nights(engine, fake)
    _say(engine, n, "a", OWNS)
    _say(engine, n, "b", TRAM)

    def no_answer_about_the_kiln(prompt):
        if "kiln" in prompt:
            raise RuntimeError("used all of its tokens for reasoning")
        return n.read(prompt)
    fake.chat_fn = no_answer_about_the_kiln
    stats = _night(engine)["stats"]
    assert stats["relate"]["unanswered"] == 1 and stats["relate"]["new_facts"] == 1
    fake.chat_fn = n.read
    assert _night(engine)["stats"]["relate"]["new_facts"] == 1
    assert n.status("owns") == "active"


def test_a_night_in_which_no_batch_got_an_answer_says_so(engine, fake):
    n = Nights(engine, fake)
    _say(engine, n, "a", OWNS)

    def no_answer(prompt):
        raise RuntimeError("no answer")
    fake.chat_fn = no_answer
    assert "relate" in _night(engine)["status"]
    fake.chat_fn = n.read
    _night(engine)
    assert n.status("owns") == "active"

"""A long message is kept as several lines. Each line keeps its place in the message and shows how the message begins,
and the commands of agents take no place from what was said."""
import json
import time

from associative_memory.sleep import SleepRunner
from associative_memory.sleep.runner import whole_messages

VET = ("The vet called about Biscuit, the beagle of my neighbour Ines. She was there on Tuesday. It took an hour. "
       "He must not eat chicken any more. The next shot is due in March. The bill comes by mail. "
       "Keep him away from the stairs. He sleeps a lot now. That is normal.")


def tell(engine, *messages):
    engine.capture_turn("s", "", "", [{"role": "user", "content": m, "timestamp": time.time() - 60 + i} for i, m in enumerate(messages)])


def test_the_night_reads_a_message_in_its_order_and_in_one_piece(engine, fake):
    seen = []
    fake.chat_fn = lambda prompt: seen.append(prompt) or ""
    tell(engine, *(VET.replace("Biscuit", name) for name in ("Biscuit", "Waffle", "Pretzel", "Noodle")))
    SleepRunner(engine, model="fake-9b", max_wait_s=0, steps=["settle", "contextualize", "relate"]).run()
    for start in ("You are indexing", "Extract facts"):
        lines = next(p for p in seen if p.startswith(start)).split("Lines:\n")[-1].splitlines()
        assert len(lines) == 12
        for i, name in enumerate(("Biscuit", "Waffle", "Pretzel", "Noodle")):
            first, second, third = lines[3 * i:3 * i + 3]
            assert name in first and "goes on" not in first
            assert "chicken" in second and "stairs" in third
            assert all(f"goes on from w{3 * i + 1})" in line for line in (second, third))


def test_a_batch_cuts_only_a_message_that_is_longer_than_a_batch():
    rows = [{"ref": ref, "n": n} for ref, many in (("a", 3), ("b", 2), ("c", 7), ("d", 1)) for n in range(many)]
    batches = whole_messages(rows, 4)
    assert [[r["ref"] for r in b] for b in batches] == [["a"] * 3, ["b"] * 2, ["c"] * 4, ["c"] * 3 + ["d"]]
    assert [r for b in batches for r in b] == rows and whole_messages([], 4) == []


def test_a_later_piece_that_is_found_shows_how_its_message_begins(engine):
    tell(engine, VET)
    items = json.loads(engine.tools.dispatch("sophia_recall", {"query": "the vet called about Biscuit, he must not eat chicken"}))["items"]
    piece = next(it for it in items if "chicken" in it["text"])
    assert piece["message_begins"].startswith("The vet called about Biscuit")
    assert not next(it for it in items if it["text"].startswith("The vet"))["message_begins"]
    given = engine.recall.format(engine.recall.candidates("must not eat chicken")[0], 4000)
    assert 'from a message that begins "The vet called about Biscuit' in given


def test_old_commands_take_no_place_in_the_search_by_words(engine):
    tell(engine, "The boiler in cellar K7731 leaks.")
    for i in range(80):
        engine.capture_turn("w", "", "", [
            {"role": "assistant", "content": "", "tool_calls": [{"id": f"c{i}", "function": {"name": "bash", "arguments": json.dumps({"command": f"grep K7731 K7731 {i}"})}}]},
            {"role": "tool", "tool_call_id": f"c{i}", "content": "K7731 K7731"}])
    engine.store.set_meta("last_sleep_ts", time.time() + 1)
    keep = engine.recall._non_scaffolding_ids()
    assert all("K7731" in t["text"] and "action" in t["flags"] for t in engine.store.windows_by_ids([i for i, _ in engine.store.fts("K7731", "window", 10)]).values())
    found = engine.store.windows_by_ids([i for i, _ in engine.store.fts("K7731", "window", 10, keep)])
    assert [w["text"] for w in found.values()] == ["The boiler in cellar K7731 leaks."]

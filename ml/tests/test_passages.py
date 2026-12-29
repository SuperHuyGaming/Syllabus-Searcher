import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import passages as p


def test_chunks_cover_the_whole_text_and_overlap():
    text = " ".join(f"word{i}" for i in range(900))
    spans = p.chunk(text, size=500, overlap=100)
    assert spans[0][0] == 0 and spans[-1][1] == len(text)
    assert all(b - a <= 500 for a, b in spans)
    assert all(prev[1] - nxt[0] == 100 for prev, nxt in zip(spans, spans[1:]))


def test_chunk_prefers_a_line_break():
    text = "a" * 70 + "\n" + "b" * 100
    assert p.chunk(text, size=100, overlap=0)[0] == (0, 70)


def test_chunk_handles_empty_text_and_refuses_an_overlap_that_never_ends():
    assert p.chunk("  \n ") == []
    with pytest.raises(ValueError):
        p.chunk("abc", size=10, overlap=10)


def test_locate_ignores_spacing_case_and_punctuation():
    text = "Grading.\nLate  work: loses\n10% per day. Other rules."
    (start, end), = p.locate("late work loses 10% per day", text)
    assert text[start:end] == "Late  work: loses\n10% per day"


def test_locate_finds_every_copy_and_skips_tiny_spans():
    text = "Office hours by appointment. Office hours by appointment."
    assert len(p.locate("office hours by appointment", text)) == 2
    assert p.locate("hours", text) == []
    assert p.locate("final exam on May 12", text) == []


def test_relevant_needs_half_of_the_answer():
    chunks = [(0, 100), (90, 200)]
    assert p.relevant(chunks, [(60, 110)]) == {0}
    assert p.relevant(chunks, [(92, 99)]) == {0, 1}
    assert p.relevant(chunks, []) == set()


def test_bm25_prefers_the_rare_word_and_matches_stems():
    docs = ["the exam is in May", "exam exam grading", "attendance policies matter"]
    assert p.order(p.bm25("attendance policy", docs))[0] == 2
    assert p.bm25("zebra", docs).tolist() == [0, 0, 0]


def test_bm25_matches_a_hand_worked_example():
    # Two documents of two words; "cat" is in one: idf = ln(1 + 1.5/1.5) = ln 2, and tf = 1 at mean length gives 1.
    assert p.bm25("cat", ["cat dog", "dog bird"]) == pytest.approx([np.log(2), 0])


def test_fuse_rewards_agreement():
    assert p.fuse([[0, 1, 2], [2, 1, 0]]) == [0, 2, 1]
    assert p.fuse([[0, 1, 2], [1, 2, 0]])[0] == 1


def test_score():
    assert p.score([4, 2, 7], {2}) == {"hit@1": 0, "hit@3": 1, "hit@5": 1, "mrr@10": 0.5}
    assert p.score(list(range(20)), {15}) == {"hit@1": 0, "hit@3": 0, "hit@5": 0, "mrr@10": 0}


def test_interval_is_wider_when_questions_share_a_syllabus():
    values = [1] * 20 + [0] * 20
    _, low, high = p.interval(values, [0] * 20 + [1] * 20)
    _, low2, high2 = p.interval(values, range(40))
    assert (low, high) == (0, 1)
    assert low2 > 0.3 and high2 < 0.7


def test_summary_picks_the_winner_on_validation_not_on_test():
    from summary import summary

    def scores(place):
        return {"ms_per_question": 1.0, "scores": [p.score([0] * (place - 1) + [1], {1})] * 4}

    questions = [{"syllabus": s, "type": "yes/no"} for s in "aabb"]
    run = {
        "data": {"test": {"scored": 4, "syllabi": 2}},
        "pieces_per_syllabus": 9,
        "results": {
            "val": {"keyword (BM25)": scores(3), "x": scores(1), "y": scores(2)},
            "test": {"keyword (BM25)": scores(4), "x": scores(2), "y": scores(1)},
        },
        "test_questions": questions,
    }
    tuned = {**run, "training_pairs": 5, "training_minutes": 1.0, "results": {
        split: {"keyword (BM25)": ways["keyword (BM25)"], "z (fine-tuned)": scores(5)} for split, ways in run["results"].items()
    }}
    text = summary([run, tuned])
    assert "**x** (best on validation)" in text and "**y**" not in text
    assert "mrr@10: +25.0 (+25.0 to +25.0) points" in text
    assert "average 1 training runs" in text and "z (fine-tuned)" in text

"""Joins the runs of passage_search.py (ready-made models, and one a random seed) into one table in Markdown.

    python summary.py results/*.json
"""
import json
import sys
from pathlib import Path

import numpy as np

import passages as p

METRICS = ["hit@1", "hit@3", "hit@5", "mrr@10"]
BASE = "keyword (BM25)"


def average(runs, split):
    """Way of searching -> metric -> one value a question, averaged over the runs that tried it."""
    ways = list(dict.fromkeys(way for run in runs for way in run["results"][split]))
    return {
        way: {m: np.mean([[s[m] for s in run["results"][split][way]["scores"]] for run in having(runs, split, way)], axis=0)
              for m in METRICS}
        for way in ways
    }


def having(runs, split, way):
    return [run for run in runs if way in run["results"][split]]


def cell(values, groups, sign=False):
    mean, low, high = p.interval(values, groups)
    plus = "+" if sign else ""
    return f"{100 * mean:{plus}.1f} ({100 * low:{plus}.1f} to {100 * high:{plus}.1f})"


def summary(runs):
    val, test = average(runs, "val"), average(runs, "test")
    groups = [q["syllabus"] for q in runs[0]["test_questions"]]
    chosen = max(val, key=lambda way: val[way]["mrr@10"].mean())
    info = runs[0]["data"]["test"]
    trained = [run for run in runs if run.get("training_pairs")]
    lines = [
        f"Test set: {info['scored']} questions about {info['syllabi']} syllabi. "
        f"Fine-tuned rows average {len(trained)} training runs. Brackets are 95% intervals, resampling syllabi.",
        "",
        "| Way of searching | Validation MRR@10 | Test hit@1 | Test hit@5 | Test MRR@10 | ms a question |",
        "|---|---|---|---|---|---|",
    ]
    for way in test:
        ms = np.mean([run["results"]["test"][way]["ms_per_question"] for run in having(runs, "test", way)])
        name = f"**{way}** (best on validation)" if way == chosen else way
        lines.append(
            f"| {name} | {100 * val[way]['mrr@10'].mean():.1f} | {cell(test[way]['hit@1'], groups)} | "
            f"{cell(test[way]['hit@5'], groups)} | {cell(test[way]['mrr@10'], groups)} | {ms:.0f} |"
        )
    lines += ["", f"The way chosen on validation, against {BASE}, on the same test questions:", ""]
    lines += [f"- {m}: {cell(test[chosen][m] - test[BASE][m], groups, sign=True)} points" for m in METRICS]
    lines += ["", "| Kind of question | Questions | Keyword hit@5 | Chosen hit@5 |", "|---|---|---|---|"]
    types = np.array([q["type"] for q in runs[0]["test_questions"]])
    for kind in sorted(set(types)):
        at = types == kind
        lines.append(f"| {kind} | {at.sum()} | {100 * test[BASE]['hit@5'][at].mean():.1f} | {100 * test[chosen]['hit@5'][at].mean():.1f} |")
    lines += ["", "```json", json.dumps({
        "data": runs[0]["data"], "pieces_per_syllabus": round(runs[0]["pieces_per_syllabus"], 1),
        "training_pairs": [run["training_pairs"] for run in trained],
        "training_minutes": [round(run["training_minutes"], 1) for run in trained],
        "test_mrr_by_seed": {way: [round(100 * float(np.mean([s["mrr@10"] for s in run["results"]["test"][way]["scores"]])), 1)
                                   for run in trained] for way in test if "fine-tuned" in way},
    }, indent=1), "```"]
    return "\n".join(lines)


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    print(summary([json.loads(Path(f).read_text(encoding="utf-8")) for f in sorted(sys.argv[1:])]))

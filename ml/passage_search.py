"""Which way of searching finds the part of a syllabus that answers a student's question?

Test data: SyllabusQA (Fernandez, Scarlatos and Lan, ACL 2024), 5,078 questions people wrote about 63 real
syllabi, with the answers marked in the text. Its train, validation and test sets share no syllabus.

    python passage_search.py --data SyllabusQA --out results            # the ready-made models
    python passage_search.py --data SyllabusQA --out results --seed 1   # the embedder fine-tuned on the train set

Settings are chosen on the validation set only. The test set is scored for the report, never to pick anything.
"""
import argparse
import json
import random
import time
from pathlib import Path

import numpy as np

import passages as p

EMBEDDER = "BAAI/bge-small-en-v1.5"  # 384 numbers a vector, MIT license
ASK = "Represent this sentence for searching relevant passages: "  # what its authors say to put before a question
RERANKERS = {
    "small": "cross-encoder/ms-marco-MiniLM-L6-v2",  # 23 million weights
    "large": "BAAI/bge-reranker-base",  # 278 million; the one Cloudflare hosts, so the one the site could use
}
RERANK_TOP = 10
SPANS = [f"answer_span_{i}" for i in range(1, 6)]


def read_syllabi(root):
    out = {}
    for path in sorted((root / "syllabi" / "syllabi_redacted" / "text").glob("*.txt")):
        raw = path.read_bytes()
        try:
            out[path.stem] = raw.decode("utf-8")
        except UnicodeDecodeError:
            out[path.stem] = raw.decode("latin-1")
    return out


def read_questions(root, split, chunks, syllabi, report):
    """Questions whose marked answer is found in the syllabus. The rest (no answer in the text, or an answer
    the annotator did not copy exactly) can't be scored, so they are counted and left out."""
    rows = json.loads((root / "data" / "dataset_split" / f"{split}.json").read_text(encoding="utf-8"))
    kept, unmarked, missing = [], 0, 0
    for row in rows:
        name = row["syllabus_name"]
        spans = [row[s] for s in SPANS if row.get(s)]
        if not spans:
            unmarked += 1
            continue
        places = [place for span in spans for place in p.locate(span, syllabi[name])]
        gold = p.relevant(chunks[name], places)
        if not gold:
            missing += 1
            continue
        kept.append({"syllabus": name, "question": row["question"], "type": row["question_type"], "gold": gold})
    report[split] = {
        "questions": len(rows), "no_marked_answer": unmarked, "answer_not_found_in_text": missing,
        "scored": len(kept), "syllabi": len({q["syllabus"] for q in kept}),
    }
    return kept


class Searcher:
    """Ranks one syllabus's pieces for a question, every way being compared."""

    def __init__(self, texts):
        self.texts = texts  # syllabus name -> its pieces

    def keyword(self, questions):
        return [p.order(p.bm25(q["question"], self.texts[q["syllabus"]])) for q in questions]

    def meaning(self, model, questions):
        names = sorted({q["syllabus"] for q in questions})
        flat = [t for n in names for t in self.texts[n]]
        vectors = model.encode(flat, normalize_embeddings=True, batch_size=32, show_progress_bar=False)
        at, by_name = 0, {}
        for n in names:
            by_name[n] = vectors[at : at + len(self.texts[n])]
            at += len(self.texts[n])
        asked = model.encode([ASK + q["question"] for q in questions], normalize_embeddings=True, batch_size=32,
                             show_progress_bar=False)
        return [p.order(by_name[q["syllabus"]] @ v) for q, v in zip(questions, asked)]

    def rerank(self, model, questions, rankings):
        pairs = [(q["question"], self.texts[q["syllabus"]][i])
                 for q, r in zip(questions, rankings) for i in r[:RERANK_TOP]]
        scores = model.predict(pairs, batch_size=32, show_progress_bar=False)
        out, at = [], 0
        for r in rankings:
            top = r[:RERANK_TOP]
            best = p.order(scores[at : at + len(top)])
            at += len(top)
            out.append([top[i] for i in best] + r[RERANK_TOP:])
        return out


def fine_tune(questions, texts, seed):
    """Teaches the embedder on the train set: each question should land near its answer and away from the
    piece of the same syllabus that merely shares its words (a hard negative)."""
    from datasets import Dataset
    from sentence_transformers import SentenceTransformer, SentenceTransformerTrainer, SentenceTransformerTrainingArguments
    from sentence_transformers.losses import MultipleNegativesRankingLoss

    rng = random.Random(seed)
    rows = {"anchor": [], "positive": [], "negative": []}
    for q in questions:
        pieces = texts[q["syllabus"]]
        wrong = [i for i in p.order(p.bm25(q["question"], pieces)) if i not in q["gold"]]
        if not wrong:
            continue
        rows["anchor"].append(ASK + q["question"])
        rows["positive"].append(pieces[rng.choice(sorted(q["gold"]))])
        rows["negative"].append(pieces[wrong[0]])
    model = SentenceTransformer(EMBEDDER, device="cpu")
    model.max_seq_length = 256
    batch, epochs = 16, 2
    steps = epochs * (len(rows["anchor"]) // batch)
    SentenceTransformerTrainer(
        model=model,
        args=SentenceTransformerTrainingArguments(
            output_dir="checkpoints", num_train_epochs=epochs, per_device_train_batch_size=batch, learning_rate=2e-5,
            warmup_steps=steps // 10, seed=seed, data_seed=seed, save_strategy="no", logging_steps=25, report_to="none",
            use_cpu=True,
        ),
        train_dataset=Dataset.from_dict(rows).shuffle(seed=seed),
        loss=MultipleNegativesRankingLoss(model),
    ).train()
    model.max_seq_length = 512
    return model, len(rows["anchor"])


def compare(searcher, questions, label, model, rerankers):
    """Every way's ranking for these questions, and how many milliseconds a question took."""
    out, took = {}, {}

    def timed(name, make):
        start = time.perf_counter()
        out[name] = make()
        took[name] = 1000 * (time.perf_counter() - start) / len(questions)

    keyword, meaning, both = "keyword (BM25)", f"meaning ({label})", f"both ({label})"
    timed(keyword, lambda: searcher.keyword(questions))
    timed(meaning, lambda: searcher.meaning(model, questions))
    timed(both, lambda: [p.fuse(pair) for pair in zip(out[keyword], out[meaning])])
    for size, reranker in rerankers.items():
        if size == "small":  # the large one takes many minutes here, so it only gets the ranking the site can make
            timed(f"{both} + {size} reranker", lambda: searcher.rerank(reranker, questions, out[both]))
        if label == "ready-made":  # the same for every seed, so once is enough
            timed(f"{keyword} + {size} reranker", lambda: searcher.rerank(reranker, questions, out[keyword]))
    return out, took


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", type=Path, required=True)
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--seed", type=int, help="fine-tune the embedder with this random seed")
    args = ap.parse_args()

    from sentence_transformers import CrossEncoder, SentenceTransformer

    syllabi = read_syllabi(args.data)
    chunks = {name: p.chunk(text) for name, text in syllabi.items()}
    texts = {name: [syllabi[name][a:b] for a, b in spans] for name, spans in chunks.items()}
    report = {"seed": args.seed, "embedder": EMBEDDER, "rerankers": RERANKERS, "data": {}, "results": {}}
    data = {s: read_questions(args.data, s, chunks, syllabi, report["data"]) for s in ("train", "val", "test")}
    report["pieces_per_syllabus"] = float(np.mean([len(t) for t in texts.values()]))
    print(json.dumps(report["data"], indent=1), flush=True)

    if args.seed is None:
        label, model = "ready-made", SentenceTransformer(EMBEDDER, device="cpu")
        rerankers = {size: CrossEncoder(name, device="cpu") for size, name in RERANKERS.items()}
    else:
        start = time.perf_counter()
        label = "fine-tuned"
        model, report["training_pairs"] = fine_tune(data["train"], texts, args.seed)
        report["training_minutes"] = (time.perf_counter() - start) / 60
        rerankers = {"small": CrossEncoder(RERANKERS["small"], device="cpu")}

    searcher = Searcher(texts)
    for split in ("val", "test"):
        questions = data[split]
        rankings, took = compare(searcher, questions, label, model, rerankers)
        report["results"][split] = {
            name: {"ms_per_question": took[name], "scores": [p.score(r, q["gold"]) for r, q in zip(ranks, questions)]}
            for name, ranks in rankings.items()
        }
        report[split + "_questions"] = [{"syllabus": q["syllabus"], "type": q["type"]} for q in questions]
    args.out.mkdir(parents=True, exist_ok=True)
    name = "ready-made" if args.seed is None else f"seed-{args.seed}"
    (args.out / f"{name}.json").write_text(json.dumps(report), encoding="utf-8")


if __name__ == "__main__":
    main()

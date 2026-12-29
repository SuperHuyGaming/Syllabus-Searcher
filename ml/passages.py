"""Passage search inside one syllabus: cutting the text, ranking the pieces and scoring a ranking.

Nothing here needs a model, so it is all covered by fast tests (tests/test_passages.py).
"""
import math
import re
from collections import Counter

import numpy as np
import snowballstemmer

_stem = snowballstemmer.stemmer("english").stemWord
STOPWORDS = frozenset(
    "a an and are as at be by can do does for from has have how i if in is it its me my of on or our "
    "she he that the their them there they this to was we what when where which who will with you your".split()
)


def tokens(text):
    """Lower-case word stems without the commonest words, like the site's own keyword index."""
    return [_stem(w) for w in re.findall(r"[a-z0-9]+", text.lower()) if w not in STOPWORDS]


def chunk(text, size=1000, overlap=200):
    """Pieces of about `size` characters as (start, end), cut at a line or word break, each repeating the
    last `overlap` characters of the one before. Same sizes as the SyllabusQA paper."""
    if not 0 <= overlap < size:
        raise ValueError("overlap must be smaller than size")
    spans, start = [], 0
    while start < len(text):
        end = min(start + size, len(text))
        if end < len(text):
            window = text[start + size // 2 : end]
            cut = max(window.rfind("\n"), window.rfind(". ") + 1)
            if cut <= 0:
                cut = window.rfind(" ")
            if cut > 0:
                end = start + size // 2 + cut
        if text[start:end].strip():
            spans.append((start, end))
        if end >= len(text):
            break
        start = max(end - overlap, start + 1)
    return spans


def _letters(text):
    """The text's letters and digits only, with each one's place in the original."""
    kept = [(c, i) for i, ch in enumerate(text) for c in ch.lower() if c.isalnum()]
    return "".join(c for c, _ in kept), [i for _, i in kept]


def locate(span, text, least=12):
    """Every place `span` appears in `text`, ignoring spacing, case and punctuation (copying from a PDF
    changes those). Spans with under `least` letters are skipped: "10%" is on every page."""
    needle, _ = _letters(span)
    if len(needle) < least:
        return []
    hay, where = _letters(text)
    found, at = [], hay.find(needle)
    while at != -1:
        found.append((where[at], where[at + len(needle) - 1] + 1))
        at = hay.find(needle, at + 1)
    return found


def relevant(chunks, places, share=0.5):
    """Indexes of the chunks that hold at least `share` of one of the marked answers."""
    return {
        i
        for i, (start, end) in enumerate(chunks)
        for a, b in places
        if min(end, b) - max(start, a) >= share * (b - a)
    }


def bm25(query, docs, k1=1.5, b=0.75):
    """BM25 score of each document for the query (Robertson and Zaragoza, 2009)."""
    bags = [Counter(tokens(d)) for d in docs]
    lengths = [sum(bag.values()) for bag in bags]
    mean = (sum(lengths) / len(lengths) or 1) if lengths else 1
    scores = np.zeros(len(docs))
    for word in set(tokens(query)):
        having = sum(word in bag for bag in bags)
        if not having:
            continue
        idf = math.log(1 + (len(docs) - having + 0.5) / (having + 0.5))
        for i, bag in enumerate(bags):
            tf = bag[word]
            scores[i] += idf * tf * (k1 + 1) / (tf + k1 * (1 - b + b * lengths[i] / mean))
    return scores


def order(scores):
    """Best first; equal scores keep the order of the page."""
    return [int(i) for i in np.argsort(-np.asarray(scores), kind="stable")]


def fuse(rankings, k=60):
    """Reciprocal rank fusion (Cormack, Clarke and Buettcher, 2009): joins rankings whose scores can't be compared."""
    total = Counter()
    for ranking in rankings:
        for place, item in enumerate(ranking, 1):
            total[item] += 1 / (k + place)
    return [item for item, _ in sorted(total.items(), key=lambda kv: (-kv[1], kv[0]))]


def score(ranking, gold):
    """hit@k: is a right piece in the first k? mrr: 1 / the place of the first right piece in the top 10."""
    first = next((place for place, item in enumerate(ranking, 1) if item in gold), None)
    return {
        "hit@1": float(first is not None and first <= 1),
        "hit@3": float(first is not None and first <= 3),
        "hit@5": float(first is not None and first <= 5),
        "mrr@10": 1 / first if first and first <= 10 else 0.0,
    }


def interval(values, groups, rounds=2000, seed=0):
    """Mean of `values` with a 95% interval, resampling whole syllabi: questions about one syllabus are not
    independent, so resampling single questions would make the result look surer than it is."""
    values, groups = np.asarray(values, float), np.asarray(groups)
    names = np.unique(groups)
    sums = np.array([values[groups == g].sum() for g in names])
    counts = np.array([(groups == g).sum() for g in names])
    picks = np.random.default_rng(seed).integers(0, len(names), (rounds, len(names)))
    means = sums[picks].sum(1) / counts[picks].sum(1)
    low, high = np.percentile(means, [2.5, 97.5])
    return float(values.mean()), float(low), float(high)

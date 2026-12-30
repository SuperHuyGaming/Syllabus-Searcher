# Finding the part of a syllabus that answers a question

**Question:** a student asks "Is there a final exam?" about a syllabus of about 24 pieces of text. Which way of searching puts the right piece first?

**Answer:** plain keyword search is right first 59% of the time. Adding a reranking model makes it 71%, and an embedding model fine-tuned on syllabi reaches 76%.

## Results

483 test questions about 13 syllabi the models never saw. Brackets are 95% intervals, resampling whole syllabi.

| Way of searching | Right piece first (hit@1) | In the first five (hit@5) | MRR@10 |
|---|---|---|---|
| Keyword (BM25) | 58.6% (50.1 to 66.6) | 88.4% (84.4 to 92.1) | 71.3 (64.5 to 77.2) |
| Meaning (`bge-small-en-v1.5`, ready-made) | 60.2% (54.5 to 66.2) | 91.5% (86.8 to 95.3) | 72.9 (68.7 to 77.2) |
| Keyword and meaning joined | 63.4% (55.8 to 70.3) | 93.2% (90.4 to 95.5) | 76.1 (71.1 to 80.6) |
| Joined, then a small reranker | 70.2% (64.1 to 75.6) | 94.6% (92.0 to 96.8) | 80.9 (76.3 to 84.7) |
| **Keyword, then `bge-reranker-base`** (on the site) | 71.4% (65.4 to 76.5) | 93.6% (90.9 to 96.0) | 80.6 (76.3 to 84.3) |
| Meaning, fine-tuned | 75.6% (68.7 to 82.0) | 97.0% (94.5 to 98.9) | 84.5 (79.6 to 89.0) |
| Keyword and fine-tuned meaning joined (best on validation) | 70.9% (63.2 to 77.7) | 96.2% (94.0 to 98.2) | 81.5 (76.3 to 86.1) |

- On the same questions, the site's way beats keyword search by 12.8 points at hit@1 (5.4 to 20.9).
- Fine-tuning improves search by meaning by 15.4 points at hit@1 (9.1 to 22.7). Three training runs gave an MRR of 84.3, 84.5 and 84.8.
- The validation set picked "keyword and fine-tuned meaning joined", not the row that did best on the test set. Choosing by test score would be cheating, so both are shown.

## How it works

1. Each syllabus is cut into pieces of 1,000 characters that overlap by 200.
2. **Keyword:** BM25 with word stems.
3. **Meaning:** a sentence embedding model turns the question and each piece into 384 numbers; the closest piece wins.
4. **Joined:** reciprocal rank fusion of both rankings.
5. **Reranker:** a cross-encoder reads the question next to each of the ten best pieces.
6. **Fine-tuning:** 1,323 training questions, each with its right piece and a wrong piece of the same syllabus that shares its words (a hard negative). Two passes with a contrastive loss, about 25 minutes on a free GitHub runner without a GPU.

## Data

[SyllabusQA](https://aclanthology.org/2024.acl-long.557/) (Fernandez, Scarlatos and Lan, ACL 2024): 5,078 questions people wrote about 63 real syllabi. It is downloaded for each run and not kept here. The paper gives it a non-commercial license, so neither the data nor the model trained on it is on the site.

## What to be careful about

- 471 of the 1,103 test questions have no marked answer (many ask for something the syllabus doesn't say), and 149 marked answers could not be found in the text, so they aren't scored.
- 35 test questions have an answer or wording that also appears in the training set. Without them: keyword 56.7%, the site's way 70.5%, fine-tuned 74.6%.
- 13 test syllabi is few, which is why the intervals are wide.
- The questions are about one known syllabus, and none are from GMU. The site searches the 20 newest syllabi of a course at once and uses a simpler word stemmer, so its real score may differ.

## Papers behind it

- Keyword search as the baseline to beat: [BEIR](https://arxiv.org/abs/2104.08663) (Thakur et al., 2021)
- Sentence embeddings: [Sentence-BERT](https://arxiv.org/abs/1908.10084) (Reimers and Gurevych, 2019)
- Joining rankings: [Reciprocal rank fusion](https://plg.uwaterloo.ca/~gvcormac/cormacksigir09-rrf.pdf) (Cormack, Clarke and Buettcher, 2009)
- Reranking: [Passage Re-ranking with BERT](https://arxiv.org/abs/1901.04085) (Nogueira and Cho, 2019)

## Run it

The `ML experiments` workflow runs it all and puts the table in its summary. By hand, with SyllabusQA cloned into this folder:

```
pip install -r requirements.txt
python passage_search.py --data SyllabusQA --out results
python passage_search.py --data SyllabusQA --out results --seed 1
python summary.py results/*.json
```

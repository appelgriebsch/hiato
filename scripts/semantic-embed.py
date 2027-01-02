#!/usr/bin/env python3
"""One-off Semantic embedder (#415). Not a runtime dependency.

Writes little-endian float32 matrices for scripts/semantic-build.ts --assemble.

  UV_CACHE_DIR=/tmp/uv-cache TMPDIR=/tmp \
    /tmp/hiato-semantic-venv/bin/python scripts/semantic-embed.py \
    --model e5 --out /tmp/hiato-semantic-cache/e5

Models, MIT first:
  e5     intfloat/multilingual-e5-small via Xenova ONNX (mean pool, query: prefix)
  potion minishlab/potion-multilingual-128M via model2vec
"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path

import numpy as np

# Pinned to the graph that produced public/semantic/*.bin. MIT stays the base-model licence.
XENOVA_REPO = "Xenova/multilingual-e5-small"
XENOVA_FILE = "onnx/model_quantized.onnx"
XENOVA_REV = "761b726dd34fb83930e26aab4e9ac3899aa1fa78"
XENOVA_SHA256 = "f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193"
TOKENIZER_REPO = "intfloat/multilingual-e5-small"
TOKENIZER_REV = "614241f622f53c4eeff9890bdc4f31cfecc418b3"
POTION_REPO = "minishlab/potion-multilingual-128M"
POTION_REV = "73908c3438cf03b6a01bcb9611d62b23d0726f08"
E5_DIM = 384

ROOT = Path(__file__).resolve().parents[1]
PACKS = ROOT / "public" / "packs"
LEVELS = ("a1", "a2", "b1", "b2", "c1", "c2")
LANGS = ("en", "pt", "de", "es", "fr", "it")


def load_lemmas(lang: str) -> list[dict]:
    rows: list[dict] = []
    for cefr in LEVELS:
        pack = json.loads((PACKS / lang / f"{cefr}.json").read_text())
        for lemma in pack["lemmas"]:
            rows.append(
                {
                    "word": lemma["word"],
                    "gloss": lemma.get("gloss") or "",
                    "pos": lemma.get("pos") or "",
                    "cefr": cefr,
                }
            )
    return rows


def texts_for(rows: list[dict], kind: str, prefix: str) -> list[str]:
    out = []
    for row in rows:
        body = row["word"] if kind == "lemma" else f"{row['word']} {row['gloss']}".strip()
        out.append(f"{prefix}{body}" if prefix else body)
    return out


class Encoder:
    def __init__(self, model: str):
        self.model = model
        self.prefix = ""
        self.name = ""
        if model == "e5":
            self._init_e5()
        elif model == "potion":
            self._init_potion()
        else:
            raise SystemExit(f"unknown model {model}")

    def _init_e5(self) -> None:
        import onnxruntime as ort
        from huggingface_hub import hf_hub_download
        from transformers import AutoTokenizer

        onnx = hf_hub_download(XENOVA_REPO, XENOVA_FILE, revision=XENOVA_REV)
        digest = hashlib.sha256(Path(onnx).read_bytes()).hexdigest()
        if digest != XENOVA_SHA256:
            raise SystemExit(f"onnx sha256 {digest} != {XENOVA_SHA256}")
        self.tok = AutoTokenizer.from_pretrained(TOKENIZER_REPO, revision=TOKENIZER_REV)
        self.session = ort.InferenceSession(onnx, providers=["CPUExecutionProvider"])
        self.prefix = "query: "
        self.name = TOKENIZER_REPO
        self.kind = "e5"
        self.source = {
            "onnx": XENOVA_REPO,
            "file": XENOVA_FILE,
            "revision": XENOVA_REV,
            "sha256": XENOVA_SHA256,
            "tokenizer": TOKENIZER_REPO,
            "tokenizer_revision": TOKENIZER_REV,
        }

    def _init_potion(self) -> None:
        from huggingface_hub import snapshot_download
        from model2vec import StaticModel

        local = snapshot_download(POTION_REPO, revision=POTION_REV)
        self.static = StaticModel.from_pretrained(local)
        self.prefix = ""
        self.name = POTION_REPO
        self.kind = "potion"
        self.source = {"repo": POTION_REPO, "revision": POTION_REV}

    def encode(self, texts: list[str]) -> np.ndarray:
        if self.kind == "potion":
            emb = np.asarray(self.static.encode(texts), dtype=np.float32)
            return emb
        batches = []
        step = 64
        for start in range(0, len(texts), step):
            chunk = texts[start : start + step]
            encoded = self.tok(chunk, padding=True, truncation=True, max_length=64, return_tensors="np")
            feeds = {}
            for item in self.session.get_inputs():
                if item.name in encoded:
                    feeds[item.name] = encoded[item.name]
                elif item.name == "token_type_ids":
                    feeds[item.name] = np.zeros_like(encoded["input_ids"])
            if start == 0:
                missing = [item.name for item in self.session.get_inputs() if item.name not in feeds]
                assert not missing, f"e5 ONNX inputs not fed: {missing}"
            hidden = self.session.run(None, feeds)[0]
            mask = encoded["attention_mask"][..., None].astype(np.float32)
            summed = (hidden * mask).sum(axis=1)
            counts = np.clip(mask.sum(axis=1), 1e-9, None)
            pooled = summed / counts
            if start == 0:
                finite = pooled.shape == (len(chunk), E5_DIM) and bool(np.isfinite(pooled).all())
                assert finite, f"e5 pool shape {pooled.shape} is not a finite (batch, {E5_DIM})"
            batches.append(pooled.astype(np.float32))
            if start and start % 640 == 0:
                print(f"  encoded {start}/{len(texts)}", flush=True)
        return np.concatenate(batches, axis=0)


def write_matrix(path: Path, matrix: np.ndarray) -> None:
    matrix.astype("<f4", copy=False).tofile(path)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", choices=("e5", "potion"), required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--lang", default=",".join(LANGS))
    parser.add_argument("--probe", action="store_true", help="EN sample only, print OVEN neighbours")
    args = parser.parse_args()
    langs = [part.strip() for part in args.lang.split(",") if part.strip()]
    encoder = Encoder(args.model)
    args.out.mkdir(parents=True, exist_ok=True)
    (args.out / "model.json").write_text(
        json.dumps(
            {"model": encoder.name, "licence": "MIT", "prefix": encoder.prefix, "source": encoder.source}
        )
        + "\n"
    )
    for lang in langs:
        rows = load_lemmas(lang)
        if args.probe and lang == "en":
            rows = rows[:400]
        print(f"{lang}: embedding {len(rows)} lemmas with {encoder.name}", flush=True)
        gloss = encoder.encode(texts_for(rows, "gloss", encoder.prefix))
        lemma = encoder.encode(texts_for(rows, "lemma", encoder.prefix))
        write_matrix(args.out / f"{lang}.f32", gloss)
        write_matrix(args.out / f"{lang}.lemma.f32", lemma)
        (args.out / f"{lang}.json").write_text(
            json.dumps(
                {
                    "dim": int(gloss.shape[1]),
                    "rows": int(gloss.shape[0]),
                    "model": encoder.name,
                    "licence": "MIT",
                    "source": encoder.source,
                    "input": "lemma + gloss" if not args.probe else "probe",
                }
            )
            + "\n"
        )
        if args.probe and lang == "en":
            report_probe(rows, gloss, lemma)
        print(f"{lang}: wrote {gloss.shape}", flush=True)


def report_probe(rows: list[dict], gloss: np.ndarray, lemma: np.ndarray) -> None:
    def norm(m: np.ndarray) -> np.ndarray:
        n = np.linalg.norm(m, axis=1, keepdims=True)
        return m / np.clip(n, 1e-9, None)

    g = norm(gloss)
    l = norm(lemma)
    words = [row["word"] for row in rows]

    def nearest(matrix: np.ndarray, word: str) -> str:
        try:
            idx = words.index(word)
        except ValueError:
            return f"{word} not in probe"
        scores = matrix @ matrix[idx]
        order = np.argsort(-scores)
        top = [f"{words[i]}:{scores[i]:.3f}" for i in order[1:8]]
        return f"{word} -> {', '.join(top)}"

    print(nearest(g, "OVEN"))
    print("lemma-only", nearest(l, "OVEN"))
    print(nearest(g, "KITCHEN"))
    print("lemma-only", nearest(l, "KITCHEN"))


if __name__ == "__main__":
    main()

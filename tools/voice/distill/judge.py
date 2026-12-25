"""Judges for spoken street names.
  Whisper   openai/whisper-large-v3 (Apache-2.0): the test judge. Never used to teach, choose or stop training.
  Phones    facebook/wav2vec2-lv-60-espeak-cv-ft (Apache-2.0): phoneme recogniser that teaches (candidate choice, loss).
  Voice     speechbrain ECAPA (Apache-2.0): speaker similarity.
"""
import re
from unicodedata import normalize

import numpy as np
import torch
import torchaudio.functional as AF

M = "D:/Tools/CrewMap/.tools/voice/models/"
LANG = {"en": "english", "fr": "french", "ru": "russian"}


def to16k(w, sr=44100):
    return AF.resample(torch.as_tensor(np.ascontiguousarray(w), dtype=torch.float32), sr, 16000)


def ed(a, b):
    d = list(range(len(b) + 1))
    for i, x in enumerate(a, 1):
        p, d[0] = d[0], i
        for j, y in enumerate(b, 1):
            p, d[j] = d[j], min(d[j] + 1, d[j - 1] + 1, p + (x != y))
    return d[-1]


def best_sub(a, b):
    """Fewest edits that turn some stretch of b into a: errors in a name, wherever the judge heard it."""
    d = [0] * (len(b) + 1)
    for i, x in enumerate(a, 1):
        p, d[0] = d[0], i
        for j, y in enumerate(b, 1):
            p, d[j] = d[j], min(d[j] + 1, d[j - 1] + 1, p + (x != y))
    return min(d)


NUM = {}


def norm(t, lang):
    from num2words import num2words
    t = t.lower().replace("ё", "е").replace("’", "'")
    t = re.sub(r"(\d+)(st|nd|rd|th)\b", lambda m: num2words(int(m.group(1)), to="ordinal"), t) if lang == "en" else t
    t = re.sub(r"\b1re\b", "premiere", re.sub(r"(\d+)(e|ème)\b", lambda m: num2words(int(m.group(1)), lang="fr", to="ordinal"), t)) if lang == "fr" else t
    t = re.sub(r"(\d+)[.,](\d+)", lambda m: f"{num2words(int(m.group(1)), lang=lang)} {'point' if lang == 'en' else 'virgule' if lang == 'fr' else 'и'} {num2words(int(m.group(2)), lang=lang)}", t)
    t = re.sub(r"\d+", lambda m: f" {num2words(int(m.group(0)), lang=lang)} ", t)
    t = "".join(c for c in normalize("NFKD", t) if not 0x300 <= ord(c) < 0x370 or (lang == "ru" and ord(c) == 0x306))
    t = normalize("NFC", t)
    for a, b in ((r"\bsaint-?\b", "saint "), (r"\bste\b\.?", "sainte "), (r"\bst\b\.?", "saint " if lang != "en" else "street "), (r"\bmeters?\b", "metres"), (r"\bkilometers?\b", "kilometres"), (r"\bkm\b", "kilometres" if lang != "ru" else "километров"),
                 (r"\brd\b", "road"), (r"\bave\b", "avenue"), (r"\bblvd\b", "boulevard"), (r"\bdr\b", "drive"), (r"\bkilometre\b", "kilometres"), (r"\bmetre\b", "metres"), (r"\bcentre\b", "center")):
        t = re.sub(a, b, t)
    return " ".join(re.findall(r"[a-zа-яй0-9]+", t.replace("'", " ")))


class Whisper:
    def __init__(self, name="whisper-large-v3"):
        from transformers import WhisperForConditionalGeneration, WhisperProcessor
        self.p = WhisperProcessor.from_pretrained(M + name)
        self.m = WhisperForConditionalGeneration.from_pretrained(M + name, dtype=torch.float16, attn_implementation="sdpa").cuda().eval()

    @torch.no_grad()
    def hear(self, waves, lang, sr=44100, batch=24):
        out = []
        for i in range(0, len(waves), batch):
            f = self.p.feature_extractor([to16k(w, sr).numpy() for w in waves[i: i + batch]], sampling_rate=16000, return_tensors="pt").input_features.cuda().half()
            r = self.m.generate(f, language=LANG[lang], task="transcribe", num_beams=1, do_sample=False, max_length=100)
            out += [x.strip() for x in self.p.batch_decode(r, skip_special_tokens=True)]
        return out


class Phones(torch.nn.Module):
    def __init__(self):
        super().__init__()
        import json
        from transformers import Wav2Vec2ForCTC
        self.m = Wav2Vec2ForCTC.from_pretrained(M + "wav2vec2-lv-60-espeak-cv-ft", dtype=torch.float32).cuda().eval().requires_grad_(False)
        self.vocab = json.load(open(M + "wav2vec2-lv-60-espeak-cv-ft/vocab.json", encoding="utf-8"))
        self.inv = {v: k for k, v in self.vocab.items()}
        self.blank = self.vocab["<pad>"]

    def logits(self, x16, lens):
        """x16 (B, T) 16 kHz, lens in samples -> log-probs (B, F, V), frame lengths."""
        m = torch.arange(x16.shape[1], device=x16.device)[None] < lens[:, None]
        mu = (x16 * m).sum(1, keepdim=True) / lens[:, None]; sd = (((x16 - mu) ** 2 * m).sum(1, keepdim=True) / lens[:, None] + 1e-7).sqrt()
        o = self.m(input_values=(x16 - mu) / sd * m, attention_mask=m.long()).logits
        return o.float().log_softmax(-1), self.m._get_feat_extract_output_lengths(lens)

    @torch.no_grad()
    def read(self, waves, sr=44100, batch=16):
        out = [None] * len(waves); xs = [to16k(w, sr) for w in waves]; order = sorted(range(len(xs)), key=lambda i: len(xs[i]))
        for s in range(0, len(order), batch):
            ix = order[s: s + batch]; n = -(-max(len(xs[i]) for i in ix) // 8000) * 8000
            x = torch.zeros(len(ix), n)
            for j, i in enumerate(ix):
                x[j, : len(xs[i])] = xs[i]
            with torch.autocast("cuda", dtype=torch.bfloat16):
                lp, fl = self.logits(x.cuda(), torch.tensor([len(xs[i]) for i in ix]).cuda())
            am = lp.argmax(-1).cpu().tolist()
            for j, i in enumerate(ix):
                seq, prev = [], None
                for t in am[j][: int(fl[j])]:
                    if t != prev and t > 3:
                        seq.append(t)
                    prev = t
                out[i] = seq
        return out


class Voice:
    def __init__(self):
        import torch.distributed as D
        if not hasattr(D, "ReduceOp"):  # AMD's Windows build has no torch.distributed; speechbrain only imports the names
            D.ReduceOp = type("ReduceOp", (), {"SUM": 0, "AVG": 1, "MAX": 2, "MIN": 3})
        from speechbrain.inference.speaker import EncoderClassifier
        from speechbrain.utils.fetching import LocalStrategy
        self.m = EncoderClassifier.from_hparams(source=M + "spkrec-ecapa-voxceleb", savedir=M + "spkrec-ecapa-voxceleb", run_opts={"device": "cuda"}, local_strategy=LocalStrategy.COPY)

    @torch.no_grad()
    def embed(self, waves, sr=44100):
        r = [torch.nn.functional.normalize(self.m.encode_batch(to16k(w, sr)[None].cuda()).reshape(-1), dim=0) for w in waves]
        return torch.stack(r).cpu()

"""Phoneme spelling through espeak-ng (GPL-3.0, an offline measuring tool: nothing of it ships)."""
import re
from functools import lru_cache

import espeakng_loader
from phonemizer.backend import EspeakBackend
from phonemizer.backend.espeak.wrapper import EspeakWrapper
from phonemizer.separator import Separator

EspeakWrapper.set_library(espeakng_loader.get_library_path()); EspeakWrapper.set_data_path(espeakng_loader.get_data_path())
SEP = Separator(phone=" ", word=" | ", syllable="")
V = {"en": "en-us", "fr": "fr-fr", "ru": "ru"}


@lru_cache(None)
def _b(lang):
    return EspeakBackend(V[lang], with_stress=False, language_switch="remove-flags")


def ipa(texts, lang):
    """texts -> lists of phones; what differs only in length or in close vowels a listener would not call wrong is merged."""
    out = []
    for s in _b(lang).phonemize([t if t.strip() else "." for t in texts], separator=SEP, strip=True):
        s = re.sub(r"[ˈˌː̪ʲ\-|]", "", s)
        out.append(s.split())
    return out

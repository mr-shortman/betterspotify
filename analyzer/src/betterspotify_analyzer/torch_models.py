"""The real models. Everything here needs `uv sync --extra models`.

- MuQ-MuLan listens and puts music and text into one space.
- MOSS-Music listens and fills in a card about the song; Qwen3-Embedding turns the card into a vector.

The weights are pinned to a commit: other weights would be another model."""

import gc
import logging
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

import numpy as np
import torch
from transformers import AutoModel, AutoTokenizer, BitsAndBytesConfig
from transformers.utils.logging import disable_progress_bar

from betterspotify_analyzer.audio import decode
from betterspotify_analyzer.config import Config
from betterspotify_analyzer.models import SOUND, WORDS, Listener, NotEnoughMemory, Result
from betterspotify_analyzer.moss_music.modeling_moss_music import MossMusicModel
from betterspotify_analyzer.moss_music.processing_moss_music import MossMusicProcessor

logger = logging.getLogger(__name__)

MULAN = "OpenMuQ/MuQ-MuLan-large", "2e01c796b71dca71b45251384c04cd7b237c9020"
MOSS = "OpenMOSS-Team/MOSS-Music-8B-Instruct", "bf0bacb6ef934296b3cea5d0dd36b2dfbf719c3a"
QWEN = "Qwen/Qwen3-Embedding-0.6B", "97b0c614be4d77ee51c0cef4e5f07c00f9eb65b3"

GB = 1024**3
SOUND_MEMORY = 5 * GB
WORDS_MEMORY = int(10.3 * GB)
# Mixes of an hour sound like their first part.
SOUND_MAX_S = 1200
WORDS_MAX_S = 300
CLIPS_AT_ONCE = 8

CARD = """\
Listen to this song and fill in this card. One line per field, at most 20 words per line, nothing else.
Genre:
Era and scene:
Vocals (language, gender, style):
Instruments and production:
Tempo and energy:
Mood:
Lyrics are about:
Fits these situations, places and times of day:"""


@contextmanager
def _memory(needed: int, device: str) -> Iterator[None]:
    """Other programs use the graphics card as well: look first, and tell a full card from a broken song."""
    if device == "cuda":
        free = torch.cuda.mem_get_info()[0]
        if free < needed:
            raise NotEnoughMemory(
                f"The graphics card has {free / GB:.1f} GB free, {needed / GB:.1f} GB are needed."
            )
    try:
        yield
    except torch.OutOfMemoryError as error:
        raise NotEnoughMemory("Another program took the memory of the graphics card.") from error


def _free() -> None:
    gc.collect()
    if torch.cuda.is_available() and torch.cuda.is_initialized():
        torch.cuda.empty_cache()


class TorchModels:
    def __init__(self, config: Config) -> None:
        if config.device == "cuda" and not torch.cuda.is_available():
            raise SystemExit("DEVICE=cuda, but PyTorch finds no graphics card it can use")
        torch.set_num_threads(config.threads)
        disable_progress_bar()
        self._device = config.device
        self.keys = (SOUND, WORDS) if config.descriptions else (SOUND,)

    def load(self, key: str) -> Listener:
        if key == WORDS:
            with _memory(WORDS_MEMORY, self._device):
                return Describer(self._device)
        try:
            with _memory(SOUND_MEMORY, self._device):
                return SoundListener(self._device)
        except NotEnoughMemory as error:
            _free()
            logger.warning("%s Listening on the processor instead.", error)
            return SoundListener("cpu")

    def make_text_half(self, key: str, folder: Path) -> list[Path]:
        from betterspotify_analyzer.text_half import make_mulan, make_qwen

        try:
            return make_qwen(folder, *QWEN) if key == WORDS else make_mulan(folder, load_mulan())
        finally:
            _free()


def load_mulan() -> Any:
    from muq import MuQMuLan

    return MuQMuLan.from_pretrained(MULAN[0], revision=MULAN[1]).eval()


class SoundListener:
    def __init__(self, device: str) -> None:
        self._device = device
        self._model = load_mulan()
        # Only the server needs the half for texts.
        self._model.mulan_module.text = None
        self._model.to(device)

    @torch.inference_mode()
    def listen(self, path: Path) -> Result:
        clips = self._model._get_all_clips(torch.from_numpy(decode(path, self._model.sr, SOUND_MAX_S)))
        with _memory(0, self._device):
            parts = [
                self._model.mulan_module.get_audio_latents(some.to(self._device))
                for some in clips.split(CLIPS_AT_ONCE)
            ]
            return Result(torch.cat(parts).mean(0).float().cpu().numpy())

    def close(self) -> None:
        del self._model
        _free()


class Describer:
    """MOSS-Music on the graphics card in 4 bits, the small text model on the processor."""

    def __init__(self, device: str) -> None:
        self._device = device
        repo, commit = MOSS
        self._model = MossMusicModel.from_pretrained(
            repo,
            revision=commit,
            dtype=torch.bfloat16,
            device_map={"": 0},
            quantization_config=BitsAndBytesConfig(
                load_in_4bit=True,
                bnb_4bit_quant_type="nf4",
                bnb_4bit_use_double_quant=True,
                bnb_4bit_compute_dtype=torch.bfloat16,
                llm_int8_skip_modules=[
                    "audio_encoder",
                    "audio_adapter",
                    "deepstack_audio_merger_list",
                    "lm_head",
                ],
            ),
        ).eval()
        self._processor = MossMusicProcessor.from_pretrained(repo, revision=commit, enable_time_marker=True)
        self._embed = text_embedder(*QWEN)

    @torch.inference_mode()
    def listen(self, path: Path) -> Result:
        samples = decode(path, self._processor.config.mel_sr, WORDS_MAX_S)
        with _memory(0, self._device):
            card = self._describe(samples)
        return Result(self._embed(card), card)

    def _describe(self, samples: Any) -> str:
        inputs = self._processor(text=CARD, audios=[samples], return_tensors="pt").to(self._device)
        inputs["audio_data"] = inputs["audio_data"].to(torch.bfloat16)
        inputs["audio_input_mask"] = inputs["input_ids"] == self._processor.audio_token_id
        output = self._model.generate(**inputs, max_new_tokens=260, do_sample=False, repetition_penalty=1.05)
        length = inputs["input_ids"].shape[1]
        card = str(self._processor.decode(output[0][length:], skip_special_tokens=True)).strip()
        if len(card) < 40:
            raise ValueError("MOSS-Music wrote no description")
        return card[:4000]

    def close(self) -> None:
        del self._model, self._embed
        _free()


def text_embedder(repo: str, commit: str) -> Callable[[str], np.ndarray[Any, np.dtype[np.float32]]]:
    tokenizer = AutoTokenizer.from_pretrained(repo, revision=commit)
    model = AutoModel.from_pretrained(repo, revision=commit, dtype=torch.float32).eval()

    @torch.inference_mode()
    def embed(text: str) -> np.ndarray[Any, np.dtype[np.float32]]:
        # The tokenizer adds the end token, whose state is the vector.
        state = model(**tokenizer(text, return_tensors="pt")).last_hidden_state[0, -1]
        vector: np.ndarray[Any, np.dtype[np.float32]] = (state / state.norm()).numpy()
        return vector

    return embed

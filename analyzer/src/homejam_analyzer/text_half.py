"""The halves of the models that understand search texts, as small ONNX files for the server.

Each takes `ids` (the tokens of one text) and gives `vector`. They are stored with 8 bits, in blocks with a
scale of their own: that keeps the vectors almost the same (cosine 0.99) in a quarter of the memory."""

from pathlib import Path
from typing import Any

import onnx
import torch
from onnxruntime.quantization.matmul_nbits_quantizer import DefaultWeightOnlyQuantConfig, MatMulNBitsQuantizer
from torch import nn
from transformers import AutoModel, AutoTokenizer

EXAMPLE = "driving a car alone at night in the rain"


def _export(module: nn.Module, ids: torch.Tensor, folder: Path) -> Path:
    """A model above 2 GB is written as many files, so it gets a folder of its own."""
    raw = folder / "raw"
    raw.mkdir()
    with torch.inference_mode():
        torch.onnx.export(
            module.eval(),
            (ids,),
            str(raw / "text.onnx"),
            input_names=["ids"],
            output_names=["vector"],
            dynamic_axes={"ids": {1: "tokens"}},
            opset_version=18,
            dynamo=False,
        )
    model = onnx.load(str(raw / "text.onnx"))
    for operation, axis, bits in (("MatMul", 0, 8), ("Gather", 1, 4)):
        config = DefaultWeightOnlyQuantConfig(
            block_size=32,
            is_symmetric=True,
            accuracy_level=4,
            bits=bits,
            op_types_to_quantize=(operation,),
            quant_axes=((operation, axis),),
        )
        quantizer = MatMulNBitsQuantizer(model, algo_config=config)
        quantizer.process()
        model = quantizer.model.model
    target = folder / "text.onnx"
    onnx.save(model, str(target))
    return target


def _tokenizer(tokenizer: Any, folder: Path) -> Path:
    target = folder / "tokenizer.json"
    tokenizer.backend_tokenizer.save(str(target))
    return target


class _MulanText(nn.Module):
    """`MuLan.get_text_latents` for one text without padding."""

    def __init__(self, mulan: Any) -> None:
        super().__init__()
        self.text = mulan.text
        self.to_latents = mulan.text_to_latents

    def forward(self, ids: torch.Tensor) -> torch.Tensor:
        x = self.text.model(input_ids=ids, attention_mask=torch.ones_like(ids)).last_hidden_state
        for attention, feed_forward in self.text.transformer.layers:
            x = attention(x) + x
            x = feed_forward(x) + x
        vector = self.to_latents(x.mean(1))
        return vector / vector.norm(dim=-1, keepdim=True)


def _layer_norm(self: Any, x: torch.Tensor) -> torch.Tensor:
    """The same as in MuQ, written so that ONNX can have texts of any length."""
    centered = x - x.mean(-1, keepdim=True)
    return centered / torch.sqrt((centered * centered).mean(-1, keepdim=True) + 1e-5) * self.learned_gamma


def make_mulan(folder: Path, model: Any) -> list[Path]:
    from muq.muq_mulan.modules import transformer

    mulan = model.mulan_module
    tokenizer = mulan.text.tokenizer
    original = transformer.LayerNorm.forward
    transformer.LayerNorm.forward = _layer_norm
    try:
        ids = tokenizer(EXAMPLE, return_tensors="pt").input_ids
        return [_export(_MulanText(mulan), ids, folder), _tokenizer(tokenizer, folder)]
    finally:
        transformer.LayerNorm.forward = original


class _QwenText(nn.Module):
    """The normalized state of the last token, which the tokenizer adds."""

    def __init__(self, model: Any) -> None:
        super().__init__()
        self.model = model

    def forward(self, ids: torch.Tensor) -> torch.Tensor:
        count = ids.shape[1]
        mask = torch.triu(torch.full((count, count), -1e9), 1)[None, None]
        state = self.model(
            input_ids=ids,
            attention_mask={"full_attention": mask},
            position_ids=torch.arange(count)[None],
            use_cache=False,
        ).last_hidden_state[:, -1]
        return state / state.norm(dim=-1, keepdim=True)


def make_qwen(folder: Path, repo: str, commit: str) -> list[Path]:
    tokenizer = AutoTokenizer.from_pretrained(repo, revision=commit)
    model = AutoModel.from_pretrained(repo, revision=commit, dtype=torch.float32, attn_implementation="eager")
    ids = tokenizer(EXAMPLE, return_tensors="pt").input_ids
    return [_export(_QwenText(model), ids, folder), _tokenizer(tokenizer, folder)]

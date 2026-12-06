"""Local Marian ONNX fixture for the Scodex Encoder-Decoder integration test."""
import json
import sys
from pathlib import Path

import numpy as np
import onnxruntime as ort

weights, sentencepiece_path = map(Path, sys.argv[1:3])
sys.path.insert(0, str(sentencepiece_path))
import sentencepiece as spm

settings = json.loads((weights / "config.json").read_text(encoding="utf-8"))
if settings.get("is_encoder_decoder") is not True or settings.get("model_type") != "marian":
    raise ValueError("Expected a Marian encoder-decoder export.")
vocab = json.loads((weights / "vocab.json").read_text(encoding="utf-8"))
tokens = {number: piece for piece, number in vocab.items()}
source = spm.SentencePieceProcessor(model_file=str(weights / "source.spm"))
target = spm.SentencePieceProcessor(model_file=str(weights / "target.spm"))

session_options = ort.SessionOptions()
session_options.intra_op_num_threads = 2
providers = ["CPUExecutionProvider"]
encoder = ort.InferenceSession(
    str(weights / "onnx" / "encoder_model_quantized.onnx"), session_options, providers=providers
)
decoder = ort.InferenceSession(
    str(weights / "onnx" / "decoder_model_quantized.onnx"), session_options, providers=providers
)
end = settings["eos_token_id"]
start = settings["decoder_start_token_id"]
sys.stdin.reconfigure(encoding="utf-8")
sentence = sys.stdin.read().strip()
pieces = source.encode(sentence, out_type=str)
if not pieces or len(pieces) > 256:
    raise ValueError("The fixture expects a nonempty English sentence of at most 256 tokens.")
ids = np.array([[vocab.get(piece, vocab["<unk>"]) for piece in pieces] + [end]], dtype=np.int64)
mask = np.ones_like(ids)
encoded, = encoder.run(["last_hidden_state"], {"input_ids": ids, "attention_mask": mask})
decoded = [start]
for _ in range(64):
    logits, = decoder.run(
        ["logits"],
        {
            "encoder_attention_mask": mask,
            "encoder_hidden_states": encoded,
            "input_ids": np.array([decoded], dtype=np.int64),
        },
    )
    scores = logits[0, -1]
    scores[start] = -np.inf
    next_token = int(scores.argmax())
    if next_token == end:
        break
    decoded.append(next_token)
translation = target.decode([tokens.get(token, "<unk>") for token in decoded[1:]])
print(json.dumps({"modelType": settings["model_type"], "providers": decoder.get_providers(), "text": translation}))

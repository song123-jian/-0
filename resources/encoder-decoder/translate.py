"""Translate English to Chinese with the bundled Marian CPU model."""

import json
import os
import sys
from pathlib import Path


def translate(weights, libraries, dll_directory):
    dll_search = os.add_dll_directory(str(dll_directory))
    try:
        sys.path.insert(0, str(libraries))
        import numpy as np
        import onnxruntime as ort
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
        pieces = source.encode(sys.stdin.read(2000).strip(), out_type=str)
        if not pieces or len(pieces) > 256:
            raise ValueError("Expected a nonempty source of at most 256 tokens.")
        ids = np.array([[vocab.get(piece, vocab["<unk>"]) for piece in pieces] + [end]], dtype=np.int64)
        mask = np.ones_like(ids)
        encoded, = encoder.run(["last_hidden_state"], {"input_ids": ids, "attention_mask": mask})
        decoded = [start]
        for _ in range(256):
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
        else:
            raise ValueError("The translation did not reach the end token.")

        text = target.decode([tokens.get(token, "<unk>") for token in decoded[1:]])
        return {"modelType": settings["model_type"], "text": text}
    finally:
        dll_search.close()


if __name__ == "__main__":
    print(json.dumps(translate(*(Path(value).resolve() for value in sys.argv[1:4]))))

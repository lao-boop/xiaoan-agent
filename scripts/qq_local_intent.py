"""Serve one JSON request per line over the launching process's private pipes."""
import json
import sys
import time

from asr_language_judge import Llama, models


MODEL_NAME = "Qwen2.5-3B-Instruct-Q4_K_M"
WEIGHTS = models / "Qwen2.5-3B-Instruct-GGUF" / "qwen2.5-3b-instruct-q4_k_m.gguf"


def emit(message):
    print(json.dumps(message, ensure_ascii=True), flush=True)


def main():
    if not WEIGHTS.is_file():
        raise FileNotFoundError("Qwen intent model is not installed")
    model = Llama(
        model_path=str(WEIGHTS), n_ctx=4096, n_batch=256, n_threads=4,
        n_threads_batch=4, verbose=False, use_mmap=True,
    )
    for line in sys.stdin:
        request_id = None
        try:
            request = json.loads(line)
            request_id = request["id"]
            messages = request["messages"]
            started = time.monotonic()
            answer = model.create_chat_completion(
                messages=messages, max_tokens=1100, temperature=0, seed=0,
                response_format={"type": "json_object"},
            )
            choice = answer["choices"][0]
            content = choice["message"]["content"]
            if not isinstance(json.loads(content), dict):
                raise ValueError("Expected an intent JSON object")
            emit({"id": request_id, "ok": True, "content": content,
                  "model": MODEL_NAME, "usage": answer["usage"],
                  "elapsedMs": round((time.monotonic() - started) * 1000)})
        except Exception as exc:
            emit({"id": request_id, "ok": False, "error": type(exc).__name__ + ": " + str(exc)[:180]})


if __name__ == "__main__":
    main()

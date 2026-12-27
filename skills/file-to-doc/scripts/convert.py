"""DOC-focused entry point for the paired local conversion engine."""

from pathlib import Path
import runpy
import sys


if __name__ == "__main__":
    engine = Path(__file__).resolve().parents[2] / "ocr-file-converter" / "scripts" / "convert.py"
    if not engine.is_file():
        raise SystemExit("The companion ocr-file-converter skill is missing; no files converted.")
    if any(argument == "--format" or argument.startswith("--format=") for argument in sys.argv[1:]):
        raise SystemExit("file-to-doc always writes .doc; use ocr-file-converter for other formats.")
    sys.argv = [str(engine), *sys.argv[1:], "--format", "doc"]
    runpy.run_path(str(engine), run_name="__main__")

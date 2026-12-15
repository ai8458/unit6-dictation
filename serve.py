import io
from pathlib import Path

import numpy as np
from flask import Flask, abort, jsonify, request, send_from_directory
from PIL import Image, ImageOps, UnidentifiedImageError
from rapidocr import EngineType, LangDet, LangRec, ModelType, OCRVersion, RapidOCR


ROOT = Path(__file__).resolve().parent
app = Flask(__name__, static_folder=None)
app.config.update(
    MAX_CONTENT_LENGTH=11 * 1024 * 1024,
    TRUSTED_HOSTS=["127.0.0.1", "localhost"],
)
engine = None


@app.get("/")
def index():
    return send_from_directory(ROOT, "index.html")


@app.get('/<any("photo-grading.js","lesson-import.js"):script>')
def client_script(script):
    return send_from_directory(ROOT, script)


@app.get("/unit7-audio/<int:number>.wav")
def recording(number):
    return send_from_directory(ROOT / "unit7-audio", f"{number}.wav")


def reading_order(boxes, texts, scores):
    regions = []
    for box, text, score in zip(boxes, texts, scores):
        x, y = zip(*box)
        regions.append((min(y), max(y), min(x), text, float(score)))

    rows = []
    for top, bottom, left, text, score in sorted(regions):
        if rows and rows[-1][1] <= (top + bottom) / 2 <= rows[-1][2]:
            rows[-1][3].append((left, text, score))
        else:
            height = bottom - top
            center = (top + bottom) / 2
            rows.append((top, center - height * .35, center + height * .35, [(left, text, score)]))
    return [
        {"text": " ".join(text for _, text, _ in sorted(parts)), "confidence": min(score for _, _, score in parts)}
        for _, _, _, parts in rows
    ]


@app.post("/api/read-photo")
def read_photo():
    global engine
    if request.headers.get("X-Dictation-Photo") != "1":
        abort(403)

    photo = request.files.get("photo")
    if not photo:
        return jsonify(error="没有收到照片。"), 400
    try:
        with Image.open(io.BytesIO(photo.read())) as original:
            if original.format not in {"JPEG", "PNG", "WEBP"}:
                return jsonify(error="请使用 JPG、PNG 或 WebP 照片。"), 400
            if original.width * original.height > 32_000_000:
                return jsonify(error="照片分辨率太高，请裁剪或缩小后重试。"), 400
            image = ImageOps.exif_transpose(original).convert("RGB")
            image.thumbnail((2200, 2200))
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError):
        return jsonify(error="无法读取这张照片，请检查格式或重新拍摄。"), 400

    try:
        if engine is None:
            engine = RapidOCR(params={
                "Global.text_score": 0.35,
                "Global.max_side_len": 2200,
                "Global.use_cls": False,
                "Det.engine_type": EngineType.ONNXRUNTIME,
                "Det.lang_type": LangDet.CH,
                "Det.ocr_version": OCRVersion.PPOCRV5,
                "Det.model_type": ModelType.MOBILE,
                "Rec.engine_type": EngineType.ONNXRUNTIME,
                "Rec.lang_type": LangRec.CH,
                "Rec.ocr_version": OCRVersion.PPOCRV5,
                "Rec.model_type": ModelType.MOBILE,
            })
        result = engine(np.asarray(image))
    except (RuntimeError, ValueError, OSError):
        app.logger.exception("Local OCR failed")
        return jsonify(error="本机识别失败。首次使用时请检查模型能否下载，然后重试。"), 503

    lines = reading_order(result.boxes, result.txts, result.scores) if result.boxes is not None else []
    return jsonify(lines=lines)


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=8765, threaded=False)

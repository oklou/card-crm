#!/usr/bin/env python3
import json
import sys
import numpy as np
from PIL import Image, ImageOps
from rapidocr_onnxruntime import RapidOCR


def prepare_image(image_path):
    img = ImageOps.exif_transpose(Image.open(image_path)).convert("RGB")
    w, h = img.size
    max_dim = max(w, h)
    # Upscale small crops/screenshots and cap huge photos for fast, accurate CPU OCR
    if max_dim < 900:
        scale = min(2.0, 1200.0 / max(max_dim, 1))
        img = img.resize((int(w * scale), int(h * scale)), Image.Resampling.LANCZOS)
    elif max_dim > 2200:
        scale = 2200.0 / max_dim
        img = img.resize((int(w * scale), int(h * scale)), Image.Resampling.LANCZOS)
    return img


def analyze_result(res, img_w, img_h):
    if not res:
        return {
            "score": 0.0,
            "vertical_ratio": 0.0,
            "lines": [],
        }

    lines = []
    vertical_count = 0
    total_score = 0.0

    for item in res:
        pts, text, conf_raw = item[0], str(item[1] or "").strip(), item[2]
        if not text:
            continue
        conf = float(conf_raw)
        xs = [float(p[0]) for p in pts]
        ys = [float(p[1]) for p in pts]
        min_x, max_x = min(xs), max(xs)
        min_y, max_y = min(ys), max(ys)
        bw = max(1.0, max_x - min_x)
        bh = max(1.0, max_y - min_y)

        if bh > bw * 1.4 and len(text) >= 2:
            vertical_count += 1

        # Prefer high-confidence alphanumeric/CJK detections
        signal_chars = sum(1 for ch in text if ch.isalnum() or ("\u4e00" <= ch <= "\u9fff"))
        total_score += conf * max(signal_chars, 1)

        lines.append({
            "text": text,
            "confidence": round(conf, 4),
            "box": {
                "x": round(min_x / max(img_w, 1), 5),
                "y": round(min_y / max(img_h, 1), 5),
                "w": round(bw / max(img_w, 1), 5),
                "h": round(bh / max(img_h, 1), 5),
            },
        })

    # Sort visually top-to-bottom (row tolerance 0.014), then left-to-right
    lines.sort(key=lambda item: (round(item["box"]["y"] / 0.014), item["box"]["x"]))
    vertical_ratio = vertical_count / max(len(lines), 1)
    return {
        "score": total_score,
        "vertical_ratio": vertical_ratio,
        "lines": lines,
    }


def main():
    if len(sys.argv) < 2:
        print(json.dumps({"error": "Missing image path"}))
        sys.exit(1)

    image_path = sys.argv[1]
    try:
        ocr = RapidOCR()
        base_img = prepare_image(image_path)
        w0, h0 = base_img.size
        res0, _ = ocr(np.array(base_img))
        best = analyze_result(res0, w0, h0)

        # If card photo is rotated sideways or initial pass found almost nothing, test 90/270 (and 180 if sparse)
        candidate_angles = []
        if len(best["lines"]) <= 2:
            candidate_angles = [90, 270, 180]
        elif best["vertical_ratio"] >= 0.45:
            candidate_angles = [90, 270]

        if candidate_angles:
            best_score = best["score"] * (0.6 if best["vertical_ratio"] >= 0.45 else 1.0)
            for angle in candidate_angles:
                rot_img = base_img.rotate(angle, expand=True)
                rw, rh = rot_img.size
                res_r, _ = ocr(np.array(rot_img))
                parsed_r = analyze_result(res_r, rw, rh)
                eff_score = parsed_r["score"] * (0.6 if parsed_r["vertical_ratio"] >= 0.45 else 1.0)
                if eff_score > best_score:
                    best = parsed_r
                    best_score = eff_score

        text = "\n".join(line["text"] for line in best["lines"])
        print(json.dumps({"text": text, "lines": best["lines"]}, ensure_ascii=False))
    except Exception as exc:
        print(json.dumps({"error": str(exc)}, ensure_ascii=False))
        sys.exit(1)


if __name__ == "__main__":
    main()

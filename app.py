"""
ASCII Art Terminal — Flask backend.

This is a thin, production-oriented server. All real-time ASCII rendering and
the 60 FPS animation loop live in the browser (static/script.js) so the server
never blocks on per-frame work. Flask only:
  * serves the SPA (templates/index.html) and static assets,
  * offers an optional /resize endpoint that downscales very large uploads
    server-side (with terminal character-aspect correction) before sending the
    image back to the client as a data-URL.
"""

from __future__ import annotations

import base64
import io
import os
from flask import Flask, jsonify, render_template, request
from PIL import Image, ImageOps

app = Flask(__name__)

# Hard ceiling on upload size so a single huge file can't exhaust memory.
app.config["MAX_CONTENT_LENGTH"] = 16 * 1024 * 1024  # 16 MiB

# Terminal character cells are taller than they are wide (~1:2).  Multiplying
# the computed row count by this factor keeps the ASCII art from looking
# vertically stretched.
CHAR_ASPECT = 0.52


@app.route("/")
def index():
    return render_template("index.html")


@app.route("/resize", methods=["POST"])
def resize():
    """Optional server-side resize for large uploads.

    Accepts multipart/form-data: `image` (file) and optional `columns` (int).
    Returns JSON: { image: data-url, width, height }.
    """
    if "image" not in request.files:
        return jsonify({"error": "No image provided"}), 400

    file = request.files["image"]
    if file.filename == "":
        return jsonify({"error": "Empty filename"}), 400

    try:
        columns = int(request.form.get("columns", 120))
    except (TypeError, ValueError):
        columns = 120
    columns = max(40, min(300, columns))

    try:
        img = Image.open(file.stream)
        img = ImageOps.exif_transpose(img).convert("RGB")
    except Exception as exc:  # corrupt / unsupported image
        return jsonify({"error": f"Cannot open image: {exc}"}), 400

    width, height = img.size
    if width == 0 or height == 0:
        return jsonify({"error": "Image has zero dimensions"}), 400

    # Correct for terminal character aspect ratio so art isn't stretched.
    new_w = columns
    new_h = max(1, int(round((height / width) * new_w * CHAR_ASPECT)))

    img = img.resize((new_w, new_h), Image.LANCZOS)

    buffer = io.BytesIO()
    img.save(buffer, format="PNG")
    data_url = "data:image/png;base64," + base64.b64encode(buffer.getvalue()).decode("ascii")

    return jsonify({"image": data_url, "width": new_w, "height": new_h})


@app.errorhandler(413)
def too_large(_e):
    return jsonify({"error": "File too large (max 16 MiB)"}), 413


if __name__ == "__main__":
    app.run(
        host="0.0.0.0",
        port=int(os.environ.get("PORT", 5000)),
        debug=False,
    )

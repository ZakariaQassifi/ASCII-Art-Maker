/* ==========================================================================
   ASCII Fire Terminal — client-side renderer
   ==========================================================================
   All real-time work (ASCII conversion + 60 FPS animation) runs in the
   browser. Flask only serves this page and offers an optional /resize
   endpoint for very large uploads.
   ========================================================================== */

(function () {
    "use strict";

    // ------------------------------------------------------------------ DOM
    const canvas = document.getElementById("asciiCanvas");
    const ctx = canvas.getContext("2d", { alpha: false });
    const statusEl = document.getElementById("status");
    const dropZone = document.getElementById("dropZone");
    const dropHint = document.getElementById("dropHint");
    const fileInput = document.getElementById("fileInput");
    const btnBrowse = document.getElementById("btnBrowse");
    const bootTitle = document.getElementById("boot-title");
    const bootCursor = document.getElementById("boot-cursor");

    // Controls
    const elCols = document.getElementById("cols");
    const elWave = document.getElementById("wave");
    const elSpeed = document.getElementById("speed");
    const elFlicker = document.getElementById("flicker");
    const elRamp = document.getElementById("ramp");
    const btnPause = document.getElementById("btn-pause");
    const btnReset = document.getElementById("btn-reset");
    const btnExportPng = document.getElementById("btn-export-png");
    const btnCopyAscii = document.getElementById("btn-copy-ascii");
    const valCols = document.getElementById("val-cols");
    const valWave = document.getElementById("val-wave");
    const valSpeed = document.getElementById("val-speed");
    const valFlicker = document.getElementById("val-flicker");

    // ------------------------------------------------------------------ State
    const state = {
        // Source image pixels (already resized to cols x rows grid).
        data: null,      // Uint8ClampedArray RGBA
        width: 0,        // grid columns
        height: 0,       // grid rows

        cols: 120,
        charAspect: 0.52, // measured cell width / cell height (< 1: tall cells)
        ramp: " .:-=+*#%@",

        intensity: 1,   // wave amplitude multiplier
        speed: 1,       // animation speed multiplier
        flicker: 1,     // fire color modulation multiplier
        paused: false,
        t: 0,

        dpr: Math.max(1, window.devicePixelRatio || 1),
        animId: null,
        lastTime: 0,

        // Measured glyph metrics (px at 1em).
        glyphAdvance: 10,
        cellHeight: 19,
        baseline: 0,
    };

    // ------------------------------------------------------------------ Font / cell metrics
    function measureGlyphMetrics() {
        const m = document.createElement("canvas");
        const mc = m.getContext("2d");
        // Measure at a comfortable size; ratios are what matter.
        mc.font = "18px 'Courier New', Courier, monospace";
        const advance = mc.measureText("M").width || 10; // widest glyph ~ cell width
        const fontSize = 18;
        const cellHeight = fontSize * 1.05; // row pitch (em-box height) to avoid row clash
        state.glyphAdvance = advance;
        state.cellHeight = cellHeight;
        state.baseline = 0; // textBaseline = 'top' => em-box top sits on the grid line
        state.charAspect = advance / cellHeight; // < 1: tall cells
    }

    // ------------------------------------------------------------------ Image loading
    function setStatus(msg) { statusEl.textContent = msg; }

    function showDropHint(show) {
        dropHint.classList.toggle("hidden", !show);
    }

    function startBootSequence(filename) {
        const lines = [
            `> ascii-fire-terminal v1.0 (client-side renderer)`,
            `> loading image: ${filename} ...`,
            `> grid: ${state.cols} x ${state.height} cols/rows  |  char-aspect: ${state.charAspect.toFixed(2)}`,
            `> wave/flicker shaders: compiled`,
            `> target: 60 FPS  |  status: rendering`,
            "",
        ];
        let li = 0, ci = 0;
        bootTitle.textContent = "";
        bootCursor.style.opacity = 1;

        function type() {
            if (li >= lines.length) {
                bootCursor.style.opacity = 0;
                setStatus(`Ready — ${state.width}x${state.height} ASCII grid. Drag another image to replace.`);
                return;
            }
            const line = lines[li];
            if (ci <= line.length) {
                bootTitle.textContent = line.slice(0, ci);
                ci++;
                setTimeout(type, 28);
            } else {
                ci = 0;
                li++;
                setTimeout(type, 400);
            }
        }
        type();
    }

    // Load an image file (File or data URL string) into the grid.
    function loadImageSource(fileOrUrl, name) {
        setStatus(name ? `Processing ${name}...` : "Processing image…");
        showDropHint(false);

        const img = new Image();
        img.onload = () => {
            URL.revokeObjectURL(img.src); // if it was an object URL
            prepareGrid(img, name || "image");
        };
        img.onerror = () => {
            setStatus("Failed to load image.");
            showDropHint(true);
        };
        if (typeof fileOrUrl === "string") {
            img.src = fileOrUrl;
        } else {
            img.src = URL.createObjectURL(fileOrUrl);
            img.alt = name;
        }
    }

    // Resize source image to a cols x rows grid (char-aspect corrected),
    // then read its pixels once. Per-frame animation only re-samples these pixels.
    function prepareGrid(img, name) {
        const { naturalWidth: iw, naturalHeight: ih } = img;
        if (!iw || !ih) {
            setStatus("Invalid image dimensions.");
            showDropHint(true);
            return;
        }

        const cols = clamp(parseInt(elCols.value, 10) || 120, 60, 200);
        state.cols = cols;

        // Correct for tall terminal characters so art is not vertically stretched:
        // screen aspect (cols*advance)/(rows*height) must equal image aspect iw/ih
        //  => rows = cols * (ih/iw) * (advance/height) = cols * (ih/iw) * charAspect
        const rows = Math.max(2, Math.round(cols * (ih / iw) * state.charAspect));
        state.height = rows;

        // Offscreen: draw source image to the grid resolution and grab pixels.
        const off = document.createElement("canvas");
        off.width = cols;
        off.height = rows;
        const oc = off.getContext("2d", { alpha: false });
        oc.drawImage(img, 0, 0, cols, rows);
        const imageData = oc.getImageData(0, 0, cols, rows);
        state.data = imageData.data;
        state.width = cols;

        // Size the visible canvas (one full glyph cell per grid cell), then CSS
        // scales it to fit the terminal while preserving aspect ratio.
        resizeCanvas();

        state.t = 0;
        if (state.animId) cancelAnimationFrame(state.animId);
        state.lastTime = performance.now();
        state.paused = false;
        btnPause.textContent = "Pause";
        btnPause.classList.remove("toggled");

        startBootSequence(name);
        requestAnimationFrame(animate);
    }

    function resizeCanvas() {
        if (!state.data) return;
        // Intrinsic bitmap: one full glyph cell per grid column/row so text
        // renders at real size and is never clipped. The browser scales the
        // bitmap down to fit the terminal while preserving aspect ratio.
        canvas.width = state.width * state.glyphAdvance;
        canvas.height = state.height * state.cellHeight;
        canvas.style.width = "100%";
        canvas.style.height = "auto";
        canvas.style.maxWidth = "100%";
    }

    // ------------------------------------------------------------------ Render loop
    function clamp(v, min, max) { return Math.max(min, Math.min(max, v)); }

    function rampChar(brightness, ramp) {
        // Map brightness 0..255 -> ramp index. Darker -> first char, brighter -> last.
        const idx = Math.floor((brightness / 256) * ramp.length);
        return ramp[clamp(idx, 0, ramp.length - 1)];
    }

    function animate(now) {
        if (!state.data) return;
        if (!state.paused) {
            const dt = (now - state.lastTime) / 1000;
            state.lastTime = now;
            state.t += 0.05 * state.speed * dt * 60; // normalize toward ~60fps steps
        }

        renderFrame();
        state.animId = requestAnimationFrame(animate);
    }

    function renderFrame() {
        const data = state.data;
        const cols = state.width;
        const rows = state.height;
        const ramp = state.ramp;
        const intensity = state.intensity;
        const flickerAmt = state.flicker;
        const speed = state.speed;
        const t = state.t;

        ctx.clearRect(0, 0, canvas.width, canvas.height);

        const advance = state.glyphAdvance;
        const cellH = state.cellHeight;
        const baseline = state.baseline;

        ctx.font = `${cellH}px 'Courier New', Courier, monospace`;
        ctx.textBaseline = "top";

        let lastStyle = null;
        for (let y = 0; y < rows; y++) {
            // Fire is stronger toward the bottom of the image.
            const intensityY = (rows - y) / rows;
            // Exact per-row wave shift from the original test.py.
            const shiftX = Math.sin(y * 0.35 - t * 6 * speed) * 2.5 * intensity * intensityY;

            const baseY = y * cols;
            const drawY = y * cellH;

            for (let x = 0; x < cols; x++) {
                // Sample the source pixel shifted horizontally by the wave.
                const srcX = clamp(Math.floor(x + shiftX), 0, cols - 1);
                const i = (baseY + srcX) * 4;
                let r = data[i];
                let g = data[i + 1];
                let b = data[i + 2];

                // Exact per-cell fire flicker from test.py.
                const flicker =
                    Math.sin(t * 10 * speed + y * 0.5 + x * 0.2) *
                    25 *
                    flickerAmt *
                    intensityY;
                r = clamp(r + flicker, 0, 255);
                g = clamp(g + flicker * 0.4, 0, 255);
                // b left mostly untouched, matching reference (subtle blue channel).

                const brightness = (r * 299 + g * 587 + b * 114) / 1000;
                const ch = rampChar(brightness, ramp);

                const color = `rgb(${r},${g},${b})`;
                if (color !== lastStyle) {
                    ctx.fillStyle = color;
                    lastStyle = color;
                }
                ctx.fillText(ch, x * advance, drawY + baseline);
            }
        }
    }

    // ------------------------------------------------------------------ Controls wiring
    function bindSlider(el, valEl, key, decimals = 1) {
        el.addEventListener("input", () => {
            state[key] = parseFloat(el.value);
            valEl.textContent = parseFloat(el.value).toFixed(decimals);
        });
        el.addEventListener("change", () => {
            // Re-render immediately on final value.
            renderFrame();
        });
    }

    bindSlider(elCols, valCols, "cols", 0);
    bindSlider(elWave, valWave, "intensity");
    bindSlider(elSpeed, valSpeed, "speed");
    bindSlider(elFlicker, valFlicker, "flicker");

    // Changing resolution rebuilds the grid from the current source image.
    // We keep the last loaded File in memory to rebuild without re-uploading.
    let lastFile = null;
    elCols.addEventListener("change", () => {
        if (lastFile) loadImageSource(lastFile, lastFile.name || "image");
    });

    elRamp.addEventListener("change", () => {
        state.ramp = elRamp.value;
        renderFrame();
    });

    btnPause.addEventListener("click", () => {
        state.paused = !state.paused;
        btnPause.textContent = state.paused ? "Play" : "Pause";
        btnPause.classList.toggle("toggled", state.paused);
        if (!state.paused) {
            state.lastTime = performance.now();
            requestAnimationFrame(animate);
        }
    });

    btnReset.addEventListener("click", () => {
        state.t = 0;
        state.intensity = 1; state.speed = 1; state.flicker = 1;
        elWave.value = 1; elSpeed.value = 1; elFlicker.value = 1;
        valWave.textContent = "1.0"; valSpeed.textContent = "1.0"; valFlicker.textContent = "1.0";
        state.paused = false;
        btnPause.textContent = "Pause";
        btnPause.classList.remove("toggled");
        if (lastFile) loadImageSource(lastFile, lastFile.name || "image");
    });

    // ------------------------------------------------------------------ Export
    btnExportPng.addEventListener("click", () => {
        if (!state.data) return setStatus("Nothing to export yet.");
        const url = canvas.toDataURL("image/png");
        const a = document.createElement("a");
        a.href = url;
        a.download = `ascii-frame-${Date.now()}.png`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setStatus("PNG frame downloaded.");
    });

    btnCopyAscii.addEventListener("click", async () => {
        if (!state.data) return setStatus("Nothing to copy yet.");
        const cols = state.width;
        const rows = state.height;
        const ramp = state.ramp;
        const data = state.data;
        const t = state.t;
        const intensity = state.intensity;
        const speed = state.speed;
        const flickerAmt = state.flicker;

        const lines = [];
        for (let y = 0; y < rows; y++) {
            const intensityY = (rows - y) / rows;
            const shiftX = Math.sin(y * 0.35 - t * 6 * speed) * 2.5 * intensity * intensityY;
            const rowChars = [];
            for (let x = 0; x < cols; x++) {
                const srcX = clamp(Math.floor(x + shiftX), 0, cols - 1);
                const i = (y * cols + srcX) * 4;
                let r = data[i];
                let g = data[i + 1];
                let b = data[i + 2];
                const flicker =
                    Math.sin(t * 10 * speed + y * 0.5 + x * 0.2) *
                    25 *
                    flickerAmt *
                    intensityY;
                r = clamp(r + flicker, 0, 255);
                g = clamp(g + flicker * 0.4, 0, 255);
                const brightness = (r * 299 + g * 587 + b * 114) / 1000;
                rowChars.push(rampChar(brightness, ramp));
            }
            lines.push(rowChars.join(""));
        }
        const text = lines.join("\n");

        try {
            await navigator.clipboard.writeText(text);
            setStatus("ASCII text copied to clipboard.");
        } catch (err) {
            // Fallback for browsers without Clipboard API.
            const ta = document.createElement("textarea");
            ta.value = text;
            ta.style.position = "fixed";
            ta.style.left = "-9999px";
            document.body.appendChild(ta);
            ta.focus();
            ta.select();
            document.execCommand("copy");
            document.body.removeChild(ta);
            setStatus("ASCII text copied to clipboard.");
        }
    });

    // ------------------------------------------------------------------ Upload: file picker + drag & drop
    // Clicking anywhere on the empty drop zone opens the file picker.
    dropZone.addEventListener("click", (e) => {
        // Ignore clicks that originate from actual buttons/controls.
        if (e.target.closest("button, input, select")) return;
        fileInput.click();
    });

    btnBrowse.addEventListener("click", (e) => {
        e.stopPropagation();
        fileInput.click();
    });

    fileInput.addEventListener("change", () => {
        const f = fileInput.files[0];
        if (f) {
            lastFile = f;
            loadImageSource(f, f.name);
        }
        // Reset so re-selecting the same file fires `change` again.
        fileInput.value = "";
    });

    // Drag & drop
    ["dragenter", "dragover"].forEach((ev) =>
        dropZone.addEventListener(ev, (e) => {
            e.preventDefault();
            dropHint.classList.add("drag-over");
        })
    );
    ["dragleave", "drop"].forEach((ev) =>
        dropZone.addEventListener(ev, (e) => {
            e.preventDefault();
            dropHint.classList.remove("drag-over");
        })
    );
    dropZone.addEventListener("drop", (e) => {
        e.preventDefault();
        const files = Array.from(e.dataTransfer.files).filter((f) => f.type.startsWith("image/"));
        if (!files.length) return;
        lastFile = files[0];
        loadImageSource(files[0], files[0].name);
    });

    // Window resize: keep canvas scaled correctly (CSS handles it, but notify).
    window.addEventListener("resize", () => {
        if (state.data) resizeCanvas();
    });

    // ------------------------------------------------------------------ Boot
    measureGlyphMetrics();
    showDropHint(true);
    setStatus("Ready. Drop an image or click browse to start.");

})();

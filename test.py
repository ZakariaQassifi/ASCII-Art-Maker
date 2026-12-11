import time
import math
import sys
from PIL import Image
from ascii_magic import AsciiArt

orig_img = Image.open("pic.jpg").convert('RGB')
w, h = orig_img.size

new_w = 120
new_h = int((h / w) * new_w)
orig_img = orig_img.resize((new_w, new_h))

sys.stdout.write("\033[?25l")
t = 0.0

try:
    while True:
        frame_img = Image.new('RGB', (new_w, new_h))
        orig_pixels = orig_img.load()
        frame_pixels = frame_img.load()

        for y in range(new_h):
            intensity = (new_h - y) / new_h
            shift_x = int(math.sin(y * 0.35 - t * 6) * 2.5 * intensity)

            for x in range(new_w):
                src_x = max(0, min(new_w - 1, x + shift_x))
                r, g, b = orig_pixels[src_x, y]

                flicker = math.sin(t * 10 + y * 0.5 + x * 0.2) * 25 * intensity
                r = max(0, min(255, int(r + flicker)))
                g = max(0, min(255, int(g + flicker * 0.4)))

                frame_pixels[x, y] = (r, g, b)

        my_art = AsciiArt.from_pillow_image(frame_img)

        sys.stdout.write("\033[H")
        my_art.to_terminal(columns=120)

        t += 0.15
        time.sleep(0.03)

except KeyboardInterrupt:
    sys.stdout.write("\033[?25h\033[0m\n")
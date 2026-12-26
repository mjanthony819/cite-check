#!/usr/bin/env python3
"""Build the captioned demo video from real screenshots of the running app.

Usage: python3 scripts/make_video.py shots.json out.mp4

shots.json: [{"img": "path.png", "caption": "...", "seconds": 6.0, "label": "01 plan"}, ...]

Each shot becomes a still with a caption band. Output is 1280x720 H.264,
faststart, no audio track (narration is muxed separately if it exists).
"""
import json, os, subprocess, sys, tempfile
from PIL import Image, ImageDraw, ImageFont

W, H = 1280, 720
BAND = 132
PAPER = (246, 244, 238)
INK = (20, 20, 15)
MUTED = (107, 106, 94)
LINE = (217, 213, 201)
FPS = 10

FONT_B = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"
FONT_R = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"

def font(path, size):
    try:
        return ImageFont.truetype(path, size)
    except Exception:
        return ImageFont.load_default()

f_cap = font(FONT_R, 25)
f_lab = font(FONT_B, 15)

def wrap(draw, text, fnt, max_w):
    words, lines, cur = text.split(), [], ""
    for w in words:
        t = (cur + " " + w).strip()
        if draw.textlength(t, font=fnt) <= max_w:
            cur = t
        else:
            if cur:
                lines.append(cur)
            cur = w
    if cur:
        lines.append(cur)
    return lines

def frame(shot):
    img = Image.open(shot["img"]).convert("RGB")
    canvas = Image.new("RGB", (W, H), PAPER)
    avail_w, avail_h = W - 48, H - BAND - 36
    scale = min(avail_w / img.width, avail_h / img.height)
    nw, nh = int(img.width * scale), int(img.height * scale)
    img = img.resize((nw, nh), Image.LANCZOS)
    canvas.paste(img, ((W - nw) // 2, 18 + (avail_h - nh) // 2))
    d = ImageDraw.Draw(canvas)
    d.rectangle([0, H - BAND, W, H], fill=(255, 253, 248))
    d.line([0, H - BAND, W, H - BAND], fill=LINE, width=1)
    if shot.get("label"):
        d.text((26, H - BAND + 12), shot["label"].upper(), font=f_lab, fill=MUTED)
    y = H - BAND + (36 if shot.get("label") else 22)
    for line in wrap(d, shot["caption"], f_cap, W - 52):
        d.text((26, y), line, font=f_cap, fill=INK)
        y += 32
    return canvas

def main():
    if len(sys.argv) < 3:
        print(__doc__)
        sys.exit(2)
    shots = json.load(open(sys.argv[1]))
    out = sys.argv[2]
    tmp = tempfile.mkdtemp(prefix="frames-")
    i = 0
    last = None
    with open(os.path.join(tmp, "list.txt"), "w") as lst:
        for shot in shots:
            still = frame(shot)
            path = os.path.join(tmp, f"f{i:04d}.png")
            still.save(path)
            last = path
            reps = max(1, int(round(shot.get("seconds", 6) * FPS)))
            for _ in range(reps):
                lst.write(f"file '{path}'\nduration {1.0/FPS:.4f}\n")
            i += 1
        if last:
            lst.write(f"file '{last}'\n")
    cmd = ["ffmpeg", "-y", "-f", "concat", "-safe", "0", "-i", os.path.join(tmp, "list.txt"),
           "-vf", f"fps={FPS},format=yuv420p", "-c:v", "libx264", "-crf", "20",
           "-movflags", "+faststart", out]
    subprocess.run(cmd, check=True)
    print("wrote", out)

if __name__ == "__main__":
    main()

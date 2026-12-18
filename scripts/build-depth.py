"""Cut each season's welcome painting into depth layers for the tilt (3D photo) effect.

  oak-<phone|desk>-<day|night>.webp     the oak alone, transparent around it (middle layer)
  near-<phone|desk>-<day|night>.webp    the meadow in front of the roots (front layer)
The back layer is the existing backdrop-*.webp painting (no oak).

Needs: pip install "rembg[cpu]" opencv-python-headless pillow numpy
The oak's outline is found once on the computer-size day painting and reused for night and for the phone
crop (the phone painting is a crop of the computer one: 0.555 scale, 782px from the left)."""
import numpy as np, cv2, sys
from PIL import Image
from rembg import remove, new_session

ART = sys.argv[1] if len(sys.argv) > 1 else 'static/art/v2/'
CROP_X, SCALE = 782, 0.555
sess = new_session('isnet-general-use')

def oak_alpha(day):
    m = np.array(remove(day, session=sess, only_mask=True)).astype(np.float32) / 255
    a = np.clip((m - .15) * 2.0, 0, 1)
    # keep only the oak: the biggest connected shape (drops bits of mountain snow)
    n, lab, st, _ = cv2.connectedComponentsWithStats(cv2.dilate((a > .2).astype(np.uint8), np.ones((9, 9), np.uint8)))
    if n > 1:
        big = 1 + int(np.argmax(st[1:, cv2.CC_STAT_AREA]))
        a *= cv2.GaussianBlur((lab == big).astype(np.float32), (0, 0), 3)
    return cv2.GaussianBlur(a, (0, 0), .8)

def save(rgb, alpha, path):
    im = Image.fromarray(rgb).convert('RGBA'); im.putalpha(Image.fromarray((np.clip(alpha, 0, 1) * 255).astype(np.uint8)))
    im.save(path, 'WEBP', quality=82, method=6)

for season in ['spring', 'summer', 'fall', 'winter']:
    d = ART + season + '/'
    desk_day = Image.open(d + 'scene-desk-day.webp').convert('RGB')
    A = oak_alpha(desk_day)
    H, W = A.shape
    for orient in ['desk', 'phone']:
        if orient == 'desk': a = A
        else:
            ph = Image.open(d + 'scene-phone-day.webp')
            pw, phh = ph.size
            cw, ch = round(pw * SCALE), round(phh * SCALE)
            a = cv2.resize(A[0:min(H, ch), CROP_X:CROP_X + cw], (pw, phh), interpolation=cv2.INTER_LINEAR)
        h = a.shape[0]
        y = np.arange(h, dtype=np.float32)[:, None]
        ramp = np.clip((y - h * .80) / (h * .09), 0, 1)          # front meadow fades in below the roots
        oak = a * (1 - ramp * .85)
        near = ramp * (1 - a * .6)
        for t in ['day', 'night']:
            rgb = np.array(Image.open(f'{d}scene-{orient}-{t}.webp').convert('RGB'))
            save(rgb, oak, f'{d}oak-{orient}-{t}.webp')
            save(rgb, near * np.ones((1, rgb.shape[1]), np.float32), f'{d}near-{orient}-{t}.webp')
    print(season, 'done')

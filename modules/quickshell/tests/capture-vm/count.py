# usage: count.py <image>...: per file, how many pixels are the panels' marker
# (magenta; "dim": also under the screenshot UI's shade), the desktop's window
# (green) and the protected window's (blue), as JSON.
import json
import sys

import numpy as np
from PIL import Image

out = {}
for f in sys.argv[1:]:
    a = np.asarray(Image.open(f).convert("RGB")).astype(int)
    r, g, b = a[..., 0], a[..., 1], a[..., 2]
    out[f.rsplit("/", 1)[-1]] = {
        "marker": int(((r > 190) & (g < 90) & (b > 190)).sum()), "desktop": int(((r < 60) & (g > 130) & (b < 60)).sum()),
        "dim": int(((r > 70) & (b > 70) & (g * 2 < r) & (g * 2 < b) & (abs(r - b) < 40)).sum()), "secret": int(((r < 60) & (g < 60) & (b > 130)).sum())}
print(json.dumps(out))

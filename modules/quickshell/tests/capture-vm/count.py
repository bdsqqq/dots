# usage: count.py <image>...: per file, how many pixels are the panels' marker
# (magenta) and the desktop's window (green), as JSON.
import json
import sys

import numpy as np
from PIL import Image

out = {}
for f in sys.argv[1:]:
    a = np.asarray(Image.open(f).convert("RGB")).astype(int)
    r, g, b = a[..., 0], a[..., 1], a[..., 2]
    out[f.rsplit("/", 1)[-1]] = {"marker": int(((r > 190) & (g < 90) & (b > 190)).sum()), "desktop": int(((r < 60) & (g > 130) & (b < 60)).sum())}
print(json.dumps(out))

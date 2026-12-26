# Full Virtual-1 frames at scale 1.5. Compare RGB, not PNG bytes or alpha.
import subprocess
import sys
from pathlib import Path


width, height = 1920, 1200


def changed(a, b):
    # ignore small color/rounding differences, including at the output edge.
    mask = subprocess.check_output([
        "magick", a, "-size", "1920x1200", b, "-alpha", "off", "-compose", "difference", "-composite",
        "-separate", "-evaluate-sequence", "max", "-threshold", "7%", "-depth", "8", "gray:-",
    ])
    assert len(mask) == width * height, len(mask)
    return mask


def count(mask, x, y, w, h):
    return sum(mask.count(b"\xff", i, i + w) for i in range(y * width + x, (y + h) * width + x, width))


def check(name):
    frames = [Path(f"{name}-{state}.png") for state in ("before", "held", "after")]
    for frame in frames:
        size = subprocess.check_output(["magick", "identify", "-format", "%wx%h", frame])
        assert size == b"1920x1200", (frame, size)
    before, held, after = frames
    # require the black letterbox and the dark client under the two pulls.
    top = (760, 0, 400, 140)
    side = (1700, 460, 220, 320)
    assert not count(changed(before, "xc:black"), *top), "not the black letterbox"
    assert not count(changed(before, "xc:#1b2838"), *side), "not the fullscreen witness"
    diff = changed(before, held)
    back = changed(before, after)
    if name == "launcher":
        # black on black: the visible contour must span both shoulders and
        # the middle below the 8 logical px strip, not a dot at the contact.
        region = top
        counts = [count(diff, x, 12, 42, 84) for x in (891, 939, 987)]
        visible = min(counts) >= 16 and sum(counts) >= 80
    else:
        # right edge: bead ahead of the finger, neck trailing up the bezel.
        region = side
        counts = [count(diff, 1790, 608, 66, 52), count(diff, 1906, 565, 14, 100)]
        visible = counts[0] >= 1000 and counts[1] >= 200
    outside = diff.count(b"\xff") - count(diff, *region)
    residual = back.count(b"\xff")
    print(name, dict(counts=counts, outside=outside, residual=residual), flush=True)
    assert visible, "missing or too little visible feedback"
    assert outside < 100, "change is not local to the pull"
    assert residual < 100, "did not return to the app"


if __name__ == "__main__":
    check(sys.argv[1])

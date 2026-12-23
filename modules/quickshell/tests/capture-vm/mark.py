# VM-only: every window with glass draws a magenta square, and on a change of
# /tmp/stills/grab saves the capture its glass refracts. fails if the code moves.
import sys
from pathlib import Path

p = Path(sys.argv[1])
s = p.read_text()
old = "    Timer {\n        id: latch\n"
assert s.count(old) == 1 and "import Quickshell\n" in s
s = s.replace("import Quickshell\n", "import Quickshell\nimport Quickshell.Io\n", 1)
s = s.replace(old, """    Rectangle {
        parent: root.parent
        z: 99999
        visible: root.revealed
        width: 24
        height: 24
        x: Math.round(parent.width / 2)
        y: Math.max(0, Math.round(parent.height / 2) - 12)
        color: "#ff00ff"
    }
    FileView {
        path: "/tmp/stills/grab"
        preload: false
        watchChanges: true
        onFileChanged: if (root.mapped && capture.hasContent)
            capture.grabToImage(r => r.saveToFile("/tmp/stills/backdrop-" + Math.round(root.parent.width) + "x" + Math.round(root.parent.height) + "-" + Math.round(Math.random() * 1e6) + ".png"))
    }

""" + old, 1)
p.write_text(s)

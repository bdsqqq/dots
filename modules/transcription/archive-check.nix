# the archive pipeline's unit tests: pure python, no models or torch.
{ pkgs }:
pkgs.runCommand "transcriber-archive-tests" { nativeBuildInputs = [ pkgs.python3 ]; } ''
  cp ${./app/archive/archive.py} archive.py
  cp ${./app/archive/test_archive.py} test_archive.py
  python -m unittest -v test_archive.py
  touch "$out"
''

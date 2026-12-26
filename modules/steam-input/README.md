# steam-input

controller layouts for steam. steam and the repo share the same files, so an
edit in steam's layout menu shows up as a git diff.

- `templates/` is linked file by file into steam's templates folder. pick one
  per game under Templates in the layout menu.
- `layouts/<app>/` is linked over steam's folder for that game. the folder name
  is steam's: the app id, sometimes with a branch, like `1091500-2_5_old`.

`base` is a normal gamepad. holding the right touchpad click turns the left-side
buttons into spare keyboard keys; everything else passes through. a layout made
from it is a full copy, so later changes to `base` don't reach it.

steam writes the account id into saved layouts, and this repo is public.

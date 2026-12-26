# usage: link.sh MODULE_DIR STEAM_DIR
# links tracked layouts into steam, so edits in steam's menu land in the repo.
# a real file or folder that differs is left alone with a warning.
set -euo pipefail
module=$1
steam=$2

link() {
  local source=$1 target=$2
  if [[ -e "$target" && ! -L "$target" ]]; then
    if ! diff -rq "$source" "$target" >/dev/null; then
      echo "steam-input: $target differs from $source; leaving it alone" >&2
      return 0
    fi
    rm -r -- "$target"
  fi
  ln -sfn -- "$source" "$target"
}

shopt -s nullglob

if [[ -d "$steam/controller_base/templates" ]]; then
  for source in "$module"/templates/*.vdf; do
    link "$source" "$steam/controller_base/templates/${source##*/}"
  done
fi

# link the folder, not the file: a save that replaces the file keeps the link.
layouts=("$module"/layouts/*/)
if ((${#layouts[@]})); then
  accounts=("$steam/steamapps/common/Steam Controller Configs"/*/config)
  if ((${#accounts[@]} != 1)); then
    echo "steam-input: expected one steam account, found ${#accounts[@]}; not linking layouts" >&2
    exit 0
  fi
  for source in "${layouts[@]}"; do
    source=${source%/}
    link "$source" "${accounts[0]}/${source##*/}"
  done
fi

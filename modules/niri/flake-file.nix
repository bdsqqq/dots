{
  flake-file.inputs = {
    niri = {
      url = "github:sodiboo/niri-flake";
      inputs.niri-unstable.follows = "niri-unstable";
    };
    # niri-flake builds this as its compositor source, so it is not a flake
    niri-unstable = {
      url = "github:niri-wm/niri/v26.04";
      flake = false;
    };
  };
}

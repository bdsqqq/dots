{
  flake-file.inputs = {
    niri = {
      url = "github:sodiboo/niri-flake";
      inputs.niri-unstable.follows = "niri-unstable";
    };
    # niri-flake builds this as its compositor source, so it is not a flake
    niri-unstable = {
      url = "github:niri-wm/niri/1c42182a3e4bc9718dfbd7075c3a18247b14f07c";
      flake = false;
    };
  };
}

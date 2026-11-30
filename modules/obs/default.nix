{ lib, hostSystem ? null, headMode ? "graphical", ... }:
let
  isDarwin = lib.hasInfix "darwin" hostSystem;
  obsConfig = "$HOME/commonplace/01_files/nix/modules/obs";
  obsState = "$HOME/Library/Application Support/obs-studio";
in lib.mkIf (headMode == "graphical" && isDarwin) {
  # OBS updates itself through Sparkle; hosts declare my.appPins.apps = [ "obs" ]
  # to record accepted builds into app-pin.json. it ships with checks on but
  # prompting, so let it install quietly like the other pinned apps.
  system.defaults.CustomUserPreferences."com.obsproject.obs-studio".SUAutomaticallyUpdate = true;

  home-manager.users.bdsqqq = { lib, ... }: {
    home.activation.obsCallRecordingConfig = lib.hm.dag.entryAfter [ "writeBoundary" ] ''
      mkdir -p "${obsState}/basic/profiles"

      rm -rf "${obsState}/basic/scenes"
      rm -rf "${obsState}/basic/profiles/call-recording"

      ln -sfn "${obsConfig}/basic/scenes" \
              "${obsState}/basic/scenes"
      ln -sfn "${obsConfig}/basic/profiles/call-recording" \
              "${obsState}/basic/profiles/call-recording"
    '';
  };
}

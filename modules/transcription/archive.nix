# `transcriber archive`: the Python ECAPA pipeline for mono recordings
# (packages/transcriber/archive). torch and speechbrain are large, so only
# hosts that set my.transcription.archive.enable carry them.
{ pkgs, lib, sourceDirectory, defaultProfiles ? [ ] }:
let
  python = pkgs.python3.withPackages (packages: [
    packages.huggingface-hub
    packages.numpy
    packages.soundfile
    packages.speechbrain
    packages.torch
    packages.torchaudio
  ]);
in
pkgs.writeShellApplication {
  name = "transcriber-archive";
  runtimeInputs = [ pkgs.coreutils pkgs.curl pkgs.ffmpeg pkgs.whisper-cpp python ];
  text = ''
    export PYTHONNOUSERSITE=1
    state="''${TRANSCRIBER_ARCHIVE_STATE_DIR:-''${XDG_STATE_HOME:-$HOME/.local/state}/transcriber-archive}"
    export HF_HOME="$state/huggingface"
    export TRANSCRIBER_ARCHIVE_DEFAULT_PROFILES_JSON=${lib.escapeShellArg (builtins.toJSON defaultProfiles)}
    export TRANSCRIBER_ARCHIVE_WHISPER_CLI=${pkgs.whisper-cpp}/bin/whisper-cli
    exec python ${lib.escapeShellArg "${sourceDirectory}/archive/archive.py"} "$@"
  '';
}

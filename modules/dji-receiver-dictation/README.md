# dji-receiver-dictation

turns the DJI Mic link button into a dictation trigger. the receiver reports
the press as volume-up; this module remaps it, for that device only, and runs
dictation instead. macOS goes through kanata and Raycast, linux through niri.

enable with `my.djiReceiverDictation.enable`; options and requirements are in
`default.nix`.

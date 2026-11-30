# the font files live beside this module as a plain (non-flake) path input.
{
  flake-file.inputs.berkeley-mono = {
    url = "path:./modules/fonts/berkeley-mono";
    flake = false;
  };
}

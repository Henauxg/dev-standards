# The versions of ruff and ty that `requirements.txt` names, for the Nix shell of a project.
# When you change them there, name a commit of nixos-unstable that has both here.
# SPDX-License-Identifier: MIT
{
  system ? builtins.currentSystem,
}:
let
  nixpkgs = builtins.fetchTarball {
    url = "https://github.com/NixOS/nixpkgs/archive/cdaea047fcab9e534ffff5011e32872ec500665d.tar.gz";
    sha256 = "sha256-2rvXFYkA23euPm2t5DRYd3QPDFRqZ29gRciOCJCUpuU=";
  };
  pkgs = import nixpkgs {
    inherit system;
    config = { };
    overlays = [ ];
  };
in
pkgs.symlinkJoin {
  name = "python-tools";
  paths = [
    pkgs.ruff
    pkgs.ty
  ];
}

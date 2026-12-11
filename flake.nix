{
  description = "misha for RPG Maker MV and MZ";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs =
    { self, nixpkgs }:
    let
      forAllSystems = nixpkgs.lib.genAttrs [
        "x86_64-linux"
        "aarch64-linux"
        "aarch64-darwin"
      ];
    in
    {
      devShells = forAllSystems (
        system:
        let
          pkgs = nixpkgs.legacyPackages.${system};
        in
        {
          default = pkgs.mkShellNoCC {
            packages = [
              pkgs.nodejs_24
              pkgs.oxfmt
              pkgs.oxlint
            ]
            ++ pkgs.lib.optionals pkgs.stdenv.hostPlatform.isLinux [
              pkgs.nwjs-sdk
              pkgs.util-linux
            ];
          };
        }
      );

      apps = forAllSystems (
        system:
        let
          pkgs = nixpkgs.legacyPackages.${system};
          nodeApp = name: description: {
            type = "app";
            meta.description = description;
            program = toString (
              pkgs.writeShellScript name ''
                exec ${pkgs.lib.getExe' pkgs.nodejs-slim "node"} ${self}/src/${name}.mjs "$@"
              ''
            );
          };
          install = nodeApp "install" "Install the translation plugin into an extracted game";
        in
        {
          inherit install;
          default = install;
          extract = nodeApp "extract" "Print local game evidence for a misha glossary";
        }
      );
    };
}

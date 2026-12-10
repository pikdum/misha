{
  description = "Install the RPG Maker translation plugin and generate game glossaries";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs =
    { self, nixpkgs }:
    {
      apps =
        nixpkgs.lib.genAttrs
          [
            "x86_64-linux"
            "aarch64-linux"
            "aarch64-darwin"
          ]
          (
            system:
            let
              pkgs = nixpkgs.legacyPackages.${system};
              nodeApp = name: description: {
                type = "app";
                meta.description = description;
                program = toString (
                  pkgs.writeShellScript name ''
                    exec ${pkgs.lib.getExe' pkgs.nodejs-slim "node"} ${self}/${name}.mjs "$@"
                  ''
                );
              };
            in
            {
              install = nodeApp "install" "Install the translation plugin into an extracted game";
              generate-glossary = nodeApp "generate-glossary" "Generate a glossary for an extracted game";
            }
          );
    };
}

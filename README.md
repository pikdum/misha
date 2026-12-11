# misha

Translate Japanese RPG Maker MV and MZ games into English as you play. misha uses a local [PLaMo 3 Translate](https://huggingface.co/pfnet/plamo-3-translate-31b-GGUF) model and draws text in the game's own windows. Press **F6** to switch languages.

## Play

You need an extracted desktop game, a recent [NW.js](https://nwjs.io/) runtime, and [llama.cpp](https://github.com/ggml-org/llama.cpp). Use Node.js or Nix to install the plugin. There's no build step.

### 1. Start the translation server

```sh
llama-server -hf pfnet/plamo-3-translate-31b-GGUF:Q3_K_M \
  --host 127.0.0.1 --port 18080 \
  --alias plamo-3-translate,plamo-3-translate-31b-q3 \
  --ctx-size 2048 --parallel 1 --ubatch-size 256 \
  --fit-target 3072 --jinja --no-prefill-assistant
```

Wait for the model to load and leave the server running. The 31B model gave better translations in playtests. For a smaller, faster option, substitute `pfnet/plamo-3-translate-8b-GGUF:Q4_K_M` and use just `--alias plamo-3-translate`.

### 2. Install and launch

Close the game. From this repository, point the installer at the folder containing the game's `package.json`. For MV, that's usually the parent of `www`.

```sh
GAME="/path/to/game"
node install.mjs "$GAME"  # or: nix run .#install -- "$GAME"
cd "$GAME"
nw .
```

The installer copies `misha.js` into `js/plugins` or `www/js/plugins` and enables it in `plugins.js`. It adds a name to `package.json` if missing. It keeps the first version of each changed registry or manifest with a `.before-misha` suffix. Rerun the installer to update without resetting your settings.

Translation starts on. misha remembers your F6 setting and caches translations locally. New dialogue can take a moment. If the server is unavailable, the original text remains playable. Common menu labels work even offline, so check a new line of dialogue to confirm the model is running.

## Optional: give the model a glossary

Ask your agent to follow [misha-glossary](.agents/skills/misha-glossary/SKILL.md) with the game folder, or write `GLOSSARY.md` yourself beside the game's `package.json`:

```md
## Context

Mika runs the island ferry. She speaks formally to passengers.

## Terms

| Source | Translation      |
| ------ | ---------------- |
| ミカ   | Mika             |
| 星見港 | Starwatch Harbor |
```

To inspect the evidence yourself, run `node extract.mjs "$GAME"` or `nix run .#extract -- "$GAME"` from this repository. It prints JSON with names, descriptions and sample dialogue. It never calls a model or writes to the game. A hosted agent may send that evidence to its provider.

Keep the context short. misha sends it with up to 12 distinct terms found in the current text. Longer matches at the same position win. An exact label uses your translation directly. Dialogue can also include the two previous source pages from the same event. After editing, switch translation off and back on with **F6** to reload.

## Settings and limits

With the game closed, edit `parameters` in the `misha` entry of `js/plugins.js` or `www/js/plugins.js`. Use string values. Add missing keys as needed.

- `endpoint` defaults to `http://127.0.0.1:18080/v1/chat/completions`. Set `model` to the server alias (default `plamo-3-translate`). The server must understand PLaMo's translation template. A remote endpoint receives game text and context.
- `hotkey` defaults to `F6`. Set `enabled` to `"false"` to disable the plugin, or `dialogueHistory` to `"false"` to omit previous pages.
- `sourceLanguage` and `targetLanguage` default to `ja` and `en`. The glossary and built-in menu translations only apply to this pair.
- `replaceTitleArtwork` set to `"true"` hides the second title layer when showing a translated title. Use it only if that layer is the logo.

misha handles dialogue, speaker names, choices, scrolling text, menus and item descriptions. Custom interfaces can bypass the standard windows. Text baked into images or videos stays unchanged. Old bundled NW.js versions may not support the plugin. Browser deployments aren't supported.

To uninstall, remove the `misha` entry and its plugin file. Restore backups only if you haven't made other changes since installing.

## Development

From the repository root, run `nix develop` or `direnv allow`. The shell provides Node.js 24, Oxfmt and Oxlint. On Linux it also includes the NW.js SDK and `setsid` for playtests.

Run `./check.sh` to check formatting, lint and run the tests. Use `oxfmt --write` to format. The installer and extractor tests use synthetic game directories and run with just Node.js 24 via `node --test test/*.test.mjs`.

For rendering and controls, follow [verify-misha](.pi/skills/verify-misha/SKILL.md). It drives real MV and MZ games in temporary copies with fresh NW.js profiles. Keep games, assets, glossaries and screenshots outside this repository.

[MIT](LICENSE) © pikdum. The license covers this project, not games or models.

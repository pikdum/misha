# RPG Maker translation

Press **F6** to switch between the original language and English in RPG Maker MV or MZ. The plugin translates the game's native title, dialogue, speaker names, choices, menus, and item descriptions in NW.js. It remembers your setting and caches translations for each game.

Common Japanese menu labels switch immediately. Uncached text can take a moment. If the server is unavailable, you can keep playing in the original language. If a dialogue page is still being drawn when you press F6, the next page opens in the selected language.

Text baked into images or videos stays part of the artwork. For a title rendered as artwork, the plugin adds the translated title to the foreground. If the second title image contains the Japanese logo, set `parameters.replaceTitleArtwork` to `"true"` to hide that layer in English mode.

## Start the translation server

Run PLaMo 3 Translate 8B with llama.cpp and keep the server running while you play. Use `--n-gpu-layers auto --fit-target 8192` to let llama.cpp fit the model while targeting 8 GiB of free VRAM.

```sh
llama-server \
	-hf pfnet/plamo-3-translate-8b-GGUF:Q4_K_M \
	--host 127.0.0.1 --port 18080 --alias plamo-3-translate \
	--ctx-size 2048 --parallel 1 --n-gpu-layers auto --fit-target 8192 \
	--jinja --no-prefill-assistant
```

For CPU-only inference, set `ROCR_VISIBLE_DEVICES=-1` and replace the GPU options with `--device none --n-gpu-layers 0 --no-op-offload --threads 4`.

## Install the plugin and play

1. Extract the game. Find the directory that contains its `package.json`.
2. From this repository, run `nix run .#install -- "/path/to/game"`. With Node.js installed, you can also run `node install.mjs "/path/to/game"`.
3. Change to the game directory and run `nw .`.
4. Press **F6** anywhere in the game to switch languages. Translation is on by default.

The installer puts the plugin in `js/plugins` or `www/js/plugins`. It saves the original registry as `plugins.js.before-local-translation`. If the NW.js manifest lacks a name, the installer supplies one and backs up the original. Run the same installer again to update an existing copy.

## Generate a glossary

Run this once for an extracted game. Pass the directory that contains its `package.json`.

```sh
nix run .#generate-glossary -- "/path/to/game"
```

With Node.js installed, you can also run `node generate-glossary.mjs "/path/to/game"`. Add `--synopsis-url "https://…"` to use a store page's description metadata, or `--synopsis "…"` to supply the premise yourself. By default, the generator uses `codex` from your `PATH` to send the extracted terms, selected dialogue, and synopsis to its configured model provider. Use `--model` to select a Codex model. To use another provider, pass `--draft-command` with the path to an executable that reads the JSON game evidence from stdin and returns JSON with `context` and a `terms` array of `{ "source": "…", "target": "…" }` objects.

The generator writes `GLOSSARY.md` beside `package.json` and preserves an existing file. During play the plugin reads the `Context` section and the `Source` and `Translation` columns under `Terms`. Matching terms guide PLaMo inside dialogue and appear directly when a label exactly matches the source term. Requests during play go to your configured translation endpoint.

To correct a name or item, edit its row. Press **F6** twice to turn translation off and back on. The plugin rereads the glossary and requests a fresh translation when the applicable terms or context have changed.

## Change the settings

With the game closed, open `js/plugins.js` or `www/js/plugins.js` and find the `OnDemandTranslation` entry. Set `parameters.enabled` to `"false"` to stop the plugin from loading.

Set `parameters.endpoint` to the full chat completions URL. The default is `http://127.0.0.1:18080/v1/chat/completions`. Set `parameters.model` to the server's model alias. Change `parameters.hotkey`, `parameters.sourceLanguage`, or `parameters.targetLanguage` to adjust the shortcut or language pair.

Dialogue requests can include the two preceding source pages from the same event. Set `parameters.dialogueHistory` to `"false"` to turn this off for a game.

## Run the playtest

Start a fresh game with the NW.js SDK and enable the debugger with `--remote-debugging-port=9229`. If the game manifest includes `--disable-devtools`, remove that flag from the playtest copy. Run `node test/playtest.mjs 9229` with Node.js 22 or later.

The playtest uses the opening scenes from the two supplied games. Add `--choices` to exercise choice branches and scrolling text, or `--history` to check that dialogue context resets between events. With a generated glossary in a disposable game copy, use `--glossary` to check that an edit takes effect via F6. With an unavailable endpoint and a fresh NW.js profile, use `--offline` to check the original-language fallback.

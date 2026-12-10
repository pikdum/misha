# On-demand RPG Maker translation

Press **F6** on an RPG Maker MV or MZ dialogue screen to show an English translation in an overlay. Press **F6** again to close it. You can advance dialogue or select a choice with the game's usual controls.

If text is still appearing, the plugin waits for the next pause before sending it. If the server is unavailable, the original dialogue remains open. Press **F6** to retry or advance with the usual controls.

## Start the translation server

Start PLaMo 3 Translate 8B on the CPU so the game and compositor can use the GPU.

```sh
ROCR_VISIBLE_DEVICES=-1 llama-server \
	-hf pfnet/plamo-3-translate-8b-GGUF:Q4_K_M \
	--host 127.0.0.1 --port 18080 --alias plamo-3-translate \
	--device none --n-gpu-layers 0 --no-op-offload \
	--ctx-size 2048 --parallel 1 --threads 4 --jinja --no-prefill-assistant
```

## Install the plugin and play

1. Extract the game. Find the directory that contains its `package.json`.
2. From this repository, run `node install.mjs "/path/to/game"`. On NixOS, you can use `nix shell nixpkgs#nodejs -c node install.mjs "/path/to/game"`.
3. Change to the game directory and run `nw .`.
4. Start the game, wait for dialogue or choices, and press **F6**.

The installer puts the plugin in `js/plugins` or `www/js/plugins`. It saves a copy of the original registry as `plugins.js.before-local-translation`. When `package.json` has a missing or empty `name`, the installer adds a name and saves the original manifest alongside it.

## Change the settings

With the game closed, open `js/plugins.js` or `www/js/plugins.js` and find the `OnDemandTranslation` entry. Set `parameters.enabled` to `"false"` to disable it.

Set `parameters.endpoint` to the full chat completions URL if you use another server. The default is `http://127.0.0.1:18080/v1/chat/completions`. Update `parameters.model` to match the server's model alias. Set `parameters.hotkey`, `parameters.sourceLanguage`, or `parameters.targetLanguage` to change the shortcut or language pair.

The plugin reads standard RPG Maker dialogue and choice windows in NW.js. Artwork and text drawn by custom UI plugins are outside the current scope.

## Run the playtest

Start a fresh game with the NW.js SDK build and enable its debugger with `--remote-debugging-port=9229`. If the game manifest includes `--disable-devtools`, remove that flag from the playtest copy. With the translation server running, run `node test/playtest.mjs 9229 --choices` using Node.js 22 or later.

The test starts a new game, translates its opening dialogue, checks cache reuse, and advances the dialogue. With `--choices`, it also checks a timed message and a pair of choices in the game's own message window. Use `--offline` instead of `--choices` with a fresh profile and an unavailable translation endpoint to check the fallback.

---
name: verify-misha
description: Verify misha in a real RPG Maker MV or MZ game with NW.js. Use after changing the plugin, glossary, installer, or translation requests.
---

## Launch

Use Linux, Bash, setsid, Node 24, a display (Xvfb works) and a current NW.js SDK. Run from the repository root. Set `NW` to the SDK binary if it isn't called `nw`. Set `GAME` to a trusted, extracted **Code1_111** (MZ) or **おかしな天使と最弱悪魔1.01** (MV) directory. Neither game ships here. Use stock plugins and default misha settings. NW.js runs the game's JavaScript with filesystem access. A temporary copy is not a sandbox.

Start the local 31B server from the [README](../../../README.md) unless testing offline. Use the [feature map](features/README.md) to choose checks. For a full run, follow the [glossary instructions](../../../README.md#glossary) and include the [test item](features/glossary.md).

## Doctor

```sh
node --version
"${NW:-nw}" --version
test -f "$GAME/package.json" && command -v setsid
curl -fsS http://127.0.0.1:18080/health
curl -fsS http://127.0.0.1:18080/v1/models
```

Expect a ready server and the `plamo-3-translate` alias. Confirm it's the intended local server before sending game text. Skip the HTTP checks offline. Wait out a loading response. Don't stop a process you didn't start.

## Drive

```sh
set -o pipefail
proof=$(mktemp -d)
echo "$proof"
test/verify.sh "$GAME" --glossary --history --choices --screenshot "$proof/opening.png" 2>&1 | tee "$proof/online.log"
test/verify.sh "$GAME" --offline 2>&1 | tee "$proof/offline.log"
```

Repeat with the other game. Omit `--glossary` if unavailable and report that gap. The wrapper installs the current checkout in a temporary copy, enables debugging on a private loopback port and uses a fresh profile. Offline mode points the copy at an unavailable local port. Don't attach the driver to a player's session: it changes inventory, runs events and temporarily edits the glossary.

## Evidence and cleanup

Require zero exit status for each command. Read the logs and inspect the opening screenshot for clipping, untranslated text and missing names. Report the engine, checks, visible result and local evidence paths. Distinguish real opening scenes from injected events. A timeout is a failure: check the last completed action, server health and fixture version before retrying.

The wrapper mutes NW.js with `--mute-audio`. Use the same flag for manual playtests, even under Xvfb. Leave desktop volume and the player's audio settings alone.

The wrapper stops its own NW.js process group and removes its copy and profile on exit. Stop only servers or displays you started. Confirm the logs and screenshot remain in `$proof`. Never commit game data, glossaries, screenshots or logs.

#!/usr/bin/env bash
set -euo pipefail

source_game=${1:?Usage: test/verify.sh GAME [--offline | --history --choices --glossary --screenshot PATH]}
shift
[[ -f "$source_game/package.json" ]] || { echo 'Expected a game root with package.json' >&2; exit 1; }
work=$(mktemp -d)
cleanup() {
    if [[ -n ${pid:-} ]]; then
        kill -- "-$pid" 2>/dev/null || true
        wait "$pid" || true
    fi
    rm -rf -- "$work"
}
trap cleanup EXIT
trap 'exit 1' INT TERM
cp -R -- "$source_game" "$work/game"
if [[ -n $(find "$work/game" -type l -print -quit) ]]; then
    echo 'Use an extracted copy without symlinks.' >&2
    exit 1
fi
node src/install.mjs "$work/game"
node --input-type=module - "$work/game" "$@" <<'JS'
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const root = process.argv[2];
const manifest = join(root, 'package.json');
const pkg = JSON.parse(readFileSync(manifest, 'utf8').replace(/^\uFEFF/, ''));
pkg['chromium-args'] = (pkg['chromium-args'] || '').replaceAll('--disable-devtools', '');
writeFileSync(manifest, JSON.stringify(pkg));
const registry = join(root, existsSync(join(root, 'www/js/rpg_objects.js')) ? 'www/js' : 'js', 'plugins.js');
const url = 'http://127.0.0.1:18080/v1/chat/completions';
const text = readFileSync(registry, 'utf8');
const plugins = JSON.parse(text.match(/var\s+\$plugins\s*=\s*(\[[\s\S]*\])/)[1]);
const params = plugins.find(p => p?.name === 'misha').parameters;
if (process.argv.includes('--offline')) {
    params.endpoint = 'http://127.0.0.1:1/v1/chat/completions';
    writeFileSync(registry, 'var $plugins = ' + JSON.stringify(plugins) + ';');
} else {
    if (params.endpoint !== url) throw Error('Use the default local endpoint for verification.');
    const health = await fetch('http://127.0.0.1:18080/health', {signal: AbortSignal.timeout(3000)});
    if (!health.ok) throw Error('Wait for llama-server to finish loading.');
}
JS

profile="$work/profile"
(cd "$work/game" && exec setsid "${NW:-nw}" --mute-audio --use-angle=swiftshader --disable-gpu-compositing \
    --remote-debugging-address=127.0.0.1 --remote-debugging-port=0 --user-data-dir="$profile" .) &
pid=$!
for ((i=0; i<200; i++)); do
    kill -0 "$pid"
    [[ -s "$profile/DevToolsActivePort" ]] && break
    sleep 0.1
done
[[ -s "$profile/DevToolsActivePort" ]] || { echo 'No debug port. Use the NW.js SDK.' >&2; exit 1; }
node test/playtest.mjs "$(head -n 1 "$profile/DevToolsActivePort")" "$@"

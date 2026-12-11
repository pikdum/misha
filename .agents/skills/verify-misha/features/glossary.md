# Glossary reload

## Sub-features

Exact labels, matching terms in dialogue and cache invalidation.

## How to get to it (user POV)

Open Items, turn translation off, change a term in the game glossary and turn translation back on.

## Driving it with NW.js

Add `--glossary`. Expect the original translation, Japanese source and then “Moonlit Test Relic” in the same inventory. The same test sentence must request the new translation and game context, without unrelated terms.

## Gotchas

Use a nonempty Context and a row for 王の過ち (MZ) or ポーション (MV). The driver edits only the copied glossary when launched through the wrapper.

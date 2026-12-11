# Native windows

## Sub-features

Language toggle, name boxes, inline speakers, inventory, Options and server failure.

## How to get to it (user POV)

Start a new game. Press F6 on the title, a paused message and the Esc menu. Open Items, then Options.

## Driving it with NW.js

The online run reads text painted by the engine. Check the opening screenshot. Expect English text, working Japanese and English toggles, a translated item and an Always Dash setting that changes and changes back. With `--offline`, the opening must stay readable in Japanese and advance on Enter.

## Gotchas

Common commands can appear in English without a server. They don't prove inference works. The harness skips the rest of the introduction and adds an item to reach the menu. Custom battle and objective HUDs need a separate manual check.

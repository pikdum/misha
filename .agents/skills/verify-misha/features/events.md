# Dialogue and choices

## Sub-features

Recent dialogue, event boundaries, choice order, branching and scrolling text.

## How to get to it (user POV)

Advance a conversation, select the second option with Down and Enter, and read scrolling text.

## Driving it with NW.js

Add `--history --choices`. The driver runs a short event in the real interpreter. It checks that the next page is requested across a screen shake, a wait and picture changes before advancing and reused on display. Expect the last two pages in the request, neither in a new event, the original second branch callback and English scrolling text.

The colored dialogue check sends one sentence about a red key and a northern door. It verifies that the game paints the translated key and door in their original colors and retains the Japanese message.

The large text check applies two font increases to a save prompt. It checks that the English text spans multiple lines at the requested size and that the painted letters fit inside the message bitmap.

## Gotchas

These are injected examples after the real opening. The driver also presents 切る for a phone and a red thread. Check the logs for "Hang up" and "Cut" or equivalent wording. Each choice request must include its own question.

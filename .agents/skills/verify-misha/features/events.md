# Dialogue and choices

## Sub-features

Recent dialogue, event boundaries, choice order, branching and scrolling text.

## How to get to it (user POV)

Advance a conversation, select the second option with Down and Enter, and read scrolling text.

## Driving it with NW.js

Add `--history --choices`. The driver runs a short event in the real interpreter. It checks that the next page is requested across picture commands before advancing and reused on display. Expect the last two pages in the request, neither in a new event, the original second branch callback and English scrolling text.

## Gotchas

These are injected examples after the real opening. The two translations need not differ. The request context must differ.

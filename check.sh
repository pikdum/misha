#!/usr/bin/env bash
set -euo pipefail

oxfmt --check
oxlint --deny-warnings
node --test test/*.test.mjs

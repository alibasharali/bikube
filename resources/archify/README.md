# Archify, bundled

Archify 3.3.5 (commit 694919b of https://github.com/tt-a1i/archify), Apache-2.0, copied unchanged
from its `archify/` folder into `skills/archify/` without `modules/` (Code Analysis) and the
example locales. Bikube's architecture diagram workflow loads this folder as a Claude Code plugin
(`--plugin-dir`) and runs its CLI through `resources/bin/archify` with Bikube's own executable as
Node; main runs `validate --layout-json` and `deliver` on the agent's diagram when it is published.

To update: copy a newer release's `archify/` here the same way and update THIRD_PARTY_NOTICES.

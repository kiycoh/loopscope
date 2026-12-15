# Security

## Supported versions

Only the latest release of loopscope gets fixes.

## Reporting a vulnerability

Report it in private. Open the repository's Security tab and press "Report a vulnerability", or go to https://github.com/kiycoh/loopscope/security/advisories/new. Please do not open a public issue for it.

Say which versions of loopscope and Claude Code you run, and how to reproduce the problem.

## What counts

loopscope only watches a Claude Code session. It makes no network requests, the only program it runs is git (`git status` and `git diff`), and it writes one JSON file under `~/.claude`. The README's [Privacy and side effects](README.md#privacy-and-side-effects) section has the details. A way to make it do more than that is a vulnerability.

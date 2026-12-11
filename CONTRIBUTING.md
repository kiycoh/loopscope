# Contributing

## Develop

```bash
claude plugin validate . --profile directory   # what Anthropic's plugin directory would refuse; also type-checks
claude plugin test .                           # the tests in tests/
claude --plugin-dir .                          # a session with your working copy loaded
```

## Keep the docs

- **Decisions** go in a spec under `docs/superpowers/specs/` (`YYYY-MM-DD-<topic>-design.md`), with an "As built"
  part for where the build differs. A decision that replaces an older one says which.
- **Known misbehaviours** and accepted limits go in `docs/known-issues.md`; a fix deletes its entry.
- **Every product function** with its decisions goes in `docs/features.md`, linked to its spec.
- **Ideas** not yet decided go in `docs/ideas/`.

## Types

Claude Code writes the TypeScript declarations for your version into `.claude-plugin/types/` the first time it loads the mod in an interactive session, along with a `tsconfig.json`. After that, `npx tsc -p .` type-checks the mod and its tests.


# Contributing

## Develop

```bash
claude plugin validate . --profile directory   # what Anthropic's plugin directory would refuse; also type-checks
claude plugin test .                           # the tests in tests/
claude --plugin-dir .                          # a session with your working copy loaded
```

Claude Code writes the TypeScript declarations for your version into `.claude-plugin/types/` the first time it loads the mod in an interactive session, along with a `tsconfig.json`. After that, `npx tsc -p .` type-checks the mod and its tests.


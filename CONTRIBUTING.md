# Contributing to roman-asdf

Thanks for wanting to contribute! This is a lightweight, ESM-first TypeScript
npm package — an ASDF file parser for NASA's Nancy Grace Roman Space
Telescope data plus a MAST REST client.

## Getting started

```bash
npm install       # install dependencies (also sets up husky hooks)
npm test          # run all tests
npm run typecheck # strict TS check
npm run lint      # lint (zero warnings is the standard)
npm run coverage  # tests + coverage, per-file thresholds enforced
npm run build     # bundle to dist/ with .d.ts output
```

## Workflow

1. **Open an issue** for anything non-trivial
2. Branch from a fresh `main` (`git fetch origin && git checkout -b <name> origin/main`)
3. Make your change — new behavior should come with tests
4. Verify locally (CI enforces the same):
   - `npm test` — all tests pass
   - `npm run lint` — clean
   - `npm run coverage` — per-file thresholds: lines/statements 80%, functions 60%, branches 70%
   - `npm run build` — the bundle and `.d.ts` output build
5. Open a pull request from your own account — forks welcome. (PRs authored by
   `chrisjwalk-bot` are the maintainers' own automation, not a contributor
   requirement.)

## Conventions

- **npm for everything** — installs, tests, scripts.
- Runtime dependencies: `js-yaml` only. Everything else (block parsing,
  ndarray hydration, remote peeking) uses Node builtins — keep it that way.
- ASDF parsing is validated against files written by the reference
  `asdf` 6.x Python implementation (`test/fixtures/real-asdf-6.asdf`); when
  the binary layout is in doubt, check that implementation first.
- New parsers get synthetic fixtures from `test/fixtures.ts` — tests must
  pass fully offline.

## Commit conventions

Release automation (release-please) derives versions and changelogs from
**Conventional Commits**:

- `feat: …` → minor version bump
- `fix: …` → patch version bump
- `feat!: …` or a `BREAKING CHANGE:` footer → major version bump
- `chore:`, `docs:`, `test:`, `style:`, `refactor:`, `ci:`, `build:` → no version bump

**Reserve `feat:`/`fix:` for user-facing package changes** — infrastructure,
CI, tooling, and docs use `ci:`/`build:`/`chore:`/`docs:` so version numbers
track the product rather than the plumbing.

These conventions are enforced: a Husky `commit-msg` hook runs commitlint on
every commit (including a custom rule that **every commit must reference its
GitHub issue** — put `closes #NN` in the commit body), a `pre-commit` hook
runs prettier + eslint --fix on staged files via lint-staged, and CI
re-checks PR commit messages.

## Releasing

Automated: release-please opens a release PR (version + changelog) after each
push to main — merge it and the tag + GitHub Release are created; the release
workflow ships the npm package (staged, maintainer-approved) and attaches the
tarball to the release. Trusted publishing (OIDC) means no npm token is
stored; the package must be configured for it once on npmjs.com.

## Dependency updates

Minor/patch only by default, `npm outdated` to discover, fix
`npm audit` findings via `overrides` floors in the root `package.json`.

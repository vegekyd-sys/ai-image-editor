# Makaron Release Checklist

Use this for Makaron app releases, model launches, production deploys, and CLI publishes. The goal is to keep code, Vercel, production health, npm, changelog, and release evidence in one release loop instead of treating them as separate tasks.

For model, provider, capability, or pricing changes, follow the [shared model update workflow](model-release-workflow.md).

## Release Surface

Before changing or shipping anything, write down:

- Repo and worktree: `pwd`, branch, and whether this is the main repo or an isolated worktree.
- Product surface: app only, CLI only, model/provider, marketing page, billing, iOS, or ops.
- Target environment: local, preview, production, npm, or all of them.
- New external dependencies: API keys, Vercel env vars, webhook secrets, model/provider routes, hosted workers.
- Required smoke evidence: browser flow, HTTP smoke, provider smoke, `/api/health`, or npm install/help.

## Pre-Merge Gates

Run the narrowest reliable gate first, then broaden only as needed:

```bash
pnpm exec tsc --noEmit
pnpm run test
pnpm run test:cli
pnpm run build
```

`pnpm run lint` is useful for new errors, but this repo can have existing warnings. Do not let unrelated lint noise replace targeted tests, build, and smoke evidence.

`pnpm run build` runs `scripts/check-server-runtime.mjs` in its `postbuild` gate.
It checks the actual Next API file traces for the executable CRC32C entry, not
just its package.json. This covers Agent, video polling, materialize, Remotion,
and their cron handlers. A missing runtime blocks both local and Vercel builds.
After release, probe the affected API routes as well as `/api/health`: health
can pass while a different function fails to load its server dependencies.

Cloud builds also check every API trace against a 220 MB budget and reject
local Remotion compiler dependencies. `next.config.ts` inlines
`MAKARON_BUNDLE_LOCAL_RENDERER=0` only for Vercel builds whose selected backend
is not `local`. Local Next, CLI workers, and an explicitly selected local
backend keep the original renderer. This constant is derived automatically;
no new shared environment variable is required. Changing the deployment's
renderer backend requires a fresh build.

Keep the bare directory exclusions in `.vercelignore`. CLI 50 archive uploads
can retain directory entries that only match `dir/` or `dir/**`, after which
tar recursively includes ignored children. Ordinary file uploads avoid that
recursion and reuse Vercel's content hashes. Build-time inputs such as the
Chinese CLI entry and runtime Skill assets must remain in the upload.
Use `node scripts/measure-deployment-footprint.mjs` after a build to inspect
the largest API file traces; trace bytes are not the final function ZIP size.

For new model/provider work, add these checks:

- Dedicated task id namespace or route prefix when the provider has distinct polling/status behavior.
- Capability block updated before UI copy, model selector, skill routing, and loading copy.
- Provider smoke script or HTTP smoke that proves the model path is not falling back to another provider.
- Cost and speed noted when the model is user-visible.

## Environment Parity

Before production deploy, explicitly verify new required env vars exist in both Preview and Production. Use `printf`, not `echo`, when writing Vercel env values:

```bash
printf 'value' | npx vercel env add NAME preview --force
printf 'value' | npx vercel env add NAME production --force
```

For model launches, the common production failure is a missing live env var, not a code merge issue.

## Deploy

All sessions must use ordinary file-based incremental uploads for both Preview
and Production. Do not add `--archive=tgz` or another `--archive` option to the
standard commands. Vercel hashes files and reuses unchanged content; full server
trace size is not the amount transferred for each release. Only use an archive
for an explicitly approved exceptional case, not as a default or a speed fix.

Incremental upload changes transport only. Keep the complete build/release
checks, runtime packaging gates, deployed commit/alias verification, actual
affected user-flow acceptance, environment parity and rollback readiness.

Feature worktrees stay lightweight and do not create their own Next.js runtime
cache. Test committed feature refs and deploy Preview from the fixed runner:

```bash
pnpm run runner:test <commit>
pnpm run runner:preview <commit>
```

Production is only released from the clean canonical `dev` worktree:

```bash
pnpm run release:prod
```

The maintained runner and production scripts already invoke Vercel without
archive flags. Preserve that behavior; do not replace them with an unchecked
manual upload. A direct Preview invocation, when needed for an isolated
experiment, is `vercel deploy --yes --skip-domain` without `--archive` and must
retain the applicable gates and acceptance evidence.

See `docs/worktree-runtime-runner.md` for setup, dependency-lock behavior, and
the complete worktree-to-release contract.

After production deploy, verify the canonical alias and health endpoint:

```bash
curl -sSI https://www.makaron.app | sed -n '1,20p'
curl -sS https://www.makaron.app/api/health
```

Expected: alias resolves, app loads, and `/api/health` reports all critical services healthy or has a known, scoped exception.

## Production, Dev, And Shared Preview Synchronization

Every authorized deployment or runtime configuration change must finish with
Production, the `dev` deployment, and shared Preview synchronized. Verify the
production user path first, then deploy the accepted commit to shared dev and
update shared Preview defaults plus applicable dev branch overrides.

Compare current live configuration, including the media-processing sandbox,
Remotion preview snapshot, Lambda render site/function/version, and export,
cache, capacity and encoding settings. Treat the two sandbox snapshot contracts
separately. Preserve explicit experiment isolation and justified environment
specific settings; do not copy unrelated credentials or overwrite another
branch's deployment overrides.

Environment updates do not modify existing deployments. Use a fresh deployment
when necessary, and verify the actual sandbox package version and a real export
through each accepted deployment. A redeploy may retain the original deployment's
environment even after project variables change. Record deployment IDs, tested
commit, runtime parity, and rollback values. Synchronization is part of release
completion, not a later follow-up, and does not itself authorize a future
production release.

## CLI Publish

Review the official Makaron Skill in every CLI release, including when a model or API changes outside `packages/makaron-cli`. In the release PR, compare the changed behavior with the actual command, `--help`, README, and [canonical Skill](../packages/makaron-cli/skills/makaron/SKILL.md). Update the Skill in the same PR when a change affects how an external agent chooses a model, calls a command, supplies inputs, or interprets the result. Check default routes, supported durations and modes, model IDs, flags, quotes, and examples. For an internal fix with the same public behavior, record why the Skill still applies.

Before publishing:

- Compare the npm package contents with the accepted repository package. Equal version numbers alone do not prove parity.
- Update CLI behavior, help, README, and canonical `packages/makaron-cli/skills/makaron/SKILL.md` as applicable. Keep unaccepted feature branches out of the package.
- Bump and align `package.json`, `.codex-plugin/plugin.json`, `.claude-plugin/plugin.json`, and `evals/agent-discovery.json`.
- Run `pnpm run build:skill-sync` and `pnpm run check:skill-sync` when Skill contents change. Inspect the actual tarball, including the Skill, references, and plugin metadata.
- Release any required production API and any updated official Skill pages before publishing npm. The tag workflow checks both public Skill URLs, the discovery digest, and bundled references against the tarball before publish. For a manual release, add `--check-public-skill` to the prepare command after the website update.

```bash
pnpm run build:skill-sync
# 内部 Skill / 路由源变化时，先执行已授权的受控预检；不会生成媒体
pnpm run test:skill-routing -- --live --env <已有私密环境文件>
pnpm run release:cli:prepare -- --base <合入前提交> --out <临时目录>
```

For an authorized CLI release, create the matching `makaron-cli-vX.Y.Z` tag at the accepted commit on `origin/dev` and push that tag. The [npm workflow](../.github/workflows/publish-npm.yml) packs and checks the tagged source, publishes its tarball through npm Trusted Publishing, and runs `release:cli:verify` once the registry exposes the new version. The package’s npm Trusted Publisher is GitHub Actions in `vegekyd-sys/ai-image-editor`, workflow filename `publish-npm.yml`, with direct publish enabled. The workflow needs no npm publishing secret. If a manual release is needed, use the approved tarball and npm interactive 2FA, then run `pnpm run release:cli:verify -- --tarball <同一个.tgz> --report <验收.json>`.

目录来源、自动生成范围、CI 与正文/元数据变更的发布规则见 [Skill 同步机制](agent-guidance/makaron-skill-sync.md)。普通 CI 只检查已提交的路由回执，不调用模型。

Wait for the registry to expose the published version and `latest` tag, then install into a fresh temporary directory and check the affected commands, help, and bundled Skill. Verify the published tarball hash against the inspected artifact and compare the installed Skill with the official website. A successful `npm publish` response alone is not completion evidence.

The release result must state the app deployment status, CLI version, npm `latest`, and fresh-install verification separately. Do not leave npm publishing as an untracked follow-up after announcing the feature is released.

## Public Copy

Release copy should be short and product-facing:

- What users can now do.
- Why it is better or faster.
- Which model/tool is the right default, only when that helps product clarity.

Avoid implementation-only wording in changelog and README updates.

## Release Handoff

Record the shipped SHA, deployment IDs, user-flow checks, CLI/npm outcome, and rollback baseline in the PR or release record so the next maintainer can verify the release. Keep credentials, signed URLs, and private customer data out of shared records. Update personal or team memory only when that writeback is part of the authorized task.

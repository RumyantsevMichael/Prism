<p align="center">
  <img src="assets/banner.png" alt="Prism by unhumankind: the Prism mark beside the name" width="100%">
</p>

# Prism

Prism is a Claude Code and Codex plugin for big, multi-file changes.
It designs each slice of a feature as a frozen contract with failing acceptance tests, has fresh agents implement against them, and runs your tests before a slice counts as done.

Prism is built for complex features in large codebases.
For a change that fits in one session, plain Claude Code or Codex is faster and cheaper.

## Highlights

- **Frozen contracts.** Design fixes the observable interface, probes its assumptions against the real system, and writes acceptance tests that implementers may not change.
- **Verified completion.** Prism runs each slice's test command itself, a command that an agent other than the implementer discovers and you confirm, and a slice is done only on a fresh passing run.
- **Review where it pays.** Design marks risky slices, such as security-heavy ones, for an independent review in a fresh context.
- **Local semantic search.** A bundled index searches code and docs by meaning, on your machine, with nothing else to install.
- **Review browser.** Roadmap board, slice graphs, rendered PlantUML diagrams, verification runs, and review findings on `127.0.0.1`.
- **Answer in the browser.** Questions for you wait on one Attention page, and in Claude Code the agent resumes when you answer.
- **Durable records.** Requirements in EARS, decisions as ADRs, and acceptance behavior as Gherkin.
- **Refactoring analysis.** Find duplicated logic, repeated values, diverged copies, and oversized classes and functions.

## Install

Prism runs on macOS and Linux (x64 and arm64) and Windows (x64).

**Claude Code**

```text
/plugin marketplace add RumyantsevMichael/Prism
/plugin install prism@prism
```

**Codex** 0.147.0 or later

```bash
codex plugin marketplace add RumyantsevMichael/Prism
codex plugin add prism@prism
```

In Codex, trust the Prism hooks through `/hooks`, then start a new task.

The first code analysis downloads a pinned runtime and model from Prism's GitHub release, so a restricted network only needs `github.com`.

## Quick start

1. Run `/prism:setup` once per project: it asks a few questions and writes `.prism/workflow.md`. Run it again, or let the agent run it, when you add a tool or another repository, or after a Prism update that needs a migration.
2. Start an initiative:

   ```text
   /prism:orchestrate Let users download signed PDF reports from the billing page
   ```

3. Review and answer questions in the browser that opens.

In Codex, pick the same skills from the skill picker or mention them in your request.

## Skills

| Skill | Use it to |
|---|---|
| `prism:orchestrate` | Run or resume an initiative from idea to verified code |
| `prism:ideate` | Shape an idea into Approved requirements and a roadmap entry |
| `prism:triage` | Reproduce a reported bug and link the Approved requirement it breaks |
| `prism:design` | Design one slice: a frozen contract and failing acceptance tests, or a split |
| `prism:refactor` | Analyze or simplify existing code, skills, documents, or configuration |
| `prism:workflow` | Explain the workflow |

## Learn more

- [Workflow](docs/user-guide/workflow.md): stages, slices, records, shipping, autonomy, and project files.
- [Shared records](docs/user-guide/shared-records.md): one record store for every worktree, clone, and machine, synced through Git, that also holds requirements, ADRs, and plans.
- [Review browser](docs/user-guide/review-browser.md): navigation, search, answering questions, and several projects.
- [Repository intelligence](docs/user-guide/repository-intelligence.md): search, analysis tools, providers, and fit checks.
- [Slice reviews](docs/user-guide/artifact-conservation.md): how an independent review of a verified slice is recorded.
- [Refactoring](docs/user-guide/refactoring.md) and [Decision history](docs/user-guide/decision-history.md).

## Update

```text
/plugin marketplace update prism
/plugin update prism@prism
```

In Codex, run `codex plugin marketplace upgrade prism`, review changed hooks through `/hooks`, and start a new task.

The review app can also do this for you: **Settings**, then **Harnesses**, lists the Prism plugin of Claude Code and Codex and sets each up at the release of your personal Prism server after you confirm outside the browser, and the Settings button suggests it when a plugin's release differs, as the [review browser guide](docs/user-guide/review-browser.md#harnesses-in-settings) describes.
A harness set up there takes its plugin from a catalog in Prism's own folder, so the commands above then move it only to the release that Prism last set up, and in Codex `codex plugin marketplace upgrade prism` no longer works, so align Codex from Settings instead.

Both commands install the latest release, and an update moves you only when a new release is published.
Your personal Prism server keeps the release it started with until it restarts, so run `node "<plugin folder>/dist/server/cli.mjs" restart-server` with the updated plugin's folder, such as `~/.claude/plugins/cache/prism/prism/<release>` in Claude Code, to move it at once, as the [review browser guide](docs/user-guide/review-browser.md) describes.
Changes are listed in [CHANGELOG.md](CHANGELOG.md).
Before 1.0, a minor release can include a breaking migration, and [Upgrading to managed records](docs/user-guide/upgrading-to-managed-records.md) covers the one in 0.10.0.

## Pin a version

Each release is also tagged `prism--v<version>`, such as `prism--v0.23.0`, and a marketplace added at that tag installs exactly that release:

```text
/plugin marketplace add RumyantsevMichael/Prism@prism--v<version>
```

```bash
codex plugin marketplace add RumyantsevMichael/Prism --ref prism--v<version>
```

A pinned marketplace receives no updates, so add it again at a newer tag to move.

## Enable Prism for a team

Commit this to `.claude/settings.json` so Claude Code offers Prism to everyone in the project:

```json
{
  "extraKnownMarketplaces": {
    "prism": {
      "source": { "source": "github", "repo": "RumyantsevMichael/Prism" }
    }
  },
  "enabledPlugins": { "prism@prism": true }
}
```

## Contribute

Propose a feature in an issue before writing code for it, and sign off every commit.
[CONTRIBUTING.md](CONTRIBUTING.md) has the rules, [GOVERNANCE.md](GOVERNANCE.md) says who decides, and the [code of conduct](CODE_OF_CONDUCT.md) applies everywhere in the project.
Report vulnerabilities privately, as [SECURITY.md](SECURITY.md) describes.

## License

[Apache License 2.0](LICENSE); see [NOTICE](NOTICE).
Releases up to and including 0.21.0 were published under the MIT License, and those releases remain available under it.
Prism bundles the MIT build of PlantUML, described in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

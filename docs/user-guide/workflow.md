# Workflow

Prism delivers an initiative as a tree of slices.
Each slice is designed when it is next, implemented in fresh agent sessions against frozen acceptance tests, and verified by running your tests.

## Stages

| Stage | Skill | Result |
|---|---|---|
| Shape | `prism:ideate` | A roadmap entry shaped through your answers into Approved EARS requirement files and Draft ADRs, then confirmed ready, or merged, split, or killed |
| Triage a bug | `prism:triage` | A reproduction and the Approved requirements it breaks, with a defect on the done slice of an unshipped initiative or a roadmap entry, or a hand-off to ideate |
| Run an initiative | `prism:orchestrate` | One root slice, then each slice in turn |
| Design | `prism:design` | A frozen contract, probed assumptions, and failing acceptance tests, or a split into child slices |
| Implement | `prism:implement` | Working code for one step of a designed slice, committed |
| Verify | the Prism server | A recorded run of the slice's discovered test command |
| Review | `prism:review` | Independent findings on a verified slice whose design asks for review |
| Refactor | `prism:refactor` | Relationship analysis, a desired model, and proposed or verified behavior-preserving changes |

## Slices

The roadmap owns each initiative's name, intent, priority, and Approved requirement links.
When those inputs are missing, orchestration runs `ideate` first.

## Shaping

`prism:ideate` starts with a roadmap entry, which stays an emerging work item until it cites Approved requirements and you confirm it ready.
Before it writes any requirement, ideation asks you a round of at most five questions, each with a recommended answer, what the answer settles, and whether the item can become ready without it.
You answer each question on the review app's Attention page, on this or any machine that shares the records.
Inside an orchestration, ideation returns an unanswered round to the orchestrator, which waits for your answers before it runs ideation again.
Ideation records the links you give it, each research finding with its source, and research it could not do, and it records each architecture choice as a Draft ADR with at least two options, your preferred solution being one of them with your reason.
When the requirements are Approved, ideation asks you to confirm the item ready, and when two items are one, an item holds independent parts, or an item is no longer wanted, it asks you to merge, split, or kill it.
Design starts only on a ready item, and it decides each Draft ADR the item cites by choosing one of its options before it proposes a design.
Ideation runs in one agent session and starts no other agent to check its work.
[Work items and their shaping records](shared-records.md#work-items-and-their-shaping-records) describes each of these gates.
Design explores documents and focused code paths, then proposes `FIT`, one contract with a plan of slices, or `SPLIT`, parts with their order and the interfaces between them, or returns `BLOCKED`.
Prism checks a proposal as soon as design makes it and keeps it pending until the design gate accepts it.
Design splits a scope only with evidence Prism can check: a contract too large for one implementer to read, an unprobed assumption that one part settles, or your own request at the design gate.
Each part of a split is designed only when the parts it depends on are done.
A long initiative therefore never freezes a contract for work that is weeks away.

When you approve new or amended requirements for an initiative that is already planned, add them to its roadmap entry first, and a design revision brings them into the slices.
Inside `propose_design`, `set_requirements` `{ slug, requirements }` moves requirements among the scope and its slices that have not started, and a `split` may add a part to a slice that is already split, even beside done parts.
Each split slice above the scope then takes the requirements its parts cover, so the initiative's root follows, and Prism still checks that each split's parts cover it exactly.
A slice with an accepted design whose requirements change takes its design again in the same proposal, and done and started slices keep the requirements, designs, runs, and reviews they have.
Prism refuses with `roadmap_requirements` a proposal whose root would gain a requirement that the roadmap entry does not hold, or drop one it still holds, and accepting a scope's proposal replaces the pending proposals of the slices inside it.

A fitted slice has a contract that fixes everything a user or caller observes, a list of assumptions about the system that design either probed or made fail safe, and acceptance tests that fail until the behavior exists.
The design also lists the files it expects to change, with the functions or types involved.
You approve the design in the review browser, unless the autonomy setting accepts it for you, and the slice's [design view](review-browser.md) shows its acceptance tests as plain-language examples under the contract clauses they check.
When a slice is too large for one implementation session, its design lists ordered steps, and each step runs in a fresh session.
Implementers may not change the frozen tests, and a contract problem goes back to design.

## Records

The MCP server owns the roadmap and initiative records, and agents change them only through its tools.
It validates requirement coverage and the slice dependency graph on every write, and refuses to mark a slice done without a passing completion gate.
Initiative progress on the roadmap is derived from the initiative records.
Each slice folder keeps the slice design in `slice.md`, and a recovery note when a run pauses.
In a project with a record store, slice folders, requirements, ADRs, the glossary, and the roadmap view live in the store, as [Requirements, ADRs, and plans in the store](shared-records.md#requirements-adrs-and-plans-in-the-store) describes.
A short resume note records settings, active work, pending questions, next actions, and evidence paths, so an interrupted initiative resumes where it stopped.

Requirements preserve intent, ADRs preserve decisions, and feature files preserve acceptance examples.
Tests and consumed contracts enforce behavior, and code supplies implementation details.

## Artifact formats

Requirement files, ADRs, the glossary, and feature files each have one format with a version, a list of rules, and a complete example that conforms to it.
Each format's reference sits beside the skill that writes the artifact:

| Artifact | Reference | What it requires |
|---|---|---|
| Requirement file | `skills/write-requirements/references/requirement-format.md` | A `# <capability>` title, `Status:`, `Created:`, and `Approved:` lines, the Problem, Goals, Non-goals, and Design questions sections, and numbered sections with anchors and the Pattern, Disposition, Requirement, Rationale, and Related fields, with at most one `Supersedes:` line anywhere after Disposition, and at most one sentence that says `shall` in each `Requirement:` line, so each numbered section states one requirement, where a period after an abbreviation such as `e.g.` or inside a code span ends no sentence |
| ADR | `skills/write-adr/references/adr-format.md` | A `# <decision>` title, `Status:` and `Created:` lines, and the eight sections from Requirements to Decision Log, where only the Decision Log may be empty and every link in Requirements is a relative `.md` link, written as one link to a requirement section per list item |
| Glossary | `skills/workflow/references/glossary-format.md` | A `# <name>` title and a purpose paragraph, then terms, each a `## <term>` heading after an `<a id="<id>"></a>` anchor, a definition whose first sentence stands on its own, and a `Source:` line that links the Approved requirement section or Accepted ADR that introduced it |
| Feature file | `skills/write-feature/references/feature-format.md` | A `Feature:` line, and Rules that each link a requirement and hold examples with Given, one When, and Then steps |

Any required value or section body may be the single word `unknown` when nobody knows it yet, except a title, a status, or an identity.
Only an undecided artifact may leave a value unknown: a requirement file while its status is Draft and an ADR while its status is Proposed, read as the status Prism recorded in a project with a record store.
An `unknown` value in any other artifact, such as an Approved requirement file, an Accepted ADR, a glossary, or a feature file, breaks the format's `unknown` rule, such as `requirements.unknown`.
A glossary term whose sources are a Draft requirement, a Proposed or Declined ADR, or a missing file is reported, and so is a term whose every source was withdrawn or superseded.
So agents add a term to the glossary once its source is decided: when a person approves the requirement file or amendment that introduces it, and when an ADR that introduces it is accepted.

Agents check artifacts with the `check_artifacts` tool.
Without paths it checks every `.md` file other than `README.md` up to four folders below the configured Requirements and ADRs paths, every `.feature` file up to four folders below the Feature files path, and the configured Glossary file.
A path set to `n/a` in `.prism/workflow.md` is not checked.
For each artifact it reports whether it conforms, each broken rule by its id, such as `requirements.fields`, with its line and a message, and each value written as `unknown`.
It also lists each finding that an agent reported for the artifact's current version, with the rule `<type>.reported`, such as `requirements.reported`, so the artifact does not conform until its content changes.
A path that lies under none of the configured paths is refused with `artifact_type_unknown`, and a path that does not exist with `artifact_missing`.

In a project whose `.prism/workflow.md` names a record store, requirement files, ADRs, and glossaries live in the store, and `check_artifacts` reads them from every scope the checkout sees: the workspace, its repository, and that repository's components.
Feature files stay in the checkout and are read there.
Each result names its artifact by path and scope, where the scope is the one `get_artifact` returns, or `null` for a checkout file, and a path that several scopes hold is listed once for each scope.
To check one copy, pass a paths entry as `{ "path": "docs/Glossary.md", "scope": "workspace" }`, with `scope` set to `workspace`, `repository`, or `component` together with `component`.
A path that two scopes hold is refused with `artifact_ambiguous`, listing their scopes, until you name one, and a scope on a feature file, or in a project without a store, is refused with `scope_invalid`.
When the store cannot be used, the check is refused with the store's own refusal, such as `store_unavailable`, and never falls back to copies in the checkout.
A glossary source counts by the status Prism recorded for the requirement or ADR, so a `Status:` line that differs from it is no finding.
Each glossary resolves its sources in its own scope first, then in its repository's scope for a component, then in the workspace, so a glossary has the same findings in every checkout that sees it, and a source that only another scope holds is reported as outside the glossary's scope.
Each scope's glossary is checked on its own, so one term id in two glossaries is no finding.

### Writes that break a format

In a project with a record store, Prism checks every write it makes to a requirement file, ADR, or glossary against the current format, as `check_artifacts` would check the content it leaves.
This covers an agent's `update_artifact` write or edit, a person's approval in the review browser, which rewrites the file's `Status:` and `Approved:` lines, and a ship that sets ADRs Accepted.
A format migration run checks each target it would write, in the store and in the checkout, as a write is checked, with the run's own glossary sources counted as decided.
A write whose content breaks the format is refused with `artifact_nonconforming`, which names each artifact, its scope, and its broken rule ids, and the refused update, approval, or ship changes nothing.
A new requirement file is recorded as Draft whatever its `Status:` line says, so it may hold `unknown` values, while approving a file that still holds one is refused and its question stays open.
Removing a file, moving it to another scope, and the move of a checkout's files into the store keep the bytes as they are and are not checked, so a moved file that breaks its format shows its findings in its new scope.
Plan files, diagrams, the roadmap view, and files an agent writes in the checkout without Prism are not checked by a write.

### Reported findings

An agent that finds a break of a format that `check_artifacts` does not see reports it with the `report_format_finding` tool, giving the artifact, a plain-text message of at most 500 characters on one line, and optionally the line it is on.
Prism records the finding against the artifact's current version and never changes the artifact, and a second report of the same version, line, and message returns the first finding.
`check_artifacts` and Attention list the finding until the artifact's content changes, and the review browser shows its message as plain text.
Reported findings live under `format-findings/` in the record store, whose sync shares them with every checkout, or under `.prism/format-findings/` in a project without a store.

### Work that cites a nonconforming artifact

Prism refuses new work that builds on an artifact that breaks its format, because a contract or plan that cites it would rest on rules nobody can check.
The refusal is `artifact_nonconforming`, and it applies to these requests:

- Creating or splitting an initiative, reporting a defect, or adding a fix with `update_initiative`, for each requirement file the request references.
- Proposing or accepting a design, for each requirement file, ADR, glossary, or feature file that a Markdown link in the scope's or a planned slice's `slice.md` points to, and for each frozen test that is a `.feature` file.
- Adding a roadmap entry with `update_roadmap`, for each requirement file the entry references, and updating one, for each requirement file the update adds to the entry's references.

Prism checks what a request cites before anything else except its arguments, and a refused request changes nothing.
The refusal lists each artifact with its path, its scope, its type, its findings, and `migration`, the state of its format migration run as `check_artifacts` reports it, or null.
Its message names each artifact with its broken rule ids, followed by one sentence on the state of its migration:

| State of the migration | Sentence |
| --- | --- |
| `starting`, `running`, or `continuing` | `Prism is migrating it into its format in the run <run id>.` |
| `asking` | `Its format migration <run id> waits for your answers on Attention.` |
| `waiting-for-host` | `Its format migration <run id> waits for an available host.` |
| `failed` | `Its format migration <run id> failed: <reason> Run it again from Attention.` |
| No run, for a feature file | `Prism does not migrate feature files, so bring it into its format in a change of its own.` |
| No run otherwise | `Prism has not started its format migration yet.` |

The refusal never asks for or offers a migration, since Prism starts the run of a nonconforming requirement file, ADR, or glossary by itself when it checks what the request cites.
Only a file that `check_artifacts` lists as an artifact is cited, so a link to a `README.md`, a diagram, or a file more than four folders below its configured folder refuses nothing.
A value written as `unknown` refuses work that cites a requirement file that is not a Draft or an ADR that is not Proposed, like any other `<type>.unknown` finding, while an `unknown` value in a Draft requirement file or a Proposed ADR refuses nothing.
A cited file that does not exist refuses nothing, and records that already cite a nonconforming artifact still load.

To go on, send the refused request again once the artifact's migration is applied, answer the run's question on Attention when it asks, or bring a feature file into its format in a change of its own.
With a record store, a requirement reference cites every copy that a scope the checkout sees holds at its path, and a link in a `slice.md` cites the copy in that `slice.md`'s scope, else the only copy a seen scope holds, else every copy.
The message then names a store artifact as `<path> in scope <label>`, followed by the state of that copy's migration.

### Format migrations

A format migration converts one artifact that breaks its format into its format.
It is not the move of a checkout's files into a record store.
Prism migrates requirement files, ADRs, and glossaries by itself, in format migration runs, and never migrates a feature file.

Whenever Prism checks a project's artifacts, through `check_artifacts`, Attention, `report_format_finding`, or the check of work that cites an artifact, it starts one run for each new set apart from that check.
A set is the requirement files, ADRs, or glossaries of one type in one scope that break the current version of their format and that no earlier run holds at their current version.
Checking again starts no second run of a set, while an artifact that changes is held by no run at its new version, so the next check starts a run for it.
`check_artifacts` lists, for each artifact, `migration`: the run that holds it at its current version, with its status and its failure or waiting reason, or null.
An artifact that failed in its run is listed with the status `failed` and its own reason, whatever the run's status.
A run's status is `starting`, `running`, `waiting-for-host`, `asking`, `continuing`, `applied`, `failed`, or `partly-applied`, and only `applied`, `failed`, and `partly-applied` end it.
A run's `cause` is `format-update` when every artifact of its set conforms to an earlier version of its format, and `findings` otherwise.
Read a run with `get_migration_run`, which lists its set with each artifact's current findings and outcome, its format migrations with each one's group, `continuingAt`, and outcome, its question, the person's answers, each with who gave it, when, and whether it took Prism's recommendation as `accepted`, the replaced answers as `answerHistory`, its result, and its failure.
An outcome is null until the migration or artifact applied or failed, then `applied` with its time, or `failed` with its reason and time.
A run is never a roadmap entry, an initiative, a slice, a claim, or a gate.

Prism launches each new run's session on this computer at once, without asking, as a [launched session](review-browser.md#launched-sessions) of the checkout whose check found the set.
The host and model are the ones that **Prism's own runs** in the review app's [Settings](review-browser.md#layout) chose for this computer.
A host is available when its executable, `claude` or `codex`, is on the `PATH` of the Prism server that started the run.
Without that choice, or with **Any available host**, the run starts with Codex and its `gpt-6-luna` model when Codex is available and lists that model, even when Claude Code is available too.
Prism reads Codex's models for that as the review app reads them, in a Codex app server of its own that starts no session, and a read that fails or takes too long counts as a list without `gpt-6-luna`.
Otherwise the run starts on the first available of Claude Code and Codex with a small model: Claude Code with `haiku`, and Codex with the first model it lists whose name ends in `-luna` or `-mini`, or with its own default model when it lists none.
When the chosen host is not found or the choice cannot be read, the run starts on the first available of Claude Code and Codex with that host's own default model, and says why.
The session's only prompt is `/prism:migrate-artifact <run id>` for Claude Code, or `$prism:migrate-artifact <run id>` for Codex, so no artifact text reaches its command line or prompt.
Once the host started, the run is `running` and `get_migration_run` names the session as `launch` with its id and host, and no second session of the run starts while it runs.
When no host is available, the run waits as `waiting-for-host` with the reason `No host is available on this machine:` and each host's reason, and the next check of the project on a computer where a host is available launches it.
When a run's session ends, by its exit, a host error, or a stop, while the run is still `starting`, `running`, or `continuing`, each artifact of the set that has no proposal fails with `The run's session ended before the run finished:` and the session's last reason.
Prism then finishes the run itself, as `finish_migration_run` would, so each proposed file that is ready applies and the run asks you about the rest, or ends.
When Prism refused the session's last proposal, the reason of those artifacts starts with `Prism refused the session's last proposal:` and the refusal, so you see what stopped the session rather than only how it ended.
A session that ends after its run asked its question leaves the run `asking`.
You answer each point of a run's question on its own, and the answer records who gave it and when.
Once you answer the last point of a file, that file and the files linked to it start to continue: each of their format migrations records `continuingAt`, the run is `continuing`, and Prism resumes its session with the same prompt, or launches a new one on an available host when it cannot be resumed, and the run waits as `waiting-for-host` when none is available.
An answer that leaves a point of its file open changes neither the run's status nor its session.
Your answer and the start of the file's continuation are one write, so a continuation that cannot start fails only the continuing files with `The run could not continue after the answer:` and why, while the files with open points keep asking and your answers stay recorded.
When the run's session ends while a file continues, a continuing file that holds an answered leftover its session has not proposed again yet fails with the session's reason, a continuing file without one applies, and the files with open points keep asking.
Running a failed or partly applied run again from its page in the review browser starts a new run with the cause `rerun` that holds the artifacts of the run's set that still break their format, so the files that applied are not run again, and a run that neither failed nor partly applied, or that a later run of its set follows, cannot run again.
An artifact has at most one open run: when it changes into a newer version that still breaks its format, its open run fails everything that has not applied with a reason that names it, Prism stops that run's session on this computer, and a new run migrates the new version.
The same happens when Prism's format for its type moves to a newer format version, such as after you update Prism: an open run at the earlier format version, also one that asks you a question, fails with `Prism's format for the run's artifacts moved on`, and the run of the newer format version takes over the artifact.
Each such reason ends by naming the run that now migrates the artifact.
A run whose session's supervision was lost, or whose session ended without reporting it, fails what it has not applied with that reason at the next check on the computer that ran it, except that a continuing run's files apply or fail as when its session ends, and a run that never launched its session within 5 minutes fails with `The run's session never started:` and why.
A file that applied before such an end stays applied, so the run ends `partly-applied` when some of its files applied.
A run's session reads only, because it reads artifact text that others wrote.
It works in an empty folder of its own outside the checkout and reads no file of the checkout, so it cannot copy a file such as `.env` or `.git/config` into the record store.
It takes the target format's reference from the run, as the Prism that checks its proposals holds it, so it reads the same format wherever its host keeps the plugin.
Claude Code gets no built-in tool, so it reads no file, and only Prism's scoped server, with no other MCP server or claude.ai connector, and runs no shell command, and Codex runs under a read-only permission profile of its own, which reads beside its own folder only in Prism's own folder, Codex's plugin cache, the folder of each link on the way from the Codex that Prism started to its real program, that program's own folder, and the platform's minimal ones, writes nowhere, has no network, and never asks to run a command outside it.
Of Prism's tools, the session can call only the run's own: reading the run, with the project's configured paths and each source's Git history, reading the run's artifacts and other files of their type under the same configured path, never a dot-file or a dot-folder, in the record store or the checkout, proposing the run's format migrations, and finishing or failing the run.
Prism refuses every other tool, such as changing an artifact, the roadmap, an initiative, or a review, to that session, so nothing written into an artifact can make the session change them.
No Prism tool that an agent calls starts, continues, or runs again a run's session.

The session of a run follows the `migrate-artifact` skill and proposes one format migration for each artifact of the set with `propose_migration`, passing the run, the type, the source and the target, the whole migrated content, a summary of what changes and why, and leftovers: each statement of the source that the content does not keep, with a proposed home such as the project instructions.
The target lies under the type's configured path, and equals the source for a format migration in place, and a source that is no artifact of the run's set is refused with `invalid_input`.
A checkout source or target whose path passes through a symbolic link is refused with `artifact_outside`, and one that is no regular file with `invalid_path`, when it is proposed and again when the run applies, so a format migration never touches a file outside the project.
Prism splits the source into statements, each sentence of a paragraph, list item, blockquote line, or table cell and each fenced code block, and refuses a proposal with `migration_unaccounted` when a statement appears in neither the content, a leftover, nor a conflict.
It refuses with `migration_invented` a statement of the content that is no statement of the source or the target, compared whole, so a sentence cut short counts as invented, while the format's structure, its default values, `unknown`, links, the pattern of a section split out of a requirement section, and dates from the source's Git history count as no statements.
It refuses with `migration_misplaced` a statement that the content moves to a section that does not correspond to the one it came from, as the format reference's corresponding sections list them.
A requirement file's numbered section that holds several requirements is split, not merged: the section keeps its first requirement, number, and anchor, and each further requirement becomes a new numbered section at the end of the file under the section's title, with its own pattern, the section's rationale, and a Related link back to the section.
A statement may land in such a new section, whose number the source does not use, only while the content keeps the section it came from under its number and title, beginning with its first requirement, so a split that moves that first requirement, renumbers a section, or lands under another section's title is refused with `migration_misplaced`.
A value that neither the source nor its Git history gives is written as `unknown`, and content that breaks its format other than through `unknown` values is refused with `artifact_nonconforming`.
A status or a Created, Approved, or Accepted date counts only when it is the type's new status, the source or the target states it in that same field, or the date comes from the source's Git history.
When the source or the target is Approved or Accepted, content that changes its status, its Created or Approved date, or drops an identity, such as a requirement section number or a glossary term id, is refused with `migration_changes_decision`.
A target that already exists keeps each of its entries, a requirement section, a glossary term, or a feature Rule, unchanged: the source's differing version of an entry goes under `conflicts`, and content that changes a target entry is refused with `migration_conflict`.
A target that another open run's proposal holds, or that another source's proposal in the same run writes, is refused with `migration_pending`, and a new proposal of a source replaces the run's earlier proposal of it.
Within one run a file is never both migrated into and migrated away: a target that another proposal moves elsewhere and removes, or a separate source that another proposal writes into, is refused with `migration_pending`, so no chain of moves can leave a statement in no file.

Each proposal lists its points: each leftover, each source entry that the target holds with other text, and Prism's own points, one for each `unknown` value of the content, one for each conflict, and one for removing a separate source.
The proposal settles a leftover or such an entry under `settled`, with the reason it loses nothing, or asks the person under `asked`, with its recommendation, and Prism's own points are always asked.
A point that is neither settled nor asked refuses the proposal with `migration_unsettled`, which lists the points, after every other check.
An `unknown` point says whether the target may keep the value unknown, which only a Draft requirement file or a Proposed ADR may.

Once every artifact of the set has a proposal or has failed, the session calls `finish_migration_run` while the run is still `starting`, `running`, or `continuing`, and otherwise reports the status that `fail_migration_run` returned, since a `fail_migration_run` with `artifacts` finishes the run itself once every other file has a proposal or has failed.
A run applies file by file: each format migration forms a group with every other migration of the run that writes, removes, or takes text from an artifact it writes, removes, or takes text from, and today each group holds one format migration, since a run refuses proposals that would link two.
Prism applies each group on its own, without a person, as soon as none of it was asked, or once it continues after you answered its last point.
When groups still wait for answers, Prism first applies the ready ones, then asks the person once, with only the asked points of the waiting files and each recommendation, and the run waits as `asking` until you answer each point on the page of the file that asks it in the review browser, as [Format migration runs](review-browser.md#format-migration-runs) describes.
You answer each point on its own with `Send answer`, or accept Prism's recommendations for each open point of a file in one step with `Accept Prism's recommendations`, which refuses with `invalid_input` and records nothing when a recommendation cannot stand as its point's answer, such as `unknown` in a decided file.
You can change an answer until its file continues, and the run keeps the answer it replaced in its `answerHistory`.
An answer to a point whose file already continues, applied, or failed is refused with `answer_closed`, which names who gave the recorded answer and when.
While a file asks, `propose_migration` refuses a proposal of it, or of a file that its migration writes, removes, or takes text from, with `migration_asking`, naming the migration that asks.
A continuing file whose answers place a leftover applies once the session proposed it again after it started to continue, and the run stays `continuing` until then.
A continuing file whose new proposal holds a point that you were never asked fails with `The run asked again after the person answered.`, and the other files still apply or keep asking.
A file with an open point never fails for it: the question stays as it was asked, and the run returns to `asking` once no file continues.
The session fails a file that it cannot migrate with `fail_migration_run`, a reason, and that file under `artifacts`, and goes on with the others; `fail_migration_run` without `artifacts` fails every file that has not applied.
A file that applied or failed takes no further proposal, refused with `migration_applied` or `migration_failed`, and no other source can be migrated into it, refused the same way.
Once every file of the set has an outcome, the run ends `applied` when every file applied, `failed` when none did, and `partly-applied` otherwise.
The failure of a failed or partly applied run is the one reason of its failed files, or each failed file's name and reason in turn when they differ.

A group applies all its changes or none of them, and once applied it stays applied whatever happens to the run later.
It writes each migration's content with the person's chosen values and entries and with the migration's id after each glossary `Source: migration`, so the term's source is the run's format migration, and removes a separate source once you answered its removal with `remove`, since the answers give every leftover a home before the source goes.
A source or target that changed since its proposal, a target that the write check refuses, or a target that cannot be written fails only its group with that reason and changes nothing of it, and a checkout file the group wrote before a later step failed is put back.
The write check of a run is strict: `unknown` stays only in a target that will be a Draft requirement file or a Proposed ADR.
A run's record that changed after its proposals were checked, or whose paths leave the project, is refused with `record_invalid` or `invalid_input` and applies nothing more.
A checkout file that a run writes or removes is left uncommitted in the working tree, for you to commit.
Applying a group drops the reported findings of each artifact it wrote or removed.

In a project whose `.prism/workflow.md` names a record store, a requirement, ADR, or glossary target is a store artifact, and a source under a store artifact path is one too, while feature files and every other file stay in the checkout.
A store target's `Status:` line must equal the status Prism recorded for it, or for a new one the recorded status of a store source of the same type, else `Draft` for a requirement and `Proposed` for an ADR.
Each group writes its store targets and removes the store sources it removes in one checked store update, so their comments, recorded statuses, and identities stay as `update_artifact` keeps them.
An Approved or Accepted store artifact keeps its status, and its migrated bytes become its accepted version, which `get_artifact` attributes to the run as `acceptedFrom`.
In a store that is a Git checkout, each group's store change is a commit of its own, `prism: format migration <run id>`, that holds only that group's files, made without a person when the group applies and after the store's earlier changes, so a run makes one such commit per group; with store sync on, the sync pushes it.
With store sync on, a new run is confirmed with the store's remote, so a run of the same set that another machine recorded first is the one that stands, and an unreachable remote starts no run until the next check.
Prism keeps each run under `format-migrations/`, in the store when one is configured, where its sync shares it, and under `.prism/format-migrations/` otherwise, where it stays on this machine and Git ignores it.

## Verification

A slice whose design is accepted lists its frozen acceptance tests and says whether its implementation needs independent review.
Before such a slice can be marked done, Prism runs the slice's test command and records the run on the slice.
The implementer asks for that run itself and fixes failures in its own session; when it finds the contract wrong, it reports the clauses instead, and the slice waits for a revised design.

### Discovered test commands

You never write a test command.
Before design proposes a plan, it reads each planned slice's component with `get_test_commands`, and for a component that has no command yet, whose command you rejected, whose needs were missing, or whose manifest files changed since its command was chosen, it runs `prism:discover-tests`.
That agent reads the component's package manifests, build files, task runners, test runner configurations, and CI workflows, chooses the one command that runs all of the component's tests from its folder, checks on this machine each service, container, secret, or tool those tests need, and records the command with `record_test_command`, together with the files it read it from and its reason.
The agent that implements a slice never chooses its command: Prism refuses `record_test_command` from an agent that verified that slice with `test_command_implementer`, and refuses a new command for a slice in progress with `test_command_fixed` unless its verification asked for one.

Each component keeps its commands in a test command record, which every checkout that shares the record store reuses:

- Under `conservative` autonomy a new command waits for you: the review app asks you to confirm it or reject it, showing the command, its component and folder, the files it came from, and the agent's reason.
  A rejection with a note sends the note to a new discovery, and a newer discovery replaces a command you have not answered yet.
- Under `broad` or `full` autonomy the command is used at once, and Prism records the decision with the agent's reason as a closed decision on the slice, so you can still read it on Attention.
- When the tests need something the machine lacks, such as a database, a container runtime, or a secret, Prism names each missing need and asks you to provide it, and the agent never records a smaller command that leaves those tests out.
- A component without tests is recorded as having none, and its slices never pass verification until a command is recorded, which happens once a slice adds a test runner and so changes the component's manifest files.

Once you confirm a command, or autonomy decides it, later slices of the same component reuse it without a new discovery until one of the component's manifest files appears, disappears, or changes.
A component's manifest files are the files its command came from and the package manifests, build files, and test runner configurations at the top level of its folder.
A slice records its component's command when its design is accepted, or when it starts if a newer command was confirmed since, and a slice whose command still waits for your answer does not start, which `set_status` refuses with `test_command_unsettled`.
Verification runs the command the slice recorded, in its folder, so a later change of the record or of a `Test command` line does not change what the slice proves.
When the slice has no usable command, its command was rejected or misses a need, or the slice itself changed one of the manifest files, verification runs nothing and returns `test_command_needed` with the changed manifests, and the orchestrator has an agent other than the implementer discover the command again before the implementer verifies anew.
A slice whose component has no tests is refused with `test_command_none`.
Each result names how its command was chosen in `testCommand`, as `person`, `autonomy`, or `configuration`, and the slice it was first recorded for when it reuses another slice's command.

A project set up by an earlier Prism may still state a `Test command` under `## Stack` or under a component in `## Components`.
Such a line stays the configured command of its component until a discovered command is recorded for it, and `none yet` there means the component has no tests.
A slice accepted before slices recorded their command runs that configured command: its component's own `Test command` in the component's folder, or the `Test command` under `## Stack` in the project root.

### Where the command runs

Each result names the command, the folder it runs in, as a project-relative path that is empty for the project root, and the slice's component.
The folder is where the command really runs once symbolic links are followed, so a component folder that is a link to `lib/billing` runs, and is named, in `lib/billing`.

Prism runs no sandbox of its own: the command always runs directly under the Prism server, with your rights.
Where the agent's harness runs its commands without a sandbox, the command runs without a question, and where the Prism server itself already runs inside the harness's sandbox, the command runs there as it is.
Where the harness runs its agent's commands in a sandbox, or Prism cannot tell whether it does, the first run of a command in a folder on this machine asks you to allow that exact command in that folder, because it would run with your full rights outside that sandbox, and a changed command, or the same command in another folder, asks again.
Prism reads the harness's sandbox from `PRISM_HARNESS_SANDBOX` in the server's environment (`none`, `sandboxed`, or `inherited`), from the sandbox policy that Codex reports, or from Claude Code's `sandbox.enabled` setting, and each result carries it as `sandbox`.
Where your sessions share Prism's personal server, which runs apart from the agent's harness, Prism reads these from the session's own environment, and a test command never runs inside the harness's sandbox, so `inherited`, or a sign that the harness started the session's Prism server in its sandbox, counts as `sandboxed` and asks.
This ask is a `sandbox-exit` gate on Attention, and you answer it in a review app, on the machine that asked or on any other machine that shares the records.
Where the session cannot reach a review app, as Prism reads it for [answering in the conversation](#answering-in-the-conversation), such as a Claude Code cloud session, the `approval_needed` result carries `chatApproval: true`, and the agent asks you in the conversation whether Prism may run that exact command in that folder.
The agent passes your answer word for word as `chatApproval` with the gate, and Prism records it as an answer the agent quoted, which rests on the agent's word alone, closes the gate with the choice `allow`, and runs the command.
Prism takes that quote only for an ask that this machine's verification made and still keeps, while its gate shows the question Prism asked: a quote for another machine's ask, or one left open by an earlier release, is refused, and a quote for a gate that an agent reworded counts for nothing, so Prism closes that gate, asks a new question, and runs nothing.
Where a review app is reachable, or Prism cannot tell, Prism refuses `chatApproval`, and the agent waits for your answer in a review app instead; an agent never quotes your answer into this ask through a gate operation.
The question names the command and the folder it runs in, project-relative, and never an absolute path of your machine.
Your allow, in a review app or in the conversation, counts only on the machine whose verification asked, which keeps its asks in `sandbox-asks.json` in its review app folder, readable only by you.
So the same records read on a teammate's machine ask again there, even though the gate and how it ended reach that machine through the record store.
Prism keeps its own copy of each such question in this machine's `sandbox-asks.json` when it asks, and when you answer in this machine's review app, it keeps there the question and option as the page showed them.
Your allow counts only when the page showed that question exactly, with Prism's own option labels: when an agent reworded the question or swapped its options, Prism closes the gate with a reason saying that the question shown did not match the one Prism asked, asks a new one, and runs nothing.
Where the coordination state lives in the project, without a record store outside it, a sandboxed agent could write an answer there, so your allow counts only when this machine's review page kept what it showed as you answered: an allow that only the coordination state holds closes the gate with the reason `No answer in this machine's review app allowed this command, so Prism closed this gate and asks again.`, and Prism asks a new question and runs nothing.
The machine keeps an allow it counted, and an ask still waiting for you, also while the folder is away for a while, such as on a branch switch or an unmounted drive.
An approval that an earlier release of Prism kept in `verification-approvals.json` in its local plugin data still counts, and Prism never changes that file.
Where an earlier release recorded your answer to a question still open in `verification-approvals.json` under `gate-answers/` in Prism's [application folder](shared-records.md), Prism compares the question and option that record shows with the question that release asked, as above, and never writes or removes such a record.
A question still open in `verification-approvals.json` that an earlier release asked before Prism kept its own copy of its questions never allows a command, because Prism cannot check what your page showed: at the next verification, Prism closes it, unanswered or allowed, with the reason `Prism asked this question before it kept its own copy of the questions it asks, so it cannot check what the review page showed; Prism closed this gate and asks again.`, asks a new question, and runs nothing, while a decline you gave it still declines.
An approval you gave before components existed still allows that command in the project root.
Each verification result and run record names the gate resolution that allowed its command in `allowedBy`, or `null` where no ask applied.
The command runs with your shell in its folder and the environment of the Prism server, except `NODE_USE_ENV_PROXY`, which Prism sets only for its own downloads, and the plugin directories that the agent host sets for Prism, such as `CLAUDE_PLUGIN_DATA`.
Prism refuses to run when a frozen acceptance test changed after the design was accepted.
Before it asks for approval, Prism refuses a slice whose recorded component the repository no longer declares with `component_unknown`, one whose component and `## Stack` give no test command with `test_command_missing`, one whose working folder does not exist with `component_folder_missing`, and one whose component folder leads outside the project through a symbolic link with `component_folder_outside`.

When a slice that records a component starts, Prism records the project's content, with the slice's frozen tests in place, as its start content, together with that time and the `## Components` declaration in force.
A slice keeps its start content when it is restarted after being blocked and when it receives a new design.
Prism keeps the start content under the local Git ref `refs/prism/<initiative>/<slice>/<checkout>/start`, and the content of the slice's latest passing run under `refs/prism/<initiative>/<slice>/<checkout>/passed`, so `git gc` in any worktree of the repository keeps them.
`<checkout>` is the first 16 hexadecimal digits of the SHA-256 of the project root's real path, so linked worktrees and projects that share one Git repository each keep their own refs, and Prism sets and deletes only the refs of its own checkout.
Before each run, Prism compares the project with the start content, and every project file added, changed, or removed since then, committed or not, counts as a change, a moved file at both of its paths.
Two kinds of change made by other slices of the initiative do not count: another slice's frozen test that holds its frozen content, or is absent while that slice has not started, and a file that another slice's latest passing run changed after this slice started and that still holds the content that run tested.
So another slice's verified work done while this slice was blocked or waiting does not fail it, while this slice's own changes still count.
A change that lies under no shared path and outside the slice's component, by the declaration recorded with the start content, crosses the component boundary: the command does not run, and the run fails with reason `component_boundary`, listing up to 200 crossing paths in `crossing` and their number in `crossingCount`, so the slice cannot complete until those changes move back or the contract changes.
For the root component, a change crosses when it lies inside another component's folder.
A change to `## Components` therefore applies only to slices started after it.
A result's `boundary` is `checked` when the run made that comparison, and `unchecked` when Prism recorded no content at the slice's start, such as a slice started where Git could not hash the work tree, which runs without the check.
When Git can no longer read a slice's start content, for example in another checkout that shares the records but not the Git objects, the run fails with reason `start_content_missing` and the command does not run.
To continue, set the slice back to `not-started` and start it again: Prism drops the old start content and this checkout's refs of the slice, and records the current content, the slice's earlier changes included, as new start content.
A slice started while the `## Components` declaration was invalid or did not hold the slice's component records its start content without a declaration, and the start still succeeds.
Every run of such a slice fails with reason `start_content_missing` without running the command, because no later declaration may decide its boundary.
To continue, first make the `## Components` declaration valid and hold the slice's component, then set the slice back to `not-started` and start it again, which records the current content with that declaration.

The start and passed refs are snapshots of the project, not of its commits.
They hold every file that Git does not ignore, uncommitted changes and untracked files included, apart from Prism's records, plans, and roadmap.
They stay until the slice is set back to `not-started`, so a done slice keeps them, and removing an initiative's records with `remove_records` leaves them in place.
A checkout that is moved or removed leaves its refs behind, because Prism deletes only the refs named by a checkout's current path.
Prism never pushes these refs, and a plain clone or fetch does not carry them.
A mirror push such as `git push --mirror`, a push of every ref such as a `refs/*` refspec, a mirror clone such as `git clone --mirror`, and a bundle of every ref such as `git bundle create <file> --all` do carry them, with any uncommitted file they hold.

To list every slice's refs in the repository, and the segment that names the current checkout, run these in the project root:

```bash
git for-each-ref refs/prism/
printf %s "$(pwd -P)" | shasum -a 256 | cut -c 1-16
```

To delete one ref of a slice, or every ref of an initiative in every checkout of the repository, run:

```bash
git update-ref -d refs/prism/<initiative>/<slice>/<checkout>/start
git for-each-ref --format='delete %(refname)' refs/prism/<initiative>/ | git update-ref --stdin
```

`git gc` then removes the snapshots once nothing else holds them.
A started slice whose start content Git has removed fails its next run with `start_content_missing`.
A done slice's refs are still needed while another slice of its initiative is started and not done, because Prism leaves the done slice's verified changes out of that slice's boundary check only while Git can read the done slice's start content and its latest passing run.
Deleting a done slice's start or passed ref before then can therefore make that other slice fail with reason `component_boundary` for the done slice's changes.
That other slice can be in another checkout, because checkouts that share a `Store` share records, while only the refs of the checkout that ran the done slice keep its content.
Delete an initiative's refs only after the initiative is shipped, or after it is superseded and `remove_records` has removed its records in every checkout that shares this Git repository, because until then any slice of it may still run and read them, a deferred slice included.
Delete a single slice's refs only when you will set that slice back to `not-started`.
A removed checkout's refs are harmless to keep, so leave them until you can delete their initiative's refs.
A passing run counts only while the project's source, tests, and configuration stay as they were when it ran, so a later edit needs a new run.
When the design requires review, an independent reviewer also reviews the verified result, and a later change needs a new run and a new review.
A finding that a contract clause itself causes sends the slice back to design instead of into another fix.
After two review waves for one accepted design, Prism asks you the review loop decision before each further wave, and the agent waits for your answer instead of asking its own question.
The question shows the unresolved findings by severity, a table of the findings each wave raised and closed, and the files that findings named in more than one wave.
It offers these options:

- **Continue the review**: the implementer fixes the open findings, and one more review wave runs with fresh reviewers.
- **Return the slice to design**: the slice is blocked, and design revises its contract with every unresolved finding as a contract defect.
- **Accept with deferred low findings**: offered only while every unresolved finding is low severity; the review wave is accepted, and each low finding stays on record as deferred with a follow-up.

Prism recommends accepting with deferred low findings whenever it offers that option.
Otherwise it recommends returning the slice to design when the latest wave raised at least as many findings above low severity as the wave before it, and continuing the review when it raised fewer.
When you accept with deferred low findings, the agent files one follow-up per finding in the tracker that `## Tracker` in `.prism/workflow.md` names, or adds it to the roadmap's open questions when no tracker is named.
A deferred finding has status `DEFERRED`, keeps the decision and its follow-up reference, counts as resolved, and no longer changes; `get_review` lists the deferred findings, and the slice page shows them apart from the unresolved ones.
The slice page in the review browser shows the latest run with its command and exit code, and a failed run also names the failing tests that Prism found anywhere in the output.
Each run writes its whole output to a log in Prism's plugin data on the machine that ran it, and the run record keeps the last 4,000 characters of the output and names where that log is, with the home folder written as `~`.
Verification runs need a git work tree, and `PRISM_VERIFY_TIMEOUT_MINUTES` changes the 30-minute default timeout.

Each run record names the slice's files by their Git blob hashes and never holds their bytes.
Its `files` lists `{ path, blob }`, sorted by path, for every path whose content differs between the slice's start content and the content the run tested, plus each frozen test, with `blob` null for a removed path.
`filesFrom` is `start-content`, or `frozen-tests` for a slice without start content that Git can read, which lists its frozen tests only.
A run lists at most 2000 files and sets `filesTruncated` to `true` when more changed, and a run that stops at changed frozen tests lists none.
The run's `checkout` names the repository, `origin` remote, branch, head commit, whether the work tree was dirty, and `host`, this machine's host name up to its first `.`.

When you `ship` an initiative, Prism first fetches `origin` in the shipping checkout, and goes on with what it has when the fetch fails.
The decision then records `slices` with `{ repository, verified, shipped }` for each done leaf slice that has a passing run: `verified` is the head commit of the slice's latest passing run, and `shipped` is the oldest of the 1000 newest commits on the first-parent history of the default branch, leaving out those the verified commit was built on, whose tree holds every file the run listed and none of its removed paths.
A file counts as held at the blob the run listed or at a later version that a commit descending from the verified commit gives it, so a squash merge of a branch whose later slices or fixes changed the file still records the squash commit.
Those later versions come from the refs of the shipping checkout, such as the slice's branch, so ship from a checkout that still has that branch, locally or on origin.
The default branch is `origin/HEAD`, else `origin/main`, else `origin/master`, so a squash merge or a force push that keeps the verified files still leads to them.
`shipped` is null when the run was in another repository, when the run listed no files, or when no commit qualifies, as when you ship before the slice's branch merges, and the `ship` result lists those slices under `noShipCommit`.
`get_roadmap` lists `initiatives` with each one's `id` and `decision`, so a shipped initiative's `slices` read without the whole record.
`get_roadmap` with `initiative` returns only that entry, its decision, and its derived state, without the other entries or the record's history, and refuses an id the roadmap does not hold with `unknown_initiative`.
`update_roadmap` answers with the new revision, `touched` with the ids its operations named, and only those entries, beside its ship results, so read the whole roadmap with `get_roadmap`.
`update_coordination_state` answers with the new revision, the opened gates, and the state without the person's history and setting marks and without each pending gate's context and artifacts, which `get_coordination_state` returns.

## Components

A repository can declare its packages as components in `.prism/workflow.md`, so that each planned slice stays inside one of them:

```markdown
## Components
- billing: packages/billing
- shared: packages/shared/
- Shared paths: package-lock.json, config/shared/
```

Each top-level item names a component and its folder, relative to the project root, with forward slashes and without `.` or `..` segments; a trailing `/` is ignored, and the folder need not exist yet.
A name has 1 to 64 lowercase letters, digits, hyphens, or underscores, and starts and ends with a letter or digit.
A `Test command` item that an earlier setup wrote is optional, labels match without case and without a parenthesized note, and lines that are not list items are ignored.
A component declares no dependencies, because Prism works them out itself.
Prism ignores a `Depends on` item, or a `dependsOn` key in `.prism/workflow.yaml`, whatever it holds, and never refuses the configuration for it.
The first answer of `get_roadmap`, `get_project_settings`, `update_project_settings`, `verify_slice`, and an `update_initiative` that reads the components, after the Prism server starts or after those entries change, holds `notices` with `{ code: "dependencies_ignored", file, components, message }`, where `components` lists each component's identity and its ignored entries as `{ component, dependsOn }`.
The next save of the components, through `update_project_settings` or the review browser, removes those entries from the file.
[Verification](#verification) runs a slice's component's discovered test command in the folder it was recorded for.

Every file outside the declared folders belongs to the root component, which is named after the repository and whose configured command is the `Test command` under `## Stack`, when one is stated.
A repository that declares no components is its root component alone.
A component's folder may lie inside another component's folder, and a file belongs to the innermost component whose folder holds it, so with components at `apps/app` and `apps/app/packages/ui`, `apps/app/packages/ui/button.mjs` is the inner component's file and `apps/app/main.mjs` the outer one's.
A folder holds only the files inside it, so `packages/billing-extra/a.mjs` lies outside `packages/billing`.
Any slice may change a file under a `Shared paths` entry, which is a file or a folder with everything inside it.

Every component is identified across the workspace as `<repository>/<component>`.
The repository's name is its `Repository` name under `## Workspace`, with or without a `Store` line, and `root` when it gives none, so the components above are `api/billing` and `api/shared` in a repository named `api`, and its root component is `api/api`.

Design names each planned slice's component when it proposes the slice plan, and Prism records it on the slice as `<repository>/<component>`.
In a repository without components, a slice that names none records the root component.
Prism refuses the design with `component_unknown`, listing the repository's components, when a slice names no component in a repository that declares some, or names one that is not this repository's.
It refuses the design with `component_boundary`, listing each crossing path, when a slice's planned changes or frozen tests belong to another component and lie under no shared path.
Paths under `.prism`, the plans folder, and the roadmap belong to no component and are never checked.

Accepting a design, and verifying a slice that records a component, refuse an invalid declaration, and report its first problem in this order:

| Refusal | Problem |
|---|---|
| `component_invalid` | An invalid name, folder, or shared path, a name declared twice or equal to the root component's name, an unknown nested label, a nested item before any component, or an invalid `Repository` name; `entry` quotes the line |
| `component_overlap` | Two components with the same folder after a trailing `/` is dropped; `components` lists both as `{ name, folder }` in declaration order |

Reading an initiative never reads the declaration, so an invalid one stops only design acceptance, the verification of slices that record a component, [dependents' runs](#dependents), and shipping.

`get_roadmap` returns the repository's components without refusing an invalid declaration.
Its `components` holds the repository's name in `repository`, and in `declared` the root component and then each declared component in declaration order, each as `{ component, folder, testCommand }` with identities, where the root component's folder is `""` and a missing test command is `null`.
For an invalid declaration, `declared` is empty and `problem` holds the refusal's `code` and `message`.

### Component proposal

When `.prism/workflow.md` lists no component under `## Components`, `get_roadmap` proposes a `## Components` block from the workspace manifests at the project root, in `components.proposal`.
Prism never writes the proposal to any file; `setup` shows it to you and adds it only when you approve it, and design reports it as an open question.
The proposal reads these workspace patterns:

| Manifest | Patterns |
|---|---|
| `package.json` | `workspaces`, as a list or as the `packages` of an object |
| `pnpm-workspace.yaml` | `packages` |
| `Cargo.toml` | `members` and `exclude` of `[workspace]` |
| `go.work` | each `use` directive |

In a pattern, `*` matches within one folder name and `**` matches any number of folders, and a pattern that starts with `!` or is listed in `exclude` removes the folders it matches.
Every matched folder that holds a `package.json`, `Cargo.toml`, `go.mod`, or `Package.swift` becomes one proposed component, except a folder inside `node_modules` or inside a folder whose name starts with `.`.
A component is named after its `package.json` `name` after the last `/`, else its Cargo `[package]` `name`, else the last segment of its Go module, else its folder's last segment.
The name is lowercased, each run of other characters than letters, digits, `_`, and `-` becomes `-`, and it is trimmed of leading and trailing `-` and `_` and cut to 64 characters.
A name that ends up empty, equal to the root component's name, or already taken by an earlier folder uses the folder's last segment the same way, and then `-2`, `-3`, and so on.
A component whose `package.json` has a `test` script tests with `<manager> run test`, where the manager is `bun` when the root holds `bun.lock` or `bun.lockb`, `pnpm` for `pnpm-lock.yaml` or `pnpm-workspace.yaml`, `yarn` for `yarn.lock`, and `npm` otherwise.
The shared paths are the root lockfiles of the workspace tools whose manifests gave patterns: the package manager's own lockfile for `package.json` or `pnpm-workspace.yaml`, `Cargo.lock` for Cargo, and `go.work.sum` for Go.

The proposal holds `markdown`, the block ready to commit, its `components` in folder order as `{ name, folder, testCommand }` without dependencies, `sharedPaths`, and `skipped`, each manifest Prism could not read as `{ path, reason }`.
A member folder with a manifest Prism could not read is still proposed under its folder name, without a test command.
When the proposed block would be refused, for example because two members share a folder, `problem` holds the refusal's `code` and `message`, and you change the block before you commit it.

## Dependents

Each slice runs only its own component's tests, so once every leaf of a contract scope is done, the orchestrator runs the scope's dependents' run with `verify_slice` and `dependents` `true`, naming the scope.
A scope is the slice whose design accepted the slice plan, or a leaf that is a scope of its own, such as a root that design gave no slice plan or a part of a split.
Prism refuses a slice that is not a scope with `validation_failed`, and a scope with a leaf that is not done with `scope_unfinished`, listing the leaves it waits for in `waiting`.

The dependents are every component of this repository that depends, directly or through other components, on a component that one of the scope's leaves records, a component of the scope included when it depends on another one of them.
A scope inside one component runs them too, while a leaf without a component, a leaf whose component the declaration no longer holds, and a change under a shared path add none.

Prism works out the dependencies afresh each time a dependents' run starts, from the content of the commit at `HEAD`, never from the work tree, from hand-written `Depends on` items, or from earlier runs, so the same commit gives the same dependencies on every machine and checkout.
Commit your changes before the run, because an uncommitted manifest, import, or runtime dependency is not read.
A commit without a configuration declares no components, so its root component owns every file and nothing depends on anything, even when the checkout holds an uncommitted configuration.
The commit's configuration says which component owns each file, and its manifests say which component uses which:

- A component depends on another when a `package.json` it owns lists, in `dependencies`, `devDependencies`, `peerDependencies`, or `optionalDependencies`, the `name` of a `package.json` the other owns.
- A component depends on another when a `Cargo.toml` it owns has an entry in `[dependencies]`, `[dev-dependencies]`, `[build-dependencies]`, or the same tables under a `[target.*]` table, whose `path` leads to the folder of a `Cargo.toml` the other owns, or whose key, or `package` value when given, is the `[package] name` of a `Cargo.toml` the other owns.
- A component depends on another when a `go.mod` it owns requires the `module` path of a `go.mod` the other owns.

Prism reads the manifests outside `node_modules` and folders whose names start with a dot, and a manifest it cannot read gives no dependency and is listed under `skipped` as `{ path, reason }` while the run goes on.
A manifest larger than 1 MiB, or a `Cargo.toml` whose arrays and inline tables nest deeper than 64 levels, is one Prism cannot read.

Prism also reads code references, the imports of each component's JavaScript, TypeScript, Go, Rust, and Python files at that commit:

- In a JavaScript or TypeScript file, an import starting `./` or `../` leads to that path from the importing file's folder, and one that leaves the repository leads nowhere.
- In a JavaScript or TypeScript file, an import equal to a `package.json` `name`, or starting with that name and `/`, leads to the component that owns that `package.json`.
- In a Go file, an import equal to a `go.mod` `module` path, or starting with it and `/`, leads into that `go.mod`'s folder joined with the rest of the import, the longest module path winning.
- In a Rust file, a path whose first `::` segment is the `[package] name` of a `Cargo.toml`, with `-` read as `_`, leads to the component that owns that `Cargo.toml`.
- In a Python file, an import of leading dots climbs from the importing file's folder, one folder for each dot after the first, with the dotted rest as folders, and any other import leads to its longest dotted prefix that names a `.py` file, or a folder holding `__init__.py`, under the repository root, a folder holding `pyproject.toml`, `setup.py`, or `setup.cfg`, or that folder's `src` folder.

A component depends on another when an import of a file it owns leads into the other, with the evidence `{ kind: "code", file, detail }` naming the importing file and the import as written.
An import that leads into the importing file's own component, or nowhere, such as a library or the platform, gives no dependency, and so do the files of other languages.
To read them, the run prepares each component's structure index from that component's files at the tested commit, starting any build that is missing, one component at a time in declaration order and the root component last.
While it waits for them, `verify_slice` answers `running`, and calling it again with the same arguments keeps waiting.
The run waits at most 10 minutes for all of them; set `PRISM_DEPENDENTS_GRAPH_WAIT_MINUTES` to a number of minutes from 1 through 1440 to change that, and Prism ignores any other value.
A build that is not ready within the wait leaves every build queued behind it not ready too.
Another machine prepares its own indexes the same way from the same commit.
A component whose index failed, was not ready within the wait, or could not be started is listed in `unreadCode` as `{ component, reason }`, with the reason `Its code graph was not ready within <n> minutes.` or the failure's message, and the result's `message` names it and says that the dependencies its imports would give are left out.
The run goes on with every other dependency, and nothing stands in for the unread component's imports, so a component that reaches the scope only through them is not a dependent of that run, and a run left with none is `no_dependents` with the same `unreadCode` and message.

A component can also call another at run time in a way that no manifest or import shows, such as an HTTP request or a queued message.
An agent records such a call as a runtime dependency in the `runtimeDependencies` setting of `.prism/workflow.yaml`, through `update_project_settings`:

```yaml
runtimeDependencies:
  - component: orders
    dependsOn: payments
    file: services/orders/client.ts
    evidence: /payments/charge
```

`component` is the component that calls and `dependsOn` the one it calls, each bare or as `<repository>/<component>`, `file` is a project-relative file that `component` owns, and `evidence` is one line of at most 200 characters that the file holds, such as the called route or topic.
`update_project_settings` refuses an entry that breaks any of these with `setting_invalid`, key `runtimeDependencies`, and rule `runtime_dependency`, and an entry naming the same component twice too.
A runtime dependency counts while `file` holds `evidence` as text at the tested commit, with the evidence `{ kind: "runtime", file, detail }`, `detail` being the evidence.
Any other recorded entry is left out of the run and listed under `droppedRuntime`, in the order the setting lists them, as `{ component, dependsOn, file, evidence, reason }` with the entry's values as written, where `reason` is `component_unknown` when the commit's configuration declares no such component, `file_missing` when the commit holds no such file, and `evidence_missing` when the file no longer holds the evidence.
The setting keeps a dropped entry, so update or remove it once the call has moved or gone.

The members of a dependency cycle depend on each other, and nothing refuses a cycle.
Dependents run after the components they depend on, the members of a dependency cycle together in declaration order, and ties in declaration order.
Which components run is the commit's to say, while each one's test command is read in your checkout, as below.
When nothing depends on the scope, the result is `no_dependents` with an empty `components`, and the run is still recorded on the scope as passed, with `run` naming its record.
A dependency on another repository's component never runs there: Prism reads no other repository's configuration, and the result does not mention it.

Each dependent runs the command of its component's latest confirmed or decided test command record entry whose manifest files have not changed since, in that entry's folder, and a component without entries runs its configured `Test command` in its folder, or the `Test command` under `## Stack` in the project root when it declares none.
Each distinct command and folder runs once.
The commands run in dependency order, each in the place of the first dependent that uses it.
While a dependent has no command, one that waits for your confirmation, one you rejected, one whose needs are missing, or one whose manifest files changed, Prism asks nothing and runs nothing, and the result is `test_command_needed` with `scope` and `components`, one `{ component, state, gate, changedManifests, missing }` per such dependent.
An agent other than the implementer then discovers each one's command and records it with `record_test_command`, naming the done scope as `slice`, and once you confirm it or autonomy decides it the next dependents' run runs it.
A dependent whose component is recorded as having no tests runs nothing, is listed with status `no_tests`, and blocks nothing, neither the run nor `ship`.
Before anything is asked, Prism refuses as for a slice's [verification](#verification), naming the first dependent in that order whose folder is missing or leads outside the project.

Each command of a result and of the run record carries `testCommand` `{ command, folder, component, chosenBy, gate, from }` as a slice's verification does, naming the first component that uses it, and `sandbox` `{ state, harness, source, kept }` for the calling harness.
Where the harness runs its agent without a sandbox, or the Prism server runs inside that sandbox, the commands run without a question.
Otherwise one approval question lists every command and folder that you have not allowed yet, with the components each one tests and why Prism asks, and the result is `approval_needed` with `commands`, each `{ command, folder, components, testCommand, sandbox }`, where `sandbox.kept` is `null` and `sandbox.reason` is `sandboxed` or `unknown`.
Prism asks a new question instead of reusing one that still asks about a command or folder this run does not need.
You answer it in a review app, or in the conversation where no review app is reachable, as a slice's ask, and allowing it allows each listed command in its folder on the machine that asked, so later runs there ask only about new commands or folders.
Each command in the result names the resolution that allowed it in `allowedBy`, or `null` for a declined command.
Declining it marks the components of every listed command `declined` for this run, while the commands you allowed earlier still run, and the next run asks again.
An answer with only a note returns `approval_unclear` and runs nothing.
The dependents' runs of one work tree run one at a time, and a call while a scope's run is still going returns that run instead of asking again.
A repeated call with the gate of a finished run that declined commands returns that run too, and its result says to call `verify_slice` with `dependents` and without `approvalGate`, which asks again.
A call with the gate of a finished run whose commands were all allowed runs the dependents again, and any call with another gate or none forgets the declined run, so a later call with its gate asks or runs instead of returning it.

The run is recorded on the scope, and its result has `status` `passed` when every dependent passed and `failed` otherwise, with `components` in run order as `{ name, folder, command, status }`, `blocked` naming each dependent that failed or was declined, and `run`, the record of the run.
Every finished result, `no_dependents` included, and its record also name the tested commit as `commit` and list `dependencies`, `skipped`, `unreadCode`, and `droppedRuntime`.
`dependencies` lists every dependency Prism found in the repository as `{ component, dependsOn, evidence, omitted }`, where `evidence` gives the proof as `{ kind, file, detail }`, such as `{ kind: "manifest", file: "apps/web/package.json", detail: "@shop/billing" }`, at most 5 items of each kind, and `omitted` counts the items left out.
`droppedRuntime` lists the recorded runtime dependencies that the run left out, as described above.
An allowed command that ran carries `sandbox.kept` `approved`, one that needed no question `none` or `inherited`, and a declined one `null` with its reason.
A run whose commands change project files fails with reason `tracked_files_changed` and blocks every dependent that has tests.
`get_initiative` returns `dependents` keyed by scope with the latest run's `status`, `passed` or `blocked`, `run`, `finishedAt`, and `blocked`.

In a repository that declares at least one component, every finished scope whose leaves record a component needs a dependents' run before `ship`, also one that nothing depends on.
`update_roadmap` refuses to `ship` the initiative with `dependents_blocked` while such a scope has no recorded dependents' run, or its latest run did not pass.
Its `scopes` lists each such scope as `{ scope, blocked, reason }`, where `reason` is `not_run` with an empty `blocked` when no run is recorded, and `failed` with `blocked` naming the dependents that the run failed or declined.
When that latest run started before a leaf of the scope last passed `verify_slice`, as after a fix slice changed the scope, `reason` is `stale`, `blocked` names that run's dependents, and `run` names the stale run's record path, so run the dependents again.
`ship` reads only the recorded runs and works out no dependencies itself, so a dependency committed after a passing run does not block it.
A later passing run lets it ship, and an initiative of a repository that declares no components ships without a dependents' run.
A leaf that is not done still refuses `ship` with `gate_blocked` first, and an invalid declaration refuses it with its own code.
`get_roadmap` reports such an initiative with `readyToShip` `false` and a `diagnostics` entry, `dependents_blocked` with the same `scopes`, or the code and message of the invalid declaration, so the review browser shows an initiative as ready to ship only once no slice, declaration, or dependent stops it.

## Ship an initiative

When every slice of an initiative is done, the orchestrator ships it with the `ship` operation of `update_roadmap`, which records the decision on the roadmap.
`ship` refuses with `gate_blocked` while a slice is not done, and with `dependents_blocked` while [dependents](#dependents) block it.
In a project with a record store, a ship also needs your confirmation: the orchestrator asks you a correctness review of the finished initiative, and only Approve in the review browser confirms it, while an answer in the conversation does not.
The review confirms the initiative as you saw it, so the orchestrator asks it after the latest passing verification run of every slice and once the initiative's `slice.md` files and the ADRs they link no longer change.
When a slice passed verification again, a `slice.md` or such an ADR changed, or the repositories that a slice's links resolve in changed after the question was asked, `ship` refuses with `ship_unconfirmed`, naming what changed, and the orchestrator asks you again.
Asking you a new correctness review closes each earlier one you already answered, and the review browser shows it as closed with a reason that names the new one, so it no longer waits in Attention or stops the ship.
An earlier correctness review you have not answered stays open until the orchestrator withdraws it.
A ship then sets to `Accepted` each ADR whose recorded status is `Proposed` and that a Markdown link in a `slice.md` of the initiative names, and records with it the review you approved and the slice, repository, and commit of each slice's latest passing verification run.
A link counts only as Markdown reads it, so a path in a code span, a code block, an HTML comment, or after an escaped bracket names nothing.
A link in a slice's `slice.md` names an ADR of the workspace scope or of that slice's own repository and its components, whichever repository's checkout ships.
When two or more of those scopes hold an ADR at the linked path, the one in the scope of that `slice.md` counts, and when none of them is that scope, `ship` refuses with `adr_ambiguous`, naming the path and the scopes, and changes nothing.
While a linked Proposed ADR waits for your answer to an approval, `ship` refuses with `adr_pending`, naming each such ADR and its question, and changes nothing, so a ship never closes a question you have not answered.
A Proposed ADR that cites one of the initiative's requirement files in a Markdown link, and that no `slice.md` of the initiative links, would stay Proposed after the ship without you seeing it at the review.
So `ship` refuses with `adr_unlinked`, naming each such ADR and the requirement files it cites, and `get_roadmap` reports `readyToShip` `false` with an `adr_unlinked` diagnostic, until an agent links the ADR from the `slice.md` that relies on it and asks you a new correctness review.
An ADR that a `slice.md` of another plan links belongs to that initiative and does not stop this ship.
A `slice.md` that Prism cannot read for its links, because it holds more than 1 MiB or nests its Markdown deeper than Prism reads, refuses the ship with `artifact_too_large` until an agent shortens it.
The result lists the accepted ADRs under `acceptedAdrs` with their path, scope, and the verified commits, an ADR with another recorded status stays as it is, and `get_artifact` returns an accepted ADR's acceptance.
So a ready-to-ship initiative of a project with a record store still waits for your correctness review, and its ship can still be refused for the reasons above.
In a project without a record store, `ship` needs no review, and the orchestrator accepts the Proposed ADRs of each slice as it lands.

## Shipping

`update_roadmap` refuses to `ship` an initiative that already has a decision with `validation_failed`, and then refuses with `open_work` while any of its work is still open.
Open work is a pending question in the initiative's coordination state, answered or not, a slice with a live claim, or a pending design proposal.
An answered question counts because no agent can resolve it once the initiative is history.
The correctness review that a ship names in `afterGate` is the one exception, with or without a record store, and the ship closes it.
For `readyToShip`, a project with a record store takes the newest pending correctness review as the one the ship will name, so an older pending one is open work.
The refusal lists `gates` as `{ id, slice, question, answered }`, `claims` as `{ slice, label, activity, expiresAt }`, and `proposals` as scope names, and its message names each one.
This check runs before the leaf and [dependents](#dependents) checks, so `gate_blocked` and `dependents_blocked` come after it.
`get_roadmap` reports such an initiative with `readyToShip` `false` and an `open_work` diagnostic with the same `gates`, `claims`, and `proposals`.

A shipped initiative's roadmap entry keeps its title, intent, requirements, and required initiatives.
`update_initiative` and `set_requires` naming it refuse with `initiative_shipped`, with its `initiative` and its ship time in `shippedAt`, and change nothing.
`place` still refuses because a shipped initiative keeps its place in history, and another initiative may still require it.
A request that would change an initiative's state while the roadmap record exists but cannot be read or parsed is refused with `invalid_roadmap`, because Prism cannot tell whether the initiative shipped.
Start new work on a shipped initiative as a new initiative that references it.

### Shipped history

A shipped initiative's state is history: its contracts, slice documents, frozen tests, and reviews record finished work, and current intent lives only in Approved requirements, Accepted ADRs, the glossary, and feature files.
Ship writes this history mark into every slice document of the initiative, under its first-line title, or at the top of a document without one:

```markdown
> Shipped history: initiative `reports` shipped on 2026-11-03, so this document records finished work.
> Current intent lives in Approved requirements, Accepted ADRs, the glossary, and feature files.
```

A document that already holds a mark is not marked again.
Ship also records each document's path and the SHA-256 of its content without the mark in the roadmap decision, as `documents`, with `documentsRecordedAt` and `documentsFrom` `ship`.
The `ship` result lists the marked paths under `historyMarks`, and a document it cannot read or write under `historyMarkProblems` as `{ path, reason }`, and ship still succeeds.
In a project without a record store, commit the marked documents.
In a project with one, the marked documents live in the record store, which shares them with every checkout, so there is nothing to commit.

An initiative that shipped before Prism recorded documents is handled at its first read: the first `get_initiative`, `get_coordination_state`, `get_review`, or `get_roadmap` that reaches it records its slice documents with `documentsFrom` `first-read` and marks each one.
That read lists the marked paths under `marked`, or under `markedHistory` for `get_roadmap`, and adds a text line that asks you to commit them in a commit of their own, apart from the task's changes, or, for documents in the record store, says that they are already shared and need no commit.
An initiative with no slice document in the checkout records nothing until a read finds one.

`get_initiative`, `get_coordination_state`, and `get_review` of a shipped initiative, also one without an initiative record, return `shippedHistory` with `initiative`, `shippedAt`, a `message` that says the state is history, `documents`, and `changedAfterShip`.
`get_coordination_state` also shows the message as a line of its text.
`documents` lists the recorded slice documents in path order.
`changedAfterShip` lists `{ path, change }` for each recorded document whose content differs, ignoring the mark, as `changed`, for each one that no longer exists as `removed`, and for a slice document in a folder that had none recorded as `added`.
A copy of a document without the mark, as on a branch from before the ship commit, is not a change.

A shipped initiative's records stay, and every request to change its state is refused with `initiative_shipped` before every check except argument validation and the check of what the request cites, naming the initiative and its ship time in `shippedAt`.
The refusal covers every `update_initiative` operation, `remove_records` included, as well as `update_coordination_state`, `checkpoint_pause`, `update_review`, `verify_slice` with `contractDefects` or `dependents` too, and `update_design_view`, and it changes no record and no project file.
Start new work on a shipped initiative as a new initiative that references it.
`remove_records` still removes the records of a superseded initiative.

## Questions and answers

Each question that waits on you is recorded, and the review browser's Attention page lists it with the artifacts to inspect.
Answer there, on this or any machine that shares the records; the agent records an answer you give in the conversation only where no review app is reachable, as [Answering in the conversation](#answering-in-the-conversation) explains.
See [Review browser](review-browser.md#attention) for how the agent receives the answer.

### How a question ends

A question ends in one of four ways, and Prism records which one beside the question, once, in a record that no later change rewrites.
When you answer or withdraw it in the review app, Prism records that the review app took your answer, with its history entry, your name and checkout, and the machine it ran on.
When an agent closes it without your answer, Prism records the agent's closing with its reason, the harness, the checkout, and the machine.
When you answer it in the conversation where no review app can reach you, the agent records your words as it quoted them, and Prism records that an agent took your answer from the conversation, with the quote and the machine.
When the initiative's autonomy decides a step or accepts a design by itself, Prism records that autonomy settled it, with the autonomy value and the record of who set autonomy to that value, as [Who set autonomy](#who-set-autonomy) describes.
A question that an earlier release closed reads the same way from what that release kept: your browser answer or withdrawal, a decision under full autonomy, an answer the agent took from the conversation, or an agent's closing.
Reading these questions, a shipped initiative's included, writes nothing.
Each record names who recorded it and says how strongly it is proven: every record that Prism writes today rests on the word of the review app or agent that recorded it, on the machine it names, and no sign-in proves it yet.
The agent reads each question's record with the coordination state, and its wait for your answer reports who resolved the question in a `Resolved by:` line.
An agent cannot claim that you answered in the review app or that a sign-in proved an answer: Prism refuses such a change and records nothing.
Each record belongs to one asking of its question, the question with the time it was asked, so a question reads only its own asking's record, and an answer or closing from an earlier asking under the same question id never stands for it.
When two machines that share the record store each recorded how the same asking ended, the store sync keeps the same record on both, your answer in the review app over an answer the agent quoted, that over autonomy's decision, and that over an agent's closing, whichever machine's clock read earlier.
An agent cannot close a question whose own asking already holds your answer from another machine, which the sync may bring before the question shows it.
Some questions accept only your answer in the review app or an agent's closing: a ship's correctness question, an approval of a requirement or ADR, and a work item's question or proposal.
The ask to run a test command outside a sandbox takes your quoted answer only through `verify_slice`, as [verification](#verification) describes.
An approval of a requirement or ADR ends the same way and keeps its record beside the approval in the store.
Your answer or withdrawal in the review app records the review app with its history entry and your name.
A newer approval of the same file closes the earlier open one as an agent's closing that names the newer approval, and a ship that closes an open approval records an agent's closing that says the initiative shipped.
`get_artifact` gives the latest answer's record in `latestAnswer.resolution`, and a wait on the file's approvals gives each answered or withdrawn approval its record.
An approval answered before Prism recorded these reads the same way from the file's status record, and reading it writes nothing.

### Answering in the conversation

An agent records your answer from the conversation only where its session cannot reach a review app, because a quote rests on the agent's word alone.
Prism reads that from the first of these that answers:

1. `PRISM_REVIEW_APP_REACHABLE` in the environment of Prism's MCP server, `yes` or `no`, which you or your harness set in the harness's MCP server configuration.
2. A Claude Code cloud session, which no review app reaches.
3. A session that this machine's review app launched, which reaches it.

When none of them answers, Prism cannot tell, so it refuses the quote, as it does where a review app is reachable, and the agent asks you to answer in a review app on this or any machine that shares the records.
An agent never gives a question your choice without your quoted words, a ship's correctness question, an approval, and a work item's question never take a quote at all, and the ask to run a test command takes one only through `verify_slice`.

## Autonomy

`orchestrate` stores decision autonomy per initiative.
Autonomy is `conservative`, `broad`, or `full`.
Conservative autonomy waits for you at every design gate, broad autonomy accepts a design unless it changes requirements, adds an ADR, or reports an open question, and full autonomy accepts every design.
The orchestrator runs triage, ideation, design, each implementation step, and review in fresh child agents, and never in its own context.
In Claude Code, a Prism hook refuses the orchestrating session's own load of those skills and tells it to start a child agent instead.
When no child agent can start, the orchestrator stops and asks you to run it where child agents are available.
An `agentFlow` setting stored by an earlier Prism is dropped when the initiative's coordination state is next read.
Full autonomy turns commits on when you have not set them, while explicit commit, continuation, and push settings always apply.
Under full autonomy, a run also decides each undoable step by itself and does not ask you.
An undoable step is a band or park change of a roadmap entry, a removal or change of a Draft requirement or Proposed ADR in the record store, or a tracker issue that the run files.
A push, a ship, an approval, and a removal outside the record store are never undoable steps, and a commit follows the commit setting.
The run keeps each such choice as a closed decision question in the initiative's coordination state, with its options, the option it chose, and its reason.
The review browser shows that decision with the other closed questions, so you can read what the run chose and undo it.
Under conservative or broad autonomy, Prism refuses such a decision, and the run asks you instead.
When broad or full autonomy accepts a design, the run records that acceptance as a closed design question that names the slice, with no choice on it, and a reason that reads `Broad autonomy accepted this design without asking.` or `Full autonomy accepted this design without asking.`.
Under conservative autonomy, Prism refuses such an acceptance, and the run asks you at the design gate instead.
Autonomy settles only design questions and decisions about undoable steps: Prism refuses a run's attempt to settle a ship's correctness question, an action you must take, or any other question by autonomy, and that question waits for you.

### Who set autonomy

Prism records each change of an initiative's autonomy, so you can tell who set the value that settled a question.
When you change autonomy in the review app, Prism records your change with its history entry, your name and checkout, and the machine.
An agent may change autonomy too, and Prism records that the agent set it, with its harness, checkout, and machine, since no answer of yours stands behind it.
Where no review app can reach you, the agent may instead give your own words from the conversation, and Prism records that the agent set autonomy on your quoted words; elsewhere Prism refuses the quote and changes nothing.
When the agent tries to change autonomy that you set in the review app, your value stays and Prism records nothing.
Writing the value autonomy already has records nothing either.
When Prism cannot write the record of an agent's change, for example because the record was written by a newer Prism that a store sync brought, it refuses the change with `setting_not_recorded`, and autonomy stays as it was.
Prism keeps the newest 50 of these records per initiative beside its coordination state, and the store sync merges the records of every machine that shares the store.
Each record of a question that autonomy settled names the record of who set autonomy then.
Prism reads who set autonomy only from the record of the change in force: the record of your change in the review app while your value stands, and otherwise the newest record when it holds the value in force, so a record of another change never names the setter.
Where no record holds the value in force, such as when autonomy changed before Prism recorded who set it, Prism reads who set it from what the coordination state kept: your change in the review app, an agent's stored value, or nobody for the default, conservative, and a question that autonomy settled then names no record.

## Changes you make in the review app

The agent that coordinates an initiative learns of each change you make to its settings or gates in the review app on its next Prism call for that initiative, once per session, with your name, email, and checkout.
That agent is the one that last claimed a scope or started a slice of the initiative in the session, or the session's main agent until one has.
The child agents it starts are not told of the change and keep the settings they started with, and the next child session starts with your value.
The coordinating agent stops waiting on your answer to a question when you change the initiative, and acts on the change at the point its effect names, such as the next child session for a push or commit change.
On Claude Code, Prism tells a child agent's calls apart through its own hook before each Prism tool call; with hooks turned off, every call counts as the main agent's.
A change you make on another machine reaches the agent once the record store syncs it to this machine.
An agent keeps every setting you set: when it tries to write another value, your value stays, and the agent is told which settings it kept.
The review setting decides review marks when a design is accepted: `all` marks every slice for review, `recommended` adds the slices that design recommends, and a design accepted earlier keeps its mark when you change the setting later.

## Defects

`prism:triage` reproduces a reported defect, finds the Approved requirements it breaks, and routes the fix by where the broken work lies.
A defect in done work of an initiative that has not shipped joins that initiative: triage reports it on the done slice with `report_defect` and returns the initiative, the slice, and the defect id, and orchestration designs and runs the fix slice before the initiative ships.
A defect in a shipped initiative's work becomes a new initiative whose `corrects` names the shipped initiative and each slice whose work the fix corrects.
Any other defect becomes a new initiative with the broken requirements, and a report that no Approved requirement covers goes to `prism:ideate`.
Triage, design, implementation, and review sessions take current intent only from Approved requirements, Accepted ADRs, the glossary, and feature files, and cite a shipped initiative's contracts, slice documents, frozen tests, and reviews only as history.

A defect in a done slice of an initiative that has not shipped is fixed inside that initiative as new work.
Report it with `update_initiative` `report_defect` `{ slug, requirements, summary }` on the done slice, which records it as `d1`, `d2`, and so on, and refuses a slice that is not done with `validation_failed`.
The done slice stays done, and its status, accepted design, frozen tests, verification runs, and review are unchanged.
`set_status` refuses to set a done slice to another status with `slice_done`.
Design claims the done slice with `claim` and proposes one fix slice with `propose_design`: one `add_fix` `{ slug, defects, fix: { slug, title, outcome, requirements } }` naming the done slice, optional `set_dependencies` and `update_slice` on the fix slug, and one `accept_design` of the fix slug.
Prism refuses any other operation on a done scope, a defect the slice does not hold or that another fix slice already fixes, and a slug already in use, all with `validation_failed`.
Accepting the proposal adds the fix as a new `not-started` slice below the done slice, with `fixes: { slice, defects }`, and its `slice.md` sits in its own folder under the initiative's plans folder.
A fix slice is a leaf of the initiative: it counts toward progress, it cannot split, it starts only when the done slice's dependencies and those of its ancestors are done, and slices that depend on the done slice wait for it.
`get_initiative` lists each fix slice under the done slice in `derived.children` and in `derived.fixes`, and lists each defect whose fix is missing or not done under `derived.unfinishedFixes` as `{ slice, defect, fix, status }`.
While any is listed, `readyToShip` is `false`, `get_roadmap` reports a `fixes_unfinished` diagnostic, and ship refuses with `fixes_unfinished`, naming each one.

A fix to the work of a shipped initiative is a new initiative, because a shipped initiative's state is history.
Add it with `update_roadmap` `add_initiative`, or later with `update_initiative`, and give it `corrects: { initiative, slices }` with the shipped initiative and each of its slices whose work the fix corrects.
The roadmap Markdown shows it on the new entry as ``Corrects `reports`: `download`, `audit`.``
Prism refuses `corrects` with `validation_failed` for an initiative that has not shipped, an unknown initiative, the entry's own id, an empty `slices` list, and a slice that the shipped initiative's record does not hold, which is every slice when that record is missing.
Fix done work of an initiative that has not shipped inside that initiative instead, by reporting the defect on the done slice with `report_defect`, as described above.
Every read of the shipped initiative that carries `shippedHistory` lists the initiatives that correct it under `laterFixes`, each as `{ initiative, title, state, slices }` with its current lifecycle state, in roadmap order.

## Project files

Prism stores its configuration in `.prism/workflow.md`, and all configured paths resolve from the project root.

| Content | Default path |
|---|---|
| EARS requirements | `docs/requirements/` |
| Architecture decisions | `docs/ADRs/` |
| Slice designs and recovery notes | `docs/plans/` |
| Gherkin feature files | `docs/Features/` |
| Roadmap | `docs/roadmap.md` |
| Glossary | `docs/Glossary.md` |
| User documentation | `docs/user-guide/` |

With a record store, the requirements, architecture decisions, slice designs, roadmap view, and glossary live in the store at these paths, while feature files and user documentation stay in the project.

The roadmap Markdown and each initiative's `initiative.md` are generated views of records that agents change only through Prism's MCP tools.
Slices have titles such as `Download signed reports`, while stable slugs identify slices and artifact paths.
The analysis runtime, models, indexes, and retained evidence live in the plugin data directory or your private Prism cache, never in your repository.

Prism collects run statistics by default whenever its hooks are installed.
To stop collection for a project, add this section to `.prism/workflow.md`:

```markdown
## Run statistics
- Collection: off
```

The value is case-insensitive, and any other value or an absent section leaves collection on.
While collection is off, or while Prism cannot read `.prism/workflow.md`, the hooks store no run-statistics trace and read no transcript usage, and pre-edit observations continue unchanged.
`summarize_session_consumption` then reports `runMeasures.collection` as `off` or `unknown` with no executions, as described in [Summarize pre-edit consumption](repository-intelligence.md#summarize-pre-edit-consumption).
Its `runMeasures.recorded` totals then report every measure as `unavailable` rather than zero, while existing run records still report `runTotals` through `get_review` and `get_initiative`, as described in [Run records](repository-intelligence.md#run-records).

Machine records live under `.prism` by default.
To share them between machines, name the store's Git remote and this repository in `.prism/workflow.md`:

```markdown
## Workspace
- Store: git@github.com:you/prism-store.git
- Repository: api
```

`Store` names a remote when it is a URL with the scheme `https`, `http`, `ssh`, `git`, or `file`, or the scp form `user@host:path`, and any other value is a folder path.
Prism clones a remote store once per machine into its application folder on the first record access, and every checkout and host on the machine that names the same remote shares that clone.
Store sync is on by default for a remote store, and `- Store sync: off` keeps the clone without fetching, committing, or pushing after the first clone.
After a failed clone, or when another repository's clone already sits at the clone path, every record operation fails with `store_unavailable`.

To share records only between linked worktrees or clones on one machine, name a record store folder outside the project instead:

```markdown
## Workspace
- Store: ../prism-store
- Repository: api
```

A `Store` path is relative to the project root or absolute, and it must neither resolve inside the project nor contain it.
Create or clone the store folder yourself, because Prism never creates it, and a missing folder makes every record operation fail with `store_unavailable`.
On the first record access from a checkout, Prism moves each existing record into the store unless an earlier checkout already brought it, and it keeps both copies of a record whose bytes differ and lists the conflict in the store's `migrations` folder.
The result of the tool call that made the move lists the moved records and the conflicts, and a move made on a review browser request is listed instead by the next Prism tool call from that checkout, in any agent session on the machine.
Record files that other checkouts still hold under `.prism` are then ignored, and you can delete them.
Every checkout whose configuration names the same store reads and writes the same records.

`Repository` names the repository to its store, so one store can hold the records of several repositories, and record operations ignore it without `Store`, where it only names the repository's [components](#components).
A name has 1 to 64 lowercase letters, digits, hyphens, or underscores, starts and ends with a letter or digit, and is no Windows device name, `con`, `prn`, `aux`, `nul`, `com0` to `com9`, or `lpt0` to `lpt9`, or every record operation fails with `repository_name_invalid`, whose message proposes a name the store accepts.
The first record operation that uses a name registers it in the store with the checkout's `origin` remote and root commit.
A name registered for another remote is refused with `repository_name_taken` unless the checkout's root commit proves it is the same repository, and a remote already registered under another name is refused with `repository_remote_registered`.
Each refusal proposes a name that the store accepts.
A checkout that names a store but no repository is refused on every record operation with `repository_name_missing`, whose message shows the `- Repository: <name>` line to add under `## Workspace`, and Prism writes nothing to the store until the line is committed.
A checkout that names no store needs no `Repository` line.

To sync a path store between machines yourself, make it a Git checkout whose branch has an upstream, and add `- Store sync: on` under `Store`.
Prism then commits record changes a few seconds after each write, merges the upstream without rebasing, and pushes, and a record read fetches in the background when the last fetch is older than 30 seconds.
When two machines change different initiatives or slices of one record, the changes merge.
When they change the same initiative or slice, the first push wins, and the store saves the other version under `.prism-sync/conflicts/`.
Records keep working locally when Git, the network, or the upstream is unavailable, and the review browser shows a small chip when the last sync did not succeed.
Without `Store sync: on`, Prism never runs Git in a path store.
See [Share Prism state across worktrees and machines](shared-records.md) for setup, conflicts, sync status, and cloud sessions.

### YAML configuration

A repository can keep its configuration in `.prism/workflow.yaml` instead of `.prism/workflow.md`.
When the checkout holds `.prism/workflow.yaml`, Prism reads only that file and reports `config_markdown_ignored` while a `.prism/workflow.md` sits beside it.
A checkout with only `.prism/workflow.md` keeps working as before, so nothing changes until a repository moves to YAML.

The file is one YAML mapping that starts with `schemaVersion: 1`:

```yaml
schemaVersion: 1
repository: api
store: git@github.com:you/prism-store.git
paths:
  plans: docs/plans
stack:
  testCommand: npm test
verification: |
  Run the API against the fixtures.
components:
  billing:
    folder: packages/billing
    testCommand: npm test
  shared:
    folder: packages/shared
sharedPaths: [package-lock.json]
```

Its keys are `repository`, `store`, `storeSync`, `paths` (`requirements`, `adrs`, `plans`, `features`, `roadmap`, `glossary`, `userGuide`, `productStrategy`), `stack` (`languages`, `testCommand`, `bddHarness`, `typecheck`, `lint`), `repositoryIntelligence.codenibCommand`, `verification`, `components`, `sharedPaths`, `runtimeDependencies`, `interaction`, `notes`, and `project`.
`project` holds the project-wide settings, `product` (`name`, `description`), `tracker` (`kind`, `address`, `labels`), `commits` (`scopes`, `notes`), `constraints`, and `runStatistics.collection`, and Prism reads it only when the file names no record store.
`tracker.kind` is `github`, `gitlab`, `jira`, `linear`, or `other`, and `tracker.address` is the https address of the project in that tracker, such as `https://github.com/acme/exports/issues`.
`tracker.labels` and `commits.scopes` are lists, such as `labels: [type:bug, area:exports]`.
A `tracker.system` text that an earlier Prism wrote still reads as a kind by its first word, such as `GitHub issues` as `github`, while the file holds no `tracker.kind`.
`verification` and `project.constraints` take any number of lines, and `interaction` records the repository's values of the [personal settings](#personal-settings) by their names, such as `reviewBrowser: external`.
Prism keeps a top-level key it does not know and lists it, but never reads it as a setting.

The file's JSON Schema ships with Prism at `dist/server/workflow/workflow-config.schema.json`, and every review app serves it at `<review URL>/schemas/workflow-config.schema.json`, which an editor can use to check the file as you type.
A file that is not valid YAML, is not a mapping, has no `schemaVersion`, or breaks the schema is refused with `config_invalid`, and another `schemaVersion` with `config_unsupported`, each naming the file, line, and column of the first problem, by every Prism tool that reads the configuration.

Agents read every setting through Prism's `get_project_settings` tool, which answers each setting's effective value, where a change of it is kept, and whether the value came from the file, the record store, or a default, whichever file gave it.
Each setting also carries its label and a one- or two-sentence description of what it is for.

#### Where each setting is kept

Settings that name the code, its folders, its commands, and its store are code-bound and stay in the repository's `.prism/workflow.yaml`: the repository name, the record store and store sync, the paths, the stack, the CodeNib command, verification, components, shared paths, and runtime dependencies.
The product name and description, the tracker and its labels, the commit scopes and notes, the constraints, and run statistics are project-wide.
When the YAML configuration names a record store, Prism keeps the project-wide settings once in that store, for every repository and branch of the workspace, and store sync carries a change to every machine that shares the store.
A `project` key in such a file is ignored, and `get_project_settings` reports `project_settings_in_store`.
Without a store, each repository keeps its project-wide settings under `project` in its own file.
A Markdown configuration keeps reading its project-wide settings from `.prism/workflow.md`, whatever the store holds.

#### Change a setting

Ask the agent to change a setting, and it uses Prism's `update_project_settings` tool, which writes each setting where it is kept and applies all of a request's changes or none.
A code-bound change rewrites only the bytes of that value in `.prism/workflow.yaml`, so your comments, spacing, key order, quoting, and keys Prism does not know stay as you wrote them, and the change stays uncommitted for you to review and commit.
A checkout without a configuration gets a new `.prism/workflow.yaml` that starts with `schemaVersion: 1`.
A project-wide change goes to the record store, which records each change's key, the value before and after, the time, and whether an agent or the review app made it.
Setting a value to null clears it, so its default applies.
A list setting takes a list, or a text that Prism splits at commas and line breaks, so `api, web` sets the scopes `api` and `web`, and the empty list clears it.

Prism refuses a change, and writes nothing, when:

- the settings changed since the agent read them (`settings_changed`), so it reads them again first;
- the key is not a setting (`setting_unknown`);
- the value breaks a rule (`setting_invalid`), such as a line break in a one-line setting, an issue label or commit scope that is empty, longer than 100 characters, padded with spaces, or listed twice (`list_item`), a tracker address that is not an https address of a project in the chosen tracker or has no tracker chosen (`tracker_address`), an absolute path or one that leaves the project, a repository or component name outside the name form, a store address that carries a user name, password, or token, or components that overlap, depend on an unknown component, or depend on each other in a cycle;
- the configuration is still `.prism/workflow.md` (`conversion_required`), which you [convert](#convert-a-markdown-configuration) first;
- the value, or the mapping that would hold a new key, is written in flow style, behind an anchor or alias, or with a tag (`config_edit_unsupported`), which you change by hand.

#### Convert a Markdown configuration

A checkout whose configuration is still `.prism/workflow.md` converts it to `.prism/workflow.yaml` only when you ask for it, and then the agent calls `update_project_settings` with `{ op: "convert" }`.
Before that, `get_project_settings` answers the conversion's preview without writing anything: the keys it would write to the file, the keys it would write to the record store, the personal settings you would adopt, and how many notes entries it would keep.

A conversion moves each line of `.prism/workflow.md` to one place:

- every code-bound setting the file gives a value goes to `.prism/workflow.yaml`, which starts with `schemaVersion: 1`;
- each project-wide setting goes to the record store when the configuration names one and the store holds no value for it yet, and under `project` in the file when it names none;
- when the store already holds another value for a project-wide setting, the store keeps its value, and the repository's line is kept in `notes` under the section `<Section> (this repository's value before conversion)`;
- the `## Interaction` lines that record one of your personal settings are copied under `interaction` in the file, and you adopt them as your own, as a read of the project's personal settings does;
- the `## Tracker` `System` line becomes the tracker's kind by its first word, and a `System` line that says more than a tracker's name, such as `GitHub issues plus a spreadsheet`, is also kept word for word in `notes` under `Tracker`, while the `Labels` and `## Commits` `Scopes` lines become lists split at commas;
- every other non-blank line, such as prose, a heading above the first section, a section Prism does not read, a label it does not know, or a value it cannot read, is kept word for word in `notes`, one entry per section in the order the file holds them.

The conversion then removes `.prism/workflow.md` and leaves both changes uncommitted, so you review and commit them yourself.
Every setting keeps the value it had, apart from a project-wide setting whose different value the store kept.
A `## Components` section that Prism refuses, such as two components whose folders overlap, refuses the conversion with that component refusal, and nothing is written.

## Set up a project

`prism:setup` asks you one topic at a time, with what it found in the project filled in and a recommended answer, so you mostly confirm, and then writes your answers through Prism's `update_project_settings` tool, never by editing a configuration file itself.
A new project gets a `.prism/workflow.yaml`, each setting goes where [it is kept](#where-each-setting-is-kept), and the repository's changes stay uncommitted for you to review and commit.
It covers whether the project is new or existing, the stack, a shared store with this repository's name and the workspace name, components, the tracker and commit conventions, how questions reach you, and project constraints.
How questions reach you, the review browser, whether it opens at session start, and whether a new conversation offers Prism are your [personal settings](#personal-settings), so setup saves them for you on this machine with `update_personal_settings` and writes none of them into the project's settings.
In Claude Code the questions use the structured question prompt; elsewhere they are numbered options in the message.
Setup never asks for a test command, because design [discovers each one](#discovered-test-commands), and it keeps any `Test command` line or `testCommand` value that an earlier setup wrote.

When the project's configuration is still `.prism/workflow.md`, setup first shows you the [conversion's](#convert-a-markdown-configuration) preview in words, what moves to the file, what moves to the record store, which personal settings you adopt, and how many notes it keeps, and converts only after you agree, because Prism changes no setting of a Markdown configuration.
Setup stays the owner of the project's settings after the first run.
Run it again, or the agent runs it for you, when you add a lint or BDD tool, when you bring in another repository, or when Prism reports a setting or record from an earlier version.
During an orchestrated run, the orchestrator runs setup between slices in a child agent and asks you its questions on Attention.
Setup never adds a component declaration, store, or repository name that you did not approve.

## Personal settings

Four settings belong to you rather than to a project, and apply to every project and to both Claude Code and Codex on this machine:

| Setting | Values | Default |
| --- | --- | --- |
| `interactionStyle` | `structured` asks with the host's question prompt, and `plain-text` with numbered options in the message | `structured` |
| `reviewBrowser` | `auto`, `internal`, or `external`, as [Review browser](review-browser.md) explains | `auto` |
| `reviewBrowserOnStart` | `on` opens the review browser when a session starts, and `off` does not | `on` |
| `sessionOffer` | `ask` offers Prism at the start of a new conversation, and `off` does not | `ask` |

Prism keeps them in its application folder, beside the machine's checkout list, as [Share Prism state across worktrees and machines](shared-records.md) describes, and never in a project, a repository's configuration, or a record store, so a change reaches no one else.
Ask the agent to change one, or answer setup's Interaction question, and it saves your answer with Prism's `update_personal_settings` tool; agents read them with `get_personal_settings`.

A project set up by an earlier Prism may still record these values under `## Interaction` in `.prism/workflow.md`, as `- Interaction style:`, `- Review browser:`, `- Review browser on start:`, and `- Session offer:` lines.
While you have no value of your own for a setting, Prism uses the project's line, and the first session or tool call for that project adopts it as your own, so from then on it applies to every project and a later change to that line no longer does.
A value of your own always wins over a project's line.
The environment variables `PRISM_SESSION_OFFER=off` and `PRISM_REVIEW_BROWSER_ON_START=off` still turn the offer and the review browser at start off for every process that has them, whatever your settings say.

## Offer at the start of a conversation

When you start a new conversation, or clear one, Prism tells the agent it is available.
If your first request asks for code that adds or changes behavior your requirements, ADRs, or feature files describe, the agent asks once whether to run it through Prism, and on yes it starts `prism:orchestrate` with your request.
In a project without `.prism/workflow.md`, it offers `prism:setup` instead.
It does not ask about a question on the code, a change that no requirement or ADR covers, such as a color or a typo, or a request that already names a Prism skill.
When questions already wait on you in an initiative, it offers to resume that initiative.
A resumed conversation and a child agent get no offer.
Set your [personal setting](#personal-settings) `sessionOffer` to `off`, or the environment variable `PRISM_SESSION_OFFER=off`, to turn the offer off.
In Codex the offer needs Prism's hooks to be trusted through `/hooks`, like gate answers and run totals.

## Migrate an older setup

Prism no longer reads `.claude/workflow-config.md`, and `prism:setup` migrates its values into the project's settings without changing the old file.
On resume, orchestration imports a legacy `map.puml` into the initiative record.
`prism:setup` proposes a roadmap record from a legacy roadmap and replaces the hand-written roadmap Markdown only after you accept it.
An initiative that the legacy roadmap lists as shipped is recorded as shipped before Prism, without the ship gate, since it has no slices or verification runs to confirm, and the setup report names each one.
The roadmap shows it as shipped before Prism, and its plan documents stay unchanged.
See [Upgrading to managed records](upgrading-to-managed-records.md) for everything that changed in Prism 0.10.0.

# Project-Level Rules

> Project-specific specialisation and corrections. Loaded after `org.md` and
> `team.md` as strict-additive guidance.
> Populated by practices-discovery and the self-learning loop.
>
> Use sparingly: most teams don't need a project layer. Reach for it
> only when this specific project needs stable, durable guidance beyond the
> team practice (for example, package-specific release checks or an additional
> regression suite for a legacy component).

## Way of Working

<!-- Project-specific specialisation. Example: -->
<!-- This monorepo requires package-scoped branch names and a package owner -->
<!-- review in addition to the team's normal merge policy. -->
<!-- A project that merges into another branch than team.md names says so on its own line, read before team.md's: -->
<!-- - **Integration branch**: develop -->

- At the end of each Unit (after its checkpoint is approved), stop: commit the Unit's work on its own branch, push it and open a pull request; the person merges the Unit branch themselves after approval, and the next Unit starts only after that. (learned 2026-12-01) <!-- cid:261125-context-engine:code-generation:a27a414558324509e15f27f82732a6c4ec23ae1d198b7418f3e3f52018427ca7 -->

## Walking Skeleton

<!-- Project-specific specialisation. Example: -->
<!-- The walking skeleton must exercise the legacy service adapter as well -->
<!-- as the new service boundary. -->

## Testing Posture

<!-- Project-specific specialisation. -->

## Guard Policy

<!-- Project-specific. Mode: strict, relaxed, or off. Strict here holds for every intent, whatever one person asks in chat; relaxed or off here applies to every intent whose policy came from its scope, unless the person sets another; changing this line changes it. A section under the retired Change Control heading, written by an earlier release, is still read. -->

## Deployment

<!-- Project-specific specialisation. -->

## Code Style

<!-- Project-specific specialisation. -->

## Tech Stack

<!-- Technology choices locked for this project. -->

## Decided

<!-- Decisions made in earlier stages that should not be re-asked. -->
<!-- Format: DECIDED: [decision] (Stage [slug], [date]) -->

## Scope Overrides

<!-- Custom scope rules for this project. -->

## Forbidden

<!-- Populated by practices-discovery affirmation gate. -->
<!-- Format: - NEVER [behavior] (affirmed [date]) -->
<!-- Example: - NEVER throw exceptions across service layer boundaries (affirmed 2026-05-17) -->

- NEVER commit secrets, keys or real organisation content to the code repository. (affirmed 2026-11-25)

- NEVER commit straight to main. (affirmed 2026-11-25)

## Mandated

<!-- Populated by practices-discovery affirmation gate. -->
<!-- Format: - ALWAYS [behavior] (affirmed [date]) -->
<!-- Example: - ALWAYS use Result<T,E> for fallible operations in service layer (affirmed 2026-05-17) -->

## Corrections

<!-- Project-specific corrections from human feedback. -->
<!-- Format: NEVER/ALWAYS [behavior] (learned [date]) -->
- Use established, proven libraries and services instead of building our own (for example authentication); stand on the shoulders of giants. (learned 2026-11-25) <!-- cid:261125-context-engine:requirements-analysis:76850f50632f2a0d6c1182b12850e0511958a2d21b9ebc0711422e6cef2e6e20 -->
- Once a plan is approved or a gate is passed, do not spend effort re-checking or reworking that approved work; revisit it only when a fundamental assumption has changed and its blast radius reaches what was previously approved. (learned 2026-11-30) <!-- cid:261125-context-engine:functional-design:cdb6cbe3c264ea8b2f479f2a22cf5abdfbb9a7e000589d94312857d31bda97c7 -->
- Ask the person questions in simple, plain terms without jargon, but never at the expense of required technical detail. (learned 2026-12-10) <!-- cid:261125-context-engine:nfr-design:d626c32d26366687b60a4f8534273047a30c4ebfc41f8a5e82632ecdae6950a2 -->

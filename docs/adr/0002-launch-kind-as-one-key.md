---
status: accepted
---

# One `launch` key for how a child's result reaches the parent

A child's result reaches its parent in one of three ways: as the tool result (blocking launch), later as a message (async launch), or never (one-way launch). These are three values of one setting, so the agent frontmatter has one key, `launch: blocking | async | one-way`, and the runtime and the persisted launch metadata carry the same single field. The boolean `async` it replaces is gone without an alias: an agent file that still has `async:` (or the short-lived `detached:`) fails to load with an error that names `launch`. Two booleans for one setting would allow combinations that mean nothing, such as a blocking launch that never reports back, and an alias would keep two names for one thing. The fork has a single user who can update their own agent files.

## Considered Options

- Keep `async: true | false` and add a separate boolean for one-way launches: no migration, but the `async: false` + one-way combination has to be rejected by hand, and every reader has to combine two fields.
- Add `launch` and keep `async` as a deprecated alias: two keys for one setting until someone removes the alias.

## Consequences

- Launch metadata written before this change is read as `launch: async`. A resume of an older blocking child comes back as async; there is no reader for the old `async` and `blocking` fields (same reasoning as [ADR 0001](0001-no-resume-of-pre-rex-only-sessions.md)).
- Do not add an `async` alias back to "fix" the load error; it is deliberate.

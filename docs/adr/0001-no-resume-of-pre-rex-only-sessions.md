---
status: accepted
---

# No resume of sessions launched before the Rex-only release

When the fork dropped every multiplexer except Rex, it also renamed persisted launch metadata to the vocabulary in `GLOSSARY.md` and bumped it to `version: 2`. Version 1 metadata is not read at all, not even for children launched in Rex: `subagent_resume` on such a session fails with an error that points the user to start a new child or open the session by hand with `pi --session`. Reading both old and new shapes would have added a compatibility layer to every rename and kept the cross-backend checks alive, and the fork has a single user who can finish or discard in-flight children before upgrading.

## Considered Options

- Resume old sessions of any multiplexer as ordinary Rex children (the earlier plan): keeps every old field reader.
- Read version 1 only for children launched in Rex: still a second reader for each renamed field.

## Consequences

- Children waiting on a ping when the user upgrades can no longer be resumed through the tool.
- Do not add version 1 readers back to "fix" this error; it is deliberate.

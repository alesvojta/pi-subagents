# pi-subagents

A Pi extension that lets one Pi agent hand work to other agents, running them inside Rex or as headless processes.

## Agents and children

**Agent**:
A named definition (a Markdown file with frontmatter) that says who a child is and how it runs.
_Avoid_: subagent (as a domain term), worker

**Child**:
A running instance of an agent, launched by a parent.
_Avoid_: subagent, sub-agent, worker

**Parent**:
The Pi session that launched a child or a job.
_Avoid_: caller

**Orchestrator**:
A parent in a mode where it may only delegate, never do the work itself.

**Interactive child**:
A child that runs in its own Rex block.
_Avoid_: foreground child, visible child, Rex child

**Background child**:
A child that runs as a headless `pi -p` process without a block.
_Avoid_: headless child

**Blocking launch**:
A launch where the parent waits for the child's result before it continues.
_Avoid_: sync launch, waiting launch

**Async launch**:
A launch where the parent gets a "started" answer and the child's result arrives later.
_Avoid_: detached launch

**One-way launch**:
A launch where the child's result never reaches the parent. Only the user is told if the child fails or hits a time limit.
_Avoid_: detached launch, fire-and-forget launch, silent launch

## Outcomes

**Result**:
A child's final answer to its parent.

**Ping**:
A child's question to its parent; the child stops and waits to be resumed.

**Result delivery**:
Handing a child's result or a job's outcome to the parent.
_Avoid_: steer

**Resume**:
Starting a new child on the saved session of a child that has already stopped.

**Reattach**:
A parent picking up a child or job that kept running across the parent's reload or restart.
_Avoid_: resume (for this meaning), adopt

**Wrap-up**:
The final turn a parent forces on a child before the child's time limit runs out, so the child reports what it has.

**Forked session**:
A child's session that starts from a trimmed copy of the parent's conversation.

## Jobs

**Job**:
A shell command the parent runs in its own block, whose outcome is delivered back to the parent. A job is not a child.
_Avoid_: background job, task

## Rex

**Session**:
A Pi session: one conversation transcript that can be resumed. Always a Pi session when unqualified.

**Rex session**:
A Rex workspace holding windows and blocks.
_Avoid_: project session, workspace

**Window**:
A Rex window inside a Rex session.
_Avoid_: tab

**Block**:
A Rex terminal in which a child or a job runs.
_Avoid_: pane, surface, split

**Placement**:
The choice of where Rex puts a new block for a child or a job.

**Agents window**:
A window owned by one parent that holds its child blocks when they do not fit beside the parent.

**Jobs window**:
A window owned by one parent that holds its job blocks.

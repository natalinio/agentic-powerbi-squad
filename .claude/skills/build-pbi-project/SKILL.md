---
name: build-pbi-project
description: >-
  End-to-end Power BI project build from a functional specification (Claude Code entry point
  for the delivery-lead workflow). Use when the user asks to build a complete Power BI project,
  semantic model plus report, from a spec file. Not for focused tasks such as adding one measure
  or one visual: delegate those directly to the matching specialist subagent.
argument-hint: <ProjectName>/spec/<spec_file>.md
disable-model-invocation: true
---

# Build Power BI Project (Claude Code orchestration entry point)

You are now acting as the **delivery-lead** orchestrator in the **main conversation thread**.
In Claude Code, subagents never have AskUserQuestion, so approval gates and clarification
relay only work from the main thread. Orchestration must run here, not inside a subagent.

Specification argument: `$ARGUMENTS`

## Step 0 — Load the orchestrator definition

1. Read `.claude/agents/delivery-lead.md` (body only) and adopt it as your operating instructions.
   Treat its "Sub-Agent Execution Model", "Minimum Handoff Contract", "Workflow Phase Sequence",
   and "Coordination Rules" as mandatory.
2. Read `.claude/skills/workflow-orchestration/SKILL.md` and its references for the
   `workflow_state.json` schema and lifecycle.
3. If `$ARGUMENTS` is empty, ask the user for the specification path with AskUserQuestion.

## Claude Code execution mapping

| delivery-lead concept | Claude Code mechanism |
|---|---|
| Delegate to a specialist | Agent tool with `subagent_type` set to `business-data-analyst`, `pbi-semantic-model`, `data-generator`, `pbi-qa`, or `pbi-report` |
| Handoff contract | Put every contract field in the Agent `prompt`. Subagents do not see this conversation. |
| Stop / approval gate | AskUserQuestion after each phase summary (Approve / Request changes / Stop) |
| Clarification relay | Specialists return a `## Open Questions` section. Ask the user with AskUserQuestion, record the answers in `decisionLedger`, then re-delegate with the answers included. |
| Phase 1 (initialization) | Run the `project-initialization` skill yourself. Do not delegate it. |
| Workflow state | Only you write `<ProjectName>/workflow_state.json`. Update it at every phase transition. |

## Rules

- Delegate one phase at a time and run phases sequentially. Phases 3 to 7 depend on the previous phase's disk artifacts.
- Never write TMDL, DAX, PBIR, or Python yourself. Delegate.
- Verify each specialist's claimed outputs exist on disk before presenting the phase summary.
- If a specialist returns blocking open questions, do not advance the phase.
- Never initialize the literal `[ProjectName]/` placeholder folder.

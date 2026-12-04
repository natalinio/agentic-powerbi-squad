# pbi-agent-squad

CLI package to install Power BI Agent Squad agents, skills, references, and templates into the current workspace.

## Install Into A Workspace

```bash
npx pbi-agent-squad install --all
```

This creates a `.github/` folder in the current directory and copies the selected components there (GitHub Copilot).

For Claude Code:

```bash
npx pbi-agent-squad install --all --target claude   # .claude/, CLAUDE.md, .mcp.json
npx pbi-agent-squad install --all --target both     # Copilot and Claude Code
```

Every command accepts `--target copilot|claude|both` (default `copilot`). An existing `CLAUDE.md`, `.mcp.json`, or `.claude/settings.json` is never overwritten without `--force`.

## Common Commands

```bash
# Install everything
npx pbi-agent-squad install --all

# Install selected agents with automatic dependency resolution
npx pbi-agent-squad install --agent pbi-report --agent pbi-qa

# Install selected skills only
npx pbi-agent-squad install --skill dax-development --skill svg-visuals

# List available components
npx pbi-agent-squad list

# Show installed components
npx pbi-agent-squad status

# Update installed components
npx pbi-agent-squad update --all

# Remove a component
npx pbi-agent-squad uninstall skill:dax-development
```

## Requirements

- Node.js 18+
- VS Code with GitHub Copilot, or Claude Code, for actual agent usage after installation

## Source Repository

https://github.com/avanade/agentic-powerbi-squad
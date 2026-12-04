#!/usr/bin/env node
/**
 * Generates the Claude Code mirror of the Copilot-canonical squad.
 *
 *   .github/agents/*.agent.md      -> .claude/agents/*.md        (frontmatter translated)
 *   .github/skills/**              -> .claude/skills/**          (path references rewritten)
 *   .github/references/**          -> .claude/references/**
 *   .github/templates/**           -> .claude/templates/**
 *   .github/prompts/*.prompt.md    -> .claude/skills/<name>/SKILL.md (forked into the target agent)
 *   .github/copilot-instructions.md-> CLAUDE.md
 *   cli/claude-overlay/**          -> Claude-only files (.mcp.json, .claude/settings.json, extra skills)
 *
 * Usage:
 *   node cli/scripts/build-claude.js            # write into the repository root
 *   node cli/scripts/build-claude.js <outRoot>  # write into another root (used by copy-assets.js)
 *
 * .github/ stays the single source of truth. Never hand-edit the generated output.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { copyRecursive, removeIfExists } = require('../bin/fsutil');

const ROOT = path.resolve(__dirname, '..', '..');
const GH = path.join(ROOT, '.github');
const OVERLAY = path.join(__dirname, '..', 'claude-overlay');

const MODEL_MAP = {
  'claude-sonnet-4.6': 'sonnet',
  'claude-haiku-4.5': 'haiku',
  'claude-opus-4.6': 'opus'
};

// Copilot tool (or tool-set prefix before '/') -> Claude Code tools. [] = dropped.
const TOOL_MAP = {
  read: ['Read', 'Grep', 'Glob'],
  edit: ['Edit', 'Write'],
  search: ['Grep', 'Glob'],
  execute: ['Bash', 'PowerShell'],
  todo: ['TaskCreate', 'TaskGet', 'TaskList', 'TaskUpdate'],
  vscode: [],
  'powerbi-modeling-mcp': ['mcp__powerbi-modeling-mcp__*'],
  microsoftdocs: ['mcp__microsoftdocs__*']
};

const ORCHESTRATOR = 'delivery-lead';

const TEXT_EXT = new Set(['.md', '.py', '.ps1', '.json', '.txt', '.dax', '.yml', '.yaml', '.html']);

const GENERATED_MARK = (src) =>
  `<!-- GENERATED from ${src} by cli/scripts/build-claude.js. Do not edit; edit the source and regenerate. -->`;

const SPECIALIST_RUNTIME_NOTES = `

# Claude Code Runtime Notes

- When invoked as a subagent you cannot ask the user questions. If a blocking clarification is
  needed, do not guess. Finish your turn with a \`## Open Questions\` section listing each blocking
  question, why it blocks, and the options you see. The caller relays them to the user.
- Your caller's conversation is not visible to you. Rely only on the handoff prompt and on disk artifacts.
- End every task with a short list of files created or modified, so the caller can verify them on disk.
`;

const ORCHESTRATOR_RUNTIME_NOTES = `

# Claude Code Runtime Notes

- Run this agent as the main thread: \`/build-pbi-project <spec>\` or \`claude --agent ${ORCHESTRATOR}\`.
  As a subagent it has no AskUserQuestion, so it cannot hold approval gates.
- Delegate with the Agent tool (\`subagent_type\` = specialist name). Put the full Minimum Handoff
  Contract in the prompt, because specialists do not see this conversation.
- Use AskUserQuestion for every stop gate and for relaying specialists' \`## Open Questions\`.
`;

const MODEL_ROUTING_SECTION = `## 7. Operational Model Routing

Model assignment is per agent, set in the \`model\` frontmatter of each agent definition.

- \`.github/agents/*.agent.md\` (GitHub Copilot) uses Copilot model IDs (for example \`claude-sonnet-4.6\`).
- \`.claude/agents/*.md\` (Claude Code) uses aliases generated from them: \`sonnet\` for orchestration,
  analysis, modeling, report, and QA agents, and \`haiku\` for \`data-generator\`.
- In workflow mode the orchestrator runs in the main thread and uses the session model (\`/model\`).
- To change a model, edit the \`.github/agents\` source and regenerate. If the alias is missing,
  extend \`MODEL_MAP\` in \`cli/scripts/build-claude.js\`.

---

`;

// ─── Text rewriting ─────────────────────────────────────────────────────────────

function toLF(s) {
  return s.replace(/^﻿/, '').replace(/\r\n/g, '\n');
}

function rewritePaths(text) {
  return text
    .replace(/\.github\/agents\/([\w-]+)\.agent\.md/g, '.claude/agents/$1.md')
    .replace(/\.github\/copilot-instructions\.md/g, 'CLAUDE.md')
    .replace(/\.github\/(skills|references|templates)\//g, '.claude/$1/')
    .replace(/\.github\\(skills|references|templates)\\/g, '.claude\\$1\\')
    // pre-existing wrong usage strings: scripts live under skills/<name>/scripts/
    .replace(/\.github\/scripts\/(run_tests\.py)/g, '.claude/skills/functional-testing/scripts/$1')
    .replace(/\.github\/scripts\/(fix_lineage_tags\.py|remove_tmdl_comments\.py)/g, '.claude/skills/physical-model-tmdl/scripts/$1')
    .replace(/\.github\/scripts\/(validate_pbir_report\.py)/g, '.claude/skills/report-quality-validation/scripts/$1');
}

function textTransform(file) {
  if (!TEXT_EXT.has(path.extname(file).toLowerCase())) return null;
  const raw = fs.readFileSync(file, 'utf-8');
  let out = rewritePaths(toLF(raw));
  if (path.basename(file) === 'SKILL.md') {
    out = injectAfterFrontmatter(out, GENERATED_MARK(path.relative(ROOT, file).replace(/\\/g, '/')));
  }
  return out;
}

// ─── Frontmatter ────────────────────────────────────────────────────────────────

function splitFrontmatter(text) {
  const m = /^---\n([\s\S]*?)\n---\n?/.exec(text);
  if (!m) throw new Error('Missing YAML frontmatter');
  return { fm: m[1], body: text.slice(m[0].length) };
}

function injectAfterFrontmatter(text, line) {
  const { fm, body } = splitFrontmatter(text);
  return `---\n${fm}\n---\n${line}\n${body}`;
}

/** Minimal parser: top-level `key: value` lines only (all our agent/prompt frontmatter is flat). */
function parseFlatFrontmatter(fm) {
  const fields = [];
  for (const line of fm.split('\n')) {
    const m = /^([\w-]+):\s?(.*)$/.exec(line);
    if (m) fields.push({ key: m[1], value: m[2] });
    else if (fields.length) fields[fields.length - 1].value += '\n' + line;
  }
  return fields;
}

function parseToolList(value) {
  return value
    .trim()
    .replace(/^\[|\]$/g, '')
    .split(',')
    .map((t) => t.trim().replace(/^['"]|['"]$/g, ''))
    .filter(Boolean);
}

function mapTools(copilotTools, agentName) {
  const out = [];
  const unknown = [];
  for (const tool of copilotTools) {
    const key = tool.split('/')[0];
    const mapped = TOOL_MAP[key];
    if (!mapped) { unknown.push(tool); continue; }
    for (const t of mapped) if (!out.includes(t)) out.push(t);
  }
  if (unknown.length) {
    throw new Error(`${agentName}: unmapped Copilot tools ${unknown.join(', ')}. Extend TOOL_MAP.`);
  }
  return out;
}

// ─── Builders ───────────────────────────────────────────────────────────────────

function buildAgent(srcFile, specialistNames) {
  const rel = path.relative(ROOT, srcFile).replace(/\\/g, '/');
  const { fm, body } = splitFrontmatter(toLF(fs.readFileSync(srcFile, 'utf-8')));
  const fields = parseFlatFrontmatter(fm);
  const get = (k) => (fields.find((f) => f.key === k) || {}).value;

  const name = get('name');
  if (!name) throw new Error(`${rel}: missing name`);
  const copilotModel = (get('model') || '').trim();
  const model = copilotModel ? MODEL_MAP[copilotModel] : 'inherit';
  if (!model) throw new Error(`${rel}: unmapped model "${copilotModel}". Extend MODEL_MAP.`);

  const tools = mapTools(parseToolList(get('tools') || '[]'), name);
  const isOrchestrator = name === ORCHESTRATOR;
  if (isOrchestrator) {
    tools.unshift(`Agent(${specialistNames.join(', ')})`, 'AskUserQuestion');
  }

  const out = [
    '---',
    `name: ${name}`,
    `description: ${get('description').trim()}`,
    `tools: ${tools.join(', ')}`,
    `model: ${model}`,
    '---',
    GENERATED_MARK(rel),
    '',
    rewritePaths(body).replace(/\s+$/, ''),
    isOrchestrator ? ORCHESTRATOR_RUNTIME_NOTES : SPECIALIST_RUNTIME_NOTES
  ].join('\n');
  return { name, content: out };
}

function buildPromptSkill(srcFile) {
  const rel = path.relative(ROOT, srcFile).replace(/\\/g, '/');
  const { fm, body } = splitFrontmatter(toLF(fs.readFileSync(srcFile, 'utf-8')));
  const fields = parseFlatFrontmatter(fm);
  const get = (k) => (fields.find((f) => f.key === k) || {}).value;
  const name = path.basename(srcFile).replace(/\.prompt\.md$/, '');
  const agentMatch = /using the `([\w-]+)` agent/.exec(body);

  const header = [
    '---',
    `name: ${name}`,
    `description: ${(get('description') || '').trim()}`,
    'argument-hint: <ProjectName> <path to mockup/screenshot file(s)> [notes]',
    'disable-model-invocation: true'
  ];
  if (agentMatch) header.push('context: fork', `agent: ${agentMatch[1]}`);
  header.push('---', GENERATED_MARK(rel), '');

  const inputBlock = [
    '',
    '## Input',
    '',
    'Arguments: `$ARGUMENTS`',
    '',
    'Visual evidence must be passed as file paths on disk (images attached in the parent chat are not',
    'visible in this forked context). Read each image file with the Read tool.',
    '',
    'Since this runs as a subagent, "ask for approval" means: stop after saving the blueprint and',
    'end with the summary plus a `## Open Questions` section. The caller handles the approval.',
    ''
  ].join('\n');

  return { name, content: header.join('\n') + rewritePaths(body).replace(/\s+$/, '') + '\n' + inputBlock };
}

function buildClaudeMd() {
  const src = path.join(GH, 'copilot-instructions.md');
  let text = rewritePaths(toLF(fs.readFileSync(src, 'utf-8')));
  const section7 = /## 7\. Operational Model Routing[\s\S]*?\n---\n\n/;
  if (!section7.test(text)) throw new Error('copilot-instructions.md: section 7 not found; update build-claude.js');
  text = text.replace(section7, MODEL_ROUTING_SECTION);
  text = text.replace(/Agent definitions live in:\n\n``\n\.github\/agents\/<agent-name>\.agent\.md\n``/,
    'Agent definitions live in `.github/agents/<agent-name>.agent.md` (canonical, Copilot) and are mirrored to `.claude/agents/<agent-name>.md` (Claude Code).');
  const addendum = toLF(fs.readFileSync(path.join(OVERLAY, 'CLAUDE.addendum.md'), 'utf-8'));
  return `${GENERATED_MARK('.github/copilot-instructions.md')}\n\n${text.replace(/\s+$/, '')}\n${addendum}`;
}

function writeFile(p, content) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content.endsWith('\n') ? content : content + '\n', 'utf-8');
}

function build(outRoot) {
  const claudeDir = path.join(outRoot, '.claude');
  // Only the generated subtrees are cleaned; settings.local.json and other user files are untouched.
  for (const sub of ['agents', 'skills', 'references', 'templates']) removeIfExists(path.join(claudeDir, sub));

  // Agents
  const agentFiles = fs.readdirSync(path.join(GH, 'agents')).filter((f) => f.endsWith('.agent.md')).sort();
  const names = agentFiles.map((f) => f.replace(/\.agent\.md$/, ''));
  const specialists = names.filter((n) => n !== ORCHESTRATOR);
  for (const f of agentFiles) {
    const { name, content } = buildAgent(path.join(GH, 'agents', f), specialists);
    writeFile(path.join(claudeDir, 'agents', `${name}.md`), content);
  }

  // Skills, references, templates
  for (const sub of ['skills', 'references', 'templates']) {
    const src = path.join(GH, sub);
    if (fs.existsSync(src)) copyRecursive(src, path.join(claudeDir, sub), { transform: textTransform });
  }

  // Prompt files -> forked skills
  const promptsDir = path.join(GH, 'prompts');
  if (fs.existsSync(promptsDir)) {
    for (const f of fs.readdirSync(promptsDir).filter((x) => x.endsWith('.prompt.md')).sort()) {
      const { name, content } = buildPromptSkill(path.join(promptsDir, f));
      writeFile(path.join(claudeDir, 'skills', name, 'SKILL.md'), content);
    }
  }

  // Claude-only overlay
  copyRecursive(path.join(OVERLAY, 'skills'), path.join(claudeDir, 'skills'), {
    transform: (file) => (path.extname(file) === '.md' ? toLF(fs.readFileSync(file, 'utf-8')) : null)
  });
  writeFile(path.join(claudeDir, 'settings.json'), toLF(fs.readFileSync(path.join(OVERLAY, 'settings.json'), 'utf-8')));
  writeFile(path.join(outRoot, '.mcp.json'), toLF(fs.readFileSync(path.join(OVERLAY, 'mcp.json'), 'utf-8')));
  writeFile(path.join(outRoot, 'CLAUDE.md'), buildClaudeMd());

  return { agents: names.length, outRoot };
}

module.exports = { build, rewritePaths, mapTools, MODEL_MAP, TOOL_MAP };

if (require.main === module) {
  const outRoot = path.resolve(process.argv[2] || ROOT);
  const { agents } = build(outRoot);
  console.log(`✓ Claude Code mirror generated in ${outRoot} (${agents} agents)`);
}

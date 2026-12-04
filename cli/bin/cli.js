#!/usr/bin/env node
'use strict';

const path = require('path');
const {
  COMPONENT_REGISTRY, TARGETS, supportsTarget, getPaths,
  getComponentsByType, getComponentById, resolveDependencies
} = require('./registry');
const { loadLockFile, saveLockFile } = require('./lockfile');
const { installComponent, uninstallComponent } = require('./installer');

// ─── Helpers ────────────────────────────────────────────────────────────────────

const COLORS = {
  reset: '\x1b[0m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  red: '\x1b[31m',
  cyan: '\x1b[36m',
  dim: '\x1b[2m',
  bold: '\x1b[1m'
};

function log(msg) { console.log(msg); }
function success(msg) { console.log(`${COLORS.green}✓${COLORS.reset} ${msg}`); }
function warn(msg) { console.log(`${COLORS.yellow}⚠${COLORS.reset} ${msg}`); }
function error(msg) { console.error(`${COLORS.red}✗${COLORS.reset} ${msg}`); }
function info(msg) { console.log(`${COLORS.cyan}ℹ${COLORS.reset} ${msg}`); }

const LOCK_DIRS = { copilot: '.github', claude: '.claude' };

function getWorkspaceRoot() {
  return process.cwd();
}

/** Directory holding the lock file for a target. */
function getLockDir(target) {
  return path.join(getWorkspaceRoot(), LOCK_DIRS[target]);
}

/** Parse --target copilot|claude|both (default: copilot). Returns null on invalid input. */
function getTargets(args) {
  const value = getArgValue(args, '--target') || 'copilot';
  if (value === 'both') return [...TARGETS];
  if (TARGETS.includes(value)) return [value];
  error(`Unknown target: ${value}. Use copilot, claude, or both.`);
  return null;
}

function printUsage() {
  log(`
${COLORS.bold}pbi-agent-squad${COLORS.reset} — Install Power BI Agent Squad into your workspace

${COLORS.bold}Usage:${COLORS.reset}
  pbi-agent-squad install [options]       Install components
  pbi-agent-squad uninstall <ids...>      Uninstall components
  pbi-agent-squad list                    List available components
  pbi-agent-squad status                  Show installed components
  pbi-agent-squad update [options]        Update installed components

${COLORS.bold}Target:${COLORS.reset}
  --target copilot         GitHub Copilot: .github/ (default)
  --target claude          Claude Code: .claude/, CLAUDE.md, .mcp.json
  --target both            Both clients

${COLORS.bold}Install options:${COLORS.reset}
  --all                    Install all components
  --agent <name>           Install a specific agent (with dependencies)
  --skill <name>           Install a specific skill
  --ref <name>             Install a specific reference
  --agents                 Install all agents (with dependencies)
  --skills                 Install all skills
  --refs                   Install all references
  --force                  Overwrite user-modified or pre-existing files

${COLORS.bold}Examples:${COLORS.reset}
  pbi-agent-squad install --all
  pbi-agent-squad install --all --target claude
  pbi-agent-squad install --agent pbi-report --agent pbi-qa --target both
  pbi-agent-squad install --skill dax-development --skill svg-visuals
  pbi-agent-squad list --target claude
  pbi-agent-squad list --type skill
  pbi-agent-squad status --target both
  pbi-agent-squad uninstall skill:dax-development --target claude
  pbi-agent-squad update --all --target claude
`);
}

// ─── Commands ───────────────────────────────────────────────────────────────────

function cmdList(args) {
  const typeFilter = getArgValue(args, '--type');
  const targetArg = getArgValue(args, '--target');
  let components = typeFilter ? getComponentsByType(typeFilter) : COMPONENT_REGISTRY;
  if (targetArg) {
    const targets = getTargets(args);
    if (!targets) return;
    components = components.filter(c => targets.some(t => supportsTarget(c, t)));
  }

  const grouped = {};
  for (const c of components) {
    if (!grouped[c.type]) grouped[c.type] = [];
    grouped[c.type].push(c);
  }

  for (const [type, items] of Object.entries(grouped)) {
    log(`\n${COLORS.bold}${type.toUpperCase()}S${COLORS.reset} (${items.length})`);
    log('─'.repeat(60));
    for (const item of items) {
      const shortId = item.id.split(':')[1];
      const only = item.targets ? `${COLORS.dim} [${item.targets.join(', ')} only]${COLORS.reset}` : '';
      log(`  ${COLORS.cyan}${shortId.padEnd(28)}${COLORS.reset} ${item.description}${only}`);
    }
  }
  log('');
}

/** Work out which component IDs an install command asks for. Returns null on error. */
function selectComponents(args, target) {
  const forTarget = (list) => list.filter(c => supportsTarget(c, target)).map(c => c.id);

  if (args.includes('--all')) return forTarget(COMPONENT_REGISTRY);
  if (args.includes('--agents')) return resolveDependencies(forTarget(getComponentsByType('agent')), target);
  if (args.includes('--skills')) return forTarget(getComponentsByType('skill'));
  if (args.includes('--refs')) return forTarget(getComponentsByType('reference'));

  const ids = [];
  const kinds = [['--agent', 'agent', 'agent'], ['--skill', 'skill', 'skill'], ['--ref', 'ref', 'reference']];
  for (const [flag, prefix, type] of kinds) {
    for (const name of getAllArgValues(args, flag)) {
      const id = `${prefix}:${name}`;
      if (!getComponentById(id)) { error(`Unknown ${type}: ${name}`); listSimilar(type, name); return null; }
      ids.push(id);
    }
  }

  if (ids.length === 0) {
    error('No components specified. Use --all, --agents, --skills, or specify individual components.');
    log('  Run: pbi-agent-squad list');
    return null;
  }
  return resolveDependencies(ids, target);
}

function cmdInstall(args) {
  const targets = getTargets(args);
  if (!targets) return;
  const force = args.includes('--force');
  const root = getWorkspaceRoot();

  for (const target of targets) {
    const ids = selectComponents(args, target);
    if (!ids) return;
    const lockDir = getLockDir(target);
    const lock = loadLockFile(lockDir);

    info(`[${target}] Installing ${ids.length} component(s) into ${root}`);
    log('');

    let installed = 0, skipped = 0, failed = 0;
    for (const id of ids) {
      const comp = getComponentById(id);
      if (!comp) { warn(`Unknown component: ${id}`); continue; }
      if (!supportsTarget(comp, target)) { warn(`${comp.name} — not available for ${target}, skipped`); continue; }
      try {
        const result = installComponent(comp, root, lock, target, { force });
        if (result === 'skipped') {
          warn(`${comp.name} — skipped (user-modified, use --force to overwrite)`);
          skipped++;
        } else if (result === 'preserved') {
          warn(`${comp.name} — kept your existing ${getPaths(comp, target).dest} (use --force to overwrite)`);
          skipped++;
        } else {
          success(`${comp.name}`);
          installed++;
        }
      } catch (err) {
        error(`${comp.name} — ${err.message}`);
        failed++;
      }
    }

    saveLockFile(lockDir, lock);
    log('');
    info(`[${target}] Done: ${installed} installed, ${skipped} skipped, ${failed} failed`);
    if (target === 'claude' && installed > 0) {
      info('Claude Code: run /build-pbi-project <spec> for the full workflow, or @agent-<name> for a single task.');
    }
  }
}

function cmdUninstall(args) {
  const targets = getTargets(args);
  if (!targets) return;
  const ids = positionalArgs(args);
  if (ids.length === 0) {
    error('Specify component IDs to uninstall. Example: pbi-agent-squad uninstall skill:dax-development');
    return;
  }

  for (const target of targets) {
    const lockDir = getLockDir(target);
    const lock = loadLockFile(lockDir);
    for (const id of ids) {
      const comp = getComponentById(id);
      if (!comp) { warn(`Unknown component: ${id}`); continue; }
      if (!supportsTarget(comp, target)) continue;
      uninstallComponent(comp, getWorkspaceRoot(), lock, target);
      success(`[${target}] Uninstalled: ${comp.name}`);
    }
    saveLockFile(lockDir, lock);
  }
}

function cmdStatus(args) {
  const targets = getTargets(args);
  if (!targets) return;

  for (const target of targets) {
    const lockDir = getLockDir(target);
    const lock = loadLockFile(lockDir);
    const components = Object.values(lock.components);

    if (components.length === 0) {
      info(`[${target}] No components installed. Run: pbi-agent-squad install --all --target ${target}`);
      continue;
    }

    log(`\n${COLORS.bold}Installed Components — ${target}${COLORS.reset} (${components.length})`);
    log('─'.repeat(60));
    for (const entry of components) {
      const status = entry.userModified
        ? `${COLORS.yellow}modified${COLORS.reset}`
        : `${COLORS.green}clean${COLORS.reset}`;
      const shortId = entry.id.split(':')[1];
      log(`  ${shortId.padEnd(28)} ${status}  ${COLORS.dim}v${entry.version}${COLORS.reset}`);
    }
    log(`\n  Lock file: ${path.join(lockDir, '.pbi-agent-squad.lock.json')}`);
    log('');
  }
}

function cmdUpdate(args) {
  const targets = getTargets(args);
  if (!targets) return;
  const force = args.includes('--force');

  for (const target of targets) {
    const lockDir = getLockDir(target);
    const lock = loadLockFile(lockDir);
    const idsToUpdate = args.includes('--all') ? Object.keys(lock.components) : positionalArgs(args);

    if (idsToUpdate.length === 0) {
      info(`[${target}] Nothing to update. Use --all or specify component IDs.`);
      continue;
    }

    info(`[${target}] Updating ${idsToUpdate.length} component(s)...`);
    let updated = 0, skipped = 0;

    for (const id of idsToUpdate) {
      const comp = getComponentById(id);
      if (!comp) { warn(`Unknown: ${id}`); continue; }
      if (!supportsTarget(comp, target)) continue;
      try {
        const result = installComponent(comp, getWorkspaceRoot(), lock, target, { force });
        if (result === 'skipped' || result === 'preserved') {
          warn(`${comp.name} — skipped (user-modified)`);
          skipped++;
        } else {
          success(`${comp.name} — updated`);
          updated++;
        }
      } catch (err) {
        error(`${comp.name} — ${err.message}`);
      }
    }

    saveLockFile(lockDir, lock);
    log('');
    info(`[${target}] Done: ${updated} updated, ${skipped} skipped`);
  }
}

// ─── Arg helpers ────────────────────────────────────────────────────────────────

const VALUE_FLAGS = new Set(['--target', '--type', '--agent', '--skill', '--ref']);

function getArgValue(args, flag) {
  const idx = args.indexOf(flag);
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : null;
}

function getAllArgValues(args, flag) {
  const values = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === flag && i + 1 < args.length) {
      values.push(args[++i]);
    }
  }
  return values;
}

/** Arguments that are neither flags nor values of value-taking flags. */
function positionalArgs(args) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    if (VALUE_FLAGS.has(args[i])) { i++; continue; }
    if (!args[i].startsWith('-')) out.push(args[i]);
  }
  return out;
}

function listSimilar(type, name) {
  const similar = getComponentsByType(type)
    .filter(c => c.id.includes(name) || c.name.toLowerCase().includes(name))
    .slice(0, 5);
  if (similar.length > 0) {
    log(`  Did you mean: ${similar.map(c => c.id.split(':')[1]).join(', ')}?`);
  }
}

// ─── Main ───────────────────────────────────────────────────────────────────────

function main() {
  const args = process.argv.slice(2);
  const command = args[0];
  const cmdArgs = args.slice(1);

  switch (command) {
    case 'install':
      cmdInstall(cmdArgs);
      break;
    case 'uninstall':
    case 'remove':
      cmdUninstall(cmdArgs);
      break;
    case 'list':
    case 'ls':
      cmdList(cmdArgs);
      break;
    case 'status':
      cmdStatus(cmdArgs);
      break;
    case 'update':
    case 'upgrade':
      cmdUpdate(cmdArgs);
      break;
    case '--help':
    case '-h':
    case undefined:
      printUsage();
      break;
    case '--version':
    case '-v': {
      const pkg = require('../package.json');
      log(pkg.version);
      break;
    }
    default:
      error(`Unknown command: ${command}`);
      printUsage();
      process.exit(1);
  }
}

main();

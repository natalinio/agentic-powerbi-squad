/**
 * Installer — copies component files from assets into the workspace for a target
 * (copilot -> .github/, claude -> .claude/ plus CLAUDE.md and .mcp.json at the root).
 */

const fs = require('fs');
const path = require('path');
const lockfile = require('./lockfile');
const { copyRecursive } = require('./fsutil');
const { getPaths } = require('./registry');
const { version: PACKAGE_VERSION } = require('../package.json');

const ASSETS_DIR = path.join(__dirname, '..', 'assets');

function getManifestHash(src) {
  if (fs.statSync(src).isDirectory()) {
    const entries = fs.readdirSync(src, { recursive: true }).sort();
    return Buffer.from(JSON.stringify(entries));
  } else {
    return fs.readFileSync(src);
  }
}

/**
 * Install a single component into workspaceRoot for the given target.
 * Returns: 'installed' | 'updated' | 'skipped' | 'preserved'
 */
function installComponent(component, workspaceRoot, lock, target, options = {}) {
  const { source, dest } = getPaths(component, target);
  const sourcePath = path.join(ASSETS_DIR, source);
  const destPath = path.join(workspaceRoot, dest);

  if (!fs.existsSync(sourcePath)) {
    throw new Error(`Source not found: ${source}`);
  }

  const wasInstalled = lockfile.isInstalled(lock, component.id);

  // Never clobber a pre-existing user file (CLAUDE.md, .mcp.json, settings) we did not install.
  if (!wasInstalled && component.preserveExisting && fs.existsSync(destPath) && !options.force) {
    return 'preserved';
  }

  if (wasInstalled && !options.force && fs.existsSync(destPath)) {
    if (lockfile.checkUserModified(lock, component.id, getManifestHash(destPath))) {
      return 'skipped';
    }
  }

  copyRecursive(sourcePath, destPath);
  lockfile.markInstalled(lock, component.id, dest, getManifestHash(sourcePath), PACKAGE_VERSION);

  return wasInstalled ? 'updated' : 'installed';
}

/**
 * Uninstall a component (delete files and remove from lock).
 */
function uninstallComponent(component, workspaceRoot, lock, target) {
  const { dest } = getPaths(component, target);
  const destPath = path.join(workspaceRoot, dest);
  if (fs.existsSync(destPath)) {
    fs.rmSync(destPath, { recursive: true, force: true });
  }
  lockfile.markRemoved(lock, component.id);
}

module.exports = { installComponent, uninstallComponent, ASSETS_DIR };

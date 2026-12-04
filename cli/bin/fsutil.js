/**
 * Shared filesystem helpers for the installer, asset packaging, and the Claude Code generator.
 */

const fs = require('fs');
const path = require('path');

function defaultSkip(name) {
  return name === '__pycache__' || name.endsWith('.pyc');
}

/**
 * Recursively copy src to dest.
 * options.skip(name) -> true to skip an entry.
 * options.transform(srcFile) -> string | null. A string is written as the file content
 * (text rewrite); null falls back to a byte copy.
 */
function copyRecursive(src, dest, options = {}) {
  const skip = options.skip || defaultSkip;
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src).sort()) {
      if (skip(entry)) continue;
      copyRecursive(path.join(src, entry), path.join(dest, entry), options);
    }
    return;
  }
  if (skip(path.basename(src))) return;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const transformed = options.transform ? options.transform(src) : null;
  if (typeof transformed === 'string') {
    fs.writeFileSync(dest, transformed, 'utf-8');
  } else {
    fs.copyFileSync(src, dest);
  }
}

function removeIfExists(p) {
  if (fs.existsSync(p)) fs.rmSync(p, { recursive: true, force: true });
}

module.exports = { copyRecursive, removeIfExists, defaultSkip };

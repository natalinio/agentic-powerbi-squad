/**
 * Copies .github/{agents,skills,references,templates,copilot-instructions.md}
 * into cli/assets/ for distribution in the npm package (Copilot target), and
 * generates the Claude Code mirror into cli/assets/claude/ (Claude target).
 */

const fs = require('fs');
const path = require('path');
const { copyRecursive, removeIfExists } = require('../bin/fsutil');
const { build: buildClaude } = require('./build-claude');

const ROOT = path.resolve(__dirname, '..', '..');
const ASSETS_DIR = path.join(__dirname, '..', 'assets');

const SOURCES = [
  { src: '.github/agents', dest: 'agents' },
  { src: '.github/skills', dest: 'skills' },
  { src: '.github/references', dest: 'references' },
  { src: '.github/templates', dest: 'templates' },
  { src: '.github/copilot-instructions.md', dest: 'copilot-instructions.md' }
];

console.log('Copying assets into CLI package...');

removeIfExists(ASSETS_DIR);
fs.mkdirSync(ASSETS_DIR, { recursive: true });

for (const { src, dest } of SOURCES) {
  const srcPath = path.join(ROOT, src);
  const destPath = path.join(ASSETS_DIR, dest);
  if (fs.existsSync(srcPath)) {
    copyRecursive(srcPath, destPath);
    console.log(`  ${src} → assets/${dest}`);
  } else {
    console.warn(`  ⚠ Not found: ${src}`);
  }
}

buildClaude(path.join(ASSETS_DIR, 'claude'));
console.log('  Claude Code mirror → assets/claude');

console.log('✓ Assets ready for packaging.');

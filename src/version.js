'use strict';
/**
 * Versi yang sedang berjalan, untuk notifikasi "Update baru tersedia": commit git yang ter-deploy
 * (berubah setiap `git pull`), atau waktu server start bila bukan checkout git.
 */
const fs = require('fs');
const path = require('path');

function gitCommit(root) {
  try {
    const gitDir = path.join(root, '.git');
    const head = fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim();
    if (!head.startsWith('ref: ')) return head; // detached HEAD = sha
    const ref = head.slice(5);
    const loose = path.join(gitDir, ref);
    if (fs.existsSync(loose)) return fs.readFileSync(loose, 'utf8').trim();
    const packed = fs.readFileSync(path.join(gitDir, 'packed-refs'), 'utf8');
    const line = packed.split('\n').find((l) => l.endsWith(` ${ref}`));
    return line ? line.split(' ')[0] : null;
  } catch {
    return null;
  }
}

const VERSION = gitCommit(path.join(__dirname, '..')) || `start-${Date.now()}`;
module.exports = { VERSION, gitCommit };

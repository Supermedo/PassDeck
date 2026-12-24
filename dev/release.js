'use strict';
// Makes the package that PassDeck's updater downloads, from the committed files, and with --publish the release on
// GitHub that announces it to everyone:  node dev/release.js [--publish]
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.join(__dirname, '..');
const run = (program, ...args) => execFileSync(program, args, { cwd: root, encoding: 'utf8' }).trim();
const stop = (why) => { console.error(why); process.exit(1); };

const { version } = JSON.parse(run('git', 'show', 'HEAD:app/package.json'));
const part = run('git', 'show', 'HEAD:CHANGELOG.md').split(/^## /m).find((x) => x.startsWith(`${version}\n`));
if (!part) stop(`CHANGELOG.md says nothing about ${version}.`);
if (run('git', 'status', '--porcelain')) stop('Commit your changes first: the package holds only what is committed.');

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'passdeck-release-'));
const file = path.join(folder, `passdeck-${version}.tar.gz`), notes = path.join(folder, 'notes.md');
run('git', '-c', 'core.autocrlf=false', 'archive', '--format=tar.gz', '-o', file, 'HEAD', 'app', 'installer/deck', 'LICENSE');
fs.writeFileSync(notes, part.slice(version.length).trim());
const bytes = fs.readFileSync(file);
console.log(`${file}\n${(bytes.length / 1e6).toFixed(1)} MB, sha256 ${crypto.createHash('sha256').update(bytes).digest('hex')}\n\n${fs.readFileSync(notes, 'utf8')}\n`);

if (process.argv.includes('--publish')) {
  const commit = run('git', 'rev-parse', 'HEAD');
  if (!run('git', 'branch', '-r', '--contains', commit)) stop('Push this commit first, so that the release points to it.');
  // gh shows the release only after the package is uploaded, so no device ever sees one without the other.
  console.log(run('gh', 'release', 'create', `v${version}`, file, '--target', commit, '--title', `PassDeck ${version}`, '--notes-file', notes));
}

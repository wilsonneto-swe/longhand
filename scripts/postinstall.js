// node-pty ships prebuilt binaries, but on macOS/Linux the `spawn-helper`
// executable is sometimes unpacked without the execute bit, which makes every
// terminal fail with "posix_spawnp failed". Restore it.
const fs = require('fs');
const path = require('path');

if (process.platform === 'win32') process.exit(0);

// Every architecture of this platform, not only this machine's: a release for Apple silicon and
// Intel is built on one Mac, and the other architecture's helper ships in its app.
const prebuilds = path.join(__dirname, '..', 'node_modules', 'node-pty', 'prebuilds');
const roots = [
  ...(fs.existsSync(prebuilds) ? fs.readdirSync(prebuilds).filter((d) => d.startsWith(`${process.platform}-`)).map((d) => path.join(prebuilds, d)) : []),
  path.join(__dirname, '..', 'node_modules', 'node-pty', 'build', 'Release'),
];

for (const dir of roots) {
  const helper = path.join(dir, 'spawn-helper');
  if (fs.existsSync(helper)) {
    fs.chmodSync(helper, 0o755);
    console.log(`[longhand] made executable: ${path.relative(process.cwd(), helper)}`);
  }
}

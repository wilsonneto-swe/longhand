// node-pty ships prebuilt binaries, but on macOS/Linux the `spawn-helper`
// executable is sometimes unpacked without the execute bit, which makes every
// terminal fail with "posix_spawnp failed". Restore it.
const fs = require('fs');
const path = require('path');

if (process.platform === 'win32') process.exit(0);

const roots = [
  path.join(__dirname, '..', 'node_modules', 'node-pty', 'prebuilds', `${process.platform}-${process.arch}`),
  path.join(__dirname, '..', 'node_modules', 'node-pty', 'build', 'Release'),
];

for (const dir of roots) {
  const helper = path.join(dir, 'spawn-helper');
  if (fs.existsSync(helper)) {
    fs.chmodSync(helper, 0o755);
    console.log(`[longhand] made executable: ${path.relative(process.cwd(), helper)}`);
  }
}

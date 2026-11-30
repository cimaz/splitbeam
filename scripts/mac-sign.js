#!/usr/bin/env node
// electron-builder afterPack hook: ad-hoc code sign the macOS .app bundle.
//
// Why: electron-builder repacks Electron's prebuilt app (renames the executable, rewrites
// Info.plist, adds app.asar), which invalidates the signature the Electron download came with.
// On Apple Silicon the kernel refuses to run a binary with a broken or missing signature, so
// macOS reports the app as "damaged" and offers to move it to the Trash. An ad-hoc signature
// ("-": no certificate and no Apple Developer account needed) makes the app launchable again.
// It is not notarised, so Gatekeeper still asks the user to confirm the first launch.
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const LOADABLE_BINARIES = new Set(['.node', '.dylib', '.so']);
const NESTED_BUNDLES = new Set(['.app', '.framework']);
const ARCH_NAMES = ['ia32', 'x64', 'armv7l', 'arm64', 'universal'];

// Nested bundles and loadable binaries, deepest first: codesign requires the code inside a
// bundle to be signed before the bundle itself.
function collectTargets(dir, found = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const ext = path.extname(entry.name);
    if (entry.isDirectory()) {
      collectTargets(full, found);
      if (NESTED_BUNDLES.has(ext)) found.push(full);
    } else if (entry.isFile() && LOADABLE_BINARIES.has(ext)) {
      found.push(full);
    }
  }
  return found;
}

exports.default = async function macSign(context) {
  if (context.electronPlatformName !== 'darwin') return;

  const appName = `${context.packager.appInfo.productFilename}.app`;
  const appPath = path.join(context.appOutDir, appName);
  const arch = ARCH_NAMES[context.arch] || `arch ${context.arch}`;
  const targets = [...collectTargets(path.join(appPath, 'Contents')), appPath];

  console.log(`  • ad-hoc signing ${appName} (${arch}): ${targets.length} items`);
  for (const target of targets) {
    try {
      execFileSync('codesign', ['--force', '--sign', '-', '--timestamp=none', target], {
        stdio: ['ignore', 'ignore', 'pipe'],
      });
    } catch (err) {
      const details = String(err.stderr || '').trim();
      throw new Error(
        `codesign failed for ${path.relative(context.appOutDir, target)}: ${details || err.message}`,
      );
    }
  }

  // Fails the build rather than shipping a bundle macOS would reject.
  execFileSync('codesign', ['--verify', '--deep', '--strict', appPath], { stdio: 'inherit' });
};

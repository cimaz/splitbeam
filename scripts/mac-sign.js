#!/usr/bin/env node
// electron-builder afterPack hook: ad-hoc code sign the macOS .app bundle.
//
// Why: electron-builder repacks Electron's prebuilt app (renames the executable, rewrites
// Info.plist, adds app.asar), which invalidates the signature the Electron download came with.
// On Apple Silicon the kernel refuses to run a binary with a broken or missing signature, so
// macOS reports the app as "damaged" and offers to move it to the Trash. An ad-hoc signature
// ("-": no certificate and no Apple Developer account needed) makes the app launchable again.
// It is not notarised, so Gatekeeper still asks the user to confirm the first launch.
//
// Signing is left to `codesign --deep`, which walks the bundle from the inside out. Doing that
// walk by hand is deceptively hard: a framework's Versions/A directory is itself a bundle, so
// signing Versions/A/Electron Framework validates Versions/A/Helpers as its subcomponents and
// fails unless those were signed first. `--deep` is discouraged for distribution signing only
// because it cannot apply per-binary entitlements, which an ad-hoc signature does not use.
'use strict';

const path = require('path');
const { spawnSync } = require('child_process');

const ARCH_NAMES = ['ia32', 'x64', 'armv7l', 'arm64', 'universal'];

// codesign writes its diagnostics to stderr even when it succeeds, so both streams are captured.
function codesign(args, description) {
  const result = spawnSync('codesign', args, { encoding: 'utf8' });
  const output = [result.stdout, result.stderr].map((s) => String(s || '').trim()).filter(Boolean);
  if (result.error) throw new Error(`${description} failed: ${result.error.message}`);
  if (result.status !== 0) {
    throw new Error(`${description} failed:\n${output.join('\n') || `exit code ${result.status}`}`);
  }
  return output.join('\n');
}

exports.default = async function macSign(context) {
  if (context.electronPlatformName !== 'darwin') return;

  const appName = `${context.packager.appInfo.productFilename}.app`;
  const appPath = path.join(context.appOutDir, appName);
  const arch = ARCH_NAMES[context.arch] || `arch ${context.arch}`;

  console.log(`  • ad-hoc signing ${appName} (${arch})`);
  codesign(['--force', '--deep', '--sign', '-', '--timestamp=none', appPath], 'ad-hoc signing');

  // Fails the build rather than shipping a bundle macOS would refuse to launch.
  codesign(['--verify', '--deep', '--strict', appPath], 'signature verification');
  const info = codesign(['--display', '--verbose=2', appPath], 'reading the signature');
  const signature = (info.match(/^Signature=(.*)$/m) || [])[1] || 'unknown';
  console.log(`  • ${appName} (${arch}) verified, signature: ${signature}`);
};

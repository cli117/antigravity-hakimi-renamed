'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const asarEngine = require(path.join(ROOT, 'payload', 'dist', 'asar-engine.js'));
const regionUnlock = require(path.join(ROOT, 'payload', 'dist', 'meter-region-unlock.js'));
const cliUnlock = require(path.join(ROOT, 'payload', 'dist', 'meter-cli-unlock.js'));
const modular = require(path.join(ROOT, 'payload', 'dist', 'modular-installer.js'));
const modulesConfig = require(path.join(ROOT, 'payload', 'dist', 'modules-config.js'));
const builder = require(path.join(ROOT, 'payload', 'dist', 'hajimi-builder.js'));
const collector = require(path.join(ROOT, 'payload', 'dist', 'meter-collector.js'));
const coldHelper = require(path.join(ROOT, 'payload', 'dist', 'meter-account-cold-helper.js'));
const upgradeHelper = require(path.join(ROOT, 'payload', 'dist', 'hajimi-upgrade-helper.js'));
const { runDoctor } = require(path.join(ROOT, 'scripts', 'doctor.js'));
const { packHajimiAsar } = require(path.join(ROOT, 'scripts', 'pack-hajimi-asar.js'));

test('macOS bundle metadata localizes the staged application name and preserves upstream strings', { skip: process.platform !== 'darwin' }, (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hajimi-app-name-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const app = path.join(tmp, 'temporary-build-name.app');
  const contents = path.join(app, 'Contents');
  const resources = path.join(contents, 'Resources');
  const regional = path.join(resources, 'zh_CN.lproj', 'InfoPlist.strings');
  fs.mkdirSync(path.dirname(regional), { recursive: true });
  fs.writeFileSync(regional, '\uFEFF"NSCameraUsageDescription" = "保留原有权限说明";\n"CFBundleName" = "Antigravity";', 'utf16le');
  const readPlist = (file) => JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', file], { encoding: 'utf8' }));
  const plist = path.join(contents, 'Info.plist');
  fs.writeFileSync(plist, '<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIconName</key><string>OriginalIcon</string></dict></plist>');
  const asarHash = 'a'.repeat(64);
  const args = [path.join(ROOT, 'payload/dist/hajimi-builder.js'), 'update-app-info', '--app', app, '--asar-hash', asarHash, '--custom-icon'];
  execFileSync(process.execPath, args);
  execFileSync(process.execPath, args);

  const info = readPlist(plist);
  assert.equal(info.CFBundleDisplayName, 'hajimi');
  assert.equal(info.CFBundleName, 'Hajimi');
  assert.equal(info.CFBundleExecutable, 'Hajimi');
  assert.equal(info.LSHasLocalizedDisplayName, true);
  assert.equal(info.CFBundleIconName, undefined);
  assert.equal(info.ElectronAsarIntegrity['Resources/app.asar'].hash, asarHash);
  assert.deepEqual(info.CFBundleURLTypes.map((entry) => entry.CFBundleURLSchemes), [['hajimi']]);
  for (const [locale, expected] of [['en', 'Hajimi'], ['zh-Hans', '哈基米'], ['zh-Hant', '哈基米'], ['zh_CN', '哈基米']]) {
    const strings = readPlist(path.join(resources, locale + '.lproj', 'InfoPlist.strings'));
    assert.equal(strings.CFBundleDisplayName, expected);
    assert.equal(strings.CFBundleName, expected);
  }
  assert.equal(readPlist(regional).NSCameraUsageDescription, '保留原有权限说明');
});

function encodeArm64AdrpAdd(rd, pcVA, targetVA) {
  const pcPage = Math.floor(pcVA / 4096) * 4096;
  const tgtPage = Math.floor(targetVA / 4096) * 4096;
  const imm21 = ((tgtPage - pcPage) / 4096) & 0x1fffff;
  const adrp = (0x90000000 | ((imm21 & 3) << 29) | (((imm21 >>> 2) & 0x7ffff) << 5) | (rd & 31)) >>> 0;
  const add = (0x91000000 | (((targetVA - tgtPage) & 0xfff) << 10) | ((rd & 31) << 5) | (rd & 31)) >>> 0;
  return [adrp, add];
}

function buildSyntheticMachOHomeDirFixture() {
  const buf = Buffer.alloc(0x8000, 0);
  const textOff = 0x1000;
  const textVA = 0x100001000;
  const segVA = 0x100000000;
  const segFileSize = 0x7800;

  // Mach-O 64-bit ARM64 header + __TEXT segment + __text section
  buf.writeUInt32LE(0xfeedfacf, 0);
  buf.writeUInt32LE(0x0100000c, 4);
  buf.writeUInt32LE(2, 12);
  buf.writeUInt32LE(1, 16);
  buf.writeUInt32LE(152, 20);

  buf.writeUInt32LE(0x19, 32); // LC_SEGMENT_64
  buf.writeUInt32LE(152, 36);
  buf.write('__TEXT\0', 40, 'ascii');
  buf.writeBigUInt64LE(BigInt(segVA), 56);
  buf.writeBigUInt64LE(BigInt(segFileSize), 64);
  buf.writeBigUInt64LE(0n, 72);
  buf.writeBigUInt64LE(BigInt(segFileSize), 80);
  buf.writeUInt32LE(1, 96); // nsects

  const sectOff = 104;
  buf.write('__text\0', sectOff, 'ascii');
  buf.write('__TEXT\0', sectOff + 16, 'ascii');
  buf.writeBigUInt64LE(BigInt(textVA), sectOff + 32);
  buf.writeBigUInt64LE(0x1000n, sectOff + 40);
  buf.writeUInt32LE(textOff, sectOff + 48);

  // Rodata strings
  const offsets = {
    core: 0x5000,            // ".gemini"
    slashSlash: 0x5020,      // "/.gemini/"
    bslashBslash: 0x5040,    // "\\.gemini\\"
    slash: 0x5060,           // "/.gemini"
    bslash: 0x5080,          // "\\.gemini"
    baseConfig: 0x50a0,      // "/.gemini/config/"
    cliSettings: 0x50d0,     // "/.gemini/antigravity-cli/settings.json"
    decoyConfig: 0x5110,     // "/.config/autostart/" (MUST NOT be touched)
    decoyBashrc: 0x5140,     // ".bashrc" (MUST NOT be touched)
  };
  buf.write('0.0.0.0', offsets.core - 7, 'ascii');
  buf.write('.gemini', offsets.core, 'ascii');
  buf.write('.%s.tmp', offsets.core + 7, 'ascii');
  buf.write('/.gemini/', offsets.slashSlash, 'ascii');
  buf.write('\\.gemini\\', offsets.bslashBslash, 'ascii');
  buf.write('/.gemini', offsets.slash, 'ascii');
  buf.write('\\.gemini', offsets.bslash, 'ascii');
  buf.write('/.gemini/config/', offsets.baseConfig, 'ascii');
  buf.write('/.gemini/antigravity-cli/settings.json', offsets.cliSettings, 'ascii');
  buf.write('/.config/autostart/', offsets.decoyConfig, 'ascii');
  buf.write('.bashrc', offsets.decoyBashrc, 'ascii');

  const emitRefs = (entryOff, roOffsets) => {
    let curOff = textOff + entryOff;
    let curVA = textVA + entryOff;
    for (let i = 0; i < roOffsets.length; i++) {
      const targetVA = segVA + roOffsets[i];
      const [adrpW, addW] = encodeArm64AdrpAdd(i % 8, curVA, targetVA);
      buf.writeUInt32LE(adrpW, curOff);
      buf.writeUInt32LE(addW, curOff + 4);
      curOff += 8;
      curVA += 8;
    }
    buf.writeUInt32LE(0xd65f03c0, curOff); // ret
  };

  const funcs = [
    { eo: 0x000, name: 'google3/third_party/oneharness/internal/fs/local/local.init', refs: [offsets.core] },
    { eo: 0x040, name: 'google3/third_party/jetski/language_server/code_assist_client/codeassistclient.NewFileTokenStorage', refs: [offsets.core] },
    { eo: 0x080, name: 'google3/third_party/jetski/language_server/code_assist_client/codeassistclient.DefaultKeyringMarkerPath', refs: [offsets.core] },
    { eo: 0x0c0, name: 'google3/third_party/jetski/language_server/sdk_executor/sdk_executor.getStandalonePythonDir', refs: [offsets.core] },
    { eo: 0x100, name: 'google3/third_party/jetski/cortex/autorun/autorun.extractGeminiParentHome', refs: [offsets.slashSlash, offsets.bslashBslash, offsets.slash, offsets.bslash] },
    { eo: 0x160, name: 'google3/third_party/jetski/cortex/policyguardian/product/jetski_nonauto/policy.namesGeminiDir', refs: [offsets.slash] },
    { eo: 0x1a0, name: 'google3/third_party/jetski/cortex/policyguardian/profiles/profiles.defaultProfile', refs: [offsets.slashSlash, offsets.cliSettings] },
    { eo: 0x200, name: 'google3/third_party/jetski/cortex/policyguardian/profiles/profiles.baseProfile', refs: [offsets.baseConfig, offsets.decoyConfig, offsets.decoyBashrc] },
  ];
  for (const fn of funcs) emitRefs(fn.eo, fn.refs);

  // .gopclntab at 0x3000
  const pclnBase = 0x3000;
  const fnOff = 0x100;
  const ftOff = 0x800;
  Buffer.from([0xf1, 0xff, 0xff, 0xff, 0x00, 0x00, 0x04, 0x08]).copy(buf, pclnBase);
  buf.writeBigUInt64LE(BigInt(funcs.length), pclnBase + 8);
  buf.writeBigUInt64LE(BigInt(textVA), pclnBase + 24);
  buf.writeBigUInt64LE(BigInt(fnOff), pclnBase + 32);
  buf.writeBigUInt64LE(BigInt(ftOff), pclnBase + 64);

  const fnStart = pclnBase + fnOff;
  const ft = pclnBase + ftOff;
  const recBase = (funcs.length + 1) * 8 + 16;
  let nc = 0;
  for (let i = 0; i < funcs.length; i++) {
    const nb = Buffer.from(`${funcs[i].name}\0`, 'ascii');
    nb.copy(buf, fnStart + nc);
    const fo = recBase + i * 8;
    buf.writeUInt32LE(funcs[i].eo, ft + i * 8);
    buf.writeUInt32LE(fo, ft + i * 8 + 4);
    buf.writeUInt32LE(funcs[i].eo, ft + fo);
    buf.writeInt32LE(nc, ft + fo + 4);
    nc += nb.length;
  }
  buf.writeUInt32LE(0x280, ft + funcs.length * 8);

  return { buf, offsets };
}

test('homeDirName defaults to .hajimi, validates exact 7-byte dotdir, and inherits from build meta', () => {
  assert.equal(asarEngine.DEFAULT_HOME_DIR_NAME, '.hajimi');
  assert.equal(asarEngine.normalizeHomeDirName(undefined), '.hajimi');
  assert.equal(asarEngine.normalizeHomeDirName(''), '.hajimi');
  assert.equal(asarEngine.normalizeHomeDirName('.hajimi'), '.hajimi');
  assert.equal(asarEngine.normalizeHomeDirName('.gemini'), '.gemini');
  assert.equal(asarEngine.normalizeHomeDirName('.my_ag1'), '.my_ag1');

  for (const bad of ['.codex', '.antigravity', 'hajimi1', '../evil', '.ha/imi', '.ha imi']) {
    assert.throws(() => asarEngine.normalizeHomeDirName(bad), /无效数据根目录名/);
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hajimi-homedir-meta-'));
  try {
    const appDir = path.join(tmp, 'hajimi.app');
    builder.writeBuildMeta(appDir, { antigravityVersion: '2.35.0', homeDirName: '.myhome' });
    const meta = builder.readInstalledBuildMeta(appDir);
    assert.equal(meta.homeDirName, '.myhome');
    assert.equal(asarEngine.resolveHomeDirName({ appPath: appDir, env: {} }), '.myhome');
    assert.equal(
      asarEngine.resolveHomeDirName({ appPath: appDir, env: { HAJIMI_HOME_DIR_NAME: '.gemini' } }),
      '.gemini'
    );
    assert.equal(
      asarEngine.resolveHomeDirName({ appPath: appDir, homeDirName: '.hajimi', env: { HAJIMI_HOME_DIR_NAME: '.gemini' } }),
      '.hajimi'
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('applyHomeDirPatch patches core + sandbox sites, preserves decoys, supports round-trip & blocks official app', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hajimi-homedir-bin-'));
  try {
    const { buf, offsets } = buildSyntheticMachOHomeDirFixture();
    const binPath = path.join(tmp, 'hajimi.app', 'Contents', 'Resources', 'bin', 'language_server');
    fs.mkdirSync(path.dirname(binPath), { recursive: true });
    fs.writeFileSync(binPath, buf);

    const pre = regionUnlock.analyzeHomeDirPatch(binPath);
    assert.equal(pre.ok, true);
    assert.equal(pre.status, 'unpatched');
    assert.equal(pre.targetName, '.hajimi');
    assert.equal(pre.currentName, '.gemini');
    assert.equal(pre.coreSiteCount, 1);
    assert.equal(pre.sandboxSiteCount, 6);

    const applied = regionUnlock.applyHomeDirPatch(binPath);
    assert.equal(applied.ok, true);
    assert.equal(applied.status, 'patched');
    assert.equal(applied.alreadyPatched, false);
    assert.equal(applied.changedCount, 7);

    const after = fs.readFileSync(binPath);
    assert.equal(after.subarray(offsets.core - 7, offsets.core + 14).toString('ascii'), '0.0.0.0.hajimi.%s.tmp');
    assert.equal(after.subarray(offsets.slashSlash, offsets.slashSlash + 9).toString('ascii'), '/.hajimi/');
    assert.equal(after.subarray(offsets.bslashBslash, offsets.bslashBslash + 9).toString('ascii'), '\\.hajimi\\');
    assert.equal(after.subarray(offsets.slash, offsets.slash + 8).toString('ascii'), '/.hajimi');
    assert.equal(after.subarray(offsets.bslash, offsets.bslash + 8).toString('ascii'), '\\.hajimi');
    assert.equal(after.subarray(offsets.baseConfig, offsets.baseConfig + 16).toString('ascii'), '/.hajimi/config/');
    assert.equal(
      after.subarray(offsets.cliSettings, offsets.cliSettings + 38).toString('ascii'),
      '/.hajimi/antigravity-cli/settings.json'
    );
    // Unrelated dotfiles in profiles.baseProfile MUST stay untouched
    assert.equal(after.subarray(offsets.decoyConfig, offsets.decoyConfig + 19).toString('ascii'), '/.config/autostart/');
    assert.equal(after.subarray(offsets.decoyBashrc, offsets.decoyBashrc + 7).toString('ascii'), '.bashrc');

    // Idempotent re-apply
    const again = regionUnlock.applyHomeDirPatch(binPath);
    assert.equal(again.ok, true);
    assert.equal(again.alreadyPatched, true);
    assert.equal(again.changedCount, 0);

    // Re-patch to custom 7-byte name and back to .gemini
    const custom = regionUnlock.applyHomeDirPatch(binPath, { homeDirName: '.myhome' });
    assert.equal(custom.ok, true);
    assert.equal(custom.status, 'patched');
    assert.equal(custom.changedCount, 7);
    assert.equal(fs.readFileSync(binPath).subarray(offsets.core, offsets.core + 7).toString('ascii'), '.myhome');

    const revert = regionUnlock.applyHomeDirPatch(binPath, { homeDirName: '.gemini' });
    assert.equal(revert.ok, true);
    assert.equal(revert.status, 'patched');
    assert.equal(revert.changedCount, 7);
    assert.deepEqual(fs.readFileSync(binPath), buf);

    // Official bundle guard
    assert.throws(
      () => regionUnlock.applyHomeDirPatch('/Applications/Antigravity.app/Contents/Resources/bin/language_server'),
      /Refusing to apply home-dir patch official Antigravity\.app/
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('packHajimiAsar patches dist/paths.js and dist/languageServer.js for .hajimi, custom homeDir, and .gemini opt-out', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hajimi-homedir-asar-'));
  try {
    const srcRoot = path.join(tmp, 'src');
    fs.mkdirSync(path.join(srcRoot, 'dist', 'remote'), { recursive: true });
    fs.writeFileSync(path.join(srcRoot, 'package.json'), JSON.stringify({ name: 'antigravity', version: '2.35.0' }));
    fs.writeFileSync(
      path.join(srcRoot, 'dist', 'utils.js'),
      [
        'function setupNodeWrapper(env) { return env; }',
        'function createWindow(url) {',
        '    void win.loadURL(url);',
        '    if (wins.length > 0) {',
        '        wins[0].focus();',
        '    }',
        '    if (port) {',
        '        createWindow(`${constants_1.WINDOW_ORIGIN}:${port}/`);',
        '    }',
        '}',
      ].join('\n')
    );
    fs.writeFileSync(path.join(srcRoot, 'dist', 'preload.js'), 'const electron_1 = require("electron");\n');
    fs.writeFileSync(
      path.join(srcRoot, 'dist', 'paths.js'),
      [
        'const path_1 = { default: require("path") };',
        'const os_1 = { default: require("os") };',
        'function getAppDataDirName() { return "antigravity"; }',
        "function getAppDataDir() { return path_1.default.join(os_1.default.homedir(), '.gemini', getAppDataDirName()); }",
        "function getSettingsPbPath() { return path_1.default.join(os_1.default.homedir(), '.gemini', 'config', 'config.json'); }",
        "exports.IDE_OLD_DATA_DIR = path_1.default.join(os_1.default.homedir(), '.gemini', 'antigravity');",
      ].join('\n')
    );
    fs.writeFileSync(
      path.join(srcRoot, 'dist', 'languageServer.js'),
      [
        'function startLanguageServer() {',
        '    const args = ["--standalone"];',
        '    let spawnCmd = exports.LS_BINARY;',
        '    return { spawnCmd, args };',
        '}',
      ].join('\n')
    );
    const origRemoteArgs = 'exports.buildRemoteLsArgs = () => ["--app_data_dir", "antigravity"];\n';
    fs.writeFileSync(path.join(srcRoot, 'dist', 'remote', 'remoteLsArgs.js'), origRemoteArgs);

    const srcAsar = path.join(tmp, 'orig.asar');
    asarEngine.builtinAsar.createPackageWithOptions(srcRoot, srcAsar, { skipUnpackedWrite: true });

    // 1. Default (.hajimi)
    const destDefault = path.join(tmp, 'hajimi-default.asar');
    const resDefault = packHajimiAsar({ srcAsar, destAsar: destDefault, skipConfig: true });
    assert.equal(resDefault.ok, true);
    assert.equal(resDefault.homeDirName, '.hajimi');
    assert.equal(resDefault.inspect.homeDirSupported, true);
    assert.equal(resDefault.inspect.homeDirReady, true);
    assert.equal(resDefault.inspect.homeDirName, '.hajimi');

    const pathsDefault = asarEngine.builtinAsar.extractFile(destDefault, 'dist/paths.js').toString('utf8');
    const lsDefault = asarEngine.builtinAsar.extractFile(destDefault, 'dist/languageServer.js').toString('utf8');
    const remoteDefault = asarEngine.builtinAsar.extractFile(destDefault, 'dist/remote/remoteLsArgs.js').toString('utf8');
    assert.equal(pathsDefault.includes('.gemini'), false);
    assert.equal(pathsDefault.includes('".hajimi"'), true);
    assert.equal(lsDefault.includes(`args.push('--gemini_dir', ".hajimi");`), true);
    assert.equal(remoteDefault, origRemoteArgs, 'Remote SSH args must stay untouched');
    assert.equal(modular.cleanPathsHomeDirSource(pathsDefault).includes("'.gemini'"), true);
    assert.equal(modular.cleanLanguageServerHomeDirSource(lsDefault).includes('--gemini_dir'), false);

    // 2. Explicit custom 7-byte dir (.myhome)
    const destCustom = path.join(tmp, 'hajimi-custom.asar');
    const resCustom = packHajimiAsar({ srcAsar, destAsar: destCustom, homeDirName: '.myhome', skipConfig: true });
    assert.equal(resCustom.homeDirName, '.myhome');
    assert.equal(resCustom.inspect.homeDirName, '.myhome');
    assert.equal(resCustom.inspect.homeDirReady, true);

    // 3. Explicit .gemini opt-out
    const destGemini = path.join(tmp, 'hajimi-gemini.asar');
    const resGemini = packHajimiAsar({ srcAsar, destAsar: destGemini, homeDirName: '.gemini', skipConfig: true });
    assert.equal(resGemini.homeDirName, '.gemini');
    assert.equal(resGemini.inspect.homeDirName, '.gemini');
    assert.equal(resGemini.inspect.homeDirReady, true);
    const lsGemini = asarEngine.builtinAsar.extractFile(destGemini, 'dist/languageServer.js').toString('utf8');
    assert.equal(lsGemini.includes('--gemini_dir'), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('runtime collector, cold-helper, and build-hajimi.sh validate & default to .hajimi', () => {
  const prevAgDir = process.env.AG_DIR;
  const prevHomeDir = process.env.HAJIMI_HOME_DIR_NAME;
  delete process.env.AG_DIR;
  delete process.env.HAJIMI_HOME_DIR_NAME;
  try {
    assert.ok(
      collector.getPricingLedgerPath().includes(`${path.sep}.hajimi${path.sep}antigravity${path.sep}`),
      `expected .hajimi ledger path, got ${collector.getPricingLedgerPath()}`
    );
    assert.ok(
      collector.getCustomPlanPath().includes(`${path.sep}.hajimi${path.sep}antigravity${path.sep}`),
      `expected .hajimi custom plan path, got ${collector.getCustomPlanPath()}`
    );
    assert.equal(
      coldHelper.getDefaultAgDir({}, '/tmp/fake-home'),
      path.join('/tmp/fake-home', '.hajimi', 'antigravity')
    );
    assert.equal(
      coldHelper.getDefaultAgDir({ HAJIMI_HOME_DIR_NAME: '.gemini' }, '/tmp/fake-home'),
      path.join('/tmp/fake-home', '.gemini', 'antigravity')
    );
  } finally {
    if (prevAgDir === undefined) delete process.env.AG_DIR;
    else process.env.AG_DIR = prevAgDir;
    if (prevHomeDir === undefined) delete process.env.HAJIMI_HOME_DIR_NAME;
    else process.env.HAJIMI_HOME_DIR_NAME = prevHomeDir;
  }

  // build-hajimi.sh rejects invalid --home-dir early with exit code 2
  const badRes = spawnSync('bash', [path.join(ROOT, 'build-hajimi.sh'), '--home-dir', '.codex', '--stage-only'], {
    encoding: 'utf8',
  });
  assert.equal(badRes.status, 2);
  assert.match(badRes.stderr, /无效 --home-dir/);
});

test('CLI apply fails closed when local.init anchor is missing for .hajimi, while allowing explicit .gemini', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hajimi-cli-failclosed-'));
  try {
    // Minimal Mach-O fixture with ValidateAndOnboardAccount ONLY (missing local.init)
    const buf = Buffer.alloc(0x4000, 0);
    const textOff = 0x1000;
    const textVA = 0x100000000n;
    buf.writeUInt32LE(0xfeedfacf, 0);
    buf.writeUInt32LE(0x0100000c, 4);
    buf.writeUInt32LE(2, 12);
    buf.writeUInt32LE(1, 16);
    buf.writeUInt32LE(152, 20);
    buf.writeUInt32LE(0x19, 32);
    buf.writeUInt32LE(152, 36);
    buf.write('__TEXT\0', 40, 'ascii');
    buf.writeUInt32LE(1, 96);
    buf.write('__text\0', 104, 'ascii');
    buf.write('__TEXT\0', 120, 'ascii');
    buf.writeBigUInt64LE(textVA, 136);
    buf.writeBigUInt64LE(0x1000n, 144);
    buf.writeUInt32LE(textOff, 152);

    const encBCond = (c, f, t) => (0x54000000 | ((((t - f) / 4) & 0x7ffff) << 5) | (c & 0xf)) >>> 0;
    const fnStart = textOff + 0x100;
    buf.writeUInt32LE(0x528e4cc9, fnStart + 4);
    const T2 = fnStart + 0x40;
    const p2 = T2 + 0x0c;
    const tail2 = p2 + 0x14;
    buf.writeUInt32LE(encBCond(0x0a, T2, tail2 + 0x20), T2);
    buf.writeUInt32LE(0xf100251f, p2);
    buf.writeUInt32LE(encBCond(0x01, p2 + 4, T2), p2 + 4);
    buf.writeUInt32LE(encBCond(0x01, p2 + 8, T2), p2 + 8);
    buf.writeUInt32LE(0x7101c95f, p2 + 0x0c);
    buf.writeUInt32LE(encBCond(0x01, p2 + 0x10, T2), p2 + 0x10);

    const pcln = 0x2000;
    Buffer.from([0xf1, 0xff, 0xff, 0xff, 0x00, 0x00, 0x04, 0x08]).copy(buf, pcln);
    buf.writeBigUInt64LE(1n, pcln + 8);
    buf.writeBigUInt64LE(textVA, pcln + 24);
    buf.writeBigUInt64LE(0x100n, pcln + 32);
    buf.writeBigUInt64LE(0x400n, pcln + 64);
    buf.write('authclient.ValidateAndOnboardAccount\0', pcln + 0x100, 'ascii');
    buf.writeUInt32LE(0x100, pcln + 0x400);
    buf.writeUInt32LE(32, pcln + 0x404);
    buf.writeUInt32LE(0x400, pcln + 0x408);
    buf.writeUInt32LE(0x100, pcln + 0x400 + 32);
    buf.writeInt32LE(0, pcln + 0x400 + 36);

    const cliBin = path.join(tmp, 'agy');
    fs.writeFileSync(cliBin, buf, { mode: 0o755 });

    // Default (.hajimi) fails closed without touching disk
    const failRes = cliUnlock.applyAgyCliUnlock({
      binaryPath: cliBin,
      homeDir: path.join(tmp, 'h'),
      stateDir: path.join(tmp, 's'),
      skipBackup: true,
      skipCodesign: true,
    });
    assert.equal(failRes.ok, false);
    assert.equal(failRes.code, 'HOME_DIR_SYMBOL_NOT_FOUND');
    assert.deepEqual(fs.readFileSync(cliBin), buf);

    // Explicit .gemini still succeeds for region unlock
    const okRes = cliUnlock.applyAgyCliUnlock({
      binaryPath: cliBin,
      homeDirName: '.gemini',
      homeDir: path.join(tmp, 'h'),
      stateDir: path.join(tmp, 's'),
      skipBackup: true,
      skipCodesign: true,
    });
    assert.equal(okRes.ok, true, okRes.error);
    assert.deepEqual(okRes.patchedHooks, ['ValidateAndOnboardAccount']);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('coexistence isolation: dist/main.js userData & protocol injection, Info.plist Bundle ID, helper defaults, and doctor check', () => {
  const vm = require('vm');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hajimi-coexist-'));
  try {
    // 1. Default userDataDir across all runtime & standalone helpers
    const fakeHome = '/tmp/hajimi-fake-home';
    assert.equal(
      asarEngine.getDefaultUserDataDir('darwin', {}, fakeHome),
      path.join(fakeHome, 'Library', 'Application Support', 'Hajimi')
    );
    assert.equal(
      asarEngine.getDefaultUserDataDir('darwin', { HAJIMI_USER_DATA_DIR: '/tmp/custom-ud' }, fakeHome),
      path.resolve('/tmp/custom-ud')
    );
    assert.equal(
      upgradeHelper.getDefaultUserDataDir('darwin', {}, fakeHome),
      path.join(fakeHome, 'Library', 'Application Support', 'Hajimi')
    );
    assert.equal(
      coldHelper.getDefaultUserDataDir('darwin', {}, fakeHome),
      path.join(fakeHome, 'Library', 'Application Support', 'Hajimi')
    );
    assert.equal(
      upgradeHelper.getDefaultUserDataDir('darwin', { HAJIMI_USER_DATA_DIR: '/tmp/custom-ud' }, fakeHome),
      path.resolve('/tmp/custom-ud')
    );
    assert.equal(
      coldHelper.getDefaultUserDataDir('darwin', { HAJIMI_USER_DATA_DIR: '/tmp/custom-ud' }, fakeHome),
      path.resolve('/tmp/custom-ud')
    );

    const prevUd = process.env.HAJIMI_USER_DATA_DIR;
    try {
      delete process.env.HAJIMI_USER_DATA_DIR;
      assert.ok(
        modulesConfig.getDefaultUserDataDir().endsWith(`${path.sep}Hajimi`),
        `expected Hajimi userDataDir, got ${modulesConfig.getDefaultUserDataDir()}`
      );
      process.env.HAJIMI_USER_DATA_DIR = '/tmp/override-modcfg-ud';
      assert.equal(modulesConfig.getDefaultUserDataDir(), path.resolve('/tmp/override-modcfg-ud'));
    } finally {
      if (prevUd === undefined) delete process.env.HAJIMI_USER_DATA_DIR;
      else process.env.HAJIMI_USER_DATA_DIR = prevUd;
    }

    // 2. dist/main.js injection: setPath("userData") before requestSingleInstanceLock, protocol rewrite, idempotent & reversible
    const sampleMain = [
      '"use strict";',
      'const electron_1 = require("electron");',
      'const gotTheLock = electron_1.app.requestSingleInstanceLock();',
      'const PROTOCOL = (0, signInReturn_1.protocolSchemeFor)(electron_1.app.getName());',
      'electron_1.app.setAsDefaultProtocolClient(PROTOCOL);',
    ].join('\n');

    const injectedMain = modular.injectMainUserDataSource(sampleMain);
    assert.equal(modular.injectMainUserDataSource(injectedMain), injectedMain, 'injectMainUserDataSource must be idempotent');
    assert.equal(modular.cleanMainUserDataSource(injectedMain), sampleMain, 'cleanMainUserDataSource must restore original verbatim');
    assert.ok(
      injectedMain.indexOf('electron_1.app.setPath("userData"') < injectedMain.indexOf('requestSingleInstanceLock'),
      'setPath("userData") must execute before requestSingleInstanceLock()'
    );

    // Execute injected main.js snippet in VM to confirm runtime call order and values
    const events = [];
    const mockElectron = {
      app: {
        getPath: (k) => (k === 'appData' ? '/Users/tester/Library/Application Support' : ''),
        setPath: (k, v) => events.push(['setPath', k, v]),
        setAppLogsPath: (v) => events.push(['setAppLogsPath', v]),
        requestSingleInstanceLock: () => {
          events.push(['requestSingleInstanceLock']);
          return true;
        },
        getName: () => 'Antigravity',
        setAsDefaultProtocolClient: (proto) => events.push(['setAsDefaultProtocolClient', proto]),
      },
    };
    vm.runInNewContext(injectedMain, {
      require: (id) => (id === 'electron' ? mockElectron : require(id)),
      process: { env: {} },
      signInReturn_1: { protocolSchemeFor: () => 'antigravity' },
    });
    assert.deepEqual(events, [
      ['setPath', 'userData', '/Users/tester/Library/Application Support/Hajimi'],
      ['setAppLogsPath', '/Users/tester/Library/Application Support/Hajimi/logs'],
      ['requestSingleInstanceLock'],
      ['setAsDefaultProtocolClient', 'hajimi'],
    ]);

    // 3. packHajimiAsar + updateInfoPlistIntegrity + rebrandMainExecutable + doctor hajimi_coexistence check
    const srcRoot = path.join(tmp, 'src');
    fs.mkdirSync(path.join(srcRoot, 'dist'), { recursive: true });
    fs.writeFileSync(
      path.join(srcRoot, 'package.json'),
      JSON.stringify({
        name: 'antigravity',
        productName: 'Antigravity',
        version: '2.35.2',
        description: 'Antigravity - Agentic Desktop Application',
      })
    );
    fs.writeFileSync(
      path.join(srcRoot, 'dist', 'utils.js'),
      [
        'function setupNodeWrapper(env) { return env; }',
        'function createWindow(url) {',
        '    void win.loadURL(url);',
        '    if (wins.length > 0) {',
        '        wins[0].focus();',
        '    }',
        '    if (port) {',
        '        createWindow(`${constants_1.WINDOW_ORIGIN}:${port}/`);',
        '    }',
        '}',
      ].join('\n')
    );
    fs.writeFileSync(path.join(srcRoot, 'dist', 'preload.js'), 'const electron_1 = require("electron");\n');
    fs.writeFileSync(path.join(srcRoot, 'dist', 'main.js'), sampleMain);

    const srcAsar = path.join(tmp, 'orig.asar');
    asarEngine.builtinAsar.createPackageWithOptions(srcRoot, srcAsar, { skipUnpackedWrite: true });

    const appDir = path.join(tmp, 'hajimi.app');
    const destAsar = path.join(appDir, 'Contents', 'Resources', 'app.asar');
    const packRes = packHajimiAsar({ srcAsar, destAsar, skipConfig: true });
    assert.equal(packRes.ok, true);
    assert.equal(packRes.inspect.userDataSupported, true);
    assert.equal(packRes.inspect.userDataReady, true);
    assert.equal(packRes.inspect.userDataDirName, 'Hajimi');
    assert.equal(packRes.inspect.protocolScheme, 'hajimi');
    assert.equal(packRes.inspect.packageDescription, asarEngine.DEFAULT_APP_DESCRIPTION);

    const packedPkg = JSON.parse(asarEngine.builtinAsar.extractFile(destAsar, 'package.json').toString('utf8'));
    assert.equal(packedPkg.name, 'antigravity');
    assert.equal(packedPkg.productName, 'Antigravity');
    assert.equal(packedPkg.description, asarEngine.DEFAULT_APP_DESCRIPTION);

    const basePlist = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
      '<plist version="1.0"><dict>',
      '  <key>CFBundleIdentifier</key><string>com.google.antigravity</string>',
      '  <key>CFBundleName</key><string>Antigravity</string>',
      '  <key>CFBundleDisplayName</key><string>Antigravity</string>',
      '  <key>CFBundleExecutable</key><string>Antigravity</string>',
      '  <key>CFBundleShortVersionString</key><string>2.35.2</string>',
      '  <key>CFBundleURLTypes</key><array><dict>',
      '    <key>CFBundleTypeRole</key><string>Editor</string>',
      '    <key>CFBundleURLName</key><string>Antigravity</string>',
      '    <key>CFBundleURLSchemes</key><array><string>antigravity</string></array>',
      '  </dict></array>',
      '</dict></plist>',
    ].join('\n');

    // Test both XML fallback and native plutil path
    const xmlPlistPath = path.join(tmp, 'xml-fallback-Info.plist');
    fs.writeFileSync(xmlPlistPath, basePlist, 'utf8');
    builder.updateInfoPlistIntegrity(xmlPlistPath, packRes.sha256, false, { useXmlFallback: true });
    const xmlUpdated = fs.readFileSync(xmlPlistPath, 'utf8');
    assert.ok(xmlUpdated.includes('<key>CFBundleIdentifier</key><string>com.hajimi.meow</string>'));
    assert.ok(xmlUpdated.includes('<key>CFBundleName</key><string>Hajimi</string>'));
    assert.ok(xmlUpdated.includes('<key>CFBundleDisplayName</key><string>hajimi</string>'));
    assert.ok(xmlUpdated.includes('<key>LSHasLocalizedDisplayName</key><true/>'));
    assert.ok(xmlUpdated.includes('<key>CFBundleExecutable</key><string>Hajimi</string>'));
    assert.ok(xmlUpdated.includes('<string>hajimi</string>'));
    assert.equal(xmlUpdated.includes('<string>antigravity</string>'), false);

    const plistPath = path.join(appDir, 'Contents', 'Info.plist');
    fs.writeFileSync(plistPath, basePlist, 'utf8');
    builder.updateInfoPlistIntegrity(plistPath, packRes.sha256, false);

    // Create synthetic official main executable and verify doctor fails before rebrandMainExecutable
    const macosDir = path.join(appDir, 'Contents', 'MacOS');
    fs.mkdirSync(macosDir, { recursive: true });
    const origMainExec = path.join(macosDir, 'Antigravity');
    fs.writeFileSync(origMainExec, '#!/bin/sh\necho hajimi\n', { mode: 0o755 });
    const origIno = fs.statSync(origMainExec).ino;

    // Create 4 synthetic official Helper .app bundles and rebrand them via rebrandHelperBundles
    const frameworksDir = path.join(appDir, 'Contents', 'Frameworks');
    const helperDefs = [
      { dir: 'Antigravity Helper.app', exec: 'Antigravity Helper', id: 'com.google.antigravity.helper', name: 'Electron Helper' },
      { dir: 'Antigravity Helper (GPU).app', exec: 'Antigravity Helper (GPU)', id: 'com.google.antigravity.helper.GPU', name: 'Electron Helper (GPU)' },
      { dir: 'Antigravity Helper (Plugin).app', exec: 'Antigravity Helper (Plugin)', id: 'com.google.antigravity.helper.Plugin', name: 'Electron Helper (Plugin)' },
      { dir: 'Antigravity Helper (Renderer).app', exec: 'Antigravity Helper (Renderer)', id: 'com.google.antigravity.helper.Renderer', name: 'Electron Helper (Renderer)' },
    ];
    for (const def of helperDefs) {
      const hApp = path.join(frameworksDir, def.dir);
      fs.mkdirSync(path.join(hApp, 'Contents', 'MacOS'), { recursive: true });
      fs.writeFileSync(path.join(hApp, 'Contents', 'MacOS', def.exec), '#!/bin/sh\n', { mode: 0o755 });
      fs.writeFileSync(
        path.join(hApp, 'Contents', 'Info.plist'),
        [
          '<?xml version="1.0" encoding="UTF-8"?>',
          '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
          '<plist version="1.0"><dict>',
          `  <key>CFBundleDisplayName</key><string>${def.exec}</string>`,
          `  <key>CFBundleExecutable</key><string>${def.exec}</string>`,
          `  <key>CFBundleIdentifier</key><string>${def.id}</string>`,
          `  <key>CFBundleName</key><string>${def.name}</string>`,
          '</dict></plist>',
        ].join('\n'),
        'utf8'
      );
    }

    // Before helper & main exec rebrand, doctor must fail coexistence check
    const docPreHelper = runDoctor({
      appPath: appDir,
      officialApp: path.join(tmp, 'MissingOfficial.app'),
      skipCodesign: true,
      skipProcess: true,
      homeDir: tmp,
      stateDir: tmp,
    });
    const coexistPreHelper = docPreHelper.checks.find((c) => c.id === 'hajimi_coexistence');
    assert.ok(coexistPreHelper);
    assert.equal(coexistPreHelper.level, 'FAIL');
    assert.match(coexistPreHelper.detail, /未重命名 Antigravity Helper/);
    assert.match(coexistPreHelper.detail, /缺少 Contents\/MacOS\/Hajimi/);

    const entOutDir = path.join(tmp, 'helper-ent');
    const rebrandRes = builder.rebrandHelperBundles(appDir, {
      entitlementsDir: entOutDir,
      extractEntitlements: true,
      execFileSync: (bin, args) => {
        if (bin === '/usr/bin/codesign') throw new Error('unsigned synthetic');
        return require('child_process').execFileSync(bin, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      },
    });
    assert.equal(rebrandRes.ok, true);
    assert.equal(rebrandRes.helpers.length, 4);
    assert.deepEqual(
      rebrandRes.helpers.map((h) => h.name),
      ['Hajimi Helper (GPU)', 'Hajimi Helper (Plugin)', 'Hajimi Helper (Renderer)', 'Hajimi Helper']
    );
    assert.deepEqual(
      rebrandRes.helpers.map((h) => h.bundleId),
      [
        'com.hajimi.meow.helper.GPU',
        'com.hajimi.meow.helper.Plugin',
        'com.hajimi.meow.helper.Renderer',
        'com.hajimi.meow.helper',
      ]
    );
    for (const h of rebrandRes.helpers) {
      assert.equal(fs.existsSync(h.appPath), true);
      assert.equal(fs.existsSync(h.execPath), true);
      if (process.platform === 'darwin') {
        assert.ok(h.entitlementsPath && fs.existsSync(h.entitlementsPath));
        const entXml = fs.readFileSync(h.entitlementsPath, 'utf8');
        assert.ok(entXml.includes('com.apple.security.cs.allow-jit'));
        if (h.name.includes('Plugin')) {
          assert.ok(entXml.includes('com.apple.security.cs.disable-library-validation'));
        }
      }
    }
    assert.equal(
      fs.readdirSync(frameworksDir).some((n) => n.startsWith('Antigravity Helper')),
      false,
      'No Antigravity Helper*.app should remain after rebrand'
    );

    // Idempotent re-run on already rebranded helpers must succeed
    const rebrandAgain = builder.rebrandHelperBundles(appDir, { useXmlFallback: true, extractEntitlements: false });
    assert.equal(rebrandAgain.ok, true);
    assert.equal(rebrandAgain.helpers.length, 4);

    // Rebrand main executable: Antigravity -> Hajimi (fresh inode, legacy binary removed)
    const mainExecRes = builder.rebrandMainExecutable(appDir);
    assert.equal(mainExecRes.ok, true);
    assert.equal(mainExecRes.execName, 'Hajimi');
    assert.equal(mainExecRes.previousExecName, 'Antigravity');
    assert.equal(fs.existsSync(path.join(macosDir, 'Hajimi')), true);
    assert.equal(fs.existsSync(origMainExec), false);
    const newIno = fs.statSync(path.join(macosDir, 'Hajimi')).ino;
    assert.notEqual(newIno, origIno, 'rebrandMainExecutable must refresh Mach-O inode');
    assert.equal(asarEngine.resolveMainExecutablePath(appDir), path.join(macosDir, 'Hajimi'));

    // Idempotent re-run on already rebranded main executable must also succeed & refresh inode
    const mainExecAgain = builder.rebrandMainExecutable(appDir, { useXmlFallback: true });
    assert.equal(mainExecAgain.ok, true);
    assert.equal(mainExecAgain.execName, 'Hajimi');
    assert.equal(mainExecAgain.previousExecName, 'Hajimi');
    assert.notEqual(fs.statSync(path.join(macosDir, 'Hajimi')).ino, newIno);

    // Detached upgrade/cold-switch helpers must match BOTH new Hajimi and legacy Antigravity main processes
    const fakePs = [
      `  501 ${path.join(appDir, 'Contents', 'MacOS', 'Hajimi')} --flag`,
      `  502 ${path.join(appDir, 'Contents', 'MacOS', 'Antigravity')} --legacy`,
      `  503 ${path.join(appDir, 'Contents', 'Frameworks', 'Hajimi Helper (Renderer).app', 'Contents', 'MacOS', 'Hajimi Helper (Renderer)')}`,
    ].join('\n');
    assert.deepEqual(
      upgradeHelper.findRunningTargetPids(appDir, 'main', { execFileSync: () => fakePs, excludePids: [] }),
      [501, 502]
    );
    assert.deepEqual(
      coldHelper.findRunningTargetPids(appDir, 'main', { execFileSync: () => fakePs, excludePids: [] }),
      [501, 502]
    );
    assert.doesNotThrow(() => upgradeHelper.verifyStagedBundleReady(appDir));

    // Official Antigravity.app must be strictly rejected
    assert.throws(
      () => builder.rebrandHelperBundles('/Applications/Antigravity.app'),
      /Refusing to 重命名 Helper 子进程包 official Antigravity\.app/
    );
    assert.throws(
      () => builder.rebrandMainExecutable('/Applications/Antigravity.app'),
      /Refusing to 重命名主可执行文件 official Antigravity\.app/
    );

    const docOk = runDoctor({
      appPath: appDir,
      officialApp: path.join(tmp, 'MissingOfficial.app'),
      skipCodesign: true,
      skipProcess: true,
      homeDir: tmp,
      stateDir: tmp,
    });
    const coexistOk = docOk.checks.find((c) => c.id === 'hajimi_coexistence');
    assert.ok(coexistOk, 'doctor must include hajimi_coexistence check');
    assert.equal(coexistOk.level, 'OK', coexistOk.detail);
    assert.match(coexistOk.detail, /App=Hajimi/);
    assert.match(coexistOk.detail, /Exec=Hajimi/);
    assert.match(coexistOk.detail, /Bundle ID=com\.hajimi\.meow/);
    assert.match(coexistOk.detail, /helpers=4 \(Hajimi Helper\*\)/);

    // Un-isolated official Bundle ID in plist -> doctor must report FAIL
    fs.writeFileSync(plistPath, basePlist, 'utf8');
    const docFail = runDoctor({
      appPath: appDir,
      officialApp: path.join(tmp, 'MissingOfficial.app'),
      skipCodesign: true,
      skipProcess: true,
      homeDir: tmp,
      stateDir: tmp,
    });
    const coexistFail = docFail.checks.find((c) => c.id === 'hajimi_coexistence');
    assert.ok(coexistFail);
    assert.equal(coexistFail.level, 'FAIL');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

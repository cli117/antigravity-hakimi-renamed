#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const asarEngine = require('../payload/dist/asar-engine');
const modulesConfig = require('../payload/dist/modules-config');
const regionUnlock = require('../payload/dist/meter-region-unlock');
const enhance = require('../payload/dist/meter-enhance');
const cliUnlock = require('../payload/dist/meter-cli-unlock');
const hajimiCodesign = require('../payload/dist/hajimi-codesign');

function readInfoPlistJson(plistPath) {
  if (!plistPath || !fs.existsSync(plistPath)) return null;
  try {
    if (process.platform === 'darwin') {
      const jsonText = execFileSync('plutil', ['-convert', 'json', '-o', '-', plistPath], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      return JSON.parse(jsonText);
    }
  } catch {}
  try {
    const xml = fs.readFileSync(plistPath, 'utf8');
    const verMatch = xml.match(/<key>\s*CFBundleShortVersionString\s*<\/key>\s*<string>\s*([^<]+?)\s*<\/string>/);
    const bundleIdMatch = xml.match(/<key>\s*CFBundleIdentifier\s*<\/key>\s*<string>\s*([^<]+?)\s*<\/string>/);
    const bundleNameMatch = xml.match(/<key>\s*CFBundleName\s*<\/key>\s*<string>\s*([^<]+?)\s*<\/string>/);
    const displayNameMatch = xml.match(/<key>\s*CFBundleDisplayName\s*<\/key>\s*<string>\s*([^<]+?)\s*<\/string>/);
    const execMatch = xml.match(/<key>\s*CFBundleExecutable\s*<\/key>\s*<string>\s*([^<]+?)\s*<\/string>/);
    const asarBlockMatch = xml.match(
      /<key>\s*Resources\/app\.asar\s*<\/key>\s*<dict>([\s\S]*?)<\/dict>/
    );
    const hashMatch = asarBlockMatch
      ? asarBlockMatch[1].match(/<key>\s*hash\s*<\/key>\s*<string>\s*([0-9a-fA-F]{64})\s*<\/string>/)
      : null;
    return {
      CFBundleShortVersionString: verMatch ? verMatch[1].trim() : null,
      CFBundleIdentifier: bundleIdMatch ? bundleIdMatch[1].trim() : null,
      CFBundleName: bundleNameMatch ? bundleNameMatch[1].trim() : null,
      CFBundleDisplayName: displayNameMatch ? displayNameMatch[1].trim() : null,
      CFBundleExecutable: execMatch ? execMatch[1].trim() : null,
      ElectronAsarIntegrity: hashMatch
        ? { 'Resources/app.asar': { hash: hashMatch[1].toLowerCase(), algorithm: 'SHA256' } }
        : null,
    };
  } catch {
    return null;
  }
}

function getPlistAsarHash(plistObj) {
  return plistObj?.ElectronAsarIntegrity?.['Resources/app.asar']?.hash || null;
}

function resolveOfficialAppPath(explicitFrom) {
  if (explicitFrom) return path.resolve(explicitFrom);
  if (fs.existsSync('/Applications/Antigravity.app.orig')) return '/Applications/Antigravity.app.orig';
  return '/Applications/Antigravity.app';
}

function runDoctor(options = {}) {
  const checks = [];
  const push = (id, level, title, detail, meta = null) => {
    checks.push({ id, level, title, detail, ...(meta ? { meta } : {}) });
  };

  const officialApp = resolveOfficialAppPath(options.officialApp);
  const officialPlist = path.join(officialApp, 'Contents', 'Info.plist');
  const officialAsar = path.join(officialApp, 'Contents', 'Resources', 'app.asar');
  const officialLs = path.join(officialApp, 'Contents', 'Resources', 'bin', 'language_server');

  // 1. Official Antigravity bundle integrity (must stay clean / untouched)
  let officialVersion = null;
  if (!fs.existsSync(officialApp)) {
    push('official_bundle', 'WARN', '官方 Antigravity.app', `未检测到官方包: ${officialApp}`);
  } else {
    const offPlistObj = readInfoPlistJson(officialPlist);
    officialVersion = offPlistObj?.CFBundleShortVersionString || modulesConfig.readBundleShortVersion(officialPlist);
    const expectedHash = getPlistAsarHash(offPlistObj);
    if (!fs.existsSync(officialAsar)) {
      push('official_integrity', 'FAIL', '官方 ASAR 完整性', `缺少 ${officialAsar}`);
    } else {
      try {
        const actualHash = asarEngine.computeAsarHeaderSha256(officialAsar);
        if (expectedHash && actualHash === expectedHash) {
          push('official_integrity', 'OK', '官方 ASAR 完整性', `v${officialVersion || '?'} SHA-256 校验通过`);
        } else {
          push(
            'official_integrity',
            'FAIL',
            '官方 ASAR 完整性',
            `Info.plist hash=${expectedHash || 'none'} 与实际 ${actualHash} 不一致`
          );
        }
      } catch (e) {
        push('official_integrity', 'FAIL', '官方 ASAR 完整性', `读取异常: ${e.message}`);
      }

      const offMods = modulesConfig.inspectDiskModules(officialAsar);
      if (!offMods.meter && !offMods.chinese) {
        push('official_clean_asar', 'OK', '官方纯净隔离守卫', '官方 app.asar 未含任何注入代码');
      } else {
        push(
          'official_clean_asar',
          'FAIL',
          '官方纯净隔离守卫',
          `官方 app.asar 意外检测到注入标记 (meter=${offMods.meter}, chinese=${offMods.chinese})`
        );
      }
    }

    if (!fs.existsSync(officialLs)) {
      push('official_region_unlock', 'WARN', '官方 language_server', `未找到 ${officialLs}`);
    } else {
      try {
        const offReg = regionUnlock.analyzeRegionUnlock(officialLs, { quiet: true });
        if (offReg.status === 'unpatched') {
          push('official_region_unlock', 'OK', '官方地区锁状态', '官方 language_server 保持原始未改状态 (unpatched)');
        } else if (offReg.status === 'patched') {
          push('official_region_unlock', 'FAIL', '官方地区锁状态', '官方 language_server 已被修改，违反只读守卫');
        } else {
          push('official_region_unlock', 'WARN', '官方地区锁状态', `状态 ${offReg.status}: ${offReg.reason || ''}`);
        }
      } catch (e) {
        push('official_region_unlock', 'WARN', '官方地区锁状态', `检测异常: ${e.message}`);
      }
    }
  }

  // 2. Target 哈基米.app inspection
  const hajimiApp = path.resolve(options.appPath || asarEngine.getHajimiAppPath());
  const hajimiPlist = path.join(hajimiApp, 'Contents', 'Info.plist');
  const hajimiAsar = path.join(hajimiApp, 'Contents', 'Resources', 'app.asar');
  const hajimiLs = path.join(hajimiApp, 'Contents', 'Resources', 'bin', 'language_server');
  const expectedHomeDir = asarEngine.resolveHomeDirName({
    homeDirName: options.homeDirName,
    appPath: fs.existsSync(hajimiApp) ? hajimiApp : null,
  });
  let asarMods = null;

  if (!fs.existsSync(hajimiApp)) {
    push(
      'hajimi_bundle',
      options.allowMissing ? 'WARN' : 'FAIL',
      'hajimi.app 安装状态',
      `未找到目标副本: ${hajimiApp}（可运行 bash ./build-hajimi.sh 构建）`
    );
  } else {
    const vs = modulesConfig.checkAppVersionSync({ officialPlist, hajimiPlist });
    if (vs.outdated) {
      push(
        'hajimi_version_sync',
        'WARN',
        '版本同步检查',
        `官方 v${vs.officialVersion} 领先于 hajimi.app v${vs.hajimiVersion}，建议运行: bash ./build-hajimi.sh`,
        vs
      );
    } else if (vs.hajimiAhead) {
      push(
        'hajimi_version_sync',
        'OK',
        '版本同步检查',
        `v${vs.hajimiVersion} (通过官方更新源领先于本机 /Applications/Antigravity.app v${vs.officialVersion})`,
        vs
      );
    } else {
      push(
        'hajimi_version_sync',
        'OK',
        '版本同步检查',
        `v${vs.hajimiVersion || '?'}${vs.officialVersion ? ` (与官方 v${vs.officialVersion} 同步)` : ''}`,
        vs
      );
    }

    const appPlist = readInfoPlistJson(hajimiPlist);
    const expectedAsarHash = getPlistAsarHash(appPlist);
    if (!fs.existsSync(hajimiAsar)) {
      push('hajimi_integrity', 'FAIL', '哈基米 ASAR 完整性', `缺少 ${hajimiAsar}`);
    } else {
      try {
        const actualAsarHash = asarEngine.computeAsarHeaderSha256(hajimiAsar);
        if (expectedAsarHash && actualAsarHash === expectedAsarHash) {
          push('hajimi_integrity', 'OK', '哈基米 ASAR 完整性', `ElectronAsarIntegrity 摘要匹配 (${actualAsarHash.slice(0, 12)}…)`);
        } else {
          push(
            'hajimi_integrity',
            'FAIL',
            '哈基米 ASAR 完整性',
            `Info.plist hash=${expectedAsarHash || 'none'} 与实际 ${actualAsarHash} 不一致`
          );
        }
      } catch (e) {
        push('hajimi_integrity', 'FAIL', '哈基米 ASAR 完整性', `读取异常: ${e.message}`);
      }

      const mods = modulesConfig.inspectDiskModules(hajimiAsar);
      asarMods = mods;
      if (mods.meterReady && mods.chineseReady) {
        push('hajimi_asar_modules', 'OK', '注入模块就绪度', 'Context Meter 监控与简体中文汉化已就绪');
      } else {
        push(
          'hajimi_asar_modules',
          'FAIL',
          '注入模块就绪度',
          `模块状态异常 (meterReady=${mods.meterReady}, chineseReady=${mods.chineseReady}, chinese=${mods.chineseReason || mods.chineseStatus})`
        );
      }

      try {
        const entries = asarEngine.builtinAsar.listPackage(hajimiAsar);
        const missingNew = [
          '/dist/binary-utils.js',
          '/dist/meter-region-unlock.js',
          '/dist/meter-cli-unlock.js',
          '/dist/meter-ssh.js',
        ].filter((p) => !entries.includes(p));
        if (missingNew.length === 0) {
          push(
            'hajimi_asar_payload',
            'OK',
            '内置扩展载荷',
            '已包含公共二进制解析器、自适应地区解锁、CLI 解锁与 SSH 远端自动解锁模块'
          );
        } else {
          push(
            'hajimi_asar_payload',
            'WARN',
            '内置扩展载荷',
            `当前已安装的 app.asar 尚未包含 ${missingNew.join(', ')}（构建于此次更新前），建议运行 bash ./build-hajimi.sh 更新`
          );
        }
      } catch (e) {
        push('hajimi_asar_payload', 'WARN', '内置扩展载荷', `列表读取异常: ${e.message}`);
      }

      if (mods.sshSupported) {
        if (mods.sshReady) {
          push('hajimi_ssh_hooks', 'OK', 'Remote SSH 远端钩子', 'bootstrapScript 与 remoteManager 钩子已就绪');
        } else {
          push(
            'hajimi_ssh_hooks',
            'WARN',
            'Remote SSH 远端钩子',
            '检测到客户端支持 Remote SSH，但当前副本未注入远端自动解锁钩子，建议运行 bash ./build-hajimi.sh 更新'
          );
        }
      } else {
        push('hajimi_ssh_hooks', 'OK', 'Remote SSH 远端钩子', '当前官方版本未含 Remote SSH 远端模块（跳过）');
      }

      if (mods.updaterSupported) {
        if (mods.updaterReady) {
          push('hajimi_updater', 'OK', '双源自更新接管', 'dist/updater.js 已安全接管（禁用 Squirrel.Mac 误覆盖）');
        } else {
          push(
            'hajimi_updater',
            'WARN',
            '双源自更新接管',
            '当前副本尚未接管 dist/updater.js，建议运行 bash ./build-hajimi.sh 更新'
          );
        }
      }

      const bundleId = appPlist?.CFBundleIdentifier || null;
      const bundleName = appPlist?.CFBundleName || null;
      const displayName = appPlist?.CFBundleDisplayName || null;
      const execName = appPlist?.CFBundleExecutable || null;
      const macosDir = path.join(hajimiApp, 'Contents', 'MacOS');
      const hasMacosDir = fs.existsSync(macosDir);
      const expectedExecPath = path.join(macosDir, asarEngine.DEFAULT_EXECUTABLE_NAME);
      const urlSchemes = Array.isArray(appPlist?.CFBundleURLTypes)
        ? appPlist.CFBundleURLTypes.flatMap((t) => (Array.isArray(t?.CFBundleURLSchemes) ? t.CFBundleURLSchemes : []))
        : [];

      const frameworksDir = path.join(hajimiApp, 'Contents', 'Frameworks');
      const helperApps = [];
      const helperProblems = [];
      if (fs.existsSync(frameworksDir)) {
        try {
          for (const entry of fs.readdirSync(frameworksDir, { withFileTypes: true })) {
            if (!entry.isDirectory() || !/helper.*\.app$/i.test(entry.name)) continue;
            const helperAppPath = path.join(frameworksDir, entry.name);
            helperApps.push(helperAppPath);
            const expectedPrefix = `${asarEngine.DEFAULT_APP_NAME} Helper`;
            if (!entry.name.startsWith(expectedPrefix)) {
              helperProblems.push(`未重命名 ${entry.name}`);
              continue;
            }
            const expectedName = entry.name.replace(/\.app$/i, '');
            const helperPlistObj = readInfoPlistJson(path.join(helperAppPath, 'Contents', 'Info.plist'));
            const helperExecPath = path.join(helperAppPath, 'Contents', 'MacOS', expectedName);
            if (!fs.existsSync(helperExecPath)) {
              helperProblems.push(`${entry.name} 缺少可执行文件 ${expectedName}`);
            }
            if (helperPlistObj) {
              if (helperPlistObj.CFBundleDisplayName && helperPlistObj.CFBundleDisplayName !== expectedName) {
                helperProblems.push(`${entry.name} DisplayName=${helperPlistObj.CFBundleDisplayName}`);
              }
              if (helperPlistObj.CFBundleExecutable && helperPlistObj.CFBundleExecutable !== expectedName) {
                helperProblems.push(`${entry.name} Executable=${helperPlistObj.CFBundleExecutable}`);
              }
              if (
                helperPlistObj.CFBundleIdentifier &&
                !helperPlistObj.CFBundleIdentifier.startsWith(`${asarEngine.DEFAULT_BUNDLE_ID}.helper`)
              ) {
                helperProblems.push(`${entry.name} BundleID=${helperPlistObj.CFBundleIdentifier}`);
              }
            }
          }
        } catch (e) {
          helperProblems.push(`读取 Frameworks 异常: ${e.message}`);
        }
      }

      if (bundleId || execName || mods.userDataSupported || helperApps.length > 0) {
        const bundleIdOk = !bundleId || bundleId === asarEngine.DEFAULT_BUNDLE_ID;
        const bundleNameOk = !bundleName || bundleName === asarEngine.DEFAULT_APP_NAME;
        const displayNameOk = !displayName || displayName === asarEngine.DEFAULT_BUNDLE_DISPLAY_NAME;
        const execNameOk = !execName || execName === asarEngine.DEFAULT_EXECUTABLE_NAME;
        const execFileOk = !hasMacosDir || fs.existsSync(expectedExecPath);
        const execOk = execNameOk && execFileOk;
        const schemesOk =
          urlSchemes.length === 0 ||
          (urlSchemes.includes(asarEngine.DEFAULT_URL_SCHEME) && !urlSchemes.includes('antigravity'));
        const userDataOk =
          !mods.userDataSupported ||
          (mods.userDataReady && mods.userDataDirName === asarEngine.DEFAULT_USER_DATA_DIR_NAME);
        const helpersOk = helperProblems.length === 0;
        if (bundleIdOk && bundleNameOk && displayNameOk && execOk && schemesOk && userDataOk && helpersOk) {
          const helperSummary =
            helperApps.length > 0 ? `, helpers=${helperApps.length} (${asarEngine.DEFAULT_APP_NAME} Helper*)` : '';
          push(
            'hajimi_coexistence',
            'OK',
            '多开隔离配置',
            `App=${bundleName || displayName || asarEngine.DEFAULT_APP_NAME}, Exec=${execName || asarEngine.DEFAULT_EXECUTABLE_NAME}, Bundle ID=${bundleId || asarEngine.DEFAULT_BUNDLE_ID}, userData=${mods.userDataDirName || asarEngine.DEFAULT_USER_DATA_DIR_NAME}, scheme=${mods.protocolScheme || urlSchemes[0] || asarEngine.DEFAULT_URL_SCHEME}${helperSummary}`
          );
        } else {
          const helperDetail = helperProblems.length > 0 ? `, helpers=[${helperProblems.join('; ')}]` : '';
          const execDetail = !execFileOk
            ? `, 缺少 Contents/MacOS/${asarEngine.DEFAULT_EXECUTABLE_NAME}`
            : '';
          push(
            'hajimi_coexistence',
            'FAIL',
            '多开隔离配置',
            `BundleName=${bundleName || 'none'} (期望 ${asarEngine.DEFAULT_APP_NAME}), DisplayName=${displayName || 'none'} (期望 ${asarEngine.DEFAULT_BUNDLE_DISPLAY_NAME}), Exec=${execName || 'none'} (期望 ${asarEngine.DEFAULT_EXECUTABLE_NAME})${execDetail}, Bundle ID=${bundleId || 'none'} (期望 ${asarEngine.DEFAULT_BUNDLE_ID}), schemes=[${urlSchemes.join(',')}], userData=${mods.userDataDirName || 'none'}(ready=${mods.userDataReady})${helperDetail}`
          );
        }
      }
    }

    if (!options.skipCodesign && process.platform === 'darwin') {
      try {
        const frameworksDir = path.join(hajimiApp, 'Contents', 'Frameworks');
        if (fs.existsSync(frameworksDir)) {
          for (const entry of fs.readdirSync(frameworksDir, { withFileTypes: true })) {
            if (entry.isDirectory() && /helper.*\.app$/i.test(entry.name)) {
              execFileSync('codesign', ['--verify', '--strict', path.join(frameworksDir, entry.name)], {
                stdio: 'pipe',
              });
            }
          }
        }
        execFileSync('codesign', ['--verify', '--strict', hajimiApp], { stdio: 'pipe' });
        const sigInfo = hajimiCodesign.inspectAppSignature(hajimiApp);
        let signDetail = 'codesign --verify --strict 通过';
        if (sigInfo.isPersistentCert) {
          signDetail = `codesign --verify --strict 通过（固定证书: ${sigInfo.leafAuthority}，重 patch / 升级保留系统权限）`;
        } else if (sigInfo.isAdhoc) {
          signDetail = 'codesign --verify --strict 通过（ad-hoc 临时签名，重 patch 后系统隐私权限需重新授权）';
        }
        push('hajimi_codesign', 'OK', 'macOS 代码签名', signDetail);
      } catch (e) {
        const msg = (e.stderr ? e.stderr.toString('utf8').trim() : '') || e.message;
        push('hajimi_codesign', 'FAIL', 'macOS 代码签名', `签名校验失败: ${msg}`);
      }
    }

    if (!fs.existsSync(hajimiLs)) {
      push('hajimi_region_unlock', 'FAIL', 'language_server 二进制', `缺少 ${hajimiLs}`);
    } else {
      try {
        const reg = regionUnlock.analyzeRegionUnlock(hajimiLs, { quiet: true });
        if (reg.status === 'patched') {
          push('hajimi_region_unlock', 'OK', '账号地区解锁补丁', `已生效 (${reg.va || 'ValidateAndOnboardAccount'})`);
        } else {
          push('hajimi_region_unlock', 'FAIL', '账号地区解锁补丁', `未处于已解锁状态: ${reg.status} (${reg.reason || ''})`);
        }
      } catch (e) {
        push('hajimi_region_unlock', 'FAIL', '账号地区解锁补丁', `分析失败: ${e.message}`);
      }

      try {
        const lsHome = regionUnlock.analyzeHomeDirPatch(hajimiLs, { homeDirName: expectedHomeDir });
        const asarHomeOk =
          !asarMods ||
          !asarMods.homeDirSupported ||
          (asarMods.homeDirReady && asarMods.homeDirName === expectedHomeDir);
        if (lsHome.ok && lsHome.status === 'patched' && asarHomeOk) {
          push(
            'hajimi_home_dir',
            'OK',
            '数据根目录配置',
            `~/${expectedHomeDir}（language_server ${lsHome.coreSiteCount + lsHome.sandboxSiteCount} 处位点 + app.asar 均已生效）`
          );
        } else {
          const asarDetail =
            asarMods && asarMods.homeDirSupported
              ? `app.asar=${asarMods.homeDirName || 'unknown'}(ready=${asarMods.homeDirReady})`
              : 'app.asar=n/a';
          const lsDetail = lsHome.ok
            ? `ls=${lsHome.currentName}->${lsHome.targetName}(${lsHome.status})`
            : `ls=${lsHome.error || lsHome.status}`;
          push(
            'hajimi_home_dir',
            'FAIL',
            '数据根目录配置',
            `期望 ~/${expectedHomeDir}，实际 ${lsDetail}, ${asarDetail}`
          );
        }
      } catch (e) {
        push('hajimi_home_dir', 'WARN', '数据根目录配置', `检测异常: ${e.message}`);
      }

      if (!options.skipProcess) {
        try {
          const psOut = execFileSync('ps', ['-ax', '-o', 'pid=,lstart=,command='], {
            encoding: 'utf8',
            env: { ...process.env, LANG: 'en_US.UTF-8', LC_CTYPE: 'UTF-8' },
          });
          const procs = enhance.parseMacPsOutput(psOut, hajimiLs);
          push(
            'hajimi_process',
            'OK',
            '运行进程检测',
            procs.length > 0
              ? `检测到 ${procs.length} 个运行中的 language_server 进程 (PID: ${procs.map((p) => p.pid).join(', ')})`
              : '当前未运行 hajimi.app language_server'
          );
        } catch (e) {
          push('hajimi_process', 'WARN', '运行进程检测', `ps 查询异常: ${e.message}`);
        }
      }
    }
  }

  // 3. Optional agy CLI check (informational WARN when missing or broken symlink)
  try {
    const cliRes = cliUnlock.analyzeAgyCli(options.cliBinaryPath || null, {
      homeDir: options.homeDir,
      homeDirName: expectedHomeDir,
      backupDir: options.cliBackupDir,
      stateDir: options.stateDir,
    });
    if (cliRes.status === 'patched') {
      push('agy_cli', 'OK', 'agy CLI 解锁状态', `已解锁 [${cliRes.homeDirName}]: ${cliRes.realPath}`);
    } else if (cliRes.status === 'not_found') {
      const symlinkNote =
        Array.isArray(cliRes.brokenSymlinks) && cliRes.brokenSymlinks.length > 0
          ? `；检测到失效软链接: ${cliRes.brokenSymlinks.map((s) => `${s.path} -> ${s.target}`).join(', ')}`
          : '';
      push('agy_cli', 'WARN', 'agy CLI 解锁状态', `未检测到可用 agy CLI 二进制${symlinkNote}（非桌面端必需）`);
    } else {
      push(
        'agy_cli',
        'WARN',
        'agy CLI 解锁状态',
        `状态=${cliRes.status} (${cliRes.realPath || cliRes.binaryPath || ''})，可运行 npm run unlock:cli`
      );
    }
  } catch (e) {
    push('agy_cli', 'WARN', 'agy CLI 解锁状态', `检测异常: ${e.message}`);
  }

  const counts = { ok: 0, warn: 0, fail: 0 };
  for (const c of checks) {
    if (c.level === 'OK') counts.ok++;
    else if (c.level === 'WARN') counts.warn++;
    else counts.fail++;
  }

  return {
    ok: counts.fail === 0,
    checkedAt: new Date().toISOString(),
    officialApp,
    hajimiApp,
    counts,
    checks,
  };
}

function formatReport(report) {
  const lines = [
    `antigravity-hajimi-renamed doctor (${report.checkedAt})`,
    `Official: ${report.officialApp}`,
    `Hajimi:   ${report.hajimiApp}`,
    '',
  ];
  for (const c of report.checks) {
    lines.push(`[${c.level.padEnd(4)}] ${c.title}: ${c.detail}`);
  }
  lines.push('');
  lines.push(
    `Summary: ${report.counts.ok} OK, ${report.counts.warn} WARN, ${report.counts.fail} FAIL -> ${report.ok ? 'PASS' : 'FAIL'}`
  );
  return lines.join('\n');
}

function parseCliArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--app' && argv[i + 1]) opts.appPath = argv[++i];
    else if (a === '--from' && argv[i + 1]) opts.officialApp = argv[++i];
    else if (a === '--home-dir' && argv[i + 1]) opts.homeDirName = argv[++i];
    else if (a === '--allow-missing') opts.allowMissing = true;
    else if (a === '--json') opts.json = true;
    else if (a === '--skip-codesign') opts.skipCodesign = true;
    else if (a === '--skip-process') opts.skipProcess = true;
    else if (a === '-h' || a === '--help') opts.help = true;
    else throw new Error(`未知参数: ${a}`);
  }
  return opts;
}

if (require.main === module) {
  try {
    const opts = parseCliArgs(process.argv.slice(2));
    if (opts.help) {
      console.log('Usage: node scripts/doctor.js [--app <path>] [--from <path>] [--allow-missing] [--json]');
      process.exit(0);
    }
    const report = runDoctor(opts);
    if (opts.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(formatReport(report));
    }
    process.exit(report.ok ? 0 : 1);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}

module.exports = {
  readInfoPlistJson,
  runDoctor,
  formatReport,
};

'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const OFFICIAL_ANTIGRAVITY_NAMES = new Set(['antigravity.app', 'antigravity.app.orig']);
const DEFAULT_HAJIMI_APP = '/Applications/hajimi.app';
const DEFAULT_APP_NAME = 'Hajimi';
const DEFAULT_BUNDLE_DISPLAY_NAME = path.basename(DEFAULT_HAJIMI_APP, '.app');
const DEFAULT_EXECUTABLE_NAME = 'Hajimi';
const DEFAULT_BUNDLE_ID = 'com.hajimi.meow';
const DEFAULT_URL_SCHEME = 'hajimi';
const DEFAULT_USER_DATA_DIR_NAME = 'Hajimi';
const DEFAULT_APP_DESCRIPTION = 'Hajimi - Meow-Powered Agentic Desktop Application';
const ORIGINAL_HOME_DIR_NAME = '.gemini';
const DEFAULT_HOME_DIR_NAME = '.hajimi';
const HOME_DIR_NAME_RE = /^\.[A-Za-z0-9_-]{6}$/;

function readBundleExecutableName(appBundlePath) {
  if (!appBundlePath || typeof appBundlePath !== 'string') return null;
  return withNoAsar(() => {
    try {
      const plistPath = path.join(path.resolve(appBundlePath), 'Contents', 'Info.plist');
      if (!fs.existsSync(plistPath)) return null;
      const xml = fs.readFileSync(plistPath, 'utf8');
      const m = xml.match(/<key>\s*CFBundleExecutable\s*<\/key>\s*<string>\s*([^<]+?)\s*<\/string>/);
      const name = m ? m[1].trim() : '';
      return name && !/[\\/\0]/.test(name) ? name : null;
    } catch {
      return null;
    }
  });
}

function resolveMainExecutablePath(appBundlePath) {
  if (!appBundlePath || typeof appBundlePath !== 'string') return null;
  const bundle = path.resolve(appBundlePath);
  const macosDir = path.join(bundle, 'Contents', 'MacOS');
  const plistExec = readBundleExecutableName(bundle);
  const candidates = [];
  for (const name of [plistExec, DEFAULT_EXECUTABLE_NAME, 'Antigravity']) {
    if (name && !candidates.includes(name)) candidates.push(name);
  }
  return withNoAsar(() => {
    for (const name of candidates) {
      const candidatePath = path.join(macosDir, name);
      try {
        if (fs.existsSync(candidatePath) && fs.statSync(candidatePath).isFile()) {
          return candidatePath;
        }
      } catch {}
    }
    return path.join(macosDir, plistExec || DEFAULT_EXECUTABLE_NAME);
  });
}

function getDefaultUserDataDir(platform = process.platform, env = process.env, homeDir = os.homedir()) {
  const override = env && env.HAJIMI_USER_DATA_DIR ? String(env.HAJIMI_USER_DATA_DIR).trim() : '';
  if (override) return path.resolve(override);
  if (platform === 'darwin') {
    return path.join(homeDir, 'Library', 'Application Support', DEFAULT_USER_DATA_DIR_NAME);
  }
  if (platform === 'win32') {
    return path.join(env.APPDATA || path.join(homeDir, 'AppData', 'Roaming'), DEFAULT_USER_DATA_DIR_NAME);
  }
  return path.join(env.XDG_CONFIG_HOME || path.join(homeDir, '.config'), DEFAULT_USER_DATA_DIR_NAME);
}

function normalizeHomeDirName(raw, fallback = DEFAULT_HOME_DIR_NAME) {
  if (raw === undefined || raw === null) return fallback;
  const trimmed = String(raw).trim();
  if (!trimmed) return fallback;
  if (!HOME_DIR_NAME_RE.test(trimmed)) {
    throw new Error(
      `无效数据根目录名 "${trimmed}"：必须以 "." 开头且总长度精确为 7 个 ASCII 字符（[A-Za-z0-9_-]，例如 .hajimi 或 .gemini）`
    );
  }
  return trimmed;
}

function readBundleHomeDirName(appBundlePath) {
  if (!appBundlePath || typeof appBundlePath !== 'string') return null;
  return withNoAsar(() => {
    try {
      const metaPath = path.join(path.resolve(appBundlePath), 'Contents', 'Resources', 'hajimi-build-meta.json');
      if (!fs.existsSync(metaPath)) return null;
      const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      const raw = typeof parsed?.homeDirName === 'string' ? parsed.homeDirName.trim() : '';
      return HOME_DIR_NAME_RE.test(raw) ? raw : null;
    } catch {
      return null;
    }
  });
}

function resolveHomeDirName(options = {}) {
  if (options && options.homeDirName !== undefined && options.homeDirName !== null && String(options.homeDirName).trim() !== '') {
    return normalizeHomeDirName(options.homeDirName, DEFAULT_HOME_DIR_NAME);
  }
  const env = (options && options.env) || process.env;
  if (env && env.HAJIMI_HOME_DIR_NAME && String(env.HAJIMI_HOME_DIR_NAME).trim() !== '') {
    return normalizeHomeDirName(env.HAJIMI_HOME_DIR_NAME, DEFAULT_HOME_DIR_NAME);
  }
  if (options && options.appPath) {
    const fromExplicit = readBundleHomeDirName(options.appPath);
    if (fromExplicit) return fromExplicit;
  } else if (process.resourcesPath) {
    const bundle = getAppBundleRoot(process.resourcesPath);
    if (bundle && !isOfficialAntigravityPath(bundle)) {
      const fromRunning = readBundleHomeDirName(bundle);
      if (fromRunning) return fromRunning;
    }
  }
  return DEFAULT_HOME_DIR_NAME;
}

function withNoAsar(fn) {
  const prev = process.noAsar;
  process.noAsar = true;
  try {
    return fn();
  } finally {
    process.noAsar = prev;
  }
}

function resolveWithExistingAncestor(targetPath) {
  const abs = path.resolve(String(targetPath || ''));
  const pending = [];
  let cur = abs;
  while (true) {
    try {
      if (fs.existsSync(cur)) {
        const real = fs.realpathSync(cur);
        return pending.length ? path.join(real, ...pending.reverse()) : real;
      }
    } catch {}
    const parent = path.dirname(cur);
    if (parent === cur) return abs;
    pending.push(path.basename(cur));
    cur = parent;
  }
}

function matchesOfficialBundlePath(candidatePath) {
  const normalized = path.resolve(String(candidatePath || '')).replace(/\/+$/, '').toLowerCase();
  if (
    normalized === '/applications/antigravity.app' ||
    normalized.startsWith('/applications/antigravity.app/') ||
    normalized === '/applications/antigravity.app.orig' ||
    normalized.startsWith('/applications/antigravity.app.orig/')
  ) {
    return true;
  }
  const parts = normalized.split('/').filter(Boolean);
  for (const part of parts) {
    if (OFFICIAL_ANTIGRAVITY_NAMES.has(part)) return true;
  }
  return false;
}

/**
 * Check whether targetPath points to (or inside) official Antigravity.app or .orig.
 */
function isOfficialAntigravityPath(targetPath) {
  if (!targetPath || typeof targetPath !== 'string') return false;
  return withNoAsar(() => {
    if (matchesOfficialBundlePath(targetPath)) return true;
    const real = resolveWithExistingAncestor(targetPath);
    return matchesOfficialBundlePath(real);
  });
}

/**
 * Guard every mutating operation so official /Applications/Antigravity.app is never touched.
 */
function assertNotOfficialAntigravityApp(targetPath, actionDesc) {
  if (isOfficialAntigravityPath(targetPath)) {
    throw new Error(
      `Refusing to ${actionDesc || 'modify'} official Antigravity.app path: ${targetPath}`
    );
  }
}

/**
 * Find enclosing *.app bundle directory for any path inside a macOS app bundle.
 */
function getAppBundleRoot(fromPath) {
  if (!fromPath || typeof fromPath !== 'string') return null;
  let cur = path.resolve(fromPath);
  while (true) {
    if (cur.toLowerCase().endsWith('.app')) return cur;
    const parent = path.dirname(cur);
    if (parent === cur) return null;
    cur = parent;
  }
}

/**
 * Return the writable target macOS app bundle path (never official Antigravity.app).
 */
function getHajimiAppPath() {
  const envPath = process.env.HAJIMI_APP_PATH || process.env.ANTIGRAVITY_TARGET_APP;
  if (envPath) {
    const resolved = path.resolve(envPath);
    if (!isOfficialAntigravityPath(resolved)) return resolved;
  }
  if (process.resourcesPath) {
    const bundle = getAppBundleRoot(process.resourcesPath);
    if (bundle && !isOfficialAntigravityPath(bundle)) return bundle;
  }
  return DEFAULT_HAJIMI_APP;
}

function getStateDir() {
  const override =
    process.env.AG_METER_STATE_DIR ||
    process.env.HAJIMI_STATE_DIR ||
    process.env.ANTIGRAVITY_METER_STATE_DIR;
  if (override) return path.resolve(override);
  const home = os.homedir();
  const base =
    process.platform === 'win32'
      ? process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local')
      : process.platform === 'darwin'
        ? path.join(home, 'Library', 'Application Support')
        : process.env.XDG_STATE_HOME || path.join(home, '.local', 'state');
  const dir = path.join(base, 'HajimiContextMeter');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function findAsarPath(customPath) {
  return withNoAsar(() => {
    if (customPath) {
      const resolved = path.resolve(customPath);
      assertNotOfficialAntigravityApp(resolved, 'target ASAR');
      if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
        const candidates = [
          path.join(resolved, 'Contents', 'Resources', 'app.asar'),
          path.join(resolved, 'resources', 'app.asar'),
          path.join(resolved, 'app.asar'),
        ];
        for (const candidate of candidates) {
          if (!isOfficialAntigravityPath(candidate) && fs.existsSync(candidate)) {
            return candidate;
          }
        }
      }
      if (fs.existsSync(resolved)) return resolved;
      return null;
    }

    const candidates = [];
    if (process.resourcesPath) {
      const p = path.join(process.resourcesPath, 'app.asar');
      if (!isOfficialAntigravityPath(p)) candidates.push(p);
    }
    if (process.versions && process.versions.electron && process.execPath) {
      const macAsar = path.resolve(path.dirname(process.execPath), '..', 'Resources', 'app.asar');
      if (!isOfficialAntigravityPath(macAsar)) candidates.push(macAsar);
    }
    const hajimiAsar = path.join(getHajimiAppPath(), 'Contents', 'Resources', 'app.asar');
    if (!isOfficialAntigravityPath(hajimiAsar)) candidates.push(hajimiAsar);
    const defaultAsar = path.join(DEFAULT_HAJIMI_APP, 'Contents', 'Resources', 'app.asar');
    if (!isOfficialAntigravityPath(defaultAsar)) candidates.push(defaultAsar);

    for (const candidate of candidates) {
      try {
        if (fs.existsSync(candidate)) return candidate;
      } catch {}
    }
    return null;
  });
}

function readAsarHeader(asarPath) {
  return withNoAsar(() => {
    const fd = fs.openSync(asarPath, 'r');
    try {
      const pre = Buffer.alloc(16);
      const n = fs.readSync(fd, pre, 0, 16, 0);
      if (n < 16 || pre.readUInt32LE(0) !== 4) {
        throw new Error(`Invalid ASAR header magic in ${asarPath}`);
      }
      const headerSizeField = pre.readUInt32LE(4);
      const strLen = pre.readUInt32LE(12);
      const headerBuf = Buffer.alloc(strLen);
      let readTotal = 0;
      while (readTotal < strLen) {
        const chunk = fs.readSync(fd, headerBuf, readTotal, strLen - readTotal, 16 + readTotal);
        if (chunk <= 0) break;
        readTotal += chunk;
      }
      if (readTotal !== strLen) {
        throw new Error(`Truncated ASAR header in ${asarPath}`);
      }
      return {
        header: JSON.parse(headerBuf.toString('utf8')),
        headerBuf,
        dataOffset: 8 + headerSizeField,
      };
    } finally {
      fs.closeSync(fd);
    }
  });
}

/**
 * Compute ElectronAsarIntegrity SHA-256 hex over the exact raw header JSON bytes.
 */
function computeAsarHeaderSha256(asarPath) {
  const { headerBuf } = readAsarHeader(asarPath);
  return crypto.createHash('sha256').update(headerBuf).digest('hex');
}

function makeUnpackMatcher(opts = {}) {
  const rawDir = opts.unpackDir ? String(opts.unpackDir).trim() : '';
  const dirPrefixes = [];
  if (rawDir) {
    // Support patterns like "**/chrome-devtools-mcp" or "node_modules/chrome-devtools-mcp"
    const clean = rawDir.replace(/^\*\*\/+/, '').replace(/\/+$/, '');
    if (clean) dirPrefixes.push(clean);
  }
  const unpackFn = typeof opts.unpack === 'function' ? opts.unpack : null;

  return function isUnpackedFile(relPosix) {
    if (unpackFn && unpackFn(relPosix)) return true;
    for (const prefix of dirPrefixes) {
      if (
        relPosix === prefix ||
        relPosix.startsWith(prefix + '/') ||
        relPosix.includes('/' + prefix + '/')
      ) {
        return true;
      }
    }
    return false;
  };
}

function writeAtomicBuffer(targetPath, data) {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${targetPath}.tmp.${process.pid}.${Date.now()}`;
  try {
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, targetPath);
  } catch (err) {
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    } catch {}
    throw err;
  }
}

function getAsarNode(header, relPath) {
  const parts = String(relPath || '')
    .replace(/^[\\/]+/, '')
    .split(/[\\/]+/)
    .filter(Boolean);
  let node = header;
  for (const part of parts) {
    if (!node || !node.files || !Object.prototype.hasOwnProperty.call(node.files, part)) {
      throw new Error(`File not found in ASAR: ${relPath}`);
    }
    node = node.files[part];
  }
  return { node, parts };
}

const builtinAsar = {
  statFile(asarPath, relPath) {
    const { header } = readAsarHeader(asarPath);
    const { node } = getAsarNode(header, relPath);
    return node;
  },

  listPackage(asarPath) {
    const { header } = readAsarHeader(asarPath);
    const out = [];
    function walk(node, prefix) {
      if (!node || !node.files) return;
      for (const name of Object.keys(node.files)) {
        const child = node.files[name];
        const rel = `${prefix}/${name}`;
        out.push(rel);
        if (child && child.files) walk(child, rel);
      }
    }
    walk(header, '');
    return out;
  },

  extractFile(asarPath, relPath) {
    return withNoAsar(() => {
      const { header, dataOffset } = readAsarHeader(asarPath);
      const { node, parts } = getAsarNode(header, relPath);
      if (!node || node.files) throw new Error(`Path is a directory in ASAR: ${relPath}`);
      if (node.unpacked) {
        const unpackedPath = path.join(`${asarPath}.unpacked`, ...parts);
        return fs.readFileSync(unpackedPath);
      }
      const size = Number(node.size || 0);
      const offset = Number(node.offset || 0);
      const buf = Buffer.alloc(size);
      if (size > 0) {
        const fd = fs.openSync(asarPath, 'r');
        try {
          let readTotal = 0;
          while (readTotal < size) {
            const n = fs.readSync(fd, buf, readTotal, size - readTotal, dataOffset + offset + readTotal);
            if (n <= 0) break;
            readTotal += n;
          }
          if (readTotal !== size) throw new Error(`Truncated ASAR entry: ${relPath}`);
        } finally {
          fs.closeSync(fd);
        }
      }
      return buf;
    });
  },

  extractAll(asarPath, destDir) {
    return withNoAsar(() => {
      const { header, dataOffset } = readAsarHeader(asarPath);
      const unpackedRoot = `${asarPath}.unpacked`;
      fs.mkdirSync(destDir, { recursive: true });
      const fd = fs.openSync(asarPath, 'r');
      try {
        function walk(node, curDest, relParts) {
          if (!node || !node.files) return;
          for (const name of Object.keys(node.files)) {
            const child = node.files[name];
            const nextDest = path.join(curDest, name);
            const nextParts = relParts.concat(name);
            if (child && child.files) {
              fs.mkdirSync(nextDest, { recursive: true });
              walk(child, nextDest, nextParts);
              continue;
            }
            if (child && child.link) {
              fs.mkdirSync(path.dirname(nextDest), { recursive: true });
              try {
                if (fs.existsSync(nextDest)) fs.unlinkSync(nextDest);
              } catch {}
              const linkTarget = path.join(destDir, child.link);
              const relLink = path.relative(path.dirname(nextDest), linkTarget);
              fs.symlinkSync(relLink, nextDest);
              continue;
            }
            fs.mkdirSync(path.dirname(nextDest), { recursive: true });
            if (child && child.unpacked) {
              const srcUnpacked = path.join(unpackedRoot, ...nextParts);
              if (fs.existsSync(srcUnpacked)) {
                fs.copyFileSync(srcUnpacked, nextDest);
                if (child.executable) fs.chmodSync(nextDest, 0o755);
              }
              continue;
            }
            const size = Number((child && child.size) || 0);
            const offset = Number((child && child.offset) || 0);
            const buf = Buffer.alloc(size);
            if (size > 0) {
              let readTotal = 0;
              while (readTotal < size) {
                const n = fs.readSync(fd, buf, readTotal, size - readTotal, dataOffset + offset + readTotal);
                if (n <= 0) break;
                readTotal += n;
              }
            }
            fs.writeFileSync(nextDest, buf);
            if (child && child.executable) fs.chmodSync(nextDest, 0o755);
          }
        }
        walk(header, destDir, []);
      } finally {
        fs.closeSync(fd);
      }
    });
  },

  createPackageWithOptions(srcDir, destAsar, opts = {}) {
    assertNotOfficialAntigravityApp(destAsar, 'write ASAR');
    return withNoAsar(() => {
      const rootDir = path.resolve(srcDir);
      const isUnpacked = makeUnpackMatcher(opts);
      const unpackedRoot = `${destAsar}.unpacked`;
      const copyUnpacked = opts.skipUnpackedWrite !== true;
      let nextOffset = 0;
      const chunks = [];
      const unpackedQueue = [];

      function buildTree(dir, relPrefix) {
        const filesMap = {};
        const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
          a.name < b.name ? -1 : a.name > b.name ? 1 : 0
        );
        for (const entry of entries) {
          const fullPath = path.join(dir, entry.name);
          const relPosix = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;

          if (entry.isSymbolicLink()) {
            const rawTarget = fs.readlinkSync(fullPath);
            const absTarget = path.resolve(dir, rawTarget);
            const relFromRoot = path.relative(rootDir, absTarget);
            if (!relFromRoot.startsWith('..') && !path.isAbsolute(relFromRoot)) {
              filesMap[entry.name] = { link: relFromRoot.replace(/\\/g, '/') };
              continue;
            }
            const st = fs.statSync(fullPath);
            if (st.isDirectory()) {
              filesMap[entry.name] = { files: buildTree(fullPath, relPosix) };
              continue;
            }
            const buf = fs.readFileSync(fullPath);
            const node = { size: buf.length, offset: String(nextOffset) };
            if ((st.mode & 0o111) !== 0) node.executable = true;
            chunks.push(buf);
            nextOffset += buf.length;
            filesMap[entry.name] = node;
            continue;
          }

          if (entry.isDirectory()) {
            // Never set unpacked: true on directories; only files carry unpacked: true
            filesMap[entry.name] = { files: buildTree(fullPath, relPosix) };
            continue;
          }

          if (!entry.isFile()) continue;

          const stat = fs.statSync(fullPath);
          const executable = (stat.mode & 0o111) !== 0;

          if (isUnpacked(relPosix)) {
            const node = {
              size: stat.size,
              unpacked: true,
            };
            filesMap[entry.name] = node;
            if (copyUnpacked) unpackedQueue.push({ fullPath, relPosix, mode: stat.mode });
            continue;
          }

          const buf = fs.readFileSync(fullPath);
          const node = {
            size: buf.length,
            offset: String(nextOffset),
          };
          if (executable) node.executable = true;
          chunks.push(buf);
          nextOffset += buf.length;
          filesMap[entry.name] = node;
        }
        return filesMap;
      }

      const headerObj = { files: buildTree(rootDir, '') };
      const headerBuf = Buffer.from(JSON.stringify(headerObj), 'utf8');
      const strLen = headerBuf.length;
      const alignedStrLen = (strLen + 3) & ~3;
      const padLen = alignedStrLen - strLen;
      const picklePayload = 4 + alignedStrLen;
      const headerSizeField = 4 + picklePayload;

      const pre = Buffer.alloc(16);
      pre.writeUInt32LE(4, 0);
      pre.writeUInt32LE(headerSizeField, 4);
      pre.writeUInt32LE(picklePayload, 8);
      pre.writeUInt32LE(strLen, 12);

      const headerPad = padLen > 0 ? Buffer.alloc(padLen, 0) : Buffer.alloc(0);
      const outBuf = Buffer.concat([pre, headerBuf, headerPad, ...chunks]);
      writeAtomicBuffer(destAsar, outBuf);

      if (copyUnpacked && unpackedQueue.length > 0) {
        assertNotOfficialAntigravityApp(unpackedRoot, 'write ASAR unpacked directory');
        for (const item of unpackedQueue) {
          const outFile = path.join(unpackedRoot, ...item.relPosix.split('/'));
          fs.mkdirSync(path.dirname(outFile), { recursive: true });
          fs.copyFileSync(item.fullPath, outFile);
          fs.chmodSync(outFile, item.mode & 0o777);
        }
      }
      return destAsar;
    });
  },
};

function loadAsarEngine() {
  return builtinAsar;
}

module.exports = {
  OFFICIAL_ANTIGRAVITY_NAMES,
  DEFAULT_HAJIMI_APP,
  DEFAULT_APP_NAME,
  DEFAULT_BUNDLE_DISPLAY_NAME,
  DEFAULT_EXECUTABLE_NAME,
  DEFAULT_BUNDLE_ID,
  DEFAULT_URL_SCHEME,
  DEFAULT_USER_DATA_DIR_NAME,
  DEFAULT_APP_DESCRIPTION,
  ORIGINAL_HOME_DIR_NAME,
  DEFAULT_HOME_DIR_NAME,
  HOME_DIR_NAME_RE,
  readBundleExecutableName,
  resolveMainExecutablePath,
  getDefaultUserDataDir,
  normalizeHomeDirName,
  readBundleHomeDirName,
  resolveHomeDirName,
  withNoAsar,
  isOfficialAntigravityPath,
  assertNotOfficialAntigravityApp,
  getAppBundleRoot,
  getHajimiAppPath,
  getStateDir,
  findAsarPath,
  readAsarHeader,
  computeAsarHeaderSha256,
  builtinAsar,
  loadAsarEngine,
};

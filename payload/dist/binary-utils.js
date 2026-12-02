'use strict';
/**
 * Shared low-level binary helpers for 哈基米.app region unlock engines
 * (Mach-O / ELF64 Go .gopclntab scanning and adaptive ARM64 ValidateAndOnboardAccount branch analysis).
 */

const crypto = require('crypto');

const HOME_DIR_NAME_RE = /^\.[A-Za-z0-9_-]{6}$/;
const HOME_DIR_CORE_ANCHORS = [
  'oneharness/internal/fs/local/local.init',
  'codeassistclient.NewFileTokenStorage',
  'codeassistclient.DefaultKeyringMarkerPath',
  'sdk_executor.getStandalonePythonDir',
];
const HOME_DIR_SANDBOX_ANCHORS = [
  'autorun.extractGeminiParentHome',
  'policy.namesGeminiDir',
  'profiles.defaultProfile',
  'profiles.baseProfile',
];
const HOME_DIR_ALL_ANCHORS = [...HOME_DIR_CORE_ANCHORS, ...HOME_DIR_SANDBOX_ANCHORS];

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function signExtend(val, bits) {
  const shift = 32 - bits;
  return (val << shift) >> shift;
}

function readCString(buf, start, maxLen = 2048) {
  if (start < 0 || start >= buf.length) return '';
  let end = buf.indexOf(0, start);
  if (end < 0 || end - start > maxLen) {
    end = Math.min(buf.length, start + maxLen);
  }
  return buf.subarray(start, end).toString('utf8');
}

function decodeArm64BneTarget(word, instrOffset) {
  if (((word & 0xff00001f) >>> 0) !== 0x54000001) return null;
  const imm19 = signExtend((word >> 5) & 0x7ffff, 19);
  return instrOffset + imm19 * 4;
}

function decodeArm64CondBranchTarget(word, instrOffset) {
  if (((word & 0xff000010) >>> 0) !== 0x54000000) return null;
  const imm19 = signExtend((word >> 5) & 0x7ffff, 19);
  return instrOffset + imm19 * 4;
}

function decodeArm64UncondBranchTarget(word, instrOffset) {
  if (((word & 0xfc000000) >>> 0) !== 0x14000000) return null;
  const imm26 = signExtend(word & 0x03ffffff, 26);
  return instrOffset + imm26 * 4;
}

/**
 * Scan Go .gopclntab (Go 1.18+ 0xFFFFFFF0 / Go 1.20+ 0xFFFFFFF1) for target function suffixes.
 * @param {Buffer} buf
 * @param {string[]} targetSuffixes
 * @param {{ minLC?: number, maxNfunc?: number, resolveBase?: (pclnOff: number, textStart: number) => { goTextOff: number, goTextVA?: number, source?: string } }} [options]
 */
function scanGopclntabBySuffix(buf, targetSuffixes, options = {}) {
  const minLC = options.minLC ?? 0x04;
  const maxNfunc = options.maxNfunc ?? 500000;
  const suffixes = Array.isArray(targetSuffixes) ? targetSuffixes : [targetSuffixes];
  const magics = [
    Buffer.from([0xf1, 0xff, 0xff, 0xff, 0x00, 0x00, minLC, 0x08]),
    Buffer.from([0xf0, 0xff, 0xff, 0xff, 0x00, 0x00, minLC, 0x08]),
  ];

  let foundPcln = false;
  for (const pat of magics) {
    let pos = 0;
    while (pos >= 0 && pos < buf.length) {
      const i = buf.indexOf(pat, pos);
      if (i < 0) break;
      pos = i + 4;
      if (i + 72 > buf.length) continue;

      const nfunc = Number(buf.readBigUInt64LE(i + 8));
      const textStart = Number(buf.readBigUInt64LE(i + 24));
      const fnOff = Number(buf.readBigUInt64LE(i + 32));
      const pclnOff = Number(buf.readBigUInt64LE(i + 64));

      if (!(nfunc >= 1 && nfunc < maxNfunc)) continue;
      const functab = i + pclnOff;
      const fnname = i + fnOff;
      if (pclnOff <= 0 || fnOff <= 0 || functab + (nfunc + 1) * 8 > buf.length || fnname >= buf.length) {
        continue;
      }

      foundPcln = true;
      const base =
        typeof options.resolveBase === 'function'
          ? options.resolveBase(i, textStart)
          : { goTextOff: options.textOff || 0, goTextVA: options.textVA || 0, source: 'explicit' };
      const found = Object.create(null);
      let foundCount = 0;

      for (let k = 0; k < nfunc; k++) {
        const entryOff = buf.readUInt32LE(functab + k * 8);
        const funcOff = buf.readUInt32LE(functab + k * 8 + 4);
        const fo = functab + funcOff;
        if (fo + 8 > buf.length) continue;
        const nameOff = buf.readInt32LE(fo + 4);
        if (nameOff < 0 || fnname + nameOff >= buf.length) continue;
        const name = readCString(buf, fnname + nameOff);

        for (const suf of suffixes) {
          if (
            !found[suf] &&
            (name === suf || name.endsWith('/' + suf) || name.endsWith('.' + suf))
          ) {
            const nextEntryOff = buf.readUInt32LE(functab + (k + 1) * 8);
            const size = nextEntryOff > entryOff ? nextEntryOff - entryOff : 0;
            found[suf] = {
              name,
              entryOff,
              nextEntryOff,
              size,
              fnStart: base.goTextOff + entryOff,
              fnEnd: base.goTextOff + nextEntryOff,
              fnVA: (base.goTextVA || 0) + entryOff,
            };
            foundCount++;
          }
        }
        if (foundCount >= suffixes.length) break;
      }

      return {
        foundPcln: true,
        pclnOff: i,
        nfunc,
        goTextVA: base.goTextVA || 0,
        goTextOff: base.goTextOff,
        goTextSource: base.source || 'explicit',
        funcs: found,
      };
    }
  }

  return { foundPcln, funcs: Object.create(null) };
}

/**
 * Shared adaptive ARM64 instruction-pattern analyzer for authclient.ValidateAndOnboardAccount.
 * Distinguishes allowedTiers (BREAK_ONLY) vs ineligibleTiers (HAS_MATCH_BODY) loops across
 * both macOS Mach-O ARM64 and Linux ELF64 ARM64 binaries.
 */
function analyzeArm64RegionInRange(buf, fnStart, fnEnd, fnName) {
  let hasFreeTieConst = false;
  for (let p = fnStart; p <= fnEnd - 4; p += 4) {
    const w = buf.readUInt32LE(p);
    if (((w & 0x7fffffe0) >>> 0) === 0x528e4cc0) {
      hasFreeTieConst = true;
      break;
    }
  }

  const candidates = [];
  for (let p = fnStart; p <= fnEnd - 20; p += 4) {
    const w0 = buf.readUInt32LE(p);
    // cmp xN/wN, #9 (length of "free-tier")
    if (((w0 & 0x7ffffc1f) >>> 0) !== 0x7100241f) continue;

    const w1 = buf.readUInt32LE(p + 4);
    let T = decodeArm64BneTarget(w1, p + 4);
    let state = null;
    if (T !== null) {
      state = 'unpatched';
    } else {
      T = decodeArm64UncondBranchTarget(w1, p + 4);
      if (T !== null) state = 'patched';
    }
    if (T === null || T < fnStart || T >= p) continue;

    // Locate stage-3 tail check: cmp wM/xM, #0x72 ('r') ; b.ne T within [p+8, p+0x48)
    let tailEnd = null;
    let interBneCount = 0;
    const searchLimit = Math.min(fnEnd - 8, p + 0x48);
    for (let q = p + 8; q <= searchLimit; q += 4) {
      const wq0 = buf.readUInt32LE(q);
      const wq1 = buf.readUInt32LE(q + 4);
      if (((wq0 & 0x7ffffc1f) >>> 0) === 0x7101c81f) {
        const qt = decodeArm64BneTarget(wq1, q + 4);
        if (qt === T) {
          tailEnd = q + 8;
          break;
        }
      }
      if (decodeArm64BneTarget(wq0, q) === T) {
        interBneCount++;
      }
    }
    if (tailEnd === null || interBneCount < 1) continue;

    // Inspect loop-exit branches inside [T, min(p, T + 0x30))
    const loopExits = [];
    const loopScanEnd = Math.min(p, T + 0x30);
    for (let r = T; r < loopScanEnd; r += 4) {
      const wr = buf.readUInt32LE(r);
      const dest = decodeArm64CondBranchTarget(wr, r);
      if (dest !== null && dest >= tailEnd) {
        loopExits.push({ offset: r, dest });
      }
    }
    if (loopExits.length === 0) continue;

    const hasMatchBody = loopExits.some((e) => e.dest > tailEnd);
    const isBreakOnly = loopExits.every((e) => e.dest === tailEnd);
    candidates.push({ p, w0, w1, T, tailEnd, state, loopExits, hasMatchBody, isBreakOnly });
  }

  const ineligible = candidates.filter((c) => c.hasMatchBody);
  const allowed = candidates.filter((c) => c.isBreakOnly && !c.hasMatchBody);

  if (ineligible.length === 0) {
    return {
      ok: false,
      status: 'pattern_missing',
      code: 'PATTERN_NOT_FOUND',
      fnName,
      fnStart,
      fnEnd,
      hasFreeTieConst,
      allowedTiersCount: allowed.length,
      error: `在 ${fnName} 中未找到 free-tier 地区限制分支，新版反重力可能已移除或重构该逻辑`,
    };
  }

  if (ineligible.length > 1) {
    return {
      ok: false,
      status: 'ambiguous',
      code: 'AMBIGUOUS_MATCH',
      fnName,
      fnStart,
      fnEnd,
      error: `在 ValidateAndOnboardAccount 中命中 ${ineligible.length} 处候选分支，为安全起见停止处理`,
    };
  }

  if (allowed.some((c) => c.state !== 'unpatched')) {
    return {
      ok: false,
      status: 'corrupted_allowed_tiers',
      code: 'ALLOWED_TIERS_MODIFIED',
      fnName,
      error: '检测到 allowedTiers 循环被意外修改',
    };
  }

  const hit = ineligible[0];
  const branchOffset = hit.p + 4;
  const off26 = (hit.T - branchOffset) / 4;
  if (!Number.isInteger(off26) || off26 < -(1 << 25) || off26 >= (1 << 25)) {
    return {
      ok: false,
      status: 'out_of_range',
      code: 'BRANCH_OUT_OF_RANGE',
      fnName,
      error: '地区解锁跳转分支距离超出 ARM64 b 指令范围',
    };
  }

  const patchedWord = (0x14000000 | (off26 & 0x03ffffff)) >>> 0;
  const patchedBytes = Buffer.alloc(4);
  patchedBytes.writeUInt32LE(patchedWord, 0);

  return {
    ok: true,
    arch: 'arm64',
    status: hit.state,
    fnName,
    fnStart,
    fnEnd,
    cmpOffset: hit.p,
    branchOffset,
    branchLength: 4,
    relOffsetInFn: hit.p - fnStart,
    targetOffset: hit.T,
    currentWord: hit.w1 >>> 0,
    patchedWord,
    currentBytes: Buffer.from(buf.subarray(branchOffset, branchOffset + 4)),
    patchedBytes,
    allowedTiersCount: allowed.length,
    hasFreeTieConst,
  };
}

function extractArm64RodataRefs(buf, fnStart, fnEnd, textVA, textOff, vaToFileOff) {
  const pages = new Float64Array(32).fill(-1);
  const refs = [];
  const start = Math.max(0, fnStart);
  const end = Math.min(buf.length, fnEnd);
  for (let p = start; p + 4 <= end; p += 4) {
    const insn = buf.readUInt32LE(p);
    const pc = textVA + (p - textOff);
    // ADRP Xd, #imm
    if (((insn & 0x9f000000) >>> 0) === 0x90000000) {
      const rd = insn & 31;
      const immlo = (insn >>> 29) & 3;
      const immhi = (insn >>> 5) & 0x7ffff;
      let imm = (immhi << 2) | immlo;
      if (imm & 0x100000) imm -= 0x200000;
      pages[rd] = (pc - (pc % 4096)) + imm * 4096;
      continue;
    }
    // ADD Xd, Xn, #imm12 (64-bit, shift=0)
    if (((insn & 0xffc00000) >>> 0) === 0x91000000) {
      const rd = insn & 31;
      const rn = (insn >>> 5) & 31;
      const imm12 = (insn >>> 10) & 0xfff;
      if (pages[rn] >= 0) {
        const va = pages[rn] + imm12;
        const fo = vaToFileOff(va);
        if (fo !== null && fo >= 0 && fo < buf.length) {
          refs.push({ pc, va, fileOff: fo });
        }
      }
      if (rd === rn) pages[rd] = -1;
    }
  }
  return refs;
}

function extractX64RodataRefs(buf, fnStart, fnEnd, textVA, textOff, vaToFileOff) {
  const refs = [];
  const start = Math.max(0, fnStart);
  const end = Math.min(buf.length, fnEnd);
  for (let p = start; p + 7 <= end; p++) {
    const rex = buf[p];
    if (rex !== 0x48 && rex !== 0x4c) continue;
    if (buf[p + 1] !== 0x8d) continue;
    if ((buf[p + 2] & 0xc7) !== 0x05) continue;
    const disp = buf.readInt32LE(p + 3);
    const pc = textVA + (p - textOff);
    const va = pc + 7 + disp;
    const fo = vaToFileOff(va);
    if (fo !== null && fo >= 0 && fo < buf.length) {
      refs.push({ pc, va, fileOff: fo });
    }
  }
  return refs;
}

/**
 * Adaptive Go .rodata home-dir analyzer shared across Mach-O ARM64 and ELF64 (x86-64 / arm64).
 * Locates exact 7-byte dotdir literals referenced by core fs/token/sdk anchors and optional
 * sandbox policy anchors without modifying any prompt strings.
 */
function analyzeHomeDirInBinary(buf, container, options = {}) {
  const targetName = String(options.homeDirName || '.hajimi').trim();
  if (!HOME_DIR_NAME_RE.test(targetName)) {
    return {
      ok: false,
      status: 'invalid_target',
      code: 'INVALID_HOME_DIR_NAME',
      targetName,
      error: `无效数据根目录名 "${targetName}"（必须为 7 字节 dotdir，如 .hajimi 或 .gemini）`,
    };
  }

  const arch = container.arch;
  if (arch !== 'arm64' && arch !== 'x86-64') {
    return {
      ok: false,
      status: 'unsupported',
      code: 'UNSUPPORTED_ARCH',
      targetName,
      error: `不支持的二进制架构: ${arch}`,
    };
  }

  let funcs = options.funcs || null;
  if (!funcs) {
    const scanOpts = container.scanOptions || {
      minLC: arch === 'arm64' ? 0x04 : 0x01,
      textOff: container.textOff,
      textVA: container.textVA,
    };
    const scanned = scanGopclntabBySuffix(buf, HOME_DIR_ALL_ANCHORS, scanOpts);
    if (!scanned.foundPcln) {
      return {
        ok: false,
        status: 'pclntab_missing',
        code: 'PCLNTAB_NOT_FOUND',
        targetName,
        error: '找不到 Go .gopclntab 符号表，无法定位数据目录字面量',
      };
    }
    funcs = scanned.funcs;
  }

  const extractRefs = arch === 'arm64' ? extractArm64RodataRefs : extractX64RodataRefs;
  const vaToFileOff = container.vaToFileOff;
  const siteMap = new Map();
  const addSite = (offset, current, kind, anchor) => {
    const existing = siteMap.get(offset);
    if (existing) {
      if (kind === 'core') existing.kind = 'core';
      if (!existing.anchors.includes(anchor)) existing.anchors.push(anchor);
      return;
    }
    siteMap.set(offset, { offset, current, target: targetName, kind, anchors: [anchor] });
  };

  // 1. Core anchors (local.init + token storage + keyring marker + standalone python)
  const coreMatches = [];
  for (const anchor of HOME_DIR_CORE_ANCHORS) {
    const fn = funcs[anchor];
    if (!fn || fn.fnEnd <= fn.fnStart) continue;
    const refs = extractRefs(buf, fn.fnStart, fn.fnEnd, container.textVA, container.textOff, vaToFileOff);
    const localHits = [];
    for (const ref of refs) {
      if (ref.fileOff + 7 > buf.length) continue;
      const cand = buf.subarray(ref.fileOff, ref.fileOff + 7).toString('latin1');
      if (HOME_DIR_NAME_RE.test(cand)) {
        localHits.push({ offset: ref.fileOff, current: cand });
      }
    }
    // Deduplicate per anchor
    const byOff = new Map();
    for (const h of localHits) byOff.set(h.offset, h);
    let unique = Array.from(byOff.values());
    if (unique.length > 1) {
      const preferred = unique.filter((h) => h.current === '.gemini' || h.current === targetName);
      if (preferred.length === 1) unique = preferred;
    }
    if (unique.length === 1) {
      coreMatches.push({ anchor, ...unique[0] });
    } else if (unique.length > 1) {
      return {
        ok: false,
        status: 'ambiguous',
        code: 'AMBIGUOUS_HOME_DIR',
        targetName,
        error: `在 ${anchor} 中命中多处候选 7 字节目录字面量 (${unique.map((u) => u.current).join(', ')})，为安全起见停止处理`,
      };
    }
  }

  if (coreMatches.length === 0) {
    return {
      ok: false,
      status: 'symbol_missing',
      code: 'HOME_DIR_SYMBOL_NOT_FOUND',
      targetName,
      error: `未在二进制中找到数据根目录锚点 (${HOME_DIR_CORE_ANCHORS[0]})`,
    };
  }

  const coreNames = new Set(coreMatches.map((m) => m.current));
  if (coreNames.size > 1) {
    // Allow mixed state only if it's strictly between original .gemini and targetName
    const nonExpected = Array.from(coreNames).filter((n) => n !== '.gemini' && n !== targetName);
    if (nonExpected.length > 0) {
      return {
        ok: false,
        status: 'ambiguous',
        code: 'AMBIGUOUS_HOME_DIR',
        targetName,
        error: `核心锚点目录字面量不一致: ${Array.from(coreNames).join(', ')}`,
      };
    }
  }

  const primaryAnchorHit =
    coreMatches.find((m) => m.anchor === HOME_DIR_CORE_ANCHORS[0]) || coreMatches[0];
  const primaryCurrent = primaryAnchorHit.current;
  for (const m of coreMatches) {
    addSite(m.offset, m.current, 'core', m.anchor);
  }

  // 2. Optional sandbox policy anchors (strictly matched against primaryCurrent or targetName)
  const allowedNames = new Set([primaryCurrent, targetName]);
  for (const anchor of HOME_DIR_SANDBOX_ANCHORS) {
    const fn = funcs[anchor];
    if (!fn || fn.fnEnd <= fn.fnStart) continue;
    const refs = extractRefs(buf, fn.fnStart, fn.fnEnd, container.textVA, container.textOff, vaToFileOff);
    for (const ref of refs) {
      const fo = ref.fileOff;
      if (fo + 8 > buf.length) continue;
      const prefixByte = buf[fo];
      if (anchor === 'autorun.extractGeminiParentHome') {
        if (prefixByte !== 0x2f && prefixByte !== 0x5c) continue;
        const cand = buf.subarray(fo + 1, fo + 8).toString('latin1');
        if (allowedNames.has(cand)) addSite(fo + 1, cand, 'sandbox', anchor);
      } else if (anchor === 'policy.namesGeminiDir') {
        if (prefixByte !== 0x2f) continue;
        const cand = buf.subarray(fo + 1, fo + 8).toString('latin1');
        if (allowedNames.has(cand)) addSite(fo + 1, cand, 'sandbox', anchor);
      } else if (anchor === 'profiles.defaultProfile') {
        if (prefixByte !== 0x2f || fo + 9 > buf.length || buf[fo + 8] !== 0x2f) continue;
        const cand = buf.subarray(fo + 1, fo + 8).toString('latin1');
        if (allowedNames.has(cand)) addSite(fo + 1, cand, 'sandbox', anchor);
      } else if (anchor === 'profiles.baseProfile') {
        if (prefixByte !== 0x2f || fo + 16 > buf.length) continue;
        const cand = buf.subarray(fo + 1, fo + 8).toString('latin1');
        const tail = buf.subarray(fo + 8, fo + 16).toString('latin1');
        if (tail === '/config/' && allowedNames.has(cand)) {
          addSite(fo + 1, cand, 'sandbox', anchor);
        }
      }
    }
  }

  const sites = Array.from(siteMap.values()).sort((a, b) => a.offset - b.offset);
  const allMatchTarget = sites.every((s) => s.current === targetName);
  const coreSiteCount = sites.filter((s) => s.kind === 'core').length;
  const sandboxSiteCount = sites.filter((s) => s.kind === 'sandbox').length;

  return {
    ok: true,
    arch,
    status: allMatchTarget ? 'patched' : 'unpatched',
    targetName,
    currentName: primaryCurrent,
    sites,
    coreSiteCount,
    sandboxSiteCount,
  };
}

function applyHomeDirSitesToBuffer(buf, analysis) {
  if (!analysis || !analysis.ok || !Array.isArray(analysis.sites)) {
    throw new Error(analysis?.error || '无效的 home-dir 分析结果');
  }
  const targetBuf = Buffer.from(analysis.targetName, 'ascii');
  if (targetBuf.length !== 7) {
    throw new Error(`目标目录名字节长度必须为 7: ${analysis.targetName}`);
  }
  let changedCount = 0;
  for (const site of analysis.sites) {
    const cur = buf.subarray(site.offset, site.offset + 7).toString('latin1');
    if (cur !== site.current) {
      throw new Error(
        `数据目录补丁位点 0x${site.offset.toString(16)} 内容变更 (expected=${site.current}, actual=${cur})`
      );
    }
    if (cur !== analysis.targetName) {
      targetBuf.copy(buf, site.offset);
      changedCount++;
    }
  }
  return { changedCount, sites: analysis.sites };
}

module.exports = {
  HOME_DIR_NAME_RE,
  HOME_DIR_CORE_ANCHORS,
  HOME_DIR_SANDBOX_ANCHORS,
  HOME_DIR_ALL_ANCHORS,
  sha256Buffer,
  signExtend,
  readCString,
  decodeArm64BneTarget,
  decodeArm64CondBranchTarget,
  decodeArm64UncondBranchTarget,
  scanGopclntabBySuffix,
  analyzeArm64RegionInRange,
  extractArm64RodataRefs,
  extractX64RodataRefs,
  analyzeHomeDirInBinary,
  applyHomeDirSitesToBuffer,
};

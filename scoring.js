/* 兩桌橋牌 IMP 計分核心模組（純前端、支援直接以 file:// 開啟） */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  root.BridgeScoring = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // WBF 官方標準 IMP 對照表（共 25 個級距，區間採上界不含）
  const IMP_THRESHOLDS = [
    20, 50, 90, 130, 170, 220, 270, 320, 370, 430, 500, 600,
    750, 900, 1100, 1300, 1500, 1750, 2000, 2250, 2500, 3000, 3500, 4000
  ];

  const IMP_TABLE = [
    { min: 0, max: 10, imp: 0, label: '0 – 10' },
    { min: 20, max: 40, imp: 1, label: '20 – 40' },
    { min: 50, max: 80, imp: 2, label: '50 – 80' },
    { min: 90, max: 120, imp: 3, label: '90 – 120' },
    { min: 130, max: 160, imp: 4, label: '130 – 160' },
    { min: 170, max: 210, imp: 5, label: '170 – 210' },
    { min: 220, max: 260, imp: 6, label: '220 – 260' },
    { min: 270, max: 310, imp: 7, label: '270 – 310' },
    { min: 320, max: 360, imp: 8, label: '320 – 360' },
    { min: 370, max: 420, imp: 9, label: '370 – 420' },
    { min: 430, max: 490, imp: 10, label: '430 – 490' },
    { min: 500, max: 590, imp: 11, label: '500 – 590' },
    { min: 600, max: 740, imp: 12, label: '600 – 740' },
    { min: 750, max: 890, imp: 13, label: '750 – 890' },
    { min: 900, max: 1090, imp: 14, label: '900 – 1090' },
    { min: 1100, max: 1290, imp: 15, label: '1100 – 1290' },
    { min: 1300, max: 1490, imp: 16, label: '1300 – 1490' },
    { min: 1500, max: 1740, imp: 17, label: '1500 – 1740' },
    { min: 1750, max: 1990, imp: 18, label: '1750 – 1990' },
    { min: 2000, max: 2240, imp: 19, label: '2000 – 2240' },
    { min: 2250, max: 2490, imp: 20, label: '2250 – 2490' },
    { min: 2500, max: 2990, imp: 21, label: '2500 – 2990' },
    { min: 3000, max: 3490, imp: 22, label: '3000 – 3490' },
    { min: 3500, max: 3990, imp: 23, label: '3500 – 3990' },
    { min: 4000, max: null, imp: 24, label: '4000+' }
  ];

  const DEALERS = ['N', 'E', 'S', 'W'];
  const DEALER_LABELS = { N: '北', E: '東', S: '南', W: '西' };
  const VUL_CODES = ['NONE', 'NS', 'EW', 'BOTH'];
  const VUL_LABELS = {
    NONE: '雙方無身價',
    NS: '南北有身價',
    EW: '東西有身價',
    BOTH: '雙方有身價'
  };
  const VUL_SHORT_LABELS = {
    NONE: '無',
    NS: '南北',
    EW: '東西',
    BOTH: '雙方'
  };

  const STRAIN_SYMBOLS = {
    C: '♣',
    D: '♦',
    H: '♥',
    S: '♠',
    NT: 'NT'
  };

  const SHARE_PREFIX = 'BRG2:';
  const SHARE_PREFIX_V1 = 'BRG1:';

  /**
   * 取得標準 16 副複式橋牌循環中的發牌人與身價資訊
   */
  function getBoardMeta(boardNumber) {
    const rawNum = Math.floor(Number(boardNumber));
    const num = Number.isFinite(rawNum) && rawNum >= 1 ? rawNum : 1;
    const n = ((num - 1) % 16) + 1;
    const dealer = DEALERS[(n - 1) % 4];
    const vul = VUL_CODES[((n - 1) + Math.floor((n - 1) / 4)) % 4];
    return {
      boardNumber: num,
      cycleNumber: n,
      dealer: dealer,
      dealerLabel: DEALER_LABELS[dealer],
      vul: vul,
      vulLabel: VUL_LABELS[vul],
      vulShort: VUL_SHORT_LABELS[vul]
    };
  }

  /**
   * 格式化合約顯示文字（例如：4♠X 南 -1、3NT 東 +1、6♥ 北 =）
   */
  function formatContractText(params) {
    if (!params || params.isPassOut) {
      return '全派司';
    }
    const level = Number(params.level);
    const strain = params.strain;
    const doubled = Number(params.doubled) || 0;
    const declarer = params.declarer;
    const result = Number(params.result) || 0;

    const strainText = STRAIN_SYMBOLS[strain] || strain;
    const doubleText = doubled === 2 ? 'XX' : doubled === 1 ? 'X' : '';
    const declarerText = DEALER_LABELS[declarer] || declarer;
    const resultText = result === 0 ? '=' : result > 0 ? '+' + result : String(result);

    return level + strainText + doubleText + ' ' + declarerText + ' ' + resultText;
  }

  /**
   * 計算單副合約的南北方得分與分數組成明細
   */
  function calculateContractScore(options) {
    if (!options || options.isPassOut) {
      return {
        nsScore: 0,
        declarerScore: 0,
        isVul: false,
        breakdown: '全派司（0 分）',
        contractText: '全派司'
      };
    }

    const level = Math.min(7, Math.max(1, Math.floor(Number(options.level) || 1)));
    const strain = options.strain;
    const doubled = Number(options.doubled) || 0;
    const declarer = options.declarer;
    const vul = options.vul || 'NONE';
    const minResult = -(6 + level);
    const maxResult = 7 - level;
    const rawResult = Math.floor(Number(options.result) || 0);
    const result = Math.min(maxResult, Math.max(minResult, rawResult));

    const declarerSide = (declarer === 'N' || declarer === 'S') ? 'NS' : 'EW';
    const isVul = vul === 'BOTH' || vul === declarerSide;
    const contractText = formatContractText({
      isPassOut: false,
      level: level,
      strain: strain,
      doubled: doubled,
      declarer: declarer,
      result: result
    });

    if (result >= 0) {
      let base = 0;
      if (strain === 'C' || strain === 'D') {
        base = level * 20;
      } else if (strain === 'H' || strain === 'S') {
        base = level * 30;
      } else {
        base = 40 + (level - 1) * 30;
      }

      const multiplier = doubled === 2 ? 4 : doubled === 1 ? 2 : 1;
      const trickScore = base * multiplier;
      const gameBonus = trickScore >= 100 ? (isVul ? 500 : 300) : 50;
      const slamBonus = level === 6 ? (isVul ? 750 : 500) : level === 7 ? (isVul ? 1500 : 1000) : 0;
      const insultBonus = doubled === 2 ? 100 : doubled === 1 ? 50 : 0;

      let overtrickScore = 0;
      if (result > 0) {
        if (doubled === 0) {
          overtrickScore = result * ((strain === 'C' || strain === 'D') ? 20 : 30);
        } else if (doubled === 1) {
          overtrickScore = result * (isVul ? 200 : 100);
        } else {
          overtrickScore = result * (isVul ? 400 : 200);
        }
      }

      const declarerScore = trickScore + gameBonus + slamBonus + insultBonus + overtrickScore;
      const nsScore = declarerSide === 'NS' ? declarerScore : -declarerScore;

      const parts = ['墩分 ' + trickScore];
      parts.push((trickScore >= 100 ? '成局獎分 ' : '部分合約獎分 ') + gameBonus);
      if (slamBonus > 0) {
        parts.push((level === 7 ? '大滿貫獎分 ' : '小滿貫獎分 ') + slamBonus);
      }
      if (insultBonus > 0) {
        parts.push((doubled === 2 ? '再賭倍作成獎分 ' : '賭倍作成獎分 ') + insultBonus);
      }
      if (overtrickScore > 0) {
        parts.push('超墩 ' + result + ' 墩 +' + overtrickScore);
      }

      return {
        nsScore: nsScore,
        declarerScore: declarerScore,
        isVul: isVul,
        breakdown: parts.join(' + ') + ' = ' + declarerScore,
        contractText: contractText
      };
    }

    // 宕約（Defeated）
    const down = -result;
    let penalty = 0;
    if (doubled === 0) {
      penalty = down * (isVul ? 100 : 50);
    } else {
      let doubledPenalty = 0;
      if (!isVul) {
        if (down === 1) {
          doubledPenalty = 100;
        } else if (down <= 3) {
          doubledPenalty = 100 + (down - 1) * 200;
        } else {
          doubledPenalty = 500 + (down - 3) * 300;
        }
      } else {
        doubledPenalty = 200 + (down - 1) * 300;
      }
      penalty = doubled === 2 ? doubledPenalty * 2 : doubledPenalty;
    }

    const declarerScore = -penalty;
    const nsScore = declarerSide === 'NS' ? -penalty : penalty;
    const vulText = isVul ? '有身價' : '無身價';
    const doubleText = doubled === 2 ? '再賭倍' : doubled === 1 ? '賭倍' : '無賭倍';
    const breakdown = vulText + doubleText + '宕 ' + down + ' 墩 = ' + declarerScore;

    return {
      nsScore: nsScore,
      declarerScore: declarerScore,
      isVul: isVul,
      breakdown: breakdown,
      contractText: contractText
    };
  }

  /**
   * 將兩桌分數差換算為標準 IMP
   */
  function scoreDiffToImp(netDiff) {
    const diff = Number(netDiff) || 0;
    const absDiff = Math.abs(diff);
    let imp = 24;
    for (let i = 0; i < IMP_THRESHOLDS.length; i += 1) {
      if (absDiff < IMP_THRESHOLDS[i]) {
        imp = i;
        break;
      }
    }
    return {
      imp: imp,
      winner: diff > 0 ? 'teamA' : diff < 0 ? 'teamB' : 'tie'
    };
  }

  function hasValidScore(entry) {
    return Boolean(entry && typeof entry.nsScore === 'number' && Number.isFinite(entry.nsScore));
  }

  /**
   * 比較單副牌的 A、B 兩桌成績
   * 甲隊坐法：A 桌南北 + B 桌東西
   * 乙隊坐法：A 桌東西 + B 桌南北
   * 淨分差 = A 桌南北分 - B 桌南北分
   */
  function compareBoard(entryA, entryB) {
    const hasA = hasValidScore(entryA);
    const hasB = hasValidScore(entryB);
    if (!hasA || !hasB) {
      return {
        ready: false,
        scoreA: hasA ? entryA.nsScore : null,
        scoreB: hasB ? entryB.nsScore : null,
        netDiff: null,
        teamAImp: null,
        teamBImp: null,
        winner: null
      };
    }

    const scoreA = entryA.nsScore;
    const scoreB = entryB.nsScore;
    const netDiff = scoreA - scoreB;
    const result = scoreDiffToImp(netDiff);

    return {
      ready: true,
      scoreA: scoreA,
      scoreB: scoreB,
      netDiff: netDiff,
      teamAImp: result.winner === 'teamA' ? result.imp : 0,
      teamBImp: result.winner === 'teamB' ? result.imp : 0,
      winner: result.winner
    };
  }

  /**
   * 彙整整場比賽的 IMP 統計
   */
  function summarizeMatch(boardNumbers, entries) {
    const list = Array.isArray(boardNumbers) ? boardNumbers : [];
    const tableA = (entries && entries.tableA) || {};
    const tableB = (entries && entries.tableB) || {};

    let playedBoth = 0;
    let playedA = 0;
    let playedB = 0;
    let teamAImps = 0;
    let teamBImps = 0;

    for (let i = 0; i < list.length; i += 1) {
      const key = String(list[i]);
      const entryA = tableA[key];
      const entryB = tableB[key];
      if (hasValidScore(entryA)) {
        playedA += 1;
      }
      if (hasValidScore(entryB)) {
        playedB += 1;
      }
      const cmp = compareBoard(entryA, entryB);
      if (cmp.ready) {
        playedBoth += 1;
        teamAImps += cmp.teamAImp;
        teamBImps += cmp.teamBImp;
      }
    }

    const impDiff = teamAImps - teamBImps;
    return {
      totalBoards: list.length,
      playedBoth: playedBoth,
      playedA: playedA,
      playedB: playedB,
      teamAImps: teamAImps,
      teamBImps: teamBImps,
      impDiff: impDiff,
      leader: impDiff > 0 ? 'teamA' : impDiff < 0 ? 'teamB' : 'tie'
    };
  }

  /**
   * 支援中文 UTF-8 的 Base64URL 編碼
   */
  function utf8ToBase64Url(text) {
    const encoder = new TextEncoder();
    const bytes = encoder.encode(text);
    let binary = '';
    for (let i = 0; i < bytes.length; i += 1) {
      binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  /**
   * 支援中文 UTF-8 的 Base64URL 解碼
   */
  function base64UrlToUtf8(b64url) {
    let base64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
    const pad = base64.length % 4;
    if (pad) {
      base64 += '='.repeat(4 - pad);
    }
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    const decoder = new TextDecoder();
    return decoder.decode(bytes);
  }

  /**
   * 轉義精簡格式中的特殊分隔符號（必須最先轉義 %）
   */
  function escapeToken(str) {
    return String(str || '')
      .replace(/%/g, '%25')
      .replace(/,/g, '%2C')
      .replace(/~/g, '%7E')
      .replace(/\//g, '%2F')
      .replace(/\r/g, '')
      .replace(/\n/g, '%0A');
  }

  /**
   * 還原精簡格式中的特殊分隔符號（必須最後還原 %25）
   */
  function unescapeToken(str) {
    return String(str || '')
      .replace(/%0A/g, '\n')
      .replace(/%2F/g, '/')
      .replace(/%7E/g, '~')
      .replace(/%2C/g, ',')
      .replace(/%25/g, '%');
  }

  function cleanHeaderField(str) {
    return String(str || '').replace(/[|\r\n]+/g, ' ').trim();
  }

  /**
   * 將單桌牌局序列化為 BRG2 超精簡格式：起始牌號:slot1,slot2,...
   */
  function serializeTableCompact(tableMap, includeNotes) {
    if (!tableMap || typeof tableMap !== 'object') {
      return '';
    }
    const keys = Object.keys(tableMap);
    const boardNums = [];
    for (let i = 0; i < keys.length; i += 1) {
      const num = Math.floor(Number(keys[i]));
      if (Number.isFinite(num) && num >= 1 && hasValidScore(tableMap[keys[i]])) {
        boardNums.push(num);
      }
    }
    if (boardNums.length === 0) {
      return '';
    }

    let minB = boardNums[0];
    let maxB = boardNums[0];
    for (let i = 1; i < boardNums.length; i += 1) {
      if (boardNums[i] < minB) minB = boardNums[i];
      if (boardNums[i] > maxB) maxB = boardNums[i];
    }

    const slots = [];
    for (let b = minB; b <= maxB; b += 1) {
      const entry = tableMap[String(b)];
      if (!hasValidScore(entry)) {
        slots.push('');
        continue;
      }

      let mainPart = '';
      if (entry.mode === 'manual') {
        mainPart = 'M' + Math.round(entry.nsScore);
        if (entry.contractText) {
          mainPart += '/' + escapeToken(entry.contractText);
        }
      } else if (entry.isPassOut) {
        mainPart = 'P';
      } else {
        const level = Math.min(7, Math.max(1, Math.floor(Number(entry.level) || 1)));
        const strainCode = entry.strain === 'NT' ? 'N' : entry.strain;
        const doubleCode = Number(entry.doubled) === 2 ? 'r' : Number(entry.doubled) === 1 ? 'x' : '';
        const declarer = entry.declarer || 'N';
        const resNum = typeof entry.result === 'number' ? Math.round(entry.result) : 0;
        const resultCode = resNum > 0 ? '+' + resNum : resNum < 0 ? String(resNum) : '';
        mainPart = String(level) + strainCode + doubleCode + declarer + resultCode;
      }

      if (includeNotes && entry.note) {
        mainPart += '~' + escapeToken(entry.note);
      }
      slots.push(mainPart);
    }

    return minB + ':' + slots.join(',');
  }

  /**
   * 將 BRG2 單桌精簡字串還原為完整的牌局物件集合
   */
  function deserializeTableCompact(line) {
    const clean = {};
    if (!line) {
      return clean;
    }
    const colonIdx = line.indexOf(':');
    if (colonIdx <= 0) {
      throw new Error('BRG2 分享代碼桌次格式錯誤。');
    }
    const baseBoard = Math.floor(Number(line.slice(0, colonIdx)));
    if (!Number.isFinite(baseBoard) || baseBoard < 1) {
      throw new Error('BRG2 分享代碼起始牌號錯誤。');
    }

    const rest = line.slice(colonIdx + 1);
    const slots = rest === '' ? [] : rest.split(',');

    for (let i = 0; i < slots.length; i += 1) {
      const slot = slots[i];
      if (!slot) {
        continue;
      }
      const boardNum = baseBoard + i;
      const tildeIdx = slot.indexOf('~');
      const mainPart = tildeIdx >= 0 ? slot.slice(0, tildeIdx) : slot;
      const note = tildeIdx >= 0 ? unescapeToken(slot.slice(tildeIdx + 1)) : '';

      if (mainPart === 'P') {
        const calc = calculateContractScore({ isPassOut: true });
        clean[String(boardNum)] = {
          mode: 'contract',
          nsScore: calc.nsScore,
          contractText: calc.contractText,
          breakdown: calc.breakdown,
          note: note.slice(0, 120),
          isPassOut: true,
          level: null,
          strain: null,
          doubled: 0,
          declarer: null,
          result: 0,
          updatedAt: Date.now()
        };
      } else if (mainPart.charAt(0) === 'M') {
        const body = mainPart.slice(1);
        const slashIdx = body.indexOf('/');
        const scoreStr = slashIdx >= 0 ? body.slice(0, slashIdx) : body;
        const contractText = slashIdx >= 0 ? unescapeToken(body.slice(slashIdx + 1)).slice(0, 60) : '';
        const nsScore = Number(scoreStr);
        if (!Number.isFinite(nsScore)) {
          throw new Error('BRG2 手動分數格式錯誤（第 ' + boardNum + ' 副）。');
        }
        clean[String(boardNum)] = {
          mode: 'manual',
          nsScore: Math.round(nsScore),
          contractText: contractText,
          breakdown: contractText ? contractText + '（手動輸入）' : '手動輸入分數',
          note: note.slice(0, 120),
          isPassOut: false,
          level: null,
          strain: null,
          doubled: 0,
          declarer: null,
          result: 0,
          updatedAt: Date.now()
        };
      } else {
        const match = mainPart.match(/^([1-7])([CDHSN])([xr]?)([NESW])([+-]\d+)?$/);
        if (!match) {
          throw new Error('BRG2 合約格式錯誤（第 ' + boardNum + ' 副）。');
        }
        const level = Number(match[1]);
        const strain = match[2] === 'N' ? 'NT' : match[2];
        const doubled = match[3] === 'r' ? 2 : match[3] === 'x' ? 1 : 0;
        const declarer = match[4];
        const result = match[5] ? Number(match[5]) : 0;
        const meta = getBoardMeta(boardNum);
        const calc = calculateContractScore({
          isPassOut: false,
          level: level,
          strain: strain,
          doubled: doubled,
          declarer: declarer,
          result: result,
          vul: meta.vul
        });
        clean[String(boardNum)] = {
          mode: 'contract',
          nsScore: calc.nsScore,
          contractText: calc.contractText,
          breakdown: calc.breakdown,
          note: note.slice(0, 120),
          isPassOut: false,
          level: level,
          strain: strain,
          doubled: doubled,
          declarer: declarer,
          result: result,
          updatedAt: Date.now()
        };
      }
    }

    return clean;
  }

  /**
   * 將牌局資料編碼為超精簡的 BRG2: 分享代碼
   */
  function encodeSharePayload(payload) {
    const scope = payload && (payload.scope === 'tableA' || payload.scope === 'tableB')
      ? payload.scope
      : 'both';
    const includeNotes = !(payload && payload.includeNotes === false);
    const teamAName = String((payload && payload.teamAName) || '甲隊').trim() || '甲隊';
    const teamBName = String((payload && payload.teamBName) || '乙隊').trim() || '乙隊';
    const startBoard = Math.max(1, Math.floor(Number(payload && payload.startBoard) || 1));
    const boardCount = Math.max(1, Math.floor(Number(payload && payload.boardCount) || 16));
    const sourceEntries = (payload && payload.entries) || {};

    const scopeCode = scope === 'tableA' ? 'A' : scope === 'tableB' ? 'B' : '2';
    const headerParts = [scopeCode, String(startBoard), String(boardCount)];
    if (scope === 'both') {
      const cleanA = teamAName === '甲隊' ? '' : cleanHeaderField(teamAName);
      const cleanB = teamBName === '乙隊' ? '' : cleanHeaderField(teamBName);
      if (cleanB) {
        headerParts.push(cleanA, cleanB);
      } else if (cleanA) {
        headerParts.push(cleanA);
      }
    }

    const lines = [headerParts.join('|')];
    if (scope === 'tableA') {
      lines.push(serializeTableCompact(sourceEntries.tableA, includeNotes));
    } else if (scope === 'tableB') {
      lines.push(serializeTableCompact(sourceEntries.tableB, includeNotes));
    } else {
      lines.push(serializeTableCompact(sourceEntries.tableA, includeNotes));
      lines.push(serializeTableCompact(sourceEntries.tableB, includeNotes));
    }

    return SHARE_PREFIX + utf8ToBase64Url(lines.join('\n'));
  }

  function validateEntryObject(entry) {
    if (!entry || typeof entry !== 'object') {
      return null;
    }
    const nsScore = Number(entry.nsScore);
    if (!Number.isFinite(nsScore)) {
      return null;
    }
    return {
      mode: entry.mode === 'manual' ? 'manual' : 'contract',
      nsScore: Math.round(nsScore),
      contractText: typeof entry.contractText === 'string' ? entry.contractText.slice(0, 60) : '',
      breakdown: typeof entry.breakdown === 'string' ? entry.breakdown.slice(0, 120) : '',
      note: typeof entry.note === 'string' ? entry.note.slice(0, 120) : '',
      isPassOut: Boolean(entry.isPassOut),
      level: entry.level ? Number(entry.level) : null,
      strain: entry.strain || null,
      doubled: Number(entry.doubled) || 0,
      declarer: entry.declarer || null,
      result: typeof entry.result === 'number' ? entry.result : 0,
      updatedAt: Number(entry.updatedAt) || Date.now()
    };
  }

  function sanitizeTableMap(tableMap) {
    const clean = {};
    if (!tableMap || typeof tableMap !== 'object') {
      return clean;
    }
    const keys = Object.keys(tableMap);
    for (let i = 0; i < keys.length; i += 1) {
      const num = Math.floor(Number(keys[i]));
      if (!Number.isFinite(num) || num < 1) {
        continue;
      }
      const valid = validateEntryObject(tableMap[keys[i]]);
      if (valid) {
        clean[String(num)] = valid;
      }
    }
    return clean;
  }

  /**
   * 解碼分享代碼（支援 BRG2:...、舊版 BRG1:...、含 #import= 的完整網址、或原始 JSON 備份）
   */
  function decodeSharePayload(input) {
    if (typeof input !== 'string') {
      throw new Error('請貼上有效的分享代碼或 JSON 備份內容。');
    }
    let text = input.trim();
    if (!text) {
      throw new Error('內容為空，請先貼上分享代碼或匯入檔案。');
    }

    // 支援完整網址內的 #import=BRG2:... 或 #import=BRG1:...
    const hashMatch = text.match(/#import=(BRG[12]:[A-Za-z0-9\-_]+)/);
    if (hashMatch) {
      text = hashMatch[1];
    }

    // BRG2 超精簡格式
    if (text.indexOf(SHARE_PREFIX) === 0) {
      const encoded = text.slice(SHARE_PREFIX.length).replace(/\s+/g, '');
      let rawText;
      try {
        rawText = base64UrlToUtf8(encoded);
      } catch (err) {
        throw new Error('分享代碼格式錯誤或已損毀，請確認是否完整複製。');
      }

      const lines = rawText.split('\n');
      const headerParts = (lines[0] || '').split('|');
      if (headerParts.length < 3) {
        throw new Error('BRG2 分享代碼標頭資訊不完整。');
      }

      const scopeCode = headerParts[0];
      if (scopeCode !== 'A' && scopeCode !== 'B' && scopeCode !== '2') {
        throw new Error('BRG2 分享代碼桌次標記不正確。');
      }

      const scope = scopeCode === 'A' ? 'tableA' : scopeCode === 'B' ? 'tableB' : 'both';
      const startBoard = Math.max(1, Math.floor(Number(headerParts[1]) || 1));
      const boardCount = Math.max(1, Math.floor(Number(headerParts[2]) || 16));
      const teamAName = scope === 'both' ? (cleanHeaderField(headerParts[3]) || '甲隊') : '';
      const teamBName = scope === 'both' ? (cleanHeaderField(headerParts[4]) || '乙隊') : '';

      const entries = {};
      if (scope === 'tableA') {
        entries.tableA = deserializeTableCompact(lines[1] || '');
      } else if (scope === 'tableB') {
        entries.tableB = deserializeTableCompact(lines[1] || '');
      } else {
        entries.tableA = deserializeTableCompact(lines[1] || '');
        entries.tableB = deserializeTableCompact(lines[2] || '');
      }

      return {
        v: 2,
        scope: scope,
        teamAName: teamAName,
        teamBName: teamBName,
        startBoard: startBoard,
        boardCount: boardCount,
        entries: entries
      };
    }

    let parsed;
    if (text.indexOf(SHARE_PREFIX_V1) === 0) {
      const encoded = text.slice(SHARE_PREFIX_V1.length).replace(/\s+/g, '');
      try {
        parsed = JSON.parse(base64UrlToUtf8(encoded));
      } catch (err) {
        throw new Error('分享代碼格式錯誤或已損毀，請確認是否完整複製。');
      }
    } else if (text.indexOf('{') === 0) {
      try {
        parsed = JSON.parse(text);
      } catch (err) {
        throw new Error('JSON 備份格式不正確，無法解析。');
      }
    } else {
      throw new Error('無法辨識代碼格式（應以 BRG2: 或舊版 BRG1: 開頭，或為 JSON 備份內容）。');
    }

    if (!parsed || typeof parsed !== 'object' || !parsed.entries || typeof parsed.entries !== 'object') {
      throw new Error('資料缺少必要的牌局紀錄欄位（entries）。');
    }

    let scope = parsed.scope;
    if (scope !== 'tableA' && scope !== 'tableB' && scope !== 'both') {
      const hasA = Boolean(parsed.entries.tableA);
      const hasB = Boolean(parsed.entries.tableB);
      if (hasA && !hasB) {
        scope = 'tableA';
      } else if (hasB && !hasA) {
        scope = 'tableB';
      } else {
        scope = 'both';
      }
    }

    const entries = {};
    if (scope === 'tableA' || scope === 'both') {
      entries.tableA = sanitizeTableMap(parsed.entries.tableA);
    }
    if (scope === 'tableB' || scope === 'both') {
      entries.tableB = sanitizeTableMap(parsed.entries.tableB);
    }

    return {
      v: 1,
      scope: scope,
      teamAName: String(parsed.teamAName || '').trim(),
      teamBName: String(parsed.teamBName || '').trim(),
      startBoard: Math.max(1, Math.floor(Number(parsed.startBoard) || 1)),
      boardCount: Math.max(1, Math.floor(Number(parsed.boardCount) || 16)),
      entries: entries
    };
  }

  /**
   * 合併匯入資料至目前狀態（僅更新 scope 指定的桌次，不會覆蓋另一桌）
   */
  function mergeImportPayload(currentState, decodedPayload) {
    const scope = decodedPayload.scope;
    const nextState = {
      teamAName: currentState.teamAName || '甲隊',
      teamBName: currentState.teamBName || '乙隊',
      startBoard: Math.max(1, Math.floor(Number(currentState.startBoard) || 1)),
      boardCount: Math.max(1, Math.floor(Number(currentState.boardCount) || 16)),
      entries: {
        tableA: Object.assign({}, (currentState.entries && currentState.entries.tableA) || {}),
        tableB: Object.assign({}, (currentState.entries && currentState.entries.tableB) || {})
      }
    };

    if (scope === 'both') {
      if (decodedPayload.teamAName) {
        nextState.teamAName = decodedPayload.teamAName;
      }
      if (decodedPayload.teamBName) {
        nextState.teamBName = decodedPayload.teamBName;
      }
    }

    let importedCount = 0;
    let overwrittenCount = 0;
    let minBoard = nextState.startBoard;
    let maxBoard = nextState.startBoard + nextState.boardCount - 1;

    const targetTables = scope === 'both' ? ['tableA', 'tableB'] : [scope];
    for (let t = 0; t < targetTables.length; t += 1) {
      const tableKey = targetTables[t];
      const incoming = (decodedPayload.entries && decodedPayload.entries[tableKey]) || {};
      const keys = Object.keys(incoming);
      for (let i = 0; i < keys.length; i += 1) {
        const key = keys[i];
        const boardNum = Number(key);
        if (boardNum < minBoard) {
          minBoard = boardNum;
        }
        if (boardNum > maxBoard) {
          maxBoard = boardNum;
        }
        if (hasValidScore(nextState.entries[tableKey][key])) {
          overwrittenCount += 1;
        }
        nextState.entries[tableKey][key] = incoming[key];
        importedCount += 1;
      }
    }

    // 若匯入的牌號超出目前範圍，自動擴充牌數
    const importedEnd = decodedPayload.startBoard + decodedPayload.boardCount - 1;
    if (decodedPayload.startBoard < minBoard && scope === 'both') {
      minBoard = decodedPayload.startBoard;
    }
    if (importedEnd > maxBoard && importedCount === 0 && scope === 'both') {
      maxBoard = importedEnd;
    }
    nextState.startBoard = minBoard;
    nextState.boardCount = Math.max(nextState.boardCount, maxBoard - minBoard + 1);

    return {
      nextState: nextState,
      importedCount: importedCount,
      overwrittenCount: overwrittenCount,
      scope: scope
    };
  }

  function formatSignedScore(score) {
    if (score === null || score === undefined) {
      return '—';
    }
    return score > 0 ? '+' + score : String(score);
  }

  /**
   * 產生適合貼上到 LINE 的繁體中文戰報文字
   */
  function formatLineReport(state) {
    const startBoard = Math.max(1, Math.floor(Number(state.startBoard) || 1));
    const boardCount = Math.max(1, Math.floor(Number(state.boardCount) || 16));
    const boardNumbers = [];
    for (let i = 0; i < boardCount; i += 1) {
      boardNumbers.push(startBoard + i);
    }

    const teamA = state.teamAName || '甲隊';
    const teamB = state.teamBName || '乙隊';
    const summary = summarizeMatch(boardNumbers, state.entries);

    const lines = [
      '♠♥ 兩桌橋牌 IMP 戰報 ♦♣',
      '【對戰】' + teamA + ' vs ' + teamB,
      '【坐法】' + teamA + '＝A桌南北 + B桌東西｜' + teamB + '＝A桌東西 + B桌南北',
      '【總 IMP】' + teamA + ' ' + summary.teamAImps + ' : ' + summary.teamBImps + ' ' + teamB +
        '（已對比 ' + summary.playedBoth + '/' + summary.totalBoards + ' 副）'
    ];

    if (summary.playedBoth > 0) {
      if (summary.leader === 'tie') {
        lines.push('【戰況】目前平手');
      } else {
        const leaderName = summary.leader === 'teamA' ? teamA : teamB;
        lines.push('【戰況】' + leaderName + ' 領先 ' + Math.abs(summary.impDiff) + ' IMP');
      }
    }

    lines.push('────────────────────');

    for (let i = 0; i < boardNumbers.length; i += 1) {
      const b = boardNumbers[i];
      const key = String(b);
      const entryA = state.entries && state.entries.tableA ? state.entries.tableA[key] : null;
      const entryB = state.entries && state.entries.tableB ? state.entries.tableB[key] : null;
      if (!hasValidScore(entryA) && !hasValidScore(entryB)) {
        continue;
      }
      const meta = getBoardMeta(b);
      const cmp = compareBoard(entryA, entryB);
      const textA = hasValidScore(entryA)
        ? (entryA.contractText ? entryA.contractText + ' ' : '') + formatSignedScore(entryA.nsScore)
        : '未填';
      const textB = hasValidScore(entryB)
        ? (entryB.contractText ? entryB.contractText + ' ' : '') + formatSignedScore(entryB.nsScore)
        : '未填';

      let impText = '待補';
      if (cmp.ready) {
        if (cmp.teamAImp > 0) {
          impText = teamA + ' +' + cmp.teamAImp;
        } else if (cmp.teamBImp > 0) {
          impText = teamB + ' +' + cmp.teamBImp;
        } else {
          impText = '0 (平)';
        }
      }

      lines.push(
        '#' + b + ' (' + meta.dealerLabel + '/' + meta.vulShort + ') ' +
        'A:' + textA + ' ｜ B:' + textB + ' → ' + impText
      );
    }

    return lines.join('\n');
  }

  /**
   * 驗證並標準化房間代碼（去除空白、轉大寫，須符合 Firebase 規則 /^[A-Z0-9_-]{3,24}$/）
   */
  function normalizeRoomCode(raw) {
    const code = String(raw === null || raw === undefined ? '' : raw)
      .replace(/\s+/g, '')
      .toUpperCase();
    if (!code) {
      return { valid: false, code: '', error: '請先輸入房間代碼（3～24 碼英數字）。' };
    }
    if (!/^[A-Z0-9_-]{3,24}$/.test(code)) {
      return {
        valid: false,
        code: code,
        error: '房間代碼限 3～24 個英文字母、數字、底線 (_) 或連字號 (-)。'
      };
    }
    return { valid: true, code: code, error: '' };
  }

  /**
   * 將本機桌次表（"1", "2"）轉為雲端鍵值（"b1", "b2"），避免 Firebase 轉成陣列
   */
  function toCloudTableMap(localTableMap) {
    const out = {};
    if (!localTableMap || typeof localTableMap !== 'object') {
      return out;
    }
    const keys = Object.keys(localTableMap);
    for (let i = 0; i < keys.length; i += 1) {
      const num = Math.floor(Number(keys[i]));
      if (!Number.isFinite(num) || num < 1) {
        continue;
      }
      const valid = validateEntryObject(localTableMap[keys[i]]);
      if (valid) {
        out['b' + num] = valid;
      }
    }
    return out;
  }

  /**
   * 將雲端桌次表（"b1", "b2" 或舊數字鍵/陣列）轉回本機鍵值（"1", "2"）
   */
  function fromCloudTableMap(cloudTableMap) {
    const out = {};
    if (!cloudTableMap || typeof cloudTableMap !== 'object') {
      return out;
    }
    if (Array.isArray(cloudTableMap)) {
      for (let i = 0; i < cloudTableMap.length; i += 1) {
        const valid = validateEntryObject(cloudTableMap[i]);
        if (valid && i >= 1) {
          out[String(i)] = valid;
        }
      }
      return out;
    }
    const keys = Object.keys(cloudTableMap);
    for (let i = 0; i < keys.length; i += 1) {
      const rawKey = keys[i];
      const match = String(rawKey).match(/^b?(\d+)$/);
      if (!match) {
        continue;
      }
      const num = Math.floor(Number(match[1]));
      if (!Number.isFinite(num) || num < 1) {
        continue;
      }
      const valid = validateEntryObject(cloudTableMap[rawKey]);
      if (valid) {
        out[String(num)] = valid;
      }
    }
    return out;
  }

  /**
   * 彙整同一房間內多輪的今晚累計 IMP 總分
   */
  function summarizeSession(boardNumbers, roundsMap) {
    const roundKeys = roundsMap && typeof roundsMap === 'object' ? Object.keys(roundsMap) : [];
    let teamAImps = 0;
    let teamBImps = 0;
    let totalPlayedBoth = 0;
    let countedRounds = 0;

    for (let i = 0; i < roundKeys.length; i += 1) {
      const roundEntries = roundsMap[roundKeys[i]];
      if (!roundEntries || typeof roundEntries !== 'object') {
        continue;
      }
      countedRounds += 1;
      const roundSummary = summarizeMatch(boardNumbers, roundEntries);
      teamAImps += roundSummary.teamAImps;
      teamBImps += roundSummary.teamBImps;
      totalPlayedBoth += roundSummary.playedBoth;
    }

    const impDiff = teamAImps - teamBImps;
    return {
      roundCount: countedRounds,
      totalPlayedBoth: totalPlayedBoth,
      teamAImps: teamAImps,
      teamBImps: teamBImps,
      impDiff: impDiff,
      leader: impDiff > 0 ? 'teamA' : impDiff < 0 ? 'teamB' : 'tie'
    };
  }

  return {
    IMP_THRESHOLDS: IMP_THRESHOLDS,
    IMP_TABLE: IMP_TABLE,
    DEALERS: DEALERS,
    DEALER_LABELS: DEALER_LABELS,
    VUL_CODES: VUL_CODES,
    VUL_LABELS: VUL_LABELS,
    VUL_SHORT_LABELS: VUL_SHORT_LABELS,
    STRAIN_SYMBOLS: STRAIN_SYMBOLS,
    SHARE_PREFIX: SHARE_PREFIX,
    SHARE_PREFIX_V1: SHARE_PREFIX_V1,
    getBoardMeta: getBoardMeta,
    formatContractText: formatContractText,
    calculateContractScore: calculateContractScore,
    scoreDiffToImp: scoreDiffToImp,
    compareBoard: compareBoard,
    summarizeMatch: summarizeMatch,
    summarizeSession: summarizeSession,
    normalizeRoomCode: normalizeRoomCode,
    toCloudTableMap: toCloudTableMap,
    fromCloudTableMap: fromCloudTableMap,
    encodeSharePayload: encodeSharePayload,
    decodeSharePayload: decodeSharePayload,
    mergeImportPayload: mergeImportPayload,
    formatLineReport: formatLineReport
  };
});

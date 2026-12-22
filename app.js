/* 兩桌橋牌 IMP 計分板互動邏輯（含 Firebase 即時房間同步與多輪累計） */
(function () {
  'use strict';

  const Scoring = window.BridgeScoring;
  const FIREBASE_DB_URL = 'https://bridge-imp-default-rtdb.asia-southeast1.firebasedatabase.app';
  const STORAGE_KEY = 'bridge_two_table_imp_v1';
  const ROOM_STORAGE_KEY = 'bridge_two_table_room_v1';
  const ROOM_SEAT_STORAGE_KEY = 'bridge_two_table_seat_v1';
  const POLL_INTERVAL_MS = 5000;

  const DEFAULT_STATE = {
    teamAName: '甲隊',
    teamBName: '乙隊',
    startBoard: 1,
    boardCount: 8,
    entries: {
      tableA: {},
      tableB: {}
    }
  };

  let state = loadState();
  let viewMode = 'compare'; // 'compare' | 'tableA' | 'tableB'
  let toastTimer = null;

  // 雲端房間與多輪狀態
  let roomCode = null;
  let myTable = null; // null | 'tableA' | 'tableB'
  let activeRound = 1;
  let roundCount = 1;
  let lastKnownCloudCurrentRound = 1;
  let roundsCache = {
    r1: {
      tableA: state.entries.tableA,
      tableB: state.entries.tableB,
      forceUnlocked: false
    }
  };
  let pollTimer = null;
  let metaSaveTimer = null;
  let isPulling = false;
  let syncStatusKind = 'ok'; // 'ok' | 'syncing' | 'error'
  let syncStatusText = '已同步';

  // 目前編輯中的牌局狀態
  let modalCtx = {
    boardNumber: 1,
    tableKey: 'tableA',
    entryTab: 'contract', // 'contract' | 'manual'
    isPassOut: false,
    level: 4,
    strain: 'S',
    doubled: 0,
    declarer: 'S',
    result: 0,
    manualSign: 1
  };

  // 匯出／匯入狀態
  let exportScope = 'both';
  let pendingDecodedImport = null;

  function escapeHtml(text) {
    return String(text === null || text === undefined ? '' : text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatContractHtml(contractText) {
    const safe = escapeHtml(contractText || '—');
    return safe
      .replace(/♥/g, '<span class="suit-red">♥</span>')
      .replace(/♦/g, '<span class="suit-red">♦</span>')
      .replace(/♠/g, '<span class="suit-black">♠</span>')
      .replace(/♣/g, '<span class="suit-black">♣</span>')
      .replace(/NT/g, '<span class="suit-nt">NT</span>');
  }

  function formatSigned(score) {
    if (score === null || score === undefined) {
      return '—';
    }
    return score > 0 ? '+' + score : String(score);
  }

  function scoreClass(score) {
    if (score > 0) return 'pos';
    if (score < 0) return 'neg';
    return 'zero';
  }

  function formatTimeNow() {
    const now = new Date();
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    const ss = String(now.getSeconds()).padStart(2, '0');
    return hh + ':' + mm + ':' + ss;
  }

  function getBoardNumbers() {
    const list = [];
    for (let i = 0; i < state.boardCount; i += 1) {
      list.push(state.startBoard + i);
    }
    return list;
  }

  function ensureRoundBucket(roundNum) {
    const key = 'r' + roundNum;
    if (!roundsCache[key]) {
      roundsCache[key] = { tableA: {}, tableB: {}, forceUnlocked: false };
    }
    if (!roundsCache[key].tableA) {
      roundsCache[key].tableA = {};
    }
    if (!roundsCache[key].tableB) {
      roundsCache[key].tableB = {};
    }
    if (typeof roundsCache[key].forceUnlocked !== 'boolean') {
      roundsCache[key].forceUnlocked = false;
    }
    return roundsCache[key];
  }

  function isCurrentRoundUnlocked(summary) {
    if (!roomCode) {
      return true;
    }
    const bucket = ensureRoundBucket(activeRound);
    if (bucket.forceUnlocked) {
      return true;
    }
    return Boolean(summary && summary.totalBoards > 0 && summary.playedBoth >= summary.totalBoards);
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) {
        return JSON.parse(JSON.stringify(DEFAULT_STATE));
      }
      const parsed = JSON.parse(raw);
      return {
        teamAName: String(parsed.teamAName || '甲隊').trim() || '甲隊',
        teamBName: String(parsed.teamBName || '乙隊').trim() || '乙隊',
        startBoard: Math.max(1, Math.floor(Number(parsed.startBoard) || 1)),
        boardCount: Math.max(1, Math.min(200, Math.floor(Number(parsed.boardCount) || 8))),
        entries: {
          tableA: (parsed.entries && parsed.entries.tableA) || {},
          tableB: (parsed.entries && parsed.entries.tableB) || {}
        }
      };
    } catch (err) {
      return JSON.parse(JSON.stringify(DEFAULT_STATE));
    }
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (err) {
      // 瀏覽器隱私模式或儲存空間受限時略過，不影響當次使用
    }
  }

  function saveRoomCode(code) {
    try {
      if (code) {
        localStorage.setItem(ROOM_STORAGE_KEY, code);
      } else {
        localStorage.removeItem(ROOM_STORAGE_KEY);
      }
    } catch (err) {
      // 忽略儲存限制
    }
  }

  function loadSavedRoomCode() {
    try {
      return localStorage.getItem(ROOM_STORAGE_KEY) || '';
    } catch (err) {
      return '';
    }
  }

  function saveRoomSeat(code, tableKey) {
    try {
      if (code && (tableKey === 'tableA' || tableKey === 'tableB')) {
        localStorage.setItem(ROOM_SEAT_STORAGE_KEY, JSON.stringify({ room: code, table: tableKey }));
      } else {
        localStorage.removeItem(ROOM_SEAT_STORAGE_KEY);
      }
    } catch (err) {
      // 忽略儲存限制
    }
  }

  function loadRoomSeat(code) {
    if (!code) return null;
    try {
      const raw = localStorage.getItem(ROOM_SEAT_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && parsed.room === code && (parsed.table === 'tableA' || parsed.table === 'tableB')) {
        return parsed.table;
      }
      return null;
    } catch (err) {
      return null;
    }
  }

  function getTableLabel(tableKey) {
    return tableKey === 'tableB' ? 'B 桌（關閉室）' : 'A 桌（公開室）';
  }

  function setMyTable(tableKey, silent) {
    if (tableKey !== 'tableA' && tableKey !== 'tableB') {
      return;
    }
    myTable = tableKey;
    if (roomCode) {
      saveRoomSeat(roomCode, tableKey);
    }
    viewMode = tableKey;
    render();
    if (!silent) {
      showToast('已鎖定本裝置為 ' + getTableLabel(tableKey));
    }
  }

  function requestSwitchMyTable(targetTable) {
    if (targetTable !== 'tableA' && targetTable !== 'tableB') {
      return;
    }
    const targetLabel = getTableLabel(targetTable);
    const msg = '確定要將本裝置切換並鎖定為「' + targetLabel + '」嗎？\n' +
      '（切換後會看到該桌的紀錄，請確認您真的坐錯桌才切換。）';
    if (!window.confirm(msg)) {
      return;
    }
    setMyTable(targetTable, false);
  }

  function updateUrlRoomParam(code) {
    try {
      const url = new URL(window.location.href);
      if (code) {
        url.searchParams.set('room', code);
      } else {
        url.searchParams.delete('room');
      }
      window.history.replaceState(null, '', url.toString());
    } catch (err) {
      // file:// 或部分瀏覽器環境不允許 replaceState，直接略過
    }
  }

  function showToast(message) {
    const el = document.getElementById('toast');
    el.textContent = message;
    el.classList.add('show');
    if (toastTimer) {
      clearTimeout(toastTimer);
    }
    toastTimer = setTimeout(function () {
      el.classList.remove('show');
    }, 2800);
  }

  function copyText(text, successMsg) {
    function fallbackCopy() {
      const temp = document.createElement('textarea');
      temp.value = text;
      temp.setAttribute('readonly', 'readonly');
      temp.style.position = 'fixed';
      temp.style.opacity = '0';
      document.body.appendChild(temp);
      temp.select();
      try {
        document.execCommand('copy');
        showToast(successMsg);
      } catch (err) {
        showToast('無法自動複製，請手動選取複製。');
      }
      document.body.removeChild(temp);
    }

    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(function () {
        showToast(successMsg);
      }).catch(fallbackCopy);
    } else {
      fallbackCopy();
    }
  }

  function hasScore(entry) {
    return Boolean(entry && typeof entry.nsScore === 'number' && Number.isFinite(entry.nsScore));
  }

  /* ====== Firebase Realtime Database REST 同步 ====== */

  function setSyncStatus(kind, text) {
    syncStatusKind = kind;
    syncStatusText = text;
    const el = document.getElementById('room-sync-status');
    if (!el) return;
    el.classList.remove('syncing', 'error');
    if (kind === 'syncing') {
      el.classList.add('syncing');
    } else if (kind === 'error') {
      el.classList.add('error');
    }
    el.textContent = text;
  }

  function firebaseRequest(path, method, body) {
    const options = {
      method: method || 'GET',
      cache: 'no-store'
    };
    if (body !== undefined) {
      options.headers = { 'Content-Type': 'application/json' };
      options.body = JSON.stringify(body);
    }
    return fetch(FIREBASE_DB_URL + path, options).then(function (res) {
      if (!res.ok) {
        throw new Error('雲端同步失敗（HTTP ' + res.status + '）');
      }
      return res.json();
    });
  }

  function startPolling() {
    stopPolling();
    pollTimer = setInterval(function () {
      if (roomCode && document.visibilityState === 'visible') {
        pullRoomFromCloud(true);
      }
    }, POLL_INTERVAL_MS);
  }

  function stopPolling() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (metaSaveTimer) {
      clearTimeout(metaSaveTimer);
      metaSaveTimer = null;
    }
  }

  function parseCloudRounds(cloudRounds) {
    const parsed = {};
    let maxRound = 1;
    if (cloudRounds && typeof cloudRounds === 'object') {
      const keys = Object.keys(cloudRounds);
      for (let i = 0; i < keys.length; i += 1) {
        const key = keys[i];
        const m = String(key).match(/^r(\d+)$/);
        if (!m) continue;
        const num = Math.floor(Number(m[1]));
        if (!Number.isFinite(num) || num < 1) continue;
        if (num > maxRound) maxRound = num;
        const rawRound = cloudRounds[key] || {};
        parsed['r' + num] = {
          tableA: Scoring.fromCloudTableMap(rawRound.tableA),
          tableB: Scoring.fromCloudTableMap(rawRound.tableB),
          forceUnlocked: Boolean(rawRound.forceUnlocked)
        };
      }
    }
    if (!parsed.r1) {
      parsed.r1 = { tableA: {}, tableB: {}, forceUnlocked: false };
    }
    return { rounds: parsed, maxRound: maxRound };
  }

  function applyCloudRoomData(data, forceJumpToCurrent) {
    const meta = (data && data.meta) || {};
    const parsedRounds = parseCloudRounds(data && data.rounds);
    roundsCache = parsedRounds.rounds;

    const detectedRoundCount = Math.max(
      1,
      parsedRounds.maxRound,
      Math.floor(Number(meta.roundCount) || 1),
      Math.floor(Number(meta.currentRound) || 1)
    );
    const cloudCurrentRound = Math.min(
      detectedRoundCount,
      Math.max(1, Math.floor(Number(meta.currentRound) || detectedRoundCount))
    );

    const prevCloudCurrent = lastKnownCloudCurrentRound;
    roundCount = detectedRoundCount;
    lastKnownCloudCurrentRound = cloudCurrentRound;

    if (forceJumpToCurrent) {
      activeRound = cloudCurrentRound;
    } else if (cloudCurrentRound > prevCloudCurrent) {
      activeRound = cloudCurrentRound;
      if (myTable) {
        viewMode = myTable;
      }
      showToast('另一桌已開啟第 ' + cloudCurrentRound + ' 輪，已自動切換');
    } else if (activeRound > roundCount) {
      activeRound = roundCount;
    }

    ensureRoundBucket(activeRound);
    state.entries = roundsCache['r' + activeRound];

    // 避免在背景輪詢時蓋掉使用者正在輸入的設定欄位
    const inputA = document.getElementById('input-team-a');
    const inputB = document.getElementById('input-team-b');
    const inputStart = document.getElementById('input-start-board');

    if (meta.teamAName && document.activeElement !== inputA) {
      state.teamAName = String(meta.teamAName).trim() || '甲隊';
    }
    if (meta.teamBName && document.activeElement !== inputB) {
      state.teamBName = String(meta.teamBName).trim() || '乙隊';
    }
    if (meta.startBoard && document.activeElement !== inputStart) {
      state.startBoard = Math.max(1, Math.min(999, Math.floor(Number(meta.startBoard) || 1)));
    }
    if (meta.boardCount) {
      state.boardCount = Math.max(1, Math.min(200, Math.floor(Number(meta.boardCount) || 8)));
    }

    saveState();
    render();
  }

  function joinRoom(rawCode, options) {
    const opts = options || {};
    const check = Scoring.normalizeRoomCode(rawCode);
    if (!check.valid) {
      showToast(check.error);
      return Promise.resolve(false);
    }

    const code = check.code;
    const joinBtn = document.getElementById('btn-join-room');
    if (joinBtn) joinBtn.disabled = true;
    setSyncStatus('syncing', '連線中...');

    return firebaseRequest('/rooms/' + code + '.json', 'GET')
      .then(function (data) {
        if (data === null) {
          // 尚未存在的房間：建立新房間，保留本機目前的第 1 輪紀錄
          const initialRound = {
            tableA: Scoring.toCloudTableMap(state.entries.tableA),
            tableB: Scoring.toCloudTableMap(state.entries.tableB),
            forceUnlocked: false
          };
          const payload = {
            meta: {
              teamAName: state.teamAName,
              teamBName: state.teamBName,
              startBoard: state.startBoard,
              boardCount: state.boardCount,
              currentRound: 1,
              roundCount: 1,
              updatedAt: Date.now()
            },
            rounds: {
              r1: initialRound
            }
          };
          return firebaseRequest('/rooms/' + code + '.json', 'PUT', payload).then(function () {
            roomCode = code;
            myTable = loadRoomSeat(code);
            activeRound = 1;
            roundCount = 1;
            lastKnownCloudCurrentRound = 1;
            roundsCache = {
              r1: {
                tableA: Object.assign({}, state.entries.tableA),
                tableB: Object.assign({}, state.entries.tableB),
                forceUnlocked: false
              }
            };
            state.entries = roundsCache.r1;
            viewMode = myTable ? myTable : 'compare';
            saveRoomCode(code);
            updateUrlRoomParam(code);
            setSyncStatus('ok', '已同步 ' + formatTimeNow());
            startPolling();
            render();
            if (!opts.silent) {
              showToast('已建立新房間 ' + code + '，請選擇您是 A 桌或 B 桌');
            }
            return true;
          });
        }

        // 已存在的房間：載入雲端資料
        roomCode = code;
        myTable = loadRoomSeat(code);
        saveRoomCode(code);
        updateUrlRoomParam(code);
        applyCloudRoomData(data, true);
        const joinedSummary = Scoring.summarizeMatch(getBoardNumbers(), state.entries);
        if (!isCurrentRoundUnlocked(joinedSummary)) {
          viewMode = myTable ? myTable : 'compare';
          render();
        }
        setSyncStatus('ok', '已同步 ' + formatTimeNow());
        startPolling();
        if (!opts.silent) {
          showToast('已加入房間 ' + code + '（第 ' + activeRound + ' 輪）');
        }
        return true;
      })
      .catch(function (err) {
        setSyncStatus('error', '連線失敗，請檢查網路');
        if (!opts.silent) {
          showToast(err.message || '無法連線到雲端房間。');
        }
        return false;
      })
      .finally(function () {
        if (joinBtn) joinBtn.disabled = false;
      });
  }

  function pullRoomFromCloud(silent) {
    if (!roomCode || isPulling) {
      return Promise.resolve();
    }
    isPulling = true;
    if (!silent) {
      setSyncStatus('syncing', '同步中...');
    }

    const targetCode = roomCode;
    return firebaseRequest('/rooms/' + targetCode + '.json', 'GET')
      .then(function (data) {
        if (roomCode !== targetCode) return;
        if (data === null) {
          setSyncStatus('error', '雲端房間不存在');
          if (!silent) {
            showToast('雲端找不到此房間，請重新進入。');
          }
          return;
        }
        applyCloudRoomData(data, false);
        setSyncStatus('ok', '已同步 ' + formatTimeNow());
        if (!silent) {
          showToast('已更新最新成績');
        }
      })
      .catch(function () {
        if (roomCode !== targetCode) return;
        setSyncStatus('error', '暫時無法連線（已存本機）');
        if (!silent) {
          showToast('目前無法連線到雲端，請稍後再試。');
        }
      })
      .finally(function () {
        isPulling = false;
      });
  }

  function pushBoardEntry(tableKey, boardNumber, entryObj) {
    if (!roomCode) return;
    const path = '/rooms/' + roomCode + '/rounds/r' + activeRound + '/' + tableKey + '/b' + boardNumber + '.json';
    setSyncStatus('syncing', '上傳中...');
    const req = entryObj === null
      ? firebaseRequest(path, 'DELETE')
      : firebaseRequest(path, 'PUT', entryObj);

    req.then(function () {
      setSyncStatus('ok', '已同步 ' + formatTimeNow());
    }).catch(function () {
      setSyncStatus('error', '上傳失敗，請按立即同步');
      showToast('已存本機，但雲端同步失敗，請確認網路後再試。');
    });
  }

  function pushRoundFullToCloud(roundNum, entries) {
    if (!roomCode) return;
    const path = '/rooms/' + roomCode + '/rounds/r' + roundNum + '.json';
    setSyncStatus('syncing', '同步中...');
    firebaseRequest(path, 'PUT', {
      tableA: Scoring.toCloudTableMap(entries.tableA),
      tableB: Scoring.toCloudTableMap(entries.tableB),
      forceUnlocked: Boolean(ensureRoundBucket(roundNum).forceUnlocked)
    }).then(function () {
      setSyncStatus('ok', '已同步 ' + formatTimeNow());
    }).catch(function () {
      setSyncStatus('error', '上傳失敗，請按立即同步');
    });
  }

  function pushRoomMeta(immediate) {
    if (!roomCode) return;
    function send() {
      if (!roomCode) return;
      const metaPatch = {
        teamAName: state.teamAName,
        teamBName: state.teamBName,
        startBoard: state.startBoard,
        boardCount: state.boardCount,
        currentRound: lastKnownCloudCurrentRound,
        roundCount: roundCount,
        updatedAt: Date.now()
      };
      firebaseRequest('/rooms/' + roomCode + '/meta.json', 'PATCH', metaPatch)
        .then(function () {
          setSyncStatus('ok', '已同步 ' + formatTimeNow());
        })
        .catch(function () {
          setSyncStatus('error', '設定同步失敗');
        });
    }

    if (metaSaveTimer) {
      clearTimeout(metaSaveTimer);
      metaSaveTimer = null;
    }
    if (immediate) {
      send();
    } else {
      metaSaveTimer = setTimeout(send, 400);
    }
  }

  function startNextRoundInRoom() {
    if (!roomCode) return;
    const nextRound = roundCount + 1;
    const msg = '確定要在房間 ' + roomCode + ' 開啟第 ' + nextRound + ' 輪嗎？\n' +
      '（前一輪成績會保留可隨時回看，另一桌會自動切換，不需重新輸入代碼）';
    if (!window.confirm(msg)) {
      return;
    }

    roundCount = nextRound;
    activeRound = nextRound;
    lastKnownCloudCurrentRound = nextRound;
    roundsCache['r' + nextRound] = { tableA: {}, tableB: {}, forceUnlocked: false };
    state.entries = roundsCache['r' + nextRound];
    if (myTable) {
      viewMode = myTable;
    }
    saveState();
    render();

    setSyncStatus('syncing', '開啟新輪中...');
    const targetCode = roomCode;
    Promise.all([
      firebaseRequest('/rooms/' + targetCode + '/rounds/r' + nextRound + '.json', 'PUT', {
        tableA: {},
        tableB: {},
        forceUnlocked: false
      }),
      firebaseRequest('/rooms/' + targetCode + '/meta.json', 'PATCH', {
        currentRound: nextRound,
        roundCount: nextRound,
        teamAName: state.teamAName,
        teamBName: state.teamBName,
        startBoard: state.startBoard,
        boardCount: state.boardCount,
        updatedAt: Date.now()
      })
    ]).then(function () {
      setSyncStatus('ok', '已同步 ' + formatTimeNow());
      showToast('已開啟第 ' + nextRound + ' 輪（#' + state.startBoard + '–#' + (state.startBoard + state.boardCount - 1) + '）');
    }).catch(function () {
      setSyncStatus('error', '新輪次同步失敗');
      showToast('新輪次已建立於本機，但雲端同步失敗。');
    });
  }

  function forceUnlockCurrentRound() {
    if (!roomCode) return;
    const boardNumbers = getBoardNumbers();
    const summary = Scoring.summarizeMatch(boardNumbers, state.entries);
    const msg = '目前進度：公開室 ' + summary.playedA + '/' + summary.totalBoards +
      ' 副、關閉室 ' + summary.playedB + '/' + summary.totalBoards + ' 副。\n' +
      '確定要提前解鎖並公開本輪成績嗎？（兩桌都會看到已輸入的分數）';
    if (!window.confirm(msg)) {
      return;
    }

    const targetRound = activeRound;
    ensureRoundBucket(targetRound).forceUnlocked = true;
    saveState();
    render();

    setSyncStatus('syncing', '解鎖中...');
    firebaseRequest('/rooms/' + roomCode + '/rounds/r' + targetRound + '/forceUnlocked.json', 'PUT', true)
      .then(function () {
        setSyncStatus('ok', '已同步 ' + formatTimeNow());
        showToast('已提前解鎖第 ' + targetRound + ' 輪成績');
      })
      .catch(function () {
        setSyncStatus('error', '解鎖同步失敗，請按立即同步');
        showToast('已在本機解鎖，但雲端同步失敗。');
      });
  }

  function switchRound(targetRound) {
    const num = Math.min(roundCount, Math.max(1, Math.floor(Number(targetRound) || 1)));
    activeRound = num;
    ensureRoundBucket(activeRound);
    state.entries = roundsCache['r' + activeRound];
    saveState();
    render();
  }

  function leaveRoom() {
    stopPolling();
    const oldCode = roomCode;
    roomCode = null;
    myTable = null;
    activeRound = 1;
    roundCount = 1;
    lastKnownCloudCurrentRound = 1;
    roundsCache = {
      r1: {
        tableA: Object.assign({}, state.entries.tableA),
        tableB: Object.assign({}, state.entries.tableB),
        forceUnlocked: false
      }
    };
    state.entries = roundsCache.r1;
    saveRoomCode('');
    saveRoomSeat('', '');
    updateUrlRoomParam('');
    saveState();
    render();
    if (oldCode) {
      showToast('已離開房間 ' + oldCode + '（已切換回本機離線模式）');
    }
  }

  function generateSuggestedRoomCode() {
    const now = new Date();
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const dd = String(now.getDate()).padStart(2, '0');
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let suffix = '';
    for (let i = 0; i < 2; i += 1) {
      suffix += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return mm + dd + '-' + suffix;
  }

  /* ====== 畫面渲染 ====== */

  function renderEntryButtonHtml(boardNum, tableKey, entry) {
    if (!hasScore(entry)) {
      return (
        '<button type="button" class="entry-cell-btn" data-action="edit" data-board="' + boardNum + '" data-table="' + tableKey + '">' +
        '<span class="entry-empty">＋ 點選紀錄</span>' +
        '</button>'
      );
    }
    const label = entry.contractText ? formatContractHtml(entry.contractText) : '<span style="color:#64748b;">手動分數</span>';
    const noteMark = entry.note ? '<span class="entry-note-dot" title="' + escapeHtml(entry.note) + '">📝</span>' : '';
    return (
      '<button type="button" class="entry-cell-btn filled" data-action="edit" data-board="' + boardNum + '" data-table="' + tableKey + '">' +
      '<span class="entry-contract">' + label + noteMark + '</span>' +
      '<span class="entry-score tabular ' + scoreClass(entry.nsScore) + '">' + formatSigned(entry.nsScore) + '</span>' +
      '</button>'
    );
  }

  function renderRoomBar(boardNumbers, summary) {
    const disconnectedEl = document.getElementById('room-disconnected');
    const connectedEl = document.getElementById('room-connected');
    const newMatchBtn = document.getElementById('btn-new-match');

    if (!roomCode) {
      disconnectedEl.classList.remove('hidden');
      connectedEl.classList.add('hidden');
      newMatchBtn.textContent = '新開一局';
      return;
    }

    disconnectedEl.classList.add('hidden');
    connectedEl.classList.remove('hidden');
    newMatchBtn.textContent = '開新一輪';

    document.getElementById('room-code-badge').textContent = '房間：' + roomCode;
    const seatBadge = document.getElementById('room-seat-badge');
    if (seatBadge) {
      if (myTable === 'tableA') {
        seatBadge.classList.remove('hidden', 'table-b');
        seatBadge.textContent = '本機：公開室 (A桌)';
      } else if (myTable === 'tableB') {
        seatBadge.classList.remove('hidden');
        seatBadge.classList.add('table-b');
        seatBadge.textContent = '本機：關閉室 (B桌)';
      } else {
        seatBadge.classList.add('hidden');
      }
    }
    setSyncStatus(syncStatusKind, syncStatusText);

    // 輪次切換按鈕
    const tabsEl = document.getElementById('round-tabs');
    let tabsHtml = '';
    for (let r = 1; r <= roundCount; r += 1) {
      tabsHtml +=
        '<button type="button" class="round-chip' + (r === activeRound ? ' active' : '') + '" data-round="' + r + '">' +
        '第 ' + r + ' 輪' +
        '</button>';
    }
    tabsEl.innerHTML = tabsHtml;

    // 今晚累計 IMP（僅對比模式、輪數 >= 2 且本輪已解鎖時顯示，避免爆雷）
    const totalPill = document.getElementById('session-total-pill');
    if (viewMode === 'compare' && roundCount >= 2 && isCurrentRoundUnlocked(summary)) {
      const session = Scoring.summarizeSession(boardNumbers, roundsCache);
      totalPill.classList.remove('hidden');
      totalPill.textContent =
        '累計 ' + roundCount + ' 輪：' + state.teamAName + ' ' + session.teamAImps + ' : ' + session.teamBImps + ' ' + state.teamBName;
    } else {
      totalPill.classList.add('hidden');
    }
  }

  function renderHeaderControls(summary) {
    const isRoundLocked = Boolean(roomCode && !isCurrentRoundUnlocked(summary));
    document.querySelectorAll('.mode-tab').forEach(function (btn) {
      const mode = btn.dataset.mode;
      btn.classList.toggle('active', mode === viewMode);
      const tabLocked = isRoundLocked && (
        mode === 'compare' ||
        (myTable === 'tableA' && mode === 'tableB') ||
        (myTable === 'tableB' && mode === 'tableA')
      );
      btn.classList.toggle('is-locked', tabLocked);
    });

    const inputA = document.getElementById('input-team-a');
    const inputB = document.getElementById('input-team-b');
    const inputStart = document.getElementById('input-start-board');

    if (document.activeElement !== inputA) {
      inputA.value = state.teamAName;
    }
    if (document.activeElement !== inputB) {
      inputB.value = state.teamBName;
    }
    if (document.activeElement !== inputStart) {
      inputStart.value = state.startBoard;
    }

    document.querySelectorAll('#board-presets .chip-btn').forEach(function (btn) {
      btn.classList.toggle('active', Number(btn.dataset.count) === state.boardCount);
    });
  }

  function render() {
    const boardNumbers = getBoardNumbers();
    const summary = Scoring.summarizeMatch(boardNumbers, state.entries);
    renderRoomBar(boardNumbers, summary);
    renderHeaderControls(summary);

    const hero = document.getElementById('scoreboard-hero');
    const banner = document.getElementById('table-banner');
    const container = document.getElementById('boards-container');
    const bottomActions = document.querySelector('.bottom-actions');

    if (viewMode === 'compare') {
      banner.classList.add('hidden');

      if (!isCurrentRoundUnlocked(summary)) {
        hero.classList.add('hidden');
        if (bottomActions) bottomActions.classList.add('hidden');

        const total = Math.max(1, summary.totalBoards);
        const pctA = Math.min(100, Math.round((summary.playedA / total) * 100));
        const pctB = Math.min(100, Math.round((summary.playedB / total) * 100));
        const roundLabel = roundCount > 1 ? '第 ' + activeRound + ' 輪・' : '';
        const lockActionsHtml = myTable
          ? '<button type="button" class="btn btn-primary" data-quick-mode="' + myTable + '">返回 ' + getTableLabel(myTable) + ' 紀錄</button>'
          : '<button type="button" class="btn btn-primary" data-select-seat="tableA">我是 A 桌（公開室）</button>' +
            '<button type="button" class="btn btn-secondary" data-select-seat="tableB">我是 B 桌（關閉室）</button>';
        const lockDescText = myTable
          ? '本裝置已鎖定為「' + getTableLabel(myTable) + '」。為避免提前看到另一桌成績影響打牌，對比成績與總 IMP 已暫時隱藏。'
          : '為避免提前看到另一桌成績影響打牌，請先點選您所屬的桌次。選擇後本裝置會鎖定於該桌，直到兩桌皆填滿後自動解鎖！';

        container.innerHTML =
          '<div class="compare-lock-card" id="compare-lock-card">' +
          '<div class="lock-icon" aria-hidden="true">🔒</div>' +
          '<h2 class="lock-title">' + roundLabel + '防爆雷保護中：兩桌皆填滿 ' + summary.totalBoards + ' 副牌後自動解鎖</h2>' +
          '<p class="lock-desc">' + lockDescText + '</p>' +
          '<div class="lock-progress-grid">' +
          '<div class="lock-progress-box">' +
          '<div class="lock-progress-label"><span>A 桌（公開室）</span><span class="tabular">' + summary.playedA + ' / ' + summary.totalBoards + ' 副</span></div>' +
          '<div class="lock-bar-track"><div class="lock-bar-fill' + (summary.playedA >= summary.totalBoards ? ' done' : '') + '" style="width:' + pctA + '%;"></div></div>' +
          '</div>' +
          '<div class="lock-progress-box">' +
          '<div class="lock-progress-label"><span>B 桌（關閉室）</span><span class="tabular">' + summary.playedB + ' / ' + summary.totalBoards + ' 副</span></div>' +
          '<div class="lock-bar-track"><div class="lock-bar-fill table-b' + (summary.playedB >= summary.totalBoards ? ' done' : '') + '" style="width:' + pctB + '%;"></div></div>' +
          '</div>' +
          '</div>' +
          '<div class="lock-actions">' + lockActionsHtml + '</div>' +
          '<div class="lock-escape">' +
          '<button type="button" class="btn btn-danger-outline btn-sm" data-action="force-unlock">提前收工・強制解鎖本輪成績</button>' +
          '</div>' +
          '</div>';
        return;
      }

      hero.classList.remove('hidden');
      if (bottomActions) bottomActions.classList.remove('hidden');

      document.getElementById('display-team-a').textContent = state.teamAName;
      document.getElementById('display-team-b').textContent = state.teamBName;
      document.getElementById('display-imp-a').textContent = summary.teamAImps;
      document.getElementById('display-imp-b').textContent = summary.teamBImps;
      const roundPrefix = roomCode && roundCount > 1 ? '第 ' + activeRound + ' 輪・' : '';
      document.getElementById('match-progress').textContent =
        roundPrefix + '已對比 ' + summary.playedBoth + ' / ' + summary.totalBoards + ' 副';

      const leadBadge = document.getElementById('lead-badge');
      leadBadge.classList.remove('team-a', 'team-b');
      if (summary.playedBoth === 0) {
        leadBadge.textContent = '尚未對比';
      } else if (summary.leader === 'tie') {
        leadBadge.textContent = '目前平手';
      } else if (summary.leader === 'teamA') {
        leadBadge.classList.add('team-a');
        leadBadge.textContent = state.teamAName + ' 領先 ' + Math.abs(summary.impDiff);
      } else {
        leadBadge.classList.add('team-b');
        leadBadge.textContent = state.teamBName + ' 領先 ' + Math.abs(summary.impDiff);
      }

      // 桌面版表格 + 手機版卡片
      let tableRows = '';
      let cardsHtml = '';

      for (let i = 0; i < boardNumbers.length; i += 1) {
        const b = boardNumbers[i];
        const key = String(b);
        const meta = Scoring.getBoardMeta(b);
        const entryA = state.entries.tableA[key];
        const entryB = state.entries.tableB[key];
        const cmp = Scoring.compareBoard(entryA, entryB);

        const diffText = cmp.ready ? formatSigned(cmp.netDiff) : '—';
        let impAHtml = '<span style="color:#94a3b8;">—</span>';
        let impBHtml = '<span style="color:#94a3b8;">—</span>';
        let cardImpText = '待兩桌皆輸入後換算';

        if (cmp.ready) {
          if (cmp.teamAImp > 0) {
            impAHtml = '<span class="imp-badge team-a tabular">' + cmp.teamAImp + '</span>';
            impBHtml = '<span style="color:#cbd5e1;">0</span>';
            cardImpText = escapeHtml(state.teamAName) + ' +' + cmp.teamAImp + ' IMP';
          } else if (cmp.teamBImp > 0) {
            impAHtml = '<span style="color:#cbd5e1;">0</span>';
            impBHtml = '<span class="imp-badge team-b tabular">' + cmp.teamBImp + '</span>';
            cardImpText = escapeHtml(state.teamBName) + ' +' + cmp.teamBImp + ' IMP';
          } else {
            impAHtml = '<span class="imp-badge tie tabular">0</span>';
            impBHtml = '<span class="imp-badge tie tabular">0</span>';
            cardImpText = '平手（0 IMP）';
          }
        }

        tableRows +=
          '<tr>' +
          '<td class="board-num-cell tabular">#' + b + '</td>' +
          '<td class="meta-cell"><div class="meta-stack">' +
          '<span class="dealer-pill" title="發牌人：' + meta.dealerLabel + '">' + meta.dealerLabel + '</span>' +
          '<span class="vul-badge vul-' + meta.vul + '" title="' + meta.vulLabel + '">' + meta.vulShort + '</span>' +
          '</div></td>' +
          '<td>' + renderEntryButtonHtml(b, 'tableA', entryA) + '</td>' +
          '<td>' + renderEntryButtonHtml(b, 'tableB', entryB) + '</td>' +
          '<td class="diff-cell tabular">' + diffText + '</td>' +
          '<td class="imp-cell">' + impAHtml + '</td>' +
          '<td class="imp-cell">' + impBHtml + '</td>' +
          '</tr>';

        cardsHtml +=
          '<div class="board-card">' +
          '<div class="board-card-header">' +
          '<div class="board-card-title tabular"><span>第 ' + b + ' 副</span>' +
          '<span class="dealer-pill" title="發牌人：' + meta.dealerLabel + '">' + meta.dealerLabel + '</span>' +
          '<span class="vul-badge vul-' + meta.vul + '">' + meta.vulLabel + '</span></div>' +
          '</div>' +
          '<div class="board-card-grid">' +
          '<div><div class="board-card-table-label">A 桌（公開室）</div>' + renderEntryButtonHtml(b, 'tableA', entryA) + '</div>' +
          '<div><div class="board-card-table-label">B 桌（關閉室）</div>' + renderEntryButtonHtml(b, 'tableB', entryB) + '</div>' +
          '</div>' +
          '<div class="board-card-footer">' +
          '<span class="tabular" style="color:var(--ink-muted);">分差：<strong>' + diffText + '</strong></span>' +
          '<span style="font-weight:800; color:' + (cmp.teamAImp > 0 ? 'var(--team-a)' : cmp.teamBImp > 0 ? 'var(--team-b)' : 'var(--ink-muted)') + ';">' + cardImpText + '</span>' +
          '</div>' +
          '</div>';
      }

      container.innerHTML =
        '<div class="boards-table-wrap">' +
        '<table class="boards-table">' +
        '<thead><tr>' +
        '<th>牌號</th>' +
        '<th>發牌 / 身價</th>' +
        '<th>A 桌（公開室・南北分）</th>' +
        '<th>B 桌（關閉室・南北分）</th>' +
        '<th>分差</th>' +
        '<th>' + escapeHtml(state.teamAName) + ' IMP</th>' +
        '<th>' + escapeHtml(state.teamBName) + ' IMP</th>' +
        '</tr></thead>' +
        '<tbody>' + tableRows + '</tbody>' +
        '</table>' +
        '</div>' +
        '<div class="boards-cards">' + cardsHtml + '</div>';
    } else {
      // 單桌防爆雷模式
      if (roomCode && !isCurrentRoundUnlocked(summary)) {
        if (!myTable) {
          setMyTable(viewMode, true);
          return;
        }
        if (viewMode !== myTable) {
          hero.classList.add('hidden');
          banner.classList.add('hidden');
          if (bottomActions) bottomActions.classList.add('hidden');
          const myLabel = getTableLabel(myTable);
          const otherLabel = getTableLabel(viewMode);
          container.innerHTML =
            '<div class="compare-lock-card" id="seat-lock-card">' +
            '<div class="lock-icon" aria-hidden="true">🔒</div>' +
            '<h2 class="lock-title">本裝置已鎖定為 ' + myLabel + '</h2>' +
            '<p class="lock-desc">為防止偷看或誤改成績，在兩桌皆填滿本輪 ' + summary.totalBoards + ' 副牌之前，無法查看「' + otherLabel + '」的紀錄。</p>' +
            '<div class="lock-actions">' +
            '<button type="button" class="btn btn-primary" data-quick-mode="' + myTable + '">返回 ' + myLabel + '</button>' +
            '</div>' +
            '<div class="lock-escape">' +
            '<button type="button" class="btn btn-danger-outline btn-sm" data-action="switch-seat" data-target-table="' + viewMode + '">我點錯桌了・改鎖定為 ' + otherLabel + '</button>' +
            '</div>' +
            '</div>';
          return;
        }
      }

      hero.classList.add('hidden');
      banner.classList.remove('hidden');
      if (bottomActions) bottomActions.classList.remove('hidden');

      const isTableA = viewMode === 'tableA';
      const tableLabel = isTableA ? 'A 桌（公開室）' : 'B 桌（關閉室）';
      const selfShort = isTableA ? 'A 桌' : 'B 桌';
      const otherLabel = isTableA ? 'B 桌' : 'A 桌';
      const playedCount = isTableA ? summary.playedA : summary.playedB;
      const otherPlayedCount = isTableA ? summary.playedB : summary.playedA;

      document.getElementById('table-banner-title').textContent = tableLabel + ' 獨立紀錄模式（已隱藏' + otherLabel + '）';
      if (roomCode) {
        document.getElementById('table-banner-desc').textContent =
          selfShort + '已記 ' + playedCount + ' / ' + summary.totalBoards + ' 副｜' +
          otherLabel + '已同步 ' + otherPlayedCount + ' / ' + summary.totalBoards + ' 副（成績已隱藏防爆雷，打完切到對比即可看分）。';
      } else {
        document.getElementById('table-banner-desc').textContent =
          '已記錄 ' + playedCount + ' / ' + summary.totalBoards + ' 副牌。建議上方輸入房間代碼自動同步，或按「匯出本桌代碼」傳給對方。';
      }

      const bannerActions = document.querySelector('#table-banner .table-banner-actions');
      if (bannerActions) {
        bannerActions.classList.toggle('hidden', Boolean(roomCode));
      }

      let listHtml = '';
      for (let i = 0; i < boardNumbers.length; i += 1) {
        const b = boardNumbers[i];
        const key = String(b);
        const meta = Scoring.getBoardMeta(b);
        const entry = state.entries[viewMode][key];

        listHtml +=
          '<div class="single-board-row">' +
          '<div class="board-num-cell tabular">#' + b + '</div>' +
          '<div class="single-meta">' +
          '<span class="dealer-pill" title="發牌人：' + meta.dealerLabel + '">' + meta.dealerLabel + '</span>' +
          '<span class="vul-badge vul-' + meta.vul + '" title="' + meta.vulLabel + '">' + meta.vulShort + '</span>' +
          '</div>' +
          '<div>' +
          renderEntryButtonHtml(b, viewMode, entry) +
          (entry && entry.note ? '<div class="single-note-preview">備註：' + escapeHtml(entry.note) + '</div>' : '') +
          '</div>' +
          '<div class="single-score-col">' +
          '<button type="button" class="btn btn-secondary btn-sm" data-action="edit" data-board="' + b + '" data-table="' + viewMode + '">' +
          (hasScore(entry) ? '修改' : '輸入') +
          '</button>' +
          '</div>' +
          '</div>';
      }

      container.innerHTML = '<div class="single-table-list">' + listHtml + '</div>';
    }
  }

  /* ====== 合約／分數輸入視窗 ====== */

  function openEntryModal(boardNumber, tableKey) {
    const meta = Scoring.getBoardMeta(boardNumber);
    const existing = state.entries[tableKey][String(boardNumber)];

    modalCtx.boardNumber = boardNumber;
    modalCtx.tableKey = tableKey;

    const tableText = tableKey === 'tableA' ? 'A 桌（公開室）' : 'B 桌（關閉室）';
    const roundText = roomCode && roundCount > 1 ? '第 ' + activeRound + ' 輪・' : '';
    document.getElementById('entry-modal-title').textContent = roundText + '第 ' + boardNumber + ' 副｜' + tableText;
    document.getElementById('entry-modal-subtitle').innerHTML =
      '<span>發牌人：<strong>' + meta.dealerLabel + '家</strong></span>' +
      '<span class="vul-badge vul-' + meta.vul + '">' + meta.vulLabel + '</span>';

    if (existing && existing.mode === 'manual') {
      modalCtx.entryTab = 'manual';
      modalCtx.manualSign = existing.nsScore < 0 ? -1 : 1;
      document.getElementById('input-manual-score').value = Math.abs(existing.nsScore);
      document.getElementById('input-manual-contract').value = existing.contractText || '';
      modalCtx.isPassOut = false;
      modalCtx.level = 4;
      modalCtx.strain = 'S';
      modalCtx.doubled = 0;
      modalCtx.declarer = meta.dealer;
      modalCtx.result = 0;
    } else if (existing && existing.mode === 'contract') {
      modalCtx.entryTab = 'contract';
      modalCtx.isPassOut = Boolean(existing.isPassOut);
      modalCtx.level = existing.level || 4;
      modalCtx.strain = existing.strain || 'S';
      modalCtx.doubled = Number(existing.doubled) || 0;
      modalCtx.declarer = existing.declarer || meta.dealer;
      modalCtx.result = typeof existing.result === 'number' ? existing.result : 0;
      modalCtx.manualSign = existing.nsScore < 0 ? -1 : 1;
      document.getElementById('input-manual-score').value = Math.abs(existing.nsScore);
      document.getElementById('input-manual-contract').value = existing.contractText || '';
    } else {
      modalCtx.entryTab = 'contract';
      modalCtx.isPassOut = false;
      modalCtx.level = 4;
      modalCtx.strain = 'S';
      modalCtx.doubled = 0;
      modalCtx.declarer = meta.dealer;
      modalCtx.result = 0;
      modalCtx.manualSign = 1;
      document.getElementById('input-manual-score').value = '';
      document.getElementById('input-manual-contract').value = '';
    }

    document.getElementById('input-entry-note').value = existing && existing.note ? existing.note : '';
    document.getElementById('btn-clear-entry').classList.toggle('hidden', !hasScore(existing));

    switchEntryTab(modalCtx.entryTab);
    updateContractPickerUI();
    updateManualSignUI();

    document.getElementById('entry-modal').classList.remove('hidden');
  }

  function closeEntryModal() {
    document.getElementById('entry-modal').classList.add('hidden');
  }

  function switchEntryTab(tab) {
    modalCtx.entryTab = tab;
    const isContract = tab === 'contract';
    document.getElementById('tab-entry-contract').classList.toggle('active', isContract);
    document.getElementById('tab-entry-manual').classList.toggle('active', !isContract);
    document.getElementById('pane-entry-contract').classList.toggle('hidden', !isContract);
    document.getElementById('pane-entry-manual').classList.toggle('hidden', isContract);
    if (!isContract) {
      setTimeout(function () {
        document.getElementById('input-manual-score').focus();
      }, 30);
    }
  }

  function clampResult() {
    const min = -(6 + modalCtx.level);
    const max = 7 - modalCtx.level;
    if (modalCtx.result < min) modalCtx.result = min;
    if (modalCtx.result > max) modalCtx.result = max;
    return { min: min, max: max };
  }

  function updateContractPickerUI() {
    const bounds = clampResult();
    const meta = Scoring.getBoardMeta(modalCtx.boardNumber);

    document.getElementById('btn-pass-out').classList.toggle('active', modalCtx.isPassOut);
    document.getElementById('contract-fields-wrap').classList.toggle('hidden', modalCtx.isPassOut);

    document.querySelectorAll('#picker-level .picker-btn').forEach(function (btn) {
      btn.classList.toggle('active', Number(btn.dataset.level) === modalCtx.level);
    });
    document.querySelectorAll('#picker-strain .picker-btn').forEach(function (btn) {
      btn.classList.toggle('active', btn.dataset.strain === modalCtx.strain);
    });
    document.querySelectorAll('#picker-doubled .picker-btn').forEach(function (btn) {
      btn.classList.toggle('active', Number(btn.dataset.doubled) === modalCtx.doubled);
    });
    document.querySelectorAll('#picker-declarer .picker-btn').forEach(function (btn) {
      btn.classList.toggle('active', btn.dataset.declarer === modalCtx.declarer);
    });

    const totalTricks = 6 + modalCtx.level + modalCtx.result;
    let resText = '作成 (=)';
    if (modalCtx.result > 0) {
      resText = '超墩 (+' + modalCtx.result + ')';
    } else if (modalCtx.result < 0) {
      resText = '宕 ' + Math.abs(modalCtx.result) + ' 墩 (' + modalCtx.result + ')';
    }
    document.getElementById('res-main-text').textContent = resText;
    document.getElementById('res-sub-text').textContent = '共吃到 ' + totalTricks + ' 墩（目標 ' + (6 + modalCtx.level) + ' 墩）';

    document.getElementById('btn-res-dec').disabled = modalCtx.result <= bounds.min;
    document.getElementById('btn-res-inc').disabled = modalCtx.result >= bounds.max;

    document.querySelectorAll('#quick-res-row .quick-res-btn').forEach(function (btn) {
      const val = Number(btn.dataset.res);
      btn.disabled = val < bounds.min || val > bounds.max;
      btn.classList.toggle('active', val === modalCtx.result);
    });

    const calc = Scoring.calculateContractScore({
      isPassOut: modalCtx.isPassOut,
      level: modalCtx.level,
      strain: modalCtx.strain,
      doubled: modalCtx.doubled,
      declarer: modalCtx.declarer,
      result: modalCtx.result,
      vul: meta.vul
    });

    const previewBox = document.getElementById('preview-box');
    previewBox.classList.toggle('negative', calc.nsScore < 0);
    document.getElementById('preview-contract').innerHTML = formatContractHtml(calc.contractText);
    const sideText = calc.nsScore > 0 ? '南北 +' + calc.nsScore : calc.nsScore < 0 ? '南北 ' + calc.nsScore + '（東西 +' + Math.abs(calc.nsScore) + '）' : '0 分';
    document.getElementById('preview-ns-score').textContent = sideText;
    document.getElementById('preview-breakdown').textContent = calc.breakdown;
  }

  function updateManualSignUI() {
    document.getElementById('btn-sign-pos').classList.toggle('active', modalCtx.manualSign >= 0);
    document.getElementById('btn-sign-neg').classList.toggle('active', modalCtx.manualSign < 0);
  }

  function saveCurrentEntry(advanceNext) {
    const key = String(modalCtx.boardNumber);
    const note = document.getElementById('input-entry-note').value.trim();
    const meta = Scoring.getBoardMeta(modalCtx.boardNumber);

    let entryObj;
    if (modalCtx.entryTab === 'contract') {
      const calc = Scoring.calculateContractScore({
        isPassOut: modalCtx.isPassOut,
        level: modalCtx.level,
        strain: modalCtx.strain,
        doubled: modalCtx.doubled,
        declarer: modalCtx.declarer,
        result: modalCtx.result,
        vul: meta.vul
      });
      entryObj = {
        mode: 'contract',
        nsScore: calc.nsScore,
        contractText: calc.contractText,
        breakdown: calc.breakdown,
        note: note,
        isPassOut: modalCtx.isPassOut,
        level: modalCtx.level,
        strain: modalCtx.strain,
        doubled: modalCtx.doubled,
        declarer: modalCtx.declarer,
        result: modalCtx.result,
        updatedAt: Date.now()
      };
    } else {
      const rawVal = document.getElementById('input-manual-score').value.trim();
      if (rawVal === '') {
        showToast('請輸入分數後再儲存。');
        return;
      }
      const numVal = Math.abs(Number(rawVal));
      if (!Number.isFinite(numVal)) {
        showToast('分數格式不正確。');
        return;
      }
      const nsScore = Math.round(numVal) * (modalCtx.manualSign < 0 ? -1 : 1);
      const manualContract = document.getElementById('input-manual-contract').value.trim();
      entryObj = {
        mode: 'manual',
        nsScore: nsScore,
        contractText: manualContract,
        breakdown: manualContract ? manualContract + '（手動輸入）' : '手動輸入分數',
        note: note,
        isPassOut: false,
        level: null,
        strain: null,
        doubled: 0,
        declarer: null,
        result: 0,
        updatedAt: Date.now()
      };
    }

    state.entries[modalCtx.tableKey][key] = entryObj;
    saveState();
    render();
    pushBoardEntry(modalCtx.tableKey, modalCtx.boardNumber, entryObj);

    if (advanceNext) {
      const maxBoard = state.startBoard + state.boardCount - 1;
      const nextBoard = modalCtx.boardNumber + 1;
      if (nextBoard <= maxBoard) {
        showToast('已儲存第 ' + modalCtx.boardNumber + ' 副，切換至第 ' + nextBoard + ' 副');
        openEntryModal(nextBoard, modalCtx.tableKey);
      } else {
        closeEntryModal();
        showToast('已儲存第 ' + modalCtx.boardNumber + ' 副（已是最後一副）');
      }
    } else {
      closeEntryModal();
      showToast('已儲存第 ' + modalCtx.boardNumber + ' 副');
    }
  }

  function clearCurrentEntry() {
    const key = String(modalCtx.boardNumber);
    delete state.entries[modalCtx.tableKey][key];
    saveState();
    render();
    pushBoardEntry(modalCtx.tableKey, modalCtx.boardNumber, null);
    closeEntryModal();
    showToast('已清除第 ' + modalCtx.boardNumber + ' 副紀錄');
  }

  /* ====== 匯出／合併視窗 ====== */

  function openSyncModal(defaultTab, defaultScope) {
    const curSummary = Scoring.summarizeMatch(getBoardNumbers(), state.entries);
    const isLocked = Boolean(roomCode && !isCurrentRoundUnlocked(curSummary));
    if (isLocked && myTable) {
      exportScope = myTable;
    } else if (defaultScope) {
      exportScope = defaultScope;
    } else if (viewMode === 'tableA' || viewMode === 'tableB') {
      exportScope = viewMode;
    } else {
      exportScope = 'both';
    }
    switchSyncTab(defaultTab || 'export');
    refreshExportCode();
    document.getElementById('sync-modal').classList.remove('hidden');
  }

  function closeSyncModal() {
    document.getElementById('sync-modal').classList.add('hidden');
  }

  function switchSyncTab(tab) {
    const isExport = tab === 'export';
    document.getElementById('tab-sync-export').classList.toggle('active', isExport);
    document.getElementById('tab-sync-import').classList.toggle('active', !isExport);
    document.getElementById('pane-sync-export').classList.toggle('hidden', !isExport);
    document.getElementById('pane-sync-import').classList.toggle('hidden', isExport);
    if (isExport) {
      refreshExportCode();
    }
  }

  function refreshExportCode() {
    const curSummary = Scoring.summarizeMatch(getBoardNumbers(), state.entries);
    const isLocked = Boolean(roomCode && !isCurrentRoundUnlocked(curSummary));
    const lockHint = document.getElementById('export-lock-hint');
    const codeBox = document.getElementById('export-code-box');
    const lenBadge = document.getElementById('export-code-length');
    const btnCopyCode = document.getElementById('btn-copy-code');
    const btnCopyLink = document.getElementById('btn-copy-link');
    const btnCopyLine = document.getElementById('btn-copy-line');
    const btnDownload = document.getElementById('btn-download-json');

    if (isLocked && !myTable) {
      document.querySelectorAll('#export-scope-group .chip-btn').forEach(function (btn) {
        btn.disabled = true;
        btn.classList.remove('active');
      });
      codeBox.value = '';
      lenBadge.textContent = '已鎖定';
      btnCopyCode.disabled = true;
      btnCopyLink.disabled = true;
      btnCopyLine.disabled = true;
      btnDownload.disabled = true;
      if (lockHint) {
        lockHint.textContent = '防爆雷保護中：請先選擇您的桌次後，僅可匯出本桌備份。';
        lockHint.classList.remove('hidden');
      }
      return;
    }

    if (isLocked && myTable) {
      exportScope = myTable;
      document.querySelectorAll('#export-scope-group .chip-btn').forEach(function (btn) {
        const allowed = btn.dataset.scope === myTable;
        btn.disabled = !allowed;
        btn.classList.toggle('active', allowed);
      });
      btnCopyCode.disabled = false;
      btnCopyLink.disabled = false;
      btnCopyLine.disabled = true;
      btnDownload.disabled = false;
      if (lockHint) {
        lockHint.textContent = '防爆雷保護中：目前僅限匯出本桌備份；待兩桌填滿後自動解鎖完整對比與 LINE 戰報。';
        lockHint.classList.remove('hidden');
      }
    } else {
      document.querySelectorAll('#export-scope-group .chip-btn').forEach(function (btn) {
        btn.disabled = false;
        btn.classList.toggle('active', btn.dataset.scope === exportScope);
      });
      btnCopyCode.disabled = false;
      btnCopyLink.disabled = false;
      btnCopyLine.disabled = false;
      btnDownload.disabled = false;
      if (lockHint) {
        lockHint.classList.add('hidden');
      }
    }

    const omitNotes = document.getElementById('chk-export-omit-notes').checked;
    const code = Scoring.encodeSharePayload({
      scope: exportScope,
      includeNotes: !omitNotes,
      teamAName: state.teamAName,
      teamBName: state.teamBName,
      startBoard: state.startBoard,
      boardCount: state.boardCount,
      entries: state.entries
    });
    codeBox.value = code;
    lenBadge.textContent = '共 ' + code.length + ' 字元';
  }

  function previewImportInput(rawText) {
    const previewEl = document.getElementById('import-preview');
    const confirmBtn = document.getElementById('btn-confirm-import');
    const trimmed = String(rawText || '').trim();

    if (!trimmed) {
      pendingDecodedImport = null;
      previewEl.classList.add('hidden');
      confirmBtn.disabled = true;
      return;
    }

    try {
      const decoded = Scoring.decodeSharePayload(trimmed);
      pendingDecodedImport = decoded;

      const scopeLabel = decoded.scope === 'tableA' ? '僅 A 桌（公開室）' : decoded.scope === 'tableB' ? '僅 B 桌（關閉室）' : '完整兩桌';
      const countA = decoded.entries.tableA ? Object.keys(decoded.entries.tableA).length : 0;
      const countB = decoded.entries.tableB ? Object.keys(decoded.entries.tableB).length : 0;
      const sim = Scoring.mergeImportPayload(state, decoded);

      let detailText = '偵測到：<strong>' + scopeLabel + '</strong>｜';
      if (decoded.scope === 'tableA') {
        detailText += '共 ' + countA + ' 副 A 桌紀錄。';
      } else if (decoded.scope === 'tableB') {
        detailText += '共 ' + countB + ' 副 B 桌紀錄。';
      } else {
        detailText += 'A 桌 ' + countA + ' 副、B 桌 ' + countB + ' 副。';
      }
      if (sim.overwrittenCount > 0) {
        detailText += '<br><span style="color:#b45309;">注意：其中有 ' + sim.overwrittenCount + ' 副會覆蓋本機原有同桌紀錄。</span>';
      }

      previewEl.classList.remove('hidden', 'error');
      previewEl.innerHTML = detailText;
      confirmBtn.disabled = false;
    } catch (err) {
      pendingDecodedImport = null;
      previewEl.classList.remove('hidden');
      previewEl.classList.add('error');
      previewEl.textContent = err.message || '無法解析匯入內容。';
      confirmBtn.disabled = true;
    }
  }

  function downloadJsonBackup() {
    const payload = {
      v: 1,
      scope: exportScope,
      teamAName: state.teamAName,
      teamBName: state.teamBName,
      startBoard: state.startBoard,
      boardCount: state.boardCount,
      entries: {}
    };
    if (exportScope === 'tableA' || exportScope === 'both') {
      payload.entries.tableA = state.entries.tableA;
    }
    if (exportScope === 'tableB' || exportScope === 'both') {
      payload.entries.tableB = state.entries.tableB;
    }

    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'bridge-imp-' + exportScope + '.json';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () {
      URL.revokeObjectURL(url);
    }, 500);
    showToast('已下載 JSON 備份檔案');
  }

  /* ====== IMP 對照表視窗 ====== */

  function renderImpReference() {
    const grid = document.getElementById('imp-ref-grid');
    let html = '';
    for (let i = 0; i < Scoring.IMP_TABLE.length; i += 1) {
      const row = Scoring.IMP_TABLE[i];
      html +=
        '<div class="imp-ref-item tabular">' +
        '<span>' + row.label + '</span>' +
        '<strong>' + row.imp + ' IMP</strong>' +
        '</div>';
    }
    grid.innerHTML = html;
  }

  /* ====== 範例資料 ====== */

  function loadDemoMatch() {
    if (roomCode) {
      if (!window.confirm('您目前正在雲端房間 ' + roomCode + ' 內。載入範例將會先離開房間，避免覆蓋房間成績，確定嗎？')) {
        return;
      }
      leaveRoom();
    } else {
      const hasAny = Object.keys(state.entries.tableA).length > 0 || Object.keys(state.entries.tableB).length > 0;
      if (hasAny && !window.confirm('載入範例會覆蓋目前的本機紀錄，確定要繼續嗎？')) {
        return;
      }
    }

    const demoBoards = [
      {
        b: 1,
        a: { level: 4, strain: 'S', doubled: 0, declarer: 'S', result: 0, note: '標準定約' },
        bEntry: { level: 3, strain: 'S', doubled: 0, declarer: 'S', result: 1, note: '漏叫成局' }
      },
      {
        b: 2,
        a: { level: 3, strain: 'NT', doubled: 0, declarer: 'N', result: 1, note: '首攻梅花' },
        bEntry: { level: 3, strain: 'NT', doubled: 0, declarer: 'N', result: -1, note: '首攻黑桃擊宕' }
      },
      {
        b: 3,
        a: { level: 4, strain: 'H', doubled: 0, declarer: 'E', result: 0, note: '' },
        bEntry: { level: 4, strain: 'H', doubled: 1, declarer: 'E', result: -1, note: '成功犧牲逼叫' }
      },
      {
        b: 4,
        a: { isPassOut: true, note: '四家都不到開叫點' },
        bEntry: { level: 2, strain: 'D', doubled: 0, declarer: 'W', result: 0, note: '' }
      },
      {
        b: 5,
        a: { level: 6, strain: 'H', doubled: 0, declarer: 'N', result: 0, note: '叫到小滿貫！' },
        bEntry: { level: 4, strain: 'H', doubled: 0, declarer: 'N', result: 2, note: '停在成局' }
      },
      {
        b: 6,
        a: { level: 2, strain: 'S', doubled: 1, declarer: 'S', result: 0, note: '賭倍作成' },
        bEntry: { level: 2, strain: 'S', doubled: 0, declarer: 'S', result: 0, note: '' }
      },
      {
        b: 7,
        a: { level: 5, strain: 'C', doubled: 0, declarer: 'W', result: -2, note: '' },
        bEntry: { level: 3, strain: 'NT', doubled: 0, declarer: 'E', result: 0, note: '' }
      },
      {
        b: 8,
        a: { level: 4, strain: 'S', doubled: 0, declarer: 'S', result: 1, note: '' },
        bEntry: { level: 4, strain: 'S', doubled: 0, declarer: 'N', result: 1, note: '兩桌同分' }
      }
    ];

    function buildEntry(spec, vul) {
      const calc = Scoring.calculateContractScore({
        isPassOut: Boolean(spec.isPassOut),
        level: spec.level,
        strain: spec.strain,
        doubled: spec.doubled || 0,
        declarer: spec.declarer,
        result: spec.result || 0,
        vul: vul
      });
      return {
        mode: 'contract',
        nsScore: calc.nsScore,
        contractText: calc.contractText,
        breakdown: calc.breakdown,
        note: spec.note || '',
        isPassOut: Boolean(spec.isPassOut),
        level: spec.isPassOut ? null : spec.level,
        strain: spec.isPassOut ? null : spec.strain,
        doubled: spec.doubled || 0,
        declarer: spec.isPassOut ? null : spec.declarer,
        result: spec.result || 0,
        updatedAt: Date.now()
      };
    }

    const nextA = {};
    const nextB = {};
    for (let i = 0; i < demoBoards.length; i += 1) {
      const row = demoBoards[i];
      const meta = Scoring.getBoardMeta(row.b);
      nextA[String(row.b)] = buildEntry(row.a, meta.vul);
      nextB[String(row.b)] = buildEntry(row.bEntry, meta.vul);
    }

    state = {
      teamAName: '台北隊',
      teamBName: '新竹隊',
      startBoard: 1,
      boardCount: 8,
      entries: {
        tableA: nextA,
        tableB: nextB
      }
    };
    roundsCache = { r1: state.entries };
    viewMode = 'compare';
    saveState();
    render();
    showToast('已載入 8 副範例對戰紀錄');
  }

  /* ====== 事件綁定 ====== */

  function bindEvents() {
    // 房間連線事件
    document.getElementById('btn-join-room').addEventListener('click', function () {
      const code = document.getElementById('input-room-code').value;
      joinRoom(code);
    });
    document.getElementById('input-room-code').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        joinRoom(e.target.value);
      }
    });
    document.getElementById('btn-random-room').addEventListener('click', function () {
      const suggested = generateSuggestedRoomCode();
      document.getElementById('input-room-code').value = suggested;
      joinRoom(suggested);
    });
    document.getElementById('btn-sync-now').addEventListener('click', function () {
      pullRoomFromCloud(false);
    });
    document.getElementById('btn-copy-room-url').addEventListener('click', function () {
      if (!roomCode) return;
      const baseUrl = window.location.href.split('#')[0].split('?')[0];
      copyText(baseUrl + '?room=' + encodeURIComponent(roomCode), '已複製房間網址（對方打開即自動進入 ' + roomCode + '）');
    });
    document.getElementById('btn-leave-room').addEventListener('click', function () {
      if (!roomCode) return;
      if (window.confirm('確定要離開房間 ' + roomCode + ' 嗎？（雲端紀錄不會刪除，之後輸入相同代碼仍可回來）')) {
        leaveRoom();
      }
    });
    document.getElementById('round-tabs').addEventListener('click', function (e) {
      const chip = e.target.closest('[data-round]');
      if (!chip) return;
      switchRound(Number(chip.dataset.round));
    });
    document.getElementById('btn-next-round').addEventListener('click', startNextRoundInRoom);

    // 頁首按鈕
    document.getElementById('btn-demo').addEventListener('click', loadDemoMatch);
    document.getElementById('btn-sync').addEventListener('click', function () {
      openSyncModal('export');
    });
    document.getElementById('btn-imp-ref').addEventListener('click', function () {
      document.getElementById('imp-modal').classList.remove('hidden');
    });
    document.getElementById('btn-new-match').addEventListener('click', function () {
      if (roomCode) {
        startNextRoundInRoom();
        return;
      }
      if (!window.confirm('確定要清空目前所有牌局紀錄並新開一局嗎？')) {
        return;
      }
      state = JSON.parse(JSON.stringify(DEFAULT_STATE));
      roundsCache = { r1: state.entries };
      saveState();
      render();
      showToast('已新開一局（預設 8 副）');
    });

    // 模式切換
    document.querySelectorAll('.mode-tab').forEach(function (btn) {
      btn.addEventListener('click', function () {
        const targetMode = btn.dataset.mode;
        if (roomCode && !myTable && (targetMode === 'tableA' || targetMode === 'tableB')) {
          const curSummary = Scoring.summarizeMatch(getBoardNumbers(), state.entries);
          if (!isCurrentRoundUnlocked(curSummary)) {
            setMyTable(targetMode, false);
            return;
          }
        }
        viewMode = targetMode;
        render();
        if (roomCode && viewMode === 'compare') {
          pullRoomFromCloud(true);
        }
      });
    });

    // 隊名與起始牌號設定
    document.getElementById('input-team-a').addEventListener('input', function (e) {
      state.teamAName = e.target.value.trim() || '甲隊';
      saveState();
      render();
      pushRoomMeta(false);
    });
    document.getElementById('input-team-b').addEventListener('input', function (e) {
      state.teamBName = e.target.value.trim() || '乙隊';
      saveState();
      render();
      pushRoomMeta(false);
    });
    document.getElementById('input-start-board').addEventListener('change', function (e) {
      const val = Math.floor(Number(e.target.value) || 1);
      state.startBoard = Math.max(1, Math.min(999, val));
      e.target.value = state.startBoard;
      saveState();
      render();
      pushRoomMeta(true);
    });

    // 牌數快速設定
    document.querySelectorAll('#board-presets .chip-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.boardCount = Number(btn.dataset.count);
        saveState();
        render();
        pushRoomMeta(true);
      });
    });

    // 加一副牌
    document.getElementById('btn-add-board').addEventListener('click', function () {
      state.boardCount = Math.min(200, state.boardCount + 1);
      saveState();
      render();
      pushRoomMeta(true);
      showToast('已新增第 ' + (state.startBoard + state.boardCount - 1) + ' 副');
    });

    // 單桌橫幅按鈕
    document.getElementById('btn-export-this-table').addEventListener('click', function () {
      openSyncModal('export', viewMode === 'tableB' ? 'tableB' : 'tableA');
    });
    document.getElementById('btn-import-other-table').addEventListener('click', function () {
      openSyncModal('import');
    });

    // 牌副點擊編輯與防爆雷鎖定畫面按鈕（事件委派）
    document.getElementById('boards-container').addEventListener('click', function (e) {
      const seatBtn = e.target.closest('[data-select-seat]');
      if (seatBtn) {
        setMyTable(seatBtn.dataset.selectSeat, false);
        return;
      }
      const switchSeatBtn = e.target.closest('[data-action="switch-seat"]');
      if (switchSeatBtn) {
        requestSwitchMyTable(switchSeatBtn.dataset.targetTable);
        return;
      }
      const quickBtn = e.target.closest('[data-quick-mode]');
      if (quickBtn) {
        viewMode = quickBtn.dataset.quickMode;
        render();
        return;
      }
      const unlockBtn = e.target.closest('[data-action="force-unlock"]');
      if (unlockBtn) {
        forceUnlockCurrentRound();
        return;
      }
      const target = e.target.closest('[data-action="edit"]');
      if (!target) return;
      openEntryModal(Number(target.dataset.board), target.dataset.table);
    });

    // 合約視窗關閉
    document.getElementById('btn-close-entry').addEventListener('click', closeEntryModal);
    document.getElementById('btn-cancel-entry').addEventListener('click', closeEntryModal);
    document.getElementById('entry-modal').addEventListener('click', function (e) {
      if (e.target === e.currentTarget) closeEntryModal();
    });

    // 合約／手動分頁切換
    document.getElementById('tab-entry-contract').addEventListener('click', function () {
      switchEntryTab('contract');
    });
    document.getElementById('tab-entry-manual').addEventListener('click', function () {
      switchEntryTab('manual');
    });

    // 全派司
    document.getElementById('btn-pass-out').addEventListener('click', function () {
      modalCtx.isPassOut = !modalCtx.isPassOut;
      updateContractPickerUI();
    });

    // 階數、花色、賭倍、莊家
    document.getElementById('picker-level').addEventListener('click', function (e) {
      const btn = e.target.closest('[data-level]');
      if (!btn) return;
      modalCtx.isPassOut = false;
      modalCtx.level = Number(btn.dataset.level);
      updateContractPickerUI();
    });
    document.getElementById('picker-strain').addEventListener('click', function (e) {
      const btn = e.target.closest('[data-strain]');
      if (!btn) return;
      modalCtx.isPassOut = false;
      modalCtx.strain = btn.dataset.strain;
      updateContractPickerUI();
    });
    document.getElementById('picker-doubled').addEventListener('click', function (e) {
      const btn = e.target.closest('[data-doubled]');
      if (!btn) return;
      modalCtx.isPassOut = false;
      modalCtx.doubled = Number(btn.dataset.doubled);
      updateContractPickerUI();
    });
    document.getElementById('picker-declarer').addEventListener('click', function (e) {
      const btn = e.target.closest('[data-declarer]');
      if (!btn) return;
      modalCtx.isPassOut = false;
      modalCtx.declarer = btn.dataset.declarer;
      updateContractPickerUI();
    });

    // 結果加減與快選
    document.getElementById('btn-res-dec').addEventListener('click', function () {
      modalCtx.result -= 1;
      updateContractPickerUI();
    });
    document.getElementById('btn-res-inc').addEventListener('click', function () {
      modalCtx.result += 1;
      updateContractPickerUI();
    });
    document.getElementById('quick-res-row').addEventListener('click', function (e) {
      const btn = e.target.closest('[data-res]');
      if (!btn || btn.disabled) return;
      modalCtx.result = Number(btn.dataset.res);
      updateContractPickerUI();
    });

    // 手動輸入正負號
    document.getElementById('btn-sign-pos').addEventListener('click', function () {
      modalCtx.manualSign = 1;
      updateManualSignUI();
    });
    document.getElementById('btn-sign-neg').addEventListener('click', function () {
      modalCtx.manualSign = -1;
      updateManualSignUI();
    });

    // 儲存／清除
    document.getElementById('btn-save-entry').addEventListener('click', function () {
      saveCurrentEntry(false);
    });
    document.getElementById('btn-save-next').addEventListener('click', function () {
      saveCurrentEntry(true);
    });
    document.getElementById('btn-clear-entry').addEventListener('click', clearCurrentEntry);

    // 輸入框按 Enter 直接儲存
    ['input-manual-score', 'input-manual-contract', 'input-entry-note'].forEach(function (id) {
      document.getElementById(id).addEventListener('keydown', function (e) {
        if (e.key === 'Enter') {
          e.preventDefault();
          saveCurrentEntry(false);
        }
      });
    });

    // 匯出／合併視窗
    document.getElementById('btn-close-sync').addEventListener('click', closeSyncModal);
    document.getElementById('sync-modal').addEventListener('click', function (e) {
      if (e.target === e.currentTarget) closeSyncModal();
    });
    document.getElementById('tab-sync-export').addEventListener('click', function () {
      switchSyncTab('export');
    });
    document.getElementById('tab-sync-import').addEventListener('click', function () {
      switchSyncTab('import');
    });
    document.getElementById('export-scope-group').addEventListener('click', function (e) {
      const btn = e.target.closest('[data-scope]');
      if (!btn) return;
      exportScope = btn.dataset.scope;
      refreshExportCode();
    });
    document.getElementById('chk-export-omit-notes').addEventListener('change', refreshExportCode);
    document.getElementById('btn-copy-code').addEventListener('click', function () {
      copyText(document.getElementById('export-code-box').value, '已複製分享代碼');
    });
    document.getElementById('btn-copy-link').addEventListener('click', function () {
      const baseUrl = window.location.href.split('#')[0];
      const code = document.getElementById('export-code-box').value;
      copyText(baseUrl + '#import=' + code, '已複製分享連結');
    });
    document.getElementById('btn-copy-line').addEventListener('click', function () {
      copyText(Scoring.formatLineReport(state), '已複製 LINE 戰報');
    });
    document.getElementById('btn-download-json').addEventListener('click', downloadJsonBackup);

    // 匯入貼上與讀檔
    document.getElementById('import-code-input').addEventListener('input', function (e) {
      previewImportInput(e.target.value);
    });
    document.getElementById('import-file-input').addEventListener('change', function (e) {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = function () {
        const content = String(reader.result || '');
        document.getElementById('import-code-input').value = content;
        previewImportInput(content);
      };
      reader.readAsText(file, 'utf-8');
      e.target.value = '';
    });
    document.getElementById('btn-confirm-import').addEventListener('click', function () {
      if (!pendingDecodedImport) return;
      const res = Scoring.mergeImportPayload(state, pendingDecodedImport);
      state = res.nextState;
      roundsCache['r' + activeRound] = state.entries;
      saveState();
      if (roomCode) {
        pushRoundFullToCloud(activeRound, state.entries);
        pushRoomMeta(true);
      }
      pendingDecodedImport = null;
      document.getElementById('import-code-input').value = '';
      document.getElementById('import-preview').classList.add('hidden');
      document.getElementById('btn-confirm-import').disabled = true;
      closeSyncModal();
      viewMode = 'compare';
      render();
      if (window.location.hash && window.location.hash.indexOf('#import=') === 0) {
        try {
          window.history.replaceState(null, '', window.location.pathname + window.location.search);
        } catch (err) {
          // 忽略部分環境的 replaceState 限制
        }
      }
      showToast('已合併匯入 ' + res.importedCount + ' 副紀錄');
    });

    // IMP 對照表視窗
    document.getElementById('btn-close-imp').addEventListener('click', function () {
      document.getElementById('imp-modal').classList.add('hidden');
    });
    document.getElementById('imp-modal').addEventListener('click', function (e) {
      if (e.target === e.currentTarget) {
        document.getElementById('imp-modal').classList.add('hidden');
      }
    });

    // 視窗切回前景或網路恢復時立即同步
    document.addEventListener('visibilitychange', function () {
      if (roomCode && document.visibilityState === 'visible') {
        pullRoomFromCloud(true);
      }
    });
    window.addEventListener('online', function () {
      if (roomCode) {
        pullRoomFromCloud(true);
      }
    });

    // 全域鍵盤 Esc 關閉視窗
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        closeEntryModal();
        closeSyncModal();
        document.getElementById('imp-modal').classList.add('hidden');
      }
    });
  }

  function checkUrlImportHash() {
    const hash = window.location.hash || '';
    const match = hash.match(/^#import=(BRG[12]:[A-Za-z0-9\-_]+)/);
    if (match) {
      const code = match[1];
      openSyncModal('import');
      document.getElementById('import-code-input').value = code;
      previewImportInput(code);
      showToast('偵測到分享連結，請確認後合併匯入');
    }
  }

  function checkAutoJoinRoom() {
    let urlRoom = '';
    try {
      const params = new URLSearchParams(window.location.search || '');
      urlRoom = params.get('room') || '';
    } catch (err) {
      urlRoom = '';
    }

    const candidate = urlRoom || loadSavedRoomCode();
    if (candidate) {
      const check = Scoring.normalizeRoomCode(candidate);
      if (check.valid) {
        document.getElementById('input-room-code').value = check.code;
        joinRoom(check.code, { silent: !urlRoom });
      }
    }
  }

  // 初始化
  renderImpReference();
  bindEvents();
  render();
  checkUrlImportHash();
  checkAutoJoinRoom();
})();

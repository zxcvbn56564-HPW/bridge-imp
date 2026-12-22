/* 兩桌橋牌 IMP 計分板互動邏輯 */
(function () {
  'use strict';

  const Scoring = window.BridgeScoring;
  const STORAGE_KEY = 'bridge_two_table_imp_v1';

  const DEFAULT_STATE = {
    teamAName: '甲隊',
    teamBName: '乙隊',
    startBoard: 1,
    boardCount: 16,
    entries: {
      tableA: {},
      tableB: {}
    }
  };

  let state = loadState();
  let viewMode = 'compare'; // 'compare' | 'tableA' | 'tableB'
  let toastTimer = null;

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

  function getBoardNumbers() {
    const list = [];
    for (let i = 0; i < state.boardCount; i += 1) {
      list.push(state.startBoard + i);
    }
    return list;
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
        boardCount: Math.max(1, Math.min(200, Math.floor(Number(parsed.boardCount) || 16))),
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

  function showToast(message) {
    const el = document.getElementById('toast');
    el.textContent = message;
    el.classList.add('show');
    if (toastTimer) {
      clearTimeout(toastTimer);
    }
    toastTimer = setTimeout(function () {
      el.classList.remove('show');
    }, 2600);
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

  function renderHeaderControls() {
    document.querySelectorAll('.mode-tab').forEach(function (btn) {
      btn.classList.toggle('active', btn.dataset.mode === viewMode);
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
    renderHeaderControls();

    const boardNumbers = getBoardNumbers();
    const summary = Scoring.summarizeMatch(boardNumbers, state.entries);
    const hero = document.getElementById('scoreboard-hero');
    const banner = document.getElementById('table-banner');
    const container = document.getElementById('boards-container');

    if (viewMode === 'compare') {
      hero.classList.remove('hidden');
      banner.classList.add('hidden');

      document.getElementById('display-team-a').textContent = state.teamAName;
      document.getElementById('display-team-b').textContent = state.teamBName;
      document.getElementById('display-imp-a').textContent = summary.teamAImps;
      document.getElementById('display-imp-b').textContent = summary.teamBImps;
      document.getElementById('match-progress').textContent =
        '已對比 ' + summary.playedBoth + ' / ' + summary.totalBoards + ' 副';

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
          '<div><div class="board-card-table-label">B 桌（閉鎖室）</div>' + renderEntryButtonHtml(b, 'tableB', entryB) + '</div>' +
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
        '<th>B 桌（閉鎖室・南北分）</th>' +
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
      hero.classList.add('hidden');
      banner.classList.remove('hidden');

      const isTableA = viewMode === 'tableA';
      const tableLabel = isTableA ? 'A 桌（公開室）' : 'B 桌（閉鎖室）';
      const otherLabel = isTableA ? 'B 桌' : 'A 桌';
      const playedCount = isTableA ? summary.playedA : summary.playedB;

      document.getElementById('table-banner-title').textContent = tableLabel + ' 獨立紀錄模式（已隱藏' + otherLabel + '）';
      document.getElementById('table-banner-desc').textContent =
        '已記錄 ' + playedCount + ' / ' + summary.totalBoards + ' 副牌。打完後請點選「匯出本桌代碼」傳給另一桌合併。';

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

    const tableText = tableKey === 'tableA' ? 'A 桌（公開室）' : 'B 桌（閉鎖室）';
    document.getElementById('entry-modal-title').textContent = '第 ' + boardNumber + ' 副｜' + tableText;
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
    closeEntryModal();
    showToast('已清除第 ' + modalCtx.boardNumber + ' 副紀錄');
  }

  /* ====== 匯出／合併視窗 ====== */

  function openSyncModal(defaultTab, defaultScope) {
    if (defaultScope) {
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
    document.querySelectorAll('#export-scope-group .chip-btn').forEach(function (btn) {
      btn.classList.toggle('active', btn.dataset.scope === exportScope);
    });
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
    document.getElementById('export-code-box').value = code;
    document.getElementById('export-code-length').textContent = '共 ' + code.length + ' 字元';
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

      const scopeLabel = decoded.scope === 'tableA' ? '僅 A 桌（公開室）' : decoded.scope === 'tableB' ? '僅 B 桌（閉鎖室）' : '完整兩桌';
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
    const hasAny = Object.keys(state.entries.tableA).length > 0 || Object.keys(state.entries.tableB).length > 0;
    if (hasAny && !window.confirm('載入範例會覆蓋目前的牌局紀錄，確定要繼續嗎？')) {
      return;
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
    viewMode = 'compare';
    saveState();
    render();
    showToast('已載入 8 副範例對戰紀錄');
  }

  /* ====== 事件綁定 ====== */

  function bindEvents() {
    // 頁首按鈕
    document.getElementById('btn-demo').addEventListener('click', loadDemoMatch);
    document.getElementById('btn-sync').addEventListener('click', function () {
      openSyncModal('export');
    });
    document.getElementById('btn-imp-ref').addEventListener('click', function () {
      document.getElementById('imp-modal').classList.remove('hidden');
    });
    document.getElementById('btn-new-match').addEventListener('click', function () {
      if (!window.confirm('確定要清空目前所有牌局紀錄並新開一局嗎？')) {
        return;
      }
      state = JSON.parse(JSON.stringify(DEFAULT_STATE));
      saveState();
      render();
      showToast('已新開一局');
    });

    // 模式切換
    document.querySelectorAll('.mode-tab').forEach(function (btn) {
      btn.addEventListener('click', function () {
        viewMode = btn.dataset.mode;
        render();
      });
    });

    // 隊名與起始牌號設定
    document.getElementById('input-team-a').addEventListener('input', function (e) {
      state.teamAName = e.target.value.trim() || '甲隊';
      saveState();
      render();
    });
    document.getElementById('input-team-b').addEventListener('input', function (e) {
      state.teamBName = e.target.value.trim() || '乙隊';
      saveState();
      render();
    });
    document.getElementById('input-start-board').addEventListener('change', function (e) {
      const val = Math.floor(Number(e.target.value) || 1);
      state.startBoard = Math.max(1, Math.min(999, val));
      e.target.value = state.startBoard;
      saveState();
      render();
    });

    // 牌數快速設定
    document.querySelectorAll('#board-presets .chip-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.boardCount = Number(btn.dataset.count);
        saveState();
        render();
      });
    });

    // 加一副牌
    document.getElementById('btn-add-board').addEventListener('click', function () {
      state.boardCount = Math.min(200, state.boardCount + 1);
      saveState();
      render();
      showToast('已新增第 ' + (state.startBoard + state.boardCount - 1) + ' 副');
    });

    // 單桌橫幅按鈕
    document.getElementById('btn-export-this-table').addEventListener('click', function () {
      openSyncModal('export', viewMode === 'tableB' ? 'tableB' : 'tableA');
    });
    document.getElementById('btn-import-other-table').addEventListener('click', function () {
      openSyncModal('import');
    });

    // 牌副點擊編輯（事件委派）
    document.getElementById('boards-container').addEventListener('click', function (e) {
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
      saveState();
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

  // 初始化
  renderImpReference();
  bindEvents();
  render();
  checkUrlImportHash();
})();

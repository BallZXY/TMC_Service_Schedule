/**
 * ระบบจัดการตารางการทำงานบุคคล On Site & In Lab (TMS/TMC)
 * - ซิงค์ข้อมูลออนไลน์ผ่าน Cloud API กลาง (เปิดจากคอมพิวเตอร์เครื่องไหนก็เห็นข้อมูลชุดเดียวกัน)
 * - ระบบปรับซูมและขยับรูปโปรไฟล์แบบลากในวงกลมได้จริง (Translate + Scale) พร้อมเรนเดอร์คมชัดตอน Export PNG
 * - ดีไซน์เรียบหรู สบายตา ไม่มี Emoji
 */

const CLOUD_API_URL =
  typeof window !== "undefined" && window.location.hostname.endsWith("netlify.app")
    ? "/api/schedule"
    : "https://tmc-service-schedule.netlify.app/api/schedule";

const STORAGE_KEY = "tms_tmc_schedule_v14";
const PENDING_SYNC_KEY = "tms_tmc_pending_cloud_sync";
const IDB_NAME = "TmcServiceScheduleDB";
const IDB_STORE = "schedule_state";
const IDB_KEY = "latest";

const MONTHS_SHORT = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"
];

const FALLBACK_AVATAR_SVG =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><rect width="120" height="120" fill="#e2e8f0"/><circle cx="60" cy="46" r="22" fill="#94a3b8"/><path d="M22 108c6-22 22-34 38-34s32 12 38 34" fill="#94a3b8"/></svg>'
  );

function cloneData(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function getTodayIso() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function toIsoDate(rawDate) {
  if (!rawDate) return getTodayIso();
  const str = String(rawDate).trim();

  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    return str;
  }

  const dmyText = str.match(/^(\d{1,2})\s+([A-Za-z]{3,})\s+(\d{2,4})$/);
  if (dmyText) {
    const day = String(parseInt(dmyText[1], 10)).padStart(2, "0");
    const monPrefix = dmyText[2].slice(0, 3).toLowerCase();
    const monIdx = MONTHS_SHORT.findIndex((m) => m.toLowerCase() === monPrefix);
    let yearNum = parseInt(dmyText[3], 10);
    if (yearNum < 100) yearNum += 2000;
    if (monIdx >= 0) {
      const month = String(monIdx + 1).padStart(2, "0");
      return `${yearNum}-${month}-${day}`;
    }
  }

  const slashMatch = str.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
  if (slashMatch) {
    const day = String(parseInt(slashMatch[1], 10)).padStart(2, "0");
    const month = String(parseInt(slashMatch[2], 10)).padStart(2, "0");
    let yearNum = parseInt(slashMatch[3], 10);
    if (yearNum > 2400) yearNum -= 543;
    if (yearNum < 100) yearNum += 2000;
    return `${yearNum}-${month}-${day}`;
  }

  return getTodayIso();
}

function formatDisplayDate(dateVal) {
  const iso = toIsoDate(dateVal);
  const parts = iso.split("-");
  if (parts.length !== 3) return String(dateVal || "");
  const yearShort = parts[0].slice(-2);
  const monthIdx = parseInt(parts[1], 10) - 1;
  const dayNum = parseInt(parts[2], 10);
  const monName = MONTHS_SHORT[monthIdx] || parts[1];
  return `${String(dayNum).padStart(2, "0")} ${monName} ${yearShort}`;
}

function openNativeDatePicker(inputEl) {
  if (inputEl && typeof inputEl.showPicker === "function") {
    try {
      inputEl.showPicker();
    } catch (_) {}
  }
}

/**
 * คำนวณ CSS Transform สำหรับการขยับซ้าย-ขวา / ขึ้น-ลง และซูมรูปโปรไฟล์
 * ใช้ translate() แทน object-position เพื่อให้ขยับรูปได้จริงทุกรูปแม้เป็นรูปสี่เหลี่ยมจัตุรัส 1:1
 */
function getAvatarTransformCss(zoom = 100, posX = 50, posY = 50) {
  const safeZoom = Number(zoom) || 100;
  const safeX = Number.isNaN(Number(posX)) ? 50 : Number(posX);
  const safeY = Number.isNaN(Number(posY)) ? 50 : Number(posY);

  const tx = ((safeX - 50) * 0.85).toFixed(2);
  const ty = ((safeY - 50) * 0.85).toFixed(2);
  const scale = (safeZoom / 100).toFixed(3);

  return `transform: translate(${tx}%, ${ty}%) scale(${scale}); transform-origin: center center;`;
}

/* ==========================================================================
   1. ระบบซิงค์ข้อมูลออนไลน์ข้ามเครื่อง (Cloud Sync + Local Backup)
   ========================================================================== */
function createDefaultState() {
  return {
    title: "ตารางการทำงาน On Site & In Lab (TMS/TMC)",
    staff: cloneData(DEFAULT_STAFF),
    rows: cloneData(DEFAULT_ROWS),
    jobTypes: cloneData(DEFAULT_TYPES),
    tableColors: cloneData(DEFAULT_TABLE_COLORS),
    filter: "ALL",
    updatedAt: 0
  };
}

let state = createDefaultState();
let searchQuery = "";
let editingStaffIndex = null;
let tempAvatarData = "";
let dragSrcIndex = null;

// สถานะการซิงค์ออนไลน์กับ Cloud Server
let hasUnsyncedLocalEdits = false;
let isPushingToCloud = false;
let needsAnotherCloudPush = false;
let cloudPushTimer = null;
let pendingRemoteState = null;

// สถานะสำหรับตัวเลือกสีรายแถว/รายช่อง (Popover)
let activePopoverRowId = null;
let popoverTargetMode = "row";
let selectedCellInfo = { rowId: null, colKey: "detail" };

function normalizeLoadedState(parsed) {
  if (!parsed || !Array.isArray(parsed.staff) || !Array.isArray(parsed.rows)) {
    return null;
  }
  return {
    title: parsed.title || "ตารางการทำงาน On Site & In Lab (TMS/TMC)",
    staff: parsed.staff,
    rows: parsed.rows,
    jobTypes: Array.isArray(parsed.jobTypes) && parsed.jobTypes.length > 0
      ? parsed.jobTypes
      : cloneData(DEFAULT_TYPES),
    tableColors: {
      ...cloneData(DEFAULT_TABLE_COLORS),
      ...(parsed.tableColors || {})
    },
    filter: state.filter || "ALL",
    updatedAt: Number(parsed.updatedAt) || 0
  };
}

function openScheduleIDB() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB not supported"));
      return;
    }
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function saveToIDB(snapshot) {
  openScheduleIDB()
    .then((db) => {
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).put(snapshot, IDB_KEY);
      tx.oncomplete = () => db.close();
    })
    .catch(() => {});
}

function saveLocalCacheOnly() {
  const snapshot = cloneData(state);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot));
  } catch (_) {}
  saveToIDB(snapshot);
}

function setSaveBadgeStatus(mode, customText = "") {
  const badge = document.getElementById("saveStatusBadge");
  const textEl = document.getElementById("saveStatusText");
  if (!badge || !textEl) return;

  const timeStr = new Date().toLocaleTimeString("th-TH", {
    hour: "2-digit",
    minute: "2-digit"
  });

  badge.classList.remove("saving", "offline");

  if (mode === "saving") {
    badge.classList.add("saving");
    textEl.textContent = customText || "กำลังบันทึกข้อมูลออนไลน์...";
  } else if (mode === "synced") {
    textEl.textContent = customText || `ซิงค์ข้อมูลล่าสุด ${timeStr}`;
  } else if (mode === "offline") {
    badge.classList.add("offline");
    textEl.textContent = customText || "บันทึกในเครื่องแล้ว (รอซิงค์ออนไลน์)";
  }
}

function isUserTypingInField() {
  const active = document.activeElement;
  if (!active) return false;
  if (active.id === "boardTitle") return true;
  if (active.classList && active.classList.contains("editable-cell")) return true;
  if (active.tagName === "INPUT" || active.tagName === "SELECT" || active.tagName === "TEXTAREA") return true;
  return false;
}

async function pushStateToCloud() {
  if (isPushingToCloud) {
    needsAnotherCloudPush = true;
    return;
  }

  isPushingToCloud = true;
  setSaveBadgeStatus("saving");

  const payload = cloneData(state);
  delete payload.filter;

  try {
    const res = await fetch(CLOUD_API_URL, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=UTF-8" },
      body: JSON.stringify(payload),
      cache: "no-store"
    });

    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }

    const result = await res.json();
    if (result && result.ok && result.updatedAt) {
      if (!needsAnotherCloudPush) {
        state.updatedAt = result.updatedAt;
        hasUnsyncedLocalEdits = false;
        try {
          localStorage.removeItem(PENDING_SYNC_KEY);
        } catch (_) {}
        saveLocalCacheOnly();
        setSaveBadgeStatus("synced");
      }
    }
  } catch (err) {
    console.warn("Cloud push failed, will retry automatically:", err);
    setSaveBadgeStatus("offline");
  } finally {
    isPushingToCloud = false;
    if (needsAnotherCloudPush) {
      needsAnotherCloudPush = false;
      pushStateToCloud();
    }
  }
}

function scheduleCloudPush(delayMs = 350) {
  if (cloudPushTimer) {
    clearTimeout(cloudPushTimer);
  }
  cloudPushTimer = setTimeout(() => {
    cloudPushTimer = null;
    pushStateToCloud();
  }, delayMs);
}

function autoSave(immediate = false) {
  state.updatedAt = Date.now();
  hasUnsyncedLocalEdits = true;
  try {
    localStorage.setItem(PENDING_SYNC_KEY, "1");
  } catch (_) {}

  saveLocalCacheOnly();
  setSaveBadgeStatus("saving");
  scheduleCloudPush(immediate ? 40 : 350);
}

async function fetchLatestFromCloud(isInitialLoad = false) {
  try {
    if (isInitialLoad) {
      setSaveBadgeStatus("saving", "กำลังโหลดข้อมูลล่าสุด...");
    }

    const res = await fetch(CLOUD_API_URL, {
      method: "GET",
      cache: "no-store"
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const data = await res.json();
    if (!data || !data.ok) return;

    const remoteNormalized = normalizeLoadedState(data.state);
    const hadPendingOffline = localStorage.getItem(PENDING_SYNC_KEY) === "1";

    if (!remoteNormalized) {
      await pushStateToCloud();
      return;
    }

    if (isInitialLoad && hadPendingOffline && (state.updatedAt || 0) > remoteNormalized.updatedAt) {
      await pushStateToCloud();
      return;
    }

    if (hasUnsyncedLocalEdits || isPushingToCloud) {
      return;
    }

    if (isInitialLoad || remoteNormalized.updatedAt > (state.updatedAt || 0)) {
      if (!isInitialLoad && isUserTypingInField()) {
        pendingRemoteState = remoteNormalized;
        return;
      }
      const keepFilter = state.filter || "ALL";
      state = remoteNormalized;
      if (keepFilter !== "ALL" && state.jobTypes.some((t) => t.name === keepFilter)) {
        state.filter = keepFilter;
      } else {
        state.filter = "ALL";
      }
      saveLocalCacheOnly();
      renderAll();
      syncBatchDatePicker();
      setSaveBadgeStatus("synced");
    } else if (isInitialLoad) {
      setSaveBadgeStatus("synced");
    }
  } catch (err) {
    console.warn("Could not reach Cloud API, using local backup:", err);
    if (isInitialLoad) {
      setSaveBadgeStatus("offline");
    }
  }
}

async function pollCloudMeta() {
  if (hasUnsyncedLocalEdits || isPushingToCloud) {
    if (hasUnsyncedLocalEdits && !cloudPushTimer) {
      pushStateToCloud();
    }
    return;
  }

  try {
    const res = await fetch(`${CLOUD_API_URL}?meta=1`, { cache: "no-store" });
    if (!res.ok) return;
    const meta = await res.json();
    if (meta && meta.ok && Number(meta.updatedAt) > (state.updatedAt || 0)) {
      await fetchLatestFromCloud(false);
    }
  } catch (_) {}
}

function loadSavedStateSync() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const normalized = normalizeLoadedState(JSON.parse(raw));
      if (normalized) {
        state = normalized;
      }
    }
    hasUnsyncedLocalEdits = localStorage.getItem(PENDING_SYNC_KEY) === "1";
  } catch (_) {}
}

function saveLocal(showNotification = true) {
  const titleEl = document.getElementById("boardTitle");
  if (titleEl && titleEl.innerText.trim()) {
    state.title = titleEl.innerText.trim();
  }
  autoSave(true);
  if (showNotification) {
    showToast("บันทึกและซิงค์ข้อมูลออนไลน์เรียบร้อยแล้ว");
  }
}

function flushPendingEditsBeforeUnload() {
  const titleEl = document.getElementById("boardTitle");
  if (titleEl && titleEl.innerText.trim() && titleEl.innerText.trim() !== state.title) {
    state.title = titleEl.innerText.trim();
    hasUnsyncedLocalEdits = true;
  }

  const active = document.activeElement;
  if (active && active.classList && active.classList.contains("editable-cell")) {
    const rowId = Number(active.getAttribute("data-row-id"));
    const field = active.getAttribute("data-field");
    if (rowId && field) {
      const row = state.rows.find((r) => r.id === rowId);
      if (row && row[field] !== active.innerText.trim()) {
        row[field] = active.innerText.trim();
        hasUnsyncedLocalEdits = true;
      }
    }
  }

  if (hasUnsyncedLocalEdits) {
    saveLocalCacheOnly();
    const payload = cloneData(state);
    delete payload.filter;
    const jsonBody = JSON.stringify(payload);

    if (navigator.sendBeacon) {
      navigator.sendBeacon(CLOUD_API_URL, jsonBody);
    } else {
      fetch(CLOUD_API_URL, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=UTF-8" },
        body: jsonBody,
        keepalive: true
      }).catch(() => {});
    }
  }
}

window.addEventListener("beforeunload", flushPendingEditsBeforeUnload);
window.addEventListener("pagehide", flushPendingEditsBeforeUnload);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") {
    flushPendingEditsBeforeUnload();
  } else if (document.visibilityState === "visible") {
    pollCloudMeta();
  }
});
window.addEventListener("focus", () => {
  pollCloudMeta();
});
window.addEventListener("online", () => {
  if (hasUnsyncedLocalEdits) {
    pushStateToCloud();
  } else {
    pollCloudMeta();
  }
});

// ปิด Modal / Popover ด้วยปุ่ม Escape
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    closeRowColorPopover();
    document.querySelectorAll(".modal-backdrop.open").forEach((m) => m.classList.remove("open"));
  }
});

function handleBackdropClick(event, modalId) {
  if (event.target === event.currentTarget) {
    document.getElementById(modalId).classList.remove("open");
  }
}

function applyPendingRemoteIfIdle() {
  if (pendingRemoteState && !hasUnsyncedLocalEdits && !isUserTypingInField()) {
    const keepFilter = state.filter || "ALL";
    state = pendingRemoteState;
    state.filter = keepFilter !== "ALL" && state.jobTypes.some((t) => t.name === keepFilter) ? keepFilter : "ALL";
    pendingRemoteState = null;
    saveLocalCacheOnly();
    renderAll();
    syncBatchDatePicker();
    setSaveBadgeStatus("synced");
  }
}

function resetAllData() {
  if (!confirm("ต้องการล้างข้อมูลและคืนค่าตารางเริ่มต้นให้ทุกเครื่องหรือไม่?")) {
    return;
  }
  state = createDefaultState();
  searchQuery = "";
  const searchInput = document.getElementById("searchInput");
  if (searchInput) searchInput.value = "";
  autoSave(true);
  renderAll();
  syncBatchDatePicker();
  showToast("คืนค่าข้อมูลเริ่มต้นและซิงค์ออนไลน์เรียบร้อยแล้ว");
}

function showToast(message) {
  const container = document.getElementById("toastContainer");
  if (!container) return;
  const toast = document.createElement("div");
  toast.className = "toast";
  toast.textContent = message;
  container.appendChild(toast);
  setTimeout(() => {
    toast.remove();
  }, 2600);
}

/* จัดการการวางข้อความ Plain Text ไม่ให้ติดสไตล์ HTML แปลกปลอม */
function handlePlainTextPaste(e) {
  e.preventDefault();
  const text = (e.clipboardData || window.clipboardData).getData("text/plain");
  if (document.queryCommandSupported && document.queryCommandSupported("insertText")) {
    document.execCommand("insertText", false, text);
  } else {
    const sel = window.getSelection();
    if (!sel.rangeCount) return;
    sel.deleteFromDocument();
    sel.getRangeAt(0).insertNode(document.createTextNode(text));
    sel.collapseToEnd();
  }
}

function handleTitleKeydown(e) {
  if (e.key === "Enter") {
    e.preventDefault();
    e.currentTarget.blur();
  }
}

/* ==========================================================================
   2. การจัดการสีตารางและธีม (Table Color & Theme System)
   ========================================================================== */
function applyTableColorsToDOM() {
  const tc = state.tableColors || DEFAULT_TABLE_COLORS;
  const root = document.documentElement;
  const board = document.getElementById("capture-board");

  const cssVars = {
    "--table-header-bg": tc.headerBg,
    "--table-header-text": tc.headerText,
    "--table-border-color": tc.borderColor,
    "--table-outer-border": tc.outerBorderColor,
    "--table-body-text": tc.bodyText,
    "--banner-bg-start": tc.bannerBgStart,
    "--banner-bg-end": tc.bannerBgEnd,
    "--banner-text": tc.bannerText,
    "--board-bg": tc.boardBg,
    "--avatar-border": tc.avatarBorder,
    "--summary-label-bg": tc.summaryLabelBg
  };

  Object.entries(cssVars).forEach(([key, val]) => {
    root.style.setProperty(key, val);
    if (board) board.style.setProperty(key, val);
  });
}

function getTypeColor(typeName) {
  const found = state.jobTypes.find((t) => t.name === typeName);
  return found ? found.color : "#ffffff";
}

function getRowBackgroundColor(row, rowIndex) {
  if (row.customColor) {
    return row.customColor;
  }
  const tc = state.tableColors || DEFAULT_TABLE_COLORS;
  if (tc.rowColorMode === "striped") {
    return rowIndex % 2 === 0 ? tc.oddRowBg : tc.evenRowBg;
  }
  if (tc.rowColorMode === "uniform") {
    return tc.uniformRowBg;
  }
  return getTypeColor(row.type);
}

function openTableColorModal() {
  renderTableColorModalControls();
  document.getElementById("tableColorModal").classList.add("open");
}

function closeTableColorModal() {
  document.getElementById("tableColorModal").classList.remove("open");
}

function renderTableColorModalControls() {
  const tc = state.tableColors;

  const presetGrid = document.getElementById("themePresetGrid");
  presetGrid.innerHTML = TABLE_THEME_PRESETS.map((preset) => {
    const isActive = tc.themeId === preset.id;
    return `
      <button type="button" class="theme-card ${isActive ? "active" : ""}" onclick="selectTableThemePreset('${preset.id}')">
        <div class="theme-preview-bar" style="background:${preset.headerBg}; color:${preset.headerText}; border:1px solid ${preset.outerBorderColor};">
          <span>หัวตาราง</span>
          <span style="width:10px; height:10px; border-radius:50%; background:${preset.avatarBorder}; display:inline-block;"></span>
        </div>
        <div class="theme-card-label">${escapeHtml(preset.name)}</div>
      </button>
    `;
  }).join("");

  const fieldMap = {
    tcHeaderBg: tc.headerBg,
    tcHeaderText: tc.headerText,
    tcOuterBorder: tc.outerBorderColor,
    tcBorderColor: tc.borderColor,
    tcBodyText: tc.bodyText,
    tcBannerStart: tc.bannerBgStart,
    tcBannerEnd: tc.bannerBgEnd,
    tcBannerText: tc.bannerText,
    tcBoardBg: tc.boardBg,
    tcAvatarBorder: tc.avatarBorder,
    tcSummaryBg: tc.summaryLabelBg,
    tcOddRowBg: tc.oddRowBg,
    tcEvenRowBg: tc.evenRowBg,
    tcUniformRowBg: tc.uniformRowBg
  };

  Object.entries(fieldMap).forEach(([id, val]) => {
    const el = document.getElementById(id);
    if (el && val) el.value = val;
  });

  const modes = [
    { id: "byType", label: "แยกสีตามประเภทงาน" },
    { id: "striped", label: "สลับสีแถวคู่-คี่" },
    { id: "uniform", label: "สีพื้นหลังเดียว" }
  ];
  document.getElementById("rowModeGroup").innerHTML = modes.map((m) => `
    <button type="button" class="mode-pill ${tc.rowColorMode === m.id ? "active" : ""}" onclick="setRowColorMode('${m.id}')">
      ${m.label}
    </button>
  `).join("");

  document.getElementById("modeByTypeOptions").style.display = tc.rowColorMode === "byType" ? "grid" : "none";
  document.getElementById("modeStripedOptions").style.display = tc.rowColorMode === "striped" ? "grid" : "none";
  document.getElementById("modeUniformOptions").style.display = tc.rowColorMode === "uniform" ? "grid" : "none";

  document.getElementById("modeByTypeOptions").innerHTML = state.jobTypes.map((t, idx) => `
    <label class="color-field">
      <span>${escapeHtml(t.name)}</span>
      <input type="color" value="${t.color}" oninput="changeTypeColorLive(${idx}, this.value)">
    </label>
  `).join("");
}

function selectTableThemePreset(presetId) {
  const preset = TABLE_THEME_PRESETS.find((p) => p.id === presetId);
  if (!preset) return;
  state.tableColors = {
    ...state.tableColors,
    themeId: preset.id,
    headerBg: preset.headerBg,
    headerText: preset.headerText,
    borderColor: preset.borderColor,
    outerBorderColor: preset.outerBorderColor,
    bodyText: preset.bodyText,
    bannerBgStart: preset.bannerBgStart,
    bannerBgEnd: preset.bannerBgEnd,
    bannerText: preset.bannerText,
    boardBg: preset.boardBg,
    avatarBorder: preset.avatarBorder,
    summaryLabelBg: preset.summaryLabelBg
  };
  applyTableColorsToDOM();
  renderTableColorModalControls();
  renderTable();
  autoSave(true);
}

function updateTableColorSetting(key, value) {
  state.tableColors[key] = value;
  state.tableColors.themeId = "custom";
  applyTableColorsToDOM();
  renderTable();
  autoSave(false);
}

function setRowColorMode(mode) {
  state.tableColors.rowColorMode = mode;
  renderTableColorModalControls();
  renderTable();
  autoSave(true);
}

function changeTypeColorLive(idx, color) {
  if (!state.jobTypes[idx]) return;
  state.jobTypes[idx].color = color;
  renderFilterBar();
  renderTable();
  renderSummary();
  autoSave(false);
}

function resetTableColors() {
  state.tableColors = cloneData(DEFAULT_TABLE_COLORS);
  applyTableColorsToDOM();
  renderTableColorModalControls();
  renderTable();
  autoSave(true);
  showToast("คืนค่าธีมสีตารางมาตรฐานแล้ว");
}

function clearAllCustomRowColors() {
  state.rows.forEach((r) => {
    delete r.customColor;
    delete r.cellColors;
  });
  renderTable();
  autoSave(true);
  showToast("ล้างสีพิเศษรายแถวและรายช่องทั้งหมดแล้ว");
}

/* ==========================================================================
   3. ตัวเลือกสีรายแถวและรายช่อง (Row & Cell Color Popover)
   ========================================================================== */
function handleCellClick(rowId, colKey) {
  selectedCellInfo = { rowId, colKey };
}

function openRowColorPopover(event, rowId) {
  event.stopPropagation();
  activePopoverRowId = rowId;
  const popover = document.getElementById("rowColorPopover");
  const row = state.rows.find((r) => r.id === rowId);
  if (!row) return;

  const colSelect = document.getElementById("popoverCellCol");
  if (selectedCellInfo.rowId === rowId && selectedCellInfo.colKey) {
    colSelect.value = selectedCellInfo.colKey;
  }

  renderPopoverControls();
  popover.classList.add("open");

  const btnRect = event.currentTarget.getBoundingClientRect();
  const popWidth = 276;
  const popHeight = 290;

  let left = btnRect.left - popWidth + btnRect.width;
  let top = btnRect.bottom + 6;

  if (left < 12) left = 12;
  if (left + popWidth > window.innerWidth - 12) {
    left = window.innerWidth - popWidth - 12;
  }
  if (top + popHeight > window.innerHeight - 12) {
    top = Math.max(12, btnRect.top - popHeight - 6);
  }

  popover.style.left = `${left}px`;
  popover.style.top = `${top}px`;
}

function closeRowColorPopover() {
  const popover = document.getElementById("rowColorPopover");
  if (popover) popover.classList.remove("open");
  activePopoverRowId = null;
}

function setPopoverTargetMode(mode) {
  popoverTargetMode = mode;
  renderPopoverControls();
}

function renderPopoverControls() {
  const row = state.rows.find((r) => r.id === activePopoverRowId);
  if (!row) return;

  document.getElementById("tabTargetRow").classList.toggle("active", popoverTargetMode === "row");
  document.getElementById("tabTargetCell").classList.toggle("active", popoverTargetMode === "cell");
  document.getElementById("cellColSelectorWrap").classList.toggle("visible", popoverTargetMode === "cell");

  const colKey = document.getElementById("popoverCellCol").value;
  let currentColor = "#ffffff";
  if (popoverTargetMode === "row") {
    currentColor = row.customColor || getRowBackgroundColor(row, 0);
  } else {
    currentColor = (row.cellColors && row.cellColors[colKey]) || row.customColor || getRowBackgroundColor(row, 0);
  }

  const colorInput = document.getElementById("popoverCustomColor");
  if (colorInput && /^#[0-9a-fA-F]{6}$/.test(currentColor)) {
    colorInput.value = currentColor;
  }

  const swatchContainer = document.getElementById("popoverSwatches");
  swatchContainer.innerHTML = QUICK_COLOR_SWATCHES.map((hex) => `
    <button
      type="button"
      class="color-swatch"
      style="background:${hex};"
      title="${hex}"
      onclick="applyPopoverColor('${hex}')"
    ></button>
  `).join("");
}

function applyPopoverColor(colorHex) {
  const row = state.rows.find((r) => r.id === activePopoverRowId);
  if (!row) return;

  if (popoverTargetMode === "row") {
    row.customColor = colorHex;
  } else {
    const colKey = document.getElementById("popoverCellCol").value;
    if (!row.cellColors) row.cellColors = {};
    row.cellColors[colKey] = colorHex;
  }

  const colorInput = document.getElementById("popoverCustomColor");
  if (colorInput) colorInput.value = colorHex;

  renderTable();
  autoSave(false);
}

function clearRowOrCellColor() {
  const row = state.rows.find((r) => r.id === activePopoverRowId);
  if (!row) return;

  if (popoverTargetMode === "row") {
    delete row.customColor;
    delete row.cellColors;
  } else {
    const colKey = document.getElementById("popoverCellCol").value;
    if (row.cellColors) {
      delete row.cellColors[colKey];
      if (Object.keys(row.cellColors).length === 0) {
        delete row.cellColors;
      }
    }
  }

  renderTable();
  autoSave(true);
}

document.addEventListener("click", (e) => {
  const popover = document.getElementById("rowColorPopover");
  if (!popover || !popover.classList.contains("open")) return;
  if (!popover.contains(e.target) && !e.target.closest(".row-btn-color")) {
    closeRowColorPopover();
  }
});

/* ==========================================================================
   4. การแสดงผลหน้าเว็บทั้งหมด (Rendering)
   ========================================================================== */
function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function syncBatchDatePicker() {
  const batchInput = document.getElementById("batchDateInput");
  if (!batchInput) return;
  if (state.rows.length > 0 && state.rows[0].date) {
    batchInput.value = toIsoDate(state.rows[0].date);
  } else if (!batchInput.value) {
    batchInput.value = getTodayIso();
  }
}

function getFilteredRows() {
  return state.rows.filter((row) => {
    if (state.filter !== "ALL" && row.type !== state.filter) {
      return false;
    }
    if (searchQuery) {
      const staffObj = state.staff.find((s) => s.id === row.staffId);
      const staffName = staffObj ? staffObj.name : "";
      const haystack = `${staffName} ${row.date} ${row.company} ${row.district} ${row.detail} ${row.type}`.toLowerCase();
      return haystack.includes(searchQuery);
    }
    return true;
  });
}

function renderAll() {
  applyTableColorsToDOM();
  const boardTitle = document.getElementById("boardTitle");
  if (boardTitle && document.activeElement !== boardTitle) {
    boardTitle.innerText = state.title;
  }
  renderFilterBar();
  renderStaffStrip();
  renderTable();
  renderSummary();
}

function updateBoardTitleLive(newTitle) {
  const cleaned = newTitle.trim();
  if (cleaned && cleaned !== state.title) {
    state.title = cleaned;
    autoSave(false);
  }
}

function updateBoardTitle(newTitle) {
  const cleaned = newTitle.trim();
  if (cleaned) {
    if (cleaned !== state.title) {
      state.title = cleaned;
      autoSave(true);
    } else if (hasUnsyncedLocalEdits) {
      scheduleCloudPush(20);
    }
  } else {
    const boardTitle = document.getElementById("boardTitle");
    if (boardTitle) boardTitle.innerText = state.title;
  }
  applyPendingRemoteIfIdle();
}

function renderFilterBar() {
  const bar = document.getElementById("filterBar");
  let html = `
    <button class="filter-chip ${state.filter === "ALL" ? "active" : ""}" onclick="setFilter('ALL')">
      ทั้งหมด (${state.rows.length})
    </button>
  `;
  state.jobTypes.forEach((t) => {
    const count = state.rows.filter((r) => r.type === t.name).length;
    const safeName = escapeHtml(t.name);
    const jsName = t.name.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
    html += `
      <button class="filter-chip ${state.filter === t.name ? "active" : ""}" onclick="setFilter('${jsName}')">
        <span class="chip-dot" style="background:${t.color};"></span>
        ${safeName} (${count})
      </button>
    `;
  });
  bar.innerHTML = html;
}

function setFilter(filterValue) {
  state.filter = filterValue;
  renderAll();
}

function handleSearch(query) {
  searchQuery = query.trim().toLowerCase();
  renderTable();
}

function applyDateToAllRows() {
  const input = document.getElementById("batchDateInput");
  const isoVal = input ? input.value : "";
  if (!isoVal) {
    showToast("กรุณาเลือกวันที่จากปฏิทินก่อน");
    if (input) openNativeDatePicker(input);
    return;
  }
  const formatted = formatDisplayDate(isoVal);
  state.rows.forEach((r) => {
    r.date = formatted;
  });
  renderTable();
  autoSave(true);
  showToast(`ตั้งค่าวันที่ทุกแถวเป็น "${formatted}" เรียบร้อยแล้ว`);
}

function renderStaffStrip() {
  const strip = document.getElementById("staffStrip");
  strip.innerHTML = state.staff.map((s, idx) => {
    const avatarSrc = s.avatar || FALLBACK_AVATAR_SVG;
    const transformStyle = getAvatarTransformCss(s.zoom, s.posX, s.posY);

    return `
      <div
        class="staff-card"
        draggable="true"
        ondragstart="handleDragStart(event, ${idx})"
        ondragover="handleDragOver(event)"
        ondragleave="handleDragLeave(event)"
        ondrop="handleDrop(event, ${idx})"
        ondragend="handleDragEnd(event)"
      >
        <div class="card-controls">
          <div class="card-ctrl-group">
            ${idx > 0 ? `
              <button type="button" class="mini-btn" title="เลื่อนซ้าย" onclick="moveStaff(${idx}, -1)">
                <svg viewBox="0 0 24 24"><polyline points="15 18 9 12 15 6"/></svg>
              </button>
            ` : ""}
            ${idx < state.staff.length - 1 ? `
              <button type="button" class="mini-btn" title="เลื่อนขวา" onclick="moveStaff(${idx}, 1)">
                <svg viewBox="0 0 24 24"><polyline points="9 18 15 12 9 6"/></svg>
              </button>
            ` : ""}
          </div>
          <div class="card-ctrl-group">
            <button type="button" class="mini-btn" title="แก้ไขรูปและชื่อ" onclick="openStaffModal(${idx})">
              <svg viewBox="0 0 24 24"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>
            </button>
            <button type="button" class="mini-btn mini-del" title="ลบบุคลากร" onclick="deleteStaff(${idx})">
              <svg viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
            </button>
          </div>
        </div>
        <div class="avatar-wrap" onclick="openStaffModal(${idx})" title="คลิกเพื่อแก้ไขรูปโปรไฟล์ ชื่อ หรือลำดับ">
          <img
            src="${avatarSrc}"
            data-zoom="${s.zoom || 100}"
            data-posx="${s.posX ?? 50}"
            data-posy="${s.posY ?? 50}"
            style="${transformStyle}"
            alt="${escapeHtml(s.name)}"
            draggable="false"
          >
        </div>
        <div class="staff-name-only">${escapeHtml(s.name)}</div>
      </div>
    `;
  }).join("");
}

function handleDragStart(e, idx) {
  dragSrcIndex = idx;
  e.dataTransfer.effectAllowed = "move";
  e.currentTarget.classList.add("dragging");
}

function handleDragOver(e) {
  e.preventDefault();
  e.dataTransfer.dropEffect = "move";
  e.currentTarget.classList.add("drag-over");
}

function handleDragLeave(e) {
  if (!e.currentTarget.contains(e.relatedTarget)) {
    e.currentTarget.classList.remove("drag-over");
  }
}

function handleDragEnd(e) {
  e.currentTarget.classList.remove("dragging");
  document.querySelectorAll(".staff-card.drag-over").forEach((el) => el.classList.remove("drag-over"));
}

function handleDrop(e, targetIdx) {
  e.preventDefault();
  e.currentTarget.classList.remove("drag-over");
  if (dragSrcIndex !== null && dragSrcIndex !== targetIdx) {
    const moved = state.staff.splice(dragSrcIndex, 1)[0];
    state.staff.splice(targetIdx, 0, moved);
    syncRowOrderWithStaff();
    autoSave(true);
    renderAll();
  }
  dragSrcIndex = null;
}

function moveStaff(idx, dir) {
  const newIdx = idx + dir;
  if (newIdx < 0 || newIdx >= state.staff.length) return;
  const item = state.staff.splice(idx, 1)[0];
  state.staff.splice(newIdx, 0, item);
  syncRowOrderWithStaff();
  autoSave(true);
  renderAll();
}

function syncRowOrderWithStaff() {
  const orderMap = new Map();
  state.staff.forEach((s, i) => orderMap.set(s.id, i));
  state.rows.sort((a, b) => {
    const oa = orderMap.has(a.staffId) ? orderMap.get(a.staffId) : 999;
    const ob = orderMap.has(b.staffId) ? orderMap.get(b.staffId) : 999;
    return oa - ob;
  });
}

function renderTable() {
  const tbody = document.getElementById("scheduleBody");
  const filtered = getFilteredRows();

  if (filtered.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="9" class="td-center" style="padding:28px; color:#64748b; background:#ffffff;">
          ไม่พบรายการตารางงานที่ตรงกับเงื่อนไข
        </td>
      </tr>
    `;
    return;
  }

  tbody.innerHTML = filtered.map((row, idx) => {
    const staffIdx = state.staff.findIndex((s) => s.id === row.staffId);
    const staffObj = staffIdx >= 0
      ? state.staff[staffIdx]
      : (state.staff[0] || { id: 0, name: "ไม่ระบุ", avatar: FALLBACK_AVATAR_SVG, zoom: 100, posX: 50, posY: 50 });

    const avatarSrc = staffObj.avatar || FALLBACK_AVATAR_SVG;
    const transformStyle = getAvatarTransformCss(staffObj.zoom, staffObj.posX, staffObj.posY);

    const bg = getRowBackgroundColor(row, idx);
    const cc = row.cellColors || {};
    const hasCustomColor = Boolean(row.customColor || (row.cellColors && Object.keys(row.cellColors).length > 0));

    const isoDate = toIsoDate(row.date);
    const displayDate = formatDisplayDate(isoDate);

    const typeOptionsHtml = state.jobTypes.map((t) => `
      <option value="${escapeHtml(t.name)}" ${t.name === row.type ? "selected" : ""}>${escapeHtml(t.name)}</option>
    `).join("");

    const cellStyle = (colKey) => (cc[colKey] ? `style="background-color:${cc[colKey]};"` : "");

    return `
      <tr style="background-color:${bg};">
        <td class="td-center td-seq">${idx + 1}</td>
        <td class="td-center">
          <div class="row-avatar">
            <img
              src="${avatarSrc}"
              data-zoom="${staffObj.zoom || 100}"
              data-posx="${staffObj.posX ?? 50}"
              data-posy="${staffObj.posY ?? 50}"
              style="${transformStyle}"
              alt="${escapeHtml(staffObj.name)}"
              draggable="false"
            >
          </div>
        </td>
        <td class="td-bold" ${cellStyle("staff")} onclick="handleCellClick(${row.id}, 'staff')">
          <span class="staff-name-readonly">${escapeHtml(staffObj.name)}</span>
        </td>
        <td class="td-center" ${cellStyle("date")} onclick="handleCellClick(${row.id}, 'date')">
          <input
            type="date"
            class="date-picker-cell"
            value="${isoDate}"
            onclick="openNativeDatePicker(this)"
            oninput="updateRowDate(${row.id}, this.value, this)"
            onchange="updateRowDate(${row.id}, this.value, this)"
          >
          <span class="date-badge-export">${escapeHtml(displayDate)}</span>
        </td>
        <td ${cellStyle("company")} onclick="handleCellClick(${row.id}, 'company')">
          <div
            class="editable-cell"
            contenteditable="true"
            data-row-id="${row.id}"
            data-field="company"
            onpaste="handlePlainTextPaste(event)"
            onfocus="handleCellClick(${row.id}, 'company')"
            oninput="updateRowFieldLive(${row.id}, 'company', this.innerText)"
            onblur="updateRowField(${row.id}, 'company', this.innerText)"
          >${escapeHtml(row.company)}</div>
        </td>
        <td class="td-center" ${cellStyle("district")} onclick="handleCellClick(${row.id}, 'district')">
          <div
            class="editable-cell"
            contenteditable="true"
            data-row-id="${row.id}"
            data-field="district"
            onpaste="handlePlainTextPaste(event)"
            onfocus="handleCellClick(${row.id}, 'district')"
            oninput="updateRowFieldLive(${row.id}, 'district', this.innerText)"
            onblur="updateRowField(${row.id}, 'district', this.innerText)"
          >${escapeHtml(row.district)}</div>
        </td>
        <td ${cellStyle("detail")} onclick="handleCellClick(${row.id}, 'detail')">
          <div
            class="editable-cell"
            contenteditable="true"
            data-row-id="${row.id}"
            data-field="detail"
            onpaste="handlePlainTextPaste(event)"
            onfocus="handleCellClick(${row.id}, 'detail')"
            oninput="updateRowFieldLive(${row.id}, 'detail', this.innerText)"
            onblur="updateRowField(${row.id}, 'detail', this.innerText)"
          >${escapeHtml(row.detail)}</div>
        </td>
        <td class="td-center" ${cellStyle("type")} onclick="handleCellClick(${row.id}, 'type')">
          <select class="type-select" onchange="updateRowType(${row.id}, this.value)">
            ${typeOptionsHtml}
          </select>
          <span class="type-badge-export">${escapeHtml(row.type)}</span>
        </td>
        <td class="td-center no-export">
          <div class="row-actions">
            <button
              type="button"
              class="row-btn row-btn-color ${hasCustomColor ? "has-custom" : ""}"
              onclick="openRowColorPopover(event, ${row.id})"
              title="กำหนดสีแถวหรือช่องข้อมูล"
            >
              <svg viewBox="0 0 24 24"><path d="M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z"/></svg>
            </button>
            <button
              type="button"
              class="row-btn"
              onclick="duplicateRow(${row.id})"
              title="คัดลอกแถวงานนี้"
            >
              <svg viewBox="0 0 24 24"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
            </button>
            <button
              type="button"
              class="row-btn"
              onclick="moveRow(${row.id}, -1)"
              title="เลื่อนแถวขึ้น"
            >
              <svg viewBox="0 0 24 24"><polyline points="18 15 12 9 6 15"/></svg>
            </button>
            <button
              type="button"
              class="row-btn"
              onclick="moveRow(${row.id}, 1)"
              title="เลื่อนแถวลง"
            >
              <svg viewBox="0 0 24 24"><polyline points="6 9 12 15 18 9"/></svg>
            </button>
            <button
              type="button"
              class="row-btn row-btn-del"
              onclick="deleteRow(${row.id})"
              title="ลบแถวงาน"
            >
              <svg viewBox="0 0 24 24"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>
            </button>
          </div>
        </td>
      </tr>
    `;
  }).join("");
}

function updateRowDate(rowId, isoValue, inputEl) {
  if (!isoValue) return;
  const row = state.rows.find((r) => r.id === rowId);
  if (row) {
    const formatted = formatDisplayDate(isoValue);
    if (row.date !== formatted) {
      row.date = formatted;
      if (inputEl && inputEl.nextElementSibling) {
        inputEl.nextElementSibling.textContent = formatted;
      }
      autoSave(true);
    }
  }
}

function updateRowFieldLive(rowId, field, val) {
  const row = state.rows.find((r) => r.id === rowId);
  const cleaned = val.trim();
  if (row && row[field] !== cleaned) {
    row[field] = cleaned;
    autoSave(false);
  }
}

function updateRowField(rowId, field, val) {
  const row = state.rows.find((r) => r.id === rowId);
  const cleaned = val.trim();
  if (row) {
    if (row[field] !== cleaned) {
      row[field] = cleaned;
      autoSave(true);
    } else if (hasUnsyncedLocalEdits) {
      scheduleCloudPush(20);
    }
  }
  setTimeout(applyPendingRemoteIfIdle, 50);
}

function updateRowType(rowId, val) {
  const row = state.rows.find((r) => r.id === rowId);
  if (row) {
    row.type = val;
    autoSave(true);
    renderAll();
  }
}

/**
 * เลื่อนแถวขึ้น/ลงตามรายการที่กำลังแสดงอยู่ (ทำงานถูกต้องแม้เปิดใช้งานตัวกรองอยู่)
 */
function moveRow(rowId, dir) {
  const visible = getFilteredRows();
  const visIdx = visible.findIndex((r) => r.id === rowId);
  const targetVisIdx = visIdx + dir;
  if (visIdx < 0 || targetVisIdx < 0 || targetVisIdx >= visible.length) return;

  const neighborId = visible[targetVisIdx].id;
  const realIdxA = state.rows.findIndex((r) => r.id === rowId);
  const realIdxB = state.rows.findIndex((r) => r.id === neighborId);
  if (realIdxA < 0 || realIdxB < 0) return;

  const temp = state.rows[realIdxA];
  state.rows[realIdxA] = state.rows[realIdxB];
  state.rows[realIdxB] = temp;

  autoSave(true);
  renderAll();
}

function duplicateRow(rowId) {
  const idx = state.rows.findIndex((r) => r.id === rowId);
  if (idx < 0) return;
  const source = state.rows[idx];
  const copy = cloneData(source);
  copy.id = Date.now() + Math.floor(Math.random() * 1000);
  state.rows.splice(idx + 1, 0, copy);
  autoSave(true);
  renderAll();
  showToast("คัดลอกแถวงานเรียบร้อยแล้ว");
}

function deleteRow(rowId) {
  state.rows = state.rows.filter((r) => r.id !== rowId);
  autoSave(true);
  renderAll();
}

/* Modal เพิ่มแถวงานใหม่ */
function openAddRowModal() {
  if (state.staff.length === 0) {
    showToast("กรุณาเพิ่มบุคลากรอย่างน้อย 1 คนก่อนเพิ่มแถวงาน");
    openStaffModal(null);
    return;
  }

  const staffSelect = document.getElementById("addRowStaffSelect");
  const dateInput = document.getElementById("addRowDateInput");
  const companyInput = document.getElementById("addRowCompanyInput");
  const districtInput = document.getElementById("addRowDistrictInput");
  const detailInput = document.getElementById("addRowDetailInput");
  const typeSelect = document.getElementById("addRowTypeSelect");

  staffSelect.innerHTML = state.staff.map((s) => `
    <option value="${s.id}">${escapeHtml(s.name)}</option>
  `).join("");

  const sampleDate = state.rows.length > 0 ? toIsoDate(state.rows[state.rows.length - 1].date) : getTodayIso();
  dateInput.value = sampleDate;
  companyInput.value = "TMC";
  districtInput.value = "-";
  detailInput.value = "";

  const chosenType = state.filter !== "ALL"
    ? state.filter
    : (state.jobTypes[0] ? state.jobTypes[0].name : "In Lab");

  typeSelect.innerHTML = state.jobTypes.map((t) => `
    <option value="${escapeHtml(t.name)}" ${t.name === chosenType ? "selected" : ""}>${escapeHtml(t.name)}</option>
  `).join("");

  document.getElementById("addRowModal").classList.add("open");
}

function closeAddRowModal() {
  document.getElementById("addRowModal").classList.remove("open");
}

function confirmAddRow() {
  const staffId = Number(document.getElementById("addRowStaffSelect").value) || (state.staff[0] && state.staff[0].id) || 1;
  const isoDate = document.getElementById("addRowDateInput").value || getTodayIso();
  const company = document.getElementById("addRowCompanyInput").value.trim() || "TMC";
  const district = document.getElementById("addRowDistrictInput").value.trim() || "-";
  const detail = document.getElementById("addRowDetailInput").value.trim() || "รายละเอียดงาน...";
  const type = document.getElementById("addRowTypeSelect").value || (state.jobTypes[0] ? state.jobTypes[0].name : "In Lab");

  state.rows.push({
    id: Date.now(),
    staffId,
    date: formatDisplayDate(isoDate),
    company,
    district,
    detail,
    type
  });

  syncRowOrderWithStaff();
  closeAddRowModal();
  autoSave(true);
  renderAll();
  showToast("เพิ่มแถวงานใหม่เรียบร้อยแล้ว");
}

function renderSummary() {
  const container = document.getElementById("summaryCards");
  let cardsHtml = state.jobTypes.map((t) => {
    const count = state.rows.filter((r) => r.type === t.name).length;
    return `
      <div class="sum-card" style="background:${t.color};">
        <div class="sum-card-title">${escapeHtml(t.name)}</div>
        <div class="sum-card-val">${count} รายการ</div>
      </div>
    `;
  }).join("");

  cardsHtml += `
    <div class="sum-card" style="background:#f8fafc;">
      <div class="sum-card-title">จำนวนบุคลากรทั้งหมด</div>
      <div class="sum-card-val">${state.staff.length} คน</div>
    </div>
  `;
  container.innerHTML = cardsHtml;
}

/* ==========================================================================
   5. การจัดการข้อมูลบุคลากร + ระบบลากขยับและซูมรูปโปรไฟล์ (Interactive Pan & Zoom)
   ========================================================================== */
function openStaffModal(idx) {
  editingStaffIndex = idx;
  const modal = document.getElementById("staffModal");
  const title = document.getElementById("staffModalTitle");
  const nameInput = document.getElementById("modalStaffName");
  const orderInput = document.getElementById("modalStaffOrder");
  const maxSpan = document.getElementById("maxOrderSpan");
  const zInput = document.getElementById("cropZoom");
  const xInput = document.getElementById("cropX");
  const yInput = document.getElementById("cropY");

  if (idx !== null && state.staff[idx]) {
    const s = state.staff[idx];
    title.innerText = "แก้ไขรูปโปรไฟล์ ชื่อ และลำดับบุคลากร";
    nameInput.value = s.name;
    orderInput.value = idx + 1;
    orderInput.max = Math.max(1, state.staff.length);
    maxSpan.innerText = Math.max(1, state.staff.length);
    tempAvatarData = s.avatar || FALLBACK_AVATAR_SVG;
    zInput.value = s.zoom || 100;
    xInput.value = s.posX ?? 50;
    yInput.value = s.posY ?? 50;
  } else {
    title.innerText = "เพิ่มบุคลากรใหม่";
    nameInput.value = "";
    orderInput.value = state.staff.length + 1;
    orderInput.max = state.staff.length + 1;
    maxSpan.innerText = state.staff.length + 1;
    tempAvatarData = FALLBACK_AVATAR_SVG;
    zInput.value = 100;
    xInput.value = 50;
    yInput.value = 50;
  }

  updateCropPreview();
  modal.classList.add("open");
}

function closeStaffModal() {
  document.getElementById("staffModal").classList.remove("open");
}

function resetCropPosition() {
  document.getElementById("cropZoom").value = 100;
  document.getElementById("cropX").value = 50;
  document.getElementById("cropY").value = 50;
  updateCropPreview();
}

function compressImageDataUrl(dataUrl, maxDim = 360, quality = 0.88) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      let { width, height } = img;
      if (width > maxDim || height > maxDim) {
        const ratio = Math.min(maxDim / width, maxDim / height);
        width = Math.round(width * ratio);
        height = Math.round(height * ratio);
      }
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(img, 0, 0, width, height);
      resolve(canvas.toDataURL("image/jpeg", quality));
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}

function handleModalPhoto(e) {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = async function (ev) {
    tempAvatarData = await compressImageDataUrl(ev.target.result);
    resetCropPosition();
  };
  reader.readAsDataURL(file);
  e.target.value = "";
}

function updateCropPreview() {
  const img = document.getElementById("modalAvatarPreview");
  const z = Number(document.getElementById("cropZoom").value) || 100;
  const x = Number(document.getElementById("cropX").value);
  const y = Number(document.getElementById("cropY").value);

  const safeX = Number.isNaN(x) ? 50 : x;
  const safeY = Number.isNaN(y) ? 50 : y;

  img.src = tempAvatarData || FALLBACK_AVATAR_SVG;
  img.style.cssText = getAvatarTransformCss(z, safeX, safeY);

  const zValEl = document.getElementById("cropZoomVal");
  const xValEl = document.getElementById("cropXVal");
  const yValEl = document.getElementById("cropYVal");
  if (zValEl) zValEl.textContent = `${Math.round(z)}%`;
  if (xValEl) {
    const dx = Math.round(safeX - 50);
    xValEl.textContent = dx > 0 ? `+${dx}` : `${dx}`;
  }
  if (yValEl) {
    const dy = Math.round(safeY - 50);
    yValEl.textContent = dy > 0 ? `+${dy}` : `${dy}`;
  }
}

/* รองรับการคลิกค้างลากรูปในวงกลมตัวอย่างโดยตรง + หมุนลูกกลิ้งเมาส์เพื่อซูม */
(function setupInteractiveAvatarPanZoom() {
  const circle = document.getElementById("previewCircle");
  if (!circle) return;

  let isPanning = false;
  let startClientX = 0;
  let startClientY = 0;
  let startPosX = 50;
  let startPosY = 50;

  circle.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    isPanning = true;
    startClientX = e.clientX;
    startClientY = e.clientY;
    startPosX = Number(document.getElementById("cropX").value) || 50;
    startPosY = Number(document.getElementById("cropY").value) || 50;
    circle.classList.add("dragging-pan");
    if (circle.setPointerCapture) {
      circle.setPointerCapture(e.pointerId);
    }
  });

  circle.addEventListener("pointermove", (e) => {
    if (!isPanning) return;
    const rect = circle.getBoundingClientRect();
    const width = rect.width || 118;
    const height = rect.height || 118;

    // แปลงระยะพิกเซลที่ลากเป็นค่า 0..100 อย่างนุ่มนวลตามทิศเมาส์
    const deltaXPercent = ((e.clientX - startClientX) / (width * 0.85)) * 100;
    const deltaYPercent = ((e.clientY - startClientY) / (height * 0.85)) * 100;

    const nextX = Math.max(0, Math.min(100, Math.round(startPosX + deltaXPercent)));
    const nextY = Math.max(0, Math.min(100, Math.round(startPosY + deltaYPercent)));

    document.getElementById("cropX").value = nextX;
    document.getElementById("cropY").value = nextY;
    updateCropPreview();
  });

  const endPan = (e) => {
    if (!isPanning) return;
    isPanning = false;
    circle.classList.remove("dragging-pan");
    if (e && circle.releasePointerCapture) {
      try {
        circle.releasePointerCapture(e.pointerId);
      } catch (_) {}
    }
  };

  circle.addEventListener("pointerup", endPan);
  circle.addEventListener("pointercancel", endPan);

  circle.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const zInput = document.getElementById("cropZoom");
      const curZ = Number(zInput.value) || 100;
      const step = e.deltaY < 0 ? 6 : -6;
      zInput.value = Math.max(80, Math.min(240, curZ + step));
      updateCropPreview();
    },
    { passive: false }
  );
})();

function saveStaffModal() {
  const name = document.getElementById("modalStaffName").value.trim() || "เจ้าหน้าที่ใหม่";
  const targetOrder = parseInt(document.getElementById("modalStaffOrder").value, 10) || 1;
  const zoom = parseInt(document.getElementById("cropZoom").value, 10) || 100;
  const posX = parseInt(document.getElementById("cropX").value, 10);
  const posY = parseInt(document.getElementById("cropY").value, 10);

  const safeX = Number.isNaN(posX) ? 50 : posX;
  const safeY = Number.isNaN(posY) ? 50 : posY;

  if (editingStaffIndex !== null && state.staff[editingStaffIndex]) {
    const s = state.staff.splice(editingStaffIndex, 1)[0];
    s.name = name;
    s.avatar = tempAvatarData || FALLBACK_AVATAR_SVG;
    s.zoom = zoom;
    s.posX = safeX;
    s.posY = safeY;
    const insertIdx = Math.max(0, Math.min(state.staff.length, targetOrder - 1));
    state.staff.splice(insertIdx, 0, s);
    syncRowOrderWithStaff();
  } else {
    const newId = Date.now();
    const newStaff = {
      id: newId,
      name,
      avatar: tempAvatarData || FALLBACK_AVATAR_SVG,
      zoom,
      posX: safeX,
      posY: safeY
    };
    const insertIdx = Math.max(0, Math.min(state.staff.length, targetOrder - 1));
    const defaultDate = state.rows.length > 0 ? state.rows[0].date : formatDisplayDate(getTodayIso());
    state.staff.splice(insertIdx, 0, newStaff);
    state.rows.splice(insertIdx, 0, {
      id: newId + 1,
      staffId: newId,
      date: defaultDate,
      company: "TMC",
      district: "-",
      detail: "CAL, ออก Cert., ทำ CP",
      type: state.jobTypes[0] ? state.jobTypes[0].name : "In Lab"
    });
    syncRowOrderWithStaff();
  }

  closeStaffModal();
  autoSave(true);
  renderAll();
  showToast("บันทึกข้อมูลบุคลากรเรียบร้อยแล้ว");
}

function deleteStaff(idx) {
  const target = state.staff[idx];
  if (!target) return;
  if (!confirm(`ต้องการลบ "${target.name}" และรายการงานของบุคลากรนี้ออกจากตารางหรือไม่?`)) {
    return;
  }
  const removed = state.staff.splice(idx, 1)[0];
  state.rows = state.rows.filter((r) => r.staffId !== removed.id);
  autoSave(true);
  renderAll();
}

/* ==========================================================================
   6. การจัดการประเภทงาน (แก้ไขชื่อ, เปลี่ยนสี และลบได้อย่างปลอดภัย)
   ========================================================================== */
function openTypeModal() {
  renderTypeList();
  document.getElementById("typeModal").classList.add("open");
}

function closeTypeModal() {
  document.getElementById("typeModal").classList.remove("open");
}

function renderTypeList() {
  const list = document.getElementById("typeList");
  list.innerHTML = state.jobTypes.map((t, i) => `
    <div class="type-item-row" style="background:${t.color};">
      <input
        type="text"
        class="type-name-input"
        value="${escapeHtml(t.name)}"
        onblur="renameJobType(${i}, this.value)"
        title="คลิกเพื่อแก้ไขชื่อประเภทงาน"
      >
      <div style="display:flex; align-items:center; gap:6px;">
        <input
          type="color"
          value="${t.color}"
          onchange="changeTypeColor(${i}, this.value)"
          style="width:32px; height:26px; border:1px solid rgba(15,23,42,0.18); border-radius:5px; padding:1px; cursor:pointer; background:#fff;"
          title="เปลี่ยนสีประเภทงาน"
        >
        ${state.jobTypes.length > 1 ? `
          <button type="button" class="btn btn-danger-soft" style="padding:4px 9px; font-size:11.5px;" onclick="deleteJobType(${i})">
            ลบ
          </button>
        ` : ""}
      </div>
    </div>
  `).join("");
}

function renameJobType(idx, rawNewName) {
  const target = state.jobTypes[idx];
  if (!target) return;
  const newName = rawNewName.trim();
  if (!newName || newName === target.name) {
    renderTypeList();
    return;
  }
  if (state.jobTypes.some((t, i) => i !== idx && t.name === newName)) {
    showToast("มีชื่อประเภทงานนี้อยู่แล้ว");
    renderTypeList();
    return;
  }

  const oldName = target.name;
  target.name = newName;
  state.rows.forEach((r) => {
    if (r.type === oldName) r.type = newName;
  });
  if (state.filter === oldName) {
    state.filter = newName;
  }
  autoSave(true);
  renderTypeList();
  renderAll();
}

function addJobType() {
  const nameInput = document.getElementById("newTypeName");
  const colorInput = document.getElementById("newTypeColor");
  const name = nameInput.value.trim();
  const color = colorInput.value;
  if (!name) return;

  if (state.jobTypes.some((t) => t.name === name)) {
    showToast("มีชื่อประเภทงานนี้อยู่แล้ว");
    return;
  }

  state.jobTypes.push({ name, color });
  nameInput.value = "";
  autoSave(true);
  renderTypeList();
  renderAll();
}

function changeTypeColor(idx, color) {
  if (!state.jobTypes[idx]) return;
  state.jobTypes[idx].color = color;
  autoSave(true);
  renderTypeList();
  renderAll();
}

function deleteJobType(idx) {
  if (state.jobTypes.length <= 1) return;
  const target = state.jobTypes[idx];
  if (!target) return;

  const affectedRows = state.rows.filter((r) => r.type === target.name);
  const fallbackType = state.jobTypes.find((_, i) => i !== idx);

  if (affectedRows.length > 0 && fallbackType) {
    if (!confirm(`มีรายการงาน ${affectedRows.length} แถวใช้ประเภท "${target.name}" อยู่ ระบบจะเปลี่ยนแถวเหล่านั้นเป็น "${fallbackType.name}" ยืนยันการลบหรือไม่?`)) {
      return;
    }
    affectedRows.forEach((r) => {
      r.type = fallbackType.name;
    });
  }

  state.jobTypes.splice(idx, 1);
  if (state.filter === target.name) {
    state.filter = "ALL";
  }
  autoSave(true);
  renderTypeList();
  renderAll();
}

/* ==========================================================================
   7. การนำเข้าและส่งออกข้อมูล + เรนเดอร์รูปโปรไฟล์คมชัดสำหรับ Export PNG
   ========================================================================== */
function exportJSON() {
  flushPendingEditsBeforeUnload();
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "Service_Schedule_Backup.json";
  a.click();
  URL.revokeObjectURL(a.href);
  showToast("ส่งออกไฟล์ JSON สำเร็จ");
}

function importJSON(e) {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = function (ev) {
    try {
      const normalized = normalizeLoadedState(JSON.parse(ev.target.result));
      if (normalized) {
        state = normalized;
        autoSave(true);
        renderAll();
        syncBatchDatePicker();
        showToast("นำเข้าและซิงค์ข้อมูลขึ้นออนไลน์สำเร็จ");
      } else {
        alert("รูปแบบไฟล์ JSON ไม่ถูกต้อง");
      }
    } catch (_) {
      alert("ไม่สามารถอ่านไฟล์ JSON ได้");
    }
  };
  reader.readAsText(file);
  e.target.value = "";
}

/**
 * วาดรูปโปรไฟล์ที่ซูมและเลื่อนตำแหน่งแล้วลงบน Canvas ชั่วคราวก่อนจับภาพด้วย html2canvas
 * เพื่อให้ไฟล์ PNG ที่ Export ออกมามีตำแหน่งและสัดส่วนรูปตรงกับหน้าจอ 100%
 */
function bakeCroppedAvatarForExport(imgSrc, zoom = 100, posX = 50, posY = 50, size = 180) {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext("2d");

      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, size, size);

      const safeZoom = (Number(zoom) || 100) / 100;
      const txPx = (((Number(posX) ?? 50) - 50) * 0.85 * size) / 100;
      const tyPx = (((Number(posY) ?? 50) - 50) * 0.85 * size) / 100;

      // คำนวณขนาดแบบ object-fit: cover ในกรอบจัตุรัส size x size
      const iw = img.naturalWidth || size;
      const ih = img.naturalHeight || size;
      const coverRatio = Math.max(size / iw, size / ih);
      const drawW = iw * coverRatio;
      const drawH = ih * coverRatio;

      ctx.save();
      ctx.translate(size / 2 + txPx, size / 2 + tyPx);
      ctx.scale(safeZoom, safeZoom);
      ctx.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH);
      ctx.restore();

      resolve(canvas.toDataURL("image/png"));
    };
    img.onerror = () => resolve(imgSrc);
    img.src = imgSrc;
  });
}

async function prepareBoardAvatarsForCapture(board) {
  const imgs = Array.from(board.querySelectorAll(".avatar-wrap img, .row-avatar img"));
  const backups = [];

  await Promise.all(
    imgs.map(async (imgEl) => {
      const origSrc = imgEl.getAttribute("src");
      const origStyle = imgEl.getAttribute("style") || "";
      const z = Number(imgEl.getAttribute("data-zoom")) || 100;
      const px = Number(imgEl.getAttribute("data-posx"));
      const py = Number(imgEl.getAttribute("data-posy"));

      backups.push({ imgEl, origSrc, origStyle });
      const bakedUrl = await bakeCroppedAvatarForExport(
        origSrc,
        z,
        Number.isNaN(px) ? 50 : px,
        Number.isNaN(py) ? 50 : py,
        180
      );
      imgEl.src = bakedUrl;
      imgEl.style.transform = "none";
    })
  );

  return () => {
    backups.forEach(({ imgEl, origSrc, origStyle }) => {
      imgEl.setAttribute("src", origSrc);
      imgEl.setAttribute("style", origStyle);
    });
  };
}

function exportImage() {
  flushPendingEditsBeforeUnload();
  closeRowColorPopover();
  const board = document.getElementById("capture-board");
  const bgColor = (state.tableColors && state.tableColors.boardBg) || "#ffffff";
  board.classList.add("exporting");

  const runCapture = async () => {
    let restoreAvatars = () => {};
    try {
      restoreAvatars = await prepareBoardAvatarsForCapture(board);
      const canvas = await html2canvas(board, {
        scale: 2,
        useCORS: true,
        backgroundColor: bgColor
      });
      restoreAvatars();
      board.classList.remove("exporting");
      const link = document.createElement("a");
      link.download = "Service_Schedule_TMS_TMC.png";
      link.href = canvas.toDataURL("image/png");
      link.click();
      showToast("บันทึกรูปภาพตาราง (PNG) เรียบร้อยแล้ว");
    } catch (_) {
      restoreAvatars();
      board.classList.remove("exporting");
      alert("ไม่สามารถสร้างรูปภาพได้ กรุณากดปุ่ม พิมพ์ / PDF แทน");
    }
  };

  if (typeof html2canvas !== "undefined") {
    runCapture();
  } else {
    const s = document.createElement("script");
    s.src = "https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js";
    s.onload = runCapture;
    s.onerror = () => {
      board.classList.remove("exporting");
      alert("ไม่พบการเชื่อมต่ออินเทอร์เน็ตสำหรับโหลดตัวจับภาพ กรุณาใช้ปุ่ม พิมพ์ / PDF แทนครับ");
    };
    document.body.appendChild(s);
  }
}

/* ==========================================================================
   8. เริ่มต้นการทำงาน (Initialize + Cloud Live Sync)
   ========================================================================== */
loadSavedStateSync();
renderAll();
syncBatchDatePicker();
fetchLatestFromCloud(true);
setInterval(pollCloudMeta, 5000);

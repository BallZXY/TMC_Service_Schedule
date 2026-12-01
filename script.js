/**
 * TMS / TMC Workspace — ระบบตารางปฏิบัติงานบุคลากรออนไลน์
 * - ซิงค์ข้อมูลออนไลน์แบบเรียลไทม์ทุกเครื่องผ่าน Cloud API
 * - ระบบเชื่อมโยงข้อมูลผู้ไปปฏิบัติงานที่เดียวกัน (Shared Job Co-Worker Linking)
 * - ระบบ Optimize Table Report (มุมมองรวมทีมรายงาน, เรียงลำดับอัจฉริยะ, ปรับขนาดตัวอักษร S/M/L/XL, Export PNG/PDF/CSV)
 * - นำปุ่มเลื่อนขึ้น-ลงในตารางออก และไม่มี Emoji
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

const TEXT_SIZE_PRESETS = {
  s: {
    fontSize: "12.5px",
    headSize: "12px",
    staffSize: "13px",
    subSize: "11px",
    padY: "7px",
    padX: "9px",
    avatarSize: "34px"
  },
  m: {
    fontSize: "14px",
    headSize: "13px",
    staffSize: "14.5px",
    subSize: "11.5px",
    padY: "9.5px",
    padX: "11px",
    avatarSize: "38px"
  },
  l: {
    fontSize: "15.5px",
    headSize: "14px",
    staffSize: "16px",
    subSize: "12.5px",
    padY: "11px",
    padX: "12px",
    avatarSize: "42px"
  },
  xl: {
    fontSize: "17px",
    headSize: "15px",
    staffSize: "17.5px",
    subSize: "13px",
    padY: "12.5px",
    padX: "13px",
    avatarSize: "46px"
  }
};

const DEFAULT_TABLE_SETTINGS = {
  textSize: "m",
  reportViewMode: "individual" // 'individual' | 'grouped'
};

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
function seedInitialAutoLinks(rows) {
  // เชื่อมโยงแถวเริ่มต้นที่ออกหน้างานบริษัทและรายละเอียดเดียวกันให้อัตโนมัติ
  const bucket = new Map();
  rows.forEach((r) => {
    const comp = (r.company || "").trim();
    if (!comp || comp.toUpperCase() === "TMC" || r.type === "In Lab") return;
    const key = `${r.date}|${comp.toLowerCase()}|${(r.district || "").trim().toLowerCase()}|${(r.detail || "").trim().toLowerCase()}`;
    if (!bucket.has(key)) bucket.set(key, []);
    bucket.get(key).push(r);
  });

  let idx = 1;
  bucket.forEach((groupRows) => {
    if (groupRows.length > 1 && groupRows.every((x) => !x.linkGroupId)) {
      const gid = `grp_init_${idx++}`;
      groupRows.forEach((x) => {
        x.linkGroupId = gid;
      });
    }
  });
  return rows;
}

function createDefaultState() {
  return {
    title: "ตารางการทำงาน On Site & In Lab (TMS/TMC)",
    staff: cloneData(DEFAULT_STAFF),
    rows: seedInitialAutoLinks(cloneData(DEFAULT_ROWS)),
    jobTypes: cloneData(DEFAULT_TYPES),
    tableColors: cloneData(DEFAULT_TABLE_COLORS),
    tableSettings: cloneData(DEFAULT_TABLE_SETTINGS),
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

// สถานะสำหรับ Modal เพิ่มแถวงานแบบเลือกหลายคน และ Modal ลิ้งก์งานร่วม
let addRowSelectedStaffIds = new Set();
let activeLinkSourceRowId = null;
let linkModalSelectedStaffIds = new Set();

function normalizeLoadedState(parsed) {
  if (!parsed || !Array.isArray(parsed.staff) || !Array.isArray(parsed.rows)) {
    return null;
  }
  const migratedRows = !parsed.tableSettings
    ? seedInitialAutoLinks(parsed.rows)
    : parsed.rows;
  return {
    title: parsed.title || "ตารางการทำงาน On Site & In Lab (TMS/TMC)",
    staff: parsed.staff,
    rows: migratedRows,
    jobTypes: Array.isArray(parsed.jobTypes) && parsed.jobTypes.length > 0
      ? parsed.jobTypes
      : cloneData(DEFAULT_TYPES),
    tableColors: {
      ...cloneData(DEFAULT_TABLE_COLORS),
      ...(parsed.tableColors || {})
    },
    tableSettings: {
      ...cloneData(DEFAULT_TABLE_SETTINGS),
      ...(parsed.tableSettings || {})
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
    textEl.textContent = customText || "กำลังซิงค์ข้อมูล...";
  } else if (mode === "synced") {
    textEl.textContent = customText || `ซิงค์ล่าสุด ${timeStr}`;
  } else if (mode === "offline") {
    badge.classList.add("offline");
    textEl.textContent = customText || "บันทึกในเครื่องแล้ว (รอซิงค์)";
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
      setSaveBadgeStatus("saving", "กำลังโหลดข้อมูล...");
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
      const cleaned = active.innerText.trim();
      if (row && row[field] !== cleaned) {
        propagateRowFieldChange(row, field, cleaned, false);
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
   2. การตั้งค่าขนาดตัวอักษรในตาราง (Optimize Size Text) & สีตาราง
   ========================================================================== */
function applyTableTypographyToDOM() {
  if (!state.tableSettings) {
    state.tableSettings = cloneData(DEFAULT_TABLE_SETTINGS);
  }
  const sizeKey = TEXT_SIZE_PRESETS[state.tableSettings.textSize] ? state.tableSettings.textSize : "m";
  const preset = TEXT_SIZE_PRESETS[sizeKey];
  const root = document.documentElement;
  const board = document.getElementById("capture-board");

  const vars = {
    "--table-font-size": preset.fontSize,
    "--table-head-size": preset.headSize,
    "--table-staff-size": preset.staffSize,
    "--table-sub-size": preset.subSize,
    "--table-pad-y": preset.padY,
    "--table-pad-x": preset.padX,
    "--table-avatar-size": preset.avatarSize
  };

  Object.entries(vars).forEach(([k, v]) => {
    root.style.setProperty(k, v);
    if (board) board.style.setProperty(k, v);
  });

  // ซิงค์สถานะปุ่ม S / M / L / XL บนแถบเครื่องมือและใน Modal
  ["s", "m", "l", "xl"].forEach((k) => {
    const btn = document.getElementById(`fontBtn${k.toUpperCase()}`);
    if (btn) btn.classList.toggle("active", k === sizeKey);
  });

  document.querySelectorAll("#optFontSizeGroup .mode-pill").forEach((pill) => {
    pill.classList.toggle("active", pill.getAttribute("data-size") === sizeKey);
  });
}

function setTableTextSize(sizeKey) {
  if (!TEXT_SIZE_PRESETS[sizeKey]) return;
  if (!state.tableSettings) state.tableSettings = cloneData(DEFAULT_TABLE_SETTINGS);
  state.tableSettings.textSize = sizeKey;
  applyTableTypographyToDOM();
  autoSave(true);
}

function setReportViewMode(mode) {
  if (mode !== "individual" && mode !== "grouped") return;
  if (!state.tableSettings) state.tableSettings = cloneData(DEFAULT_TABLE_SETTINGS);
  state.tableSettings.reportViewMode = mode;
  renderAll();
  syncOptimizeModalState();
  autoSave(true);
}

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
  const popWidth = 280;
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
   4. ระบบเชื่อมโยงผู้ไปปฏิบัติงานที่เดียวกัน (Shared Job Co-Worker Linking)
   ========================================================================== */
function cleanupSingletonLinkGroups() {
  const counts = new Map();
  state.rows.forEach((r) => {
    if (r.linkGroupId) {
      counts.set(r.linkGroupId, (counts.get(r.linkGroupId) || 0) + 1);
    }
  });
  state.rows.forEach((r) => {
    if (r.linkGroupId && (counts.get(r.linkGroupId) || 0) <= 1) {
      delete r.linkGroupId;
    }
  });
}

function getCoWorkersForRow(row) {
  if (!row.linkGroupId) return [];
  return state.rows
    .filter((r) => r.linkGroupId === row.linkGroupId && r.id !== row.id)
    .map((r) => state.staff.find((s) => s.id === r.staffId))
    .filter(Boolean);
}

/**
 * ซิงค์การแก้ไขข้อมูลไปยังทุกคนที่อยู่ในกลุ่มงานเดียวกัน (linkGroupId) ทันที
 */
function propagateRowFieldChange(sourceRow, field, newVal, syncDom = true) {
  sourceRow[field] = newVal;
  if (!sourceRow.linkGroupId) return;

  const peerRows = state.rows.filter(
    (r) => r.linkGroupId === sourceRow.linkGroupId && r.id !== sourceRow.id
  );

  peerRows.forEach((peer) => {
    peer[field] = newVal;
    if (syncDom) {
      if (field === "date") {
        const peerRowEl = document.querySelector(`tr[data-row-tr="${peer.id}"]`);
        if (peerRowEl) {
          const dp = peerRowEl.querySelector(".date-picker-cell");
          const badge = peerRowEl.querySelector(".date-badge-export");
          if (dp) dp.value = toIsoDate(newVal);
          if (badge) badge.textContent = newVal;
        }
      } else if (field === "company" || field === "district" || field === "detail") {
        const peerCell = document.querySelector(
          `.editable-cell[data-row-id="${peer.id}"][data-field="${field}"]`
        );
        if (peerCell && document.activeElement !== peerCell) {
          peerCell.innerText = newVal;
        }
      }
    }
  });
}

function openLinkJobModal(rowId) {
  const sourceRow = state.rows.find((r) => r.id === rowId);
  if (!sourceRow) return;

  activeLinkSourceRowId = rowId;
  document.getElementById("linkCreateNewRowToggle").checked = false;

  const sourceStaff = state.staff.find((s) => s.id === sourceRow.staffId);
  const contextCard = document.getElementById("linkJobContextCard");
  contextCard.innerHTML = `
    <div class="job-context-title">${escapeHtml(sourceRow.company)} (${escapeHtml(sourceRow.district)}) — ${escapeHtml(sourceRow.date)}</div>
    <div class="job-context-detail">${escapeHtml(sourceRow.type)} · ${escapeHtml(sourceRow.detail)}</div>
    <div class="job-context-detail" style="margin-top:4px; color:#111315; font-weight:600;">
      แถวต้นทาง: ${escapeHtml(sourceStaff ? sourceStaff.name : "ไม่ระบุ")}
    </div>
  `;

  // รวบรวมคนที่ลิ้งก์อยู่ในกลุ่มนี้แล้ว
  linkModalSelectedStaffIds = new Set([sourceRow.staffId]);
  if (sourceRow.linkGroupId) {
    state.rows.forEach((r) => {
      if (r.linkGroupId === sourceRow.linkGroupId) {
        linkModalSelectedStaffIds.add(r.staffId);
      }
    });
  }

  document.getElementById("btnUnlinkAllGroup").style.display = sourceRow.linkGroupId ? "inline-flex" : "none";
  renderLinkJobStaffGrid();
  document.getElementById("linkJobModal").classList.add("open");
}

function closeLinkJobModal() {
  document.getElementById("linkJobModal").classList.remove("open");
  activeLinkSourceRowId = null;
}

function renderLinkJobStaffGrid() {
  const sourceRow = state.rows.find((r) => r.id === activeLinkSourceRowId);
  const grid = document.getElementById("linkJobStaffGrid");
  if (!sourceRow || !grid) return;

  grid.innerHTML = state.staff.map((s) => {
    const isSource = s.id === sourceRow.staffId;
    const isSelected = linkModalSelectedStaffIds.has(s.id);
    const avatarSrc = s.avatar || FALLBACK_AVATAR_SVG;
    const transformStyle = getAvatarTransformCss(s.zoom, s.posX, s.posY);

    return `
      <div
        class="staff-pick-card ${isSelected ? "selected" : ""}"
        onclick="${isSource ? "" : `toggleLinkModalStaff(${s.id})`}"
        style="${isSource ? "cursor:default; opacity:0.92;" : ""}"
      >
        <div class="staff-pick-avatar">
          <img src="${avatarSrc}" style="${transformStyle}" alt="${escapeHtml(s.name)}">
        </div>
        <div class="staff-pick-info">
          <span class="staff-pick-name">${escapeHtml(s.name)}</span>
          <span class="staff-pick-sub">${isSource ? "เจ้าของแถวนี้" : (isSelected ? "ร่วมทีมเดียวกัน" : "คลิกเพื่อร่วมทีม")}</span>
        </div>
      </div>
    `;
  }).join("");
}

function toggleLinkModalStaff(staffId) {
  if (linkModalSelectedStaffIds.has(staffId)) {
    linkModalSelectedStaffIds.delete(staffId);
  } else {
    linkModalSelectedStaffIds.add(staffId);
  }
  renderLinkJobStaffGrid();
}

function saveLinkJobModal() {
  const sourceRow = state.rows.find((r) => r.id === activeLinkSourceRowId);
  if (!sourceRow) return;

  const createNewToggle = document.getElementById("linkCreateNewRowToggle").checked;
  const chosenIds = Array.from(linkModalSelectedStaffIds);

  // หากเหลือเพียงเจ้าของแถวคนเดียว ให้ยกเลิกการลิ้งก์
  if (chosenIds.length <= 1) {
    if (sourceRow.linkGroupId) {
      const oldGid = sourceRow.linkGroupId;
      state.rows.forEach((r) => {
        if (r.linkGroupId === oldGid) delete r.linkGroupId;
      });
    }
    closeLinkJobModal();
    autoSave(true);
    renderAll();
    showToast("อัปเดตสถานะการเชื่อมโยงเรียบร้อยแล้ว");
    return;
  }

  const groupId = sourceRow.linkGroupId || `grp_${Date.now()}_${Math.floor(Math.random() * 999)}`;
  sourceRow.linkGroupId = groupId;

  // 1. ยกเลิกคนที่ถูกติ๊กออกจากกลุ่มเดิม
  state.rows.forEach((r) => {
    if (r.linkGroupId === groupId && !linkModalSelectedStaffIds.has(r.staffId)) {
      delete r.linkGroupId;
    }
  });

  // 2. ผูกหรือสร้างแถวให้คนที่ถูกเลือกเข้ากลุ่มนี้ และคัดลอกข้อมูลงานให้ตรงกันทันที
  chosenIds.forEach((staffId) => {
    if (staffId === sourceRow.staffId) return;

    const alreadyInGroup = state.rows.find(
      (r) => r.staffId === staffId && r.linkGroupId === groupId
    );
    if (alreadyInGroup) {
      alreadyInGroup.date = sourceRow.date;
      alreadyInGroup.company = sourceRow.company;
      alreadyInGroup.district = sourceRow.district;
      alreadyInGroup.detail = sourceRow.detail;
      alreadyInGroup.type = sourceRow.type;
      return;
    }

    const existingRowsForStaff = state.rows.filter((r) => r.staffId === staffId);
    if (!createNewToggle && existingRowsForStaff.length > 0) {
      // อัปเดตแถวของบุคลากรนั้นในวันเดียวกัน (หรือแถวแรกของเขา) ให้เป็นงานร่วมชุดเดียวกัน
      const targetRow =
        existingRowsForStaff.find((r) => r.date === sourceRow.date) || existingRowsForStaff[0];
      targetRow.date = sourceRow.date;
      targetRow.company = sourceRow.company;
      targetRow.district = sourceRow.district;
      targetRow.detail = sourceRow.detail;
      targetRow.type = sourceRow.type;
      targetRow.linkGroupId = groupId;
    } else {
      state.rows.push({
        id: Date.now() + Math.floor(Math.random() * 10000),
        staffId,
        date: sourceRow.date,
        company: sourceRow.company,
        district: sourceRow.district,
        detail: sourceRow.detail,
        type: sourceRow.type,
        linkGroupId: groupId
      });
    }
  });

  cleanupSingletonLinkGroups();
  syncRowOrderWithStaff();
  closeLinkJobModal();
  autoSave(true);
  renderAll();
  showToast(`เชื่อมโยงทีมงานร่วมกัน ${chosenIds.length} คนเรียบร้อยแล้ว`);
}

function unlinkEntireCurrentGroup() {
  const sourceRow = state.rows.find((r) => r.id === activeLinkSourceRowId);
  if (!sourceRow || !sourceRow.linkGroupId) {
    closeLinkJobModal();
    return;
  }
  const gid = sourceRow.linkGroupId;
  state.rows.forEach((r) => {
    if (r.linkGroupId === gid) {
      delete r.linkGroupId;
    }
  });
  closeLinkJobModal();
  autoSave(true);
  renderAll();
  showToast("ยกเลิกการลิ้งก์ข้อมูลของกลุ่มนี้แล้ว");
}

/* ==========================================================================
   5. Optimize Table Report (รวมทีมรายงาน, เรียงลำดับอัจฉริยะ, Clean Text, CSV)
   ========================================================================== */
function openOptimizeReportModal() {
  syncOptimizeModalState();
  document.getElementById("optimizeReportModal").classList.add("open");
}

function closeOptimizeReportModal() {
  document.getElementById("optimizeReportModal").classList.remove("open");
}

function syncOptimizeModalState() {
  const viewMode = (state.tableSettings && state.tableSettings.reportViewMode) || "individual";
  const cardInd = document.getElementById("optCardIndividual");
  const cardGrp = document.getElementById("optCardGrouped");
  if (cardInd) cardInd.classList.toggle("active", viewMode === "individual");
  if (cardGrp) cardGrp.classList.toggle("active", viewMode === "grouped");
  applyTableTypographyToDOM();
}

function sortScheduleRows(strategy) {
  const orderMap = new Map();
  state.staff.forEach((s, i) => orderMap.set(s.id, i));

  if (strategy === "staffOrder") {
    syncRowOrderWithStaff();
    showToast("จัดเรียงแถวตามลำดับบุคลากรเรียบร้อยแล้ว");
  } else if (strategy === "onsiteFirst") {
    state.rows.sort((a, b) => {
      const aInLab = a.type.toLowerCase().includes("in lab") ? 1 : 0;
      const bInLab = b.type.toLowerCase().includes("in lab") ? 1 : 0;
      if (aInLab !== bInLab) return aInLab - bInLab;
      const compCmp = (a.company || "").localeCompare(b.company || "", "th");
      if (compCmp !== 0) return compCmp;
      return (orderMap.get(a.staffId) ?? 999) - (orderMap.get(b.staffId) ?? 999);
    });
    showToast("จัดเรียงงาน On Site ขึ้นก่อน In Lab เรียบร้อยแล้ว");
  }

  autoSave(true);
  renderAll();
}

function autoLinkSameSiteJobs() {
  const buckets = new Map();
  state.rows.forEach((r) => {
    const comp = (r.company || "").trim();
    if (!comp || comp.toUpperCase() === "TMC" || r.type.toLowerCase().includes("in lab")) {
      return;
    }
    const key = `${toIsoDate(r.date)}|${comp.toLowerCase()}|${(r.district || "").trim().toLowerCase()}|${(r.detail || "").trim().toLowerCase()}`;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(r);
  });

  let linkedTeamCount = 0;
  buckets.forEach((group) => {
    if (group.length > 1) {
      const existingGid = group.find((x) => x.linkGroupId)?.linkGroupId;
      const gid = existingGid || `grp_auto_${Date.now()}_${linkedTeamCount}`;
      group.forEach((x) => {
        x.linkGroupId = gid;
      });
      linkedTeamCount++;
    }
  });

  cleanupSingletonLinkGroups();
  autoSave(true);
  renderAll();
  showToast(
    linkedTeamCount > 0
      ? `เชื่อมโยงทีมที่ไปทำงานที่เดียวกันอัตโนมัติ ${linkedTeamCount} ทีมแล้ว`
      : "ไม่พบแถวงาน On Site ที่ซ้ำสถานที่กันเพิ่มเติม"
  );
}

function cleanAndNormalizeTableText() {
  const normalizeStr = (s) => String(s || "").replace(/\s+/g, " ").trim();
  state.title = normalizeStr(state.title) || "ตารางการทำงาน On Site & In Lab (TMS/TMC)";
  state.rows.forEach((r) => {
    r.date = formatDisplayDate(toIsoDate(r.date));
    r.company = normalizeStr(r.company) || "-";
    r.district = normalizeStr(r.district) || "-";
    r.detail = normalizeStr(r.detail) || "-";
  });
  cleanupSingletonLinkGroups();
  autoSave(true);
  renderAll();
  showToast("จัดรูปแบบข้อความและวันที่ทั้งหมดในตารางเรียบร้อยแล้ว");
}

/**
 * สร้างข้อมูลแถวสำหรับโหมด "รวมทีมรายงาน (Optimized Grouped Report)"
 * รวมแถวที่ลิ้งก์กลุ่มเดียวกัน หรือมี วันที่ + บริษัท + อำเภอ + รายละเอียด + ประเภทงาน เหมือนกันเข้าเป็นแถวเดียว
 */
function buildConsolidatedReportGroups(filteredRows) {
  const groups = [];
  const keyMap = new Map();

  filteredRows.forEach((row) => {
    const groupKey = row.linkGroupId
      ? `link:${row.linkGroupId}`
      : `sig:${toIsoDate(row.date)}|${(row.company || "").trim().toLowerCase()}|${(row.district || "").trim().toLowerCase()}|${(row.detail || "").trim().toLowerCase()}|${row.type}`;

    if (!keyMap.has(groupKey)) {
      const newGroup = {
        key: groupKey,
        representative: row,
        rows: [row],
        staffMembers: []
      };
      keyMap.set(groupKey, newGroup);
      groups.push(newGroup);
    } else {
      keyMap.get(groupKey).rows.push(row);
    }
  });

  groups.forEach((g) => {
    const seenStaff = new Set();
    g.rows.forEach((r) => {
      if (!seenStaff.has(r.staffId)) {
        seenStaff.add(r.staffId);
        const sObj = state.staff.find((s) => s.id === r.staffId) || {
          id: r.staffId,
          name: "ไม่ระบุ",
          avatar: FALLBACK_AVATAR_SVG,
          zoom: 100,
          posX: 50,
          posY: 50
        };
        g.staffMembers.push(sObj);
      }
    });
  });

  return groups;
}

/* ==========================================================================
   6. การแสดงผลหน้าเว็บทั้งหมด (Rendering)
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
  cleanupSingletonLinkGroups();
  applyTableColorsToDOM();
  applyTableTypographyToDOM();

  const boardTitle = document.getElementById("boardTitle");
  if (boardTitle && document.activeElement !== boardTitle) {
    boardTitle.innerText = state.title;
  }

  const viewMode = (state.tableSettings && state.tableSettings.reportViewMode) || "individual";
  document.getElementById("viewBtnIndividual")?.classList.toggle("active", viewMode === "individual");
  document.getElementById("viewBtnGrouped")?.classList.toggle("active-lime", viewMode === "grouped");

  const modePill = document.getElementById("boardModePill");
  if (modePill) {
    modePill.classList.toggle("optimized", viewMode === "grouped");
    modePill.textContent =
      viewMode === "grouped"
        ? "โหมดสรุปรายงานรวมทีม (Optimized Report)"
        : "มุมมองตารางรายบุคคล";
  }

  renderTopCapsuleAndKpis();
  renderFilterBar();
  renderStaffStrip();
  renderTable();
  renderSummary();
}

function renderTopCapsuleAndKpis() {
  // 1. แสดงกลุ่มคนที่ไปทำงานที่เดียวกันในแถบสีเขียวด้านบน (เหมือนภาพ Reference)
  const limeTrack = document.getElementById("limeTeamPills");
  const groupBuckets = new Map();
  state.rows.forEach((r) => {
    if (r.linkGroupId) {
      if (!groupBuckets.has(r.linkGroupId)) groupBuckets.set(r.linkGroupId, []);
      groupBuckets.get(r.linkGroupId).push(r);
    }
  });

  const activeTeams = Array.from(groupBuckets.values()).filter((arr) => arr.length > 1);
  if (limeTrack) {
    if (activeTeams.length === 0) {
      limeTrack.innerHTML = `<span style="font-size:12px; font-weight:600; padding-left:6px;">พร้อมใช้งานระบบลิ้งก์ทีมร่วม</span>`;
    } else {
      limeTrack.innerHTML = activeTeams.slice(0, 3).map((teamRows) => {
        const companyShort = (teamRows[0].company || "").split("/")[0].trim();
        const avatarsHtml = teamRows.slice(0, 4).map((tr) => {
          const st = state.staff.find((s) => s.id === tr.staffId);
          const src = (st && st.avatar) || FALLBACK_AVATAR_SVG;
          const tf = st ? getAvatarTransformCss(st.zoom, st.posX, st.posY) : "";
          return `<span class="stack-img"><img src="${src}" style="${tf}" alt=""></span>`;
        }).join("");

        return `
          <span class="lime-team-chip" title="ทีมปฏิบัติงานร่วม: ${escapeHtml(teamRows[0].company)}">
            <span class="mini-avatar-stack">${avatarsHtml}</span>
            <span>${escapeHtml(companyShort)}</span>
          </span>
        `;
      }).join("");
    }
  }

  // 2. ตัวเลข KPI ขนาดใหญ่ด้านขวาบน
  const totalStaff = state.staff.length;
  const inLabCount = state.rows.filter((r) => r.type.toLowerCase().includes("in lab")).length;
  const onSiteCount = state.rows.length - inLabCount;

  const kpisEl = document.getElementById("heroKpis");
  if (kpisEl) {
    kpisEl.innerHTML = `
      <div class="kpi-metric">
        <span class="kpi-number">${totalStaff}</span>
        <div class="kpi-meta">
          <span class="kpi-label">บุคลากร</span>
        </div>
      </div>
      <div class="kpi-metric">
        <span class="kpi-number">${onSiteCount}</span>
        <div class="kpi-meta">
          ${activeTeams.length > 0 ? `<span class="kpi-badge">${activeTeams.length} ทีมร่วม</span>` : ""}
          <span class="kpi-label">On Site</span>
        </div>
      </div>
      <div class="kpi-metric">
        <span class="kpi-number">${inLabCount}</span>
        <div class="kpi-meta">
          <span class="kpi-label">In Lab</span>
        </div>
      </div>
    `;
  }

  // 3. คำอธิบายใต้หัวข้อรายงานบนบอร์ด
  const metaCaption = document.getElementById("boardMetaCaption");
  if (metaCaption) {
    const uniqueDates = [...new Set(state.rows.map((r) => r.date).filter(Boolean))];
    const dateLabel = uniqueDates.length === 1 ? `ประจำวันที่ ${uniqueDates[0]}` : `รวม ${state.rows.length} รายการปฏิบัติงาน`;
    metaCaption.textContent = `${dateLabel} · บุคลากรทั้งหมด ${totalStaff} คน · ออกหน้างาน ${onSiteCount} รายการ · ปฏิบัติงานในแล็บ ${inLabCount} รายการ`;
  }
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
  renderAll();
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
  const thActionCol = document.getElementById("thActionCol");
  const thAvatarCol = document.getElementById("thAvatarCol");
  const thStaffCol = document.getElementById("thStaffCol");
  const viewMode = (state.tableSettings && state.tableSettings.reportViewMode) || "individual";

  const filtered = getFilteredRows();

  // สลับหัวคอลัมน์ตามโหมดแสดงผล (รายบุคคล vs รวมทีมรายงาน)
  if (thActionCol) thActionCol.style.display = viewMode === "grouped" ? "none" : "";
  if (thAvatarCol) thAvatarCol.style.width = viewMode === "grouped" ? "110px" : "64px";
  if (thStaffCol) thStaffCol.style.width = viewMode === "grouped" ? "215px" : "165px";

  if (filtered.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="${viewMode === "grouped" ? 8 : 9}" class="td-center" style="padding:28px; color:#64748b; background:#ffffff;">
          ไม่พบรายการตารางงานที่ตรงกับเงื่อนไข
        </td>
      </tr>
    `;
    return;
  }

  // โหมดรวมทีมรายงาน (Optimized Consolidated Report View)
  if (viewMode === "grouped") {
    const groups = buildConsolidatedReportGroups(filtered);
    tbody.innerHTML = groups.map((grp, idx) => {
      const rep = grp.representative;
      const bg = getRowBackgroundColor(rep, idx);
      const displayDate = formatDisplayDate(toIsoDate(rep.date));

      const maxShownAvatars = 4;
      const shownMembers = grp.staffMembers.slice(0, maxShownAvatars);
      const extraCount = grp.staffMembers.length - shownMembers.length;

      const avatarsHtml = shownMembers.map((s) => {
        const src = s.avatar || FALLBACK_AVATAR_SVG;
        const tf = getAvatarTransformCss(s.zoom, s.posX, s.posY);
        return `
          <div class="row-avatar">
            <img src="${src}" data-zoom="${s.zoom || 100}" data-posx="${s.posX ?? 50}" data-posy="${s.posY ?? 50}" style="${tf}" alt="${escapeHtml(s.name)}" draggable="false">
          </div>
        `;
      }).join("");

      const namesJoined = grp.staffMembers.map((s) => s.name).join(", ");

      return `
        <tr style="background-color:${bg};">
          <td class="td-center td-seq">${idx + 1}</td>
          <td class="td-center">
            <div class="report-avatar-stack">
              ${avatarsHtml}
              ${extraCount > 0 ? `<span class="report-overflow-count">+${extraCount}</span>` : ""}
            </div>
          </td>
          <td class="td-bold">
            <div class="staff-cell-wrap">
              <span class="staff-name-readonly">${escapeHtml(namesJoined)}</span>
              ${grp.staffMembers.length > 1 ? `<span class="team-count-pill">ทีม ${grp.staffMembers.length} คน</span>` : ""}
            </div>
          </td>
          <td class="td-center">
            <span class="date-badge-report">${escapeHtml(displayDate)}</span>
          </td>
          <td>${escapeHtml(rep.company)}</td>
          <td class="td-center">${escapeHtml(rep.district)}</td>
          <td>${escapeHtml(rep.detail)}</td>
          <td class="td-center">
            <span class="type-badge-report">${escapeHtml(rep.type)}</span>
          </td>
        </tr>
      `;
    }).join("");
    return;
  }

  // โหมดตารางรายบุคคล (ไม่มีปุ่ม Up-Down ในตาราง และมีปุ่มลิ้งก์ผู้ร่วมงานที่เดียวกัน)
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

    const coWorkers = getCoWorkersForRow(row);
    const isLinked = coWorkers.length > 0;

    let linkedBadgeHtml = "";
    if (isLinked) {
      const peerNames = coWorkers.map((c) => c.name).join(", ");
      linkedBadgeHtml = `
        <span class="linked-team-badge" onclick="openLinkJobModal(${row.id})" title="ข้อมูลแถวนี้เชื่อมโยงกับ: ${escapeHtml(peerNames)} (คลิกเพื่อจัดการทีม)">
          <svg viewBox="0 0 24 24"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>
          <span>ร่วมกับ ${escapeHtml(peerNames)}</span>
        </span>
      `;
    }

    const isoDate = toIsoDate(row.date);
    const displayDate = formatDisplayDate(isoDate);

    const typeOptionsHtml = state.jobTypes.map((t) => `
      <option value="${escapeHtml(t.name)}" ${t.name === row.type ? "selected" : ""}>${escapeHtml(t.name)}</option>
    `).join("");

    const cellStyle = (colKey) => (cc[colKey] ? `style="background-color:${cc[colKey]};"` : "");

    return `
      <tr data-row-tr="${row.id}" style="background-color:${bg};">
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
          <div class="staff-cell-wrap">
            <span class="staff-name-readonly">${escapeHtml(staffObj.name)}</span>
            ${linkedBadgeHtml}
          </div>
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
              class="row-btn row-btn-link ${isLinked ? "is-linked" : ""}"
              onclick="openLinkJobModal(${row.id})"
              title="เชื่อมโยงผู้ไปปฏิบัติงานที่เดียวกัน"
            >
              <svg viewBox="0 0 24 24"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>
            </button>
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
      propagateRowFieldChange(row, "date", formatted, true);
      if (inputEl && inputEl.nextElementSibling) {
        inputEl.nextElementSibling.textContent = formatted;
      }
      renderTopCapsuleAndKpis();
      autoSave(true);
    }
  }
}

function updateRowFieldLive(rowId, field, val) {
  const row = state.rows.find((r) => r.id === rowId);
  const cleaned = val.trim();
  if (row && row[field] !== cleaned) {
    propagateRowFieldChange(row, field, cleaned, true);
    if (field === "company") {
      renderTopCapsuleAndKpis();
    }
    autoSave(false);
  }
}

function updateRowField(rowId, field, val) {
  const row = state.rows.find((r) => r.id === rowId);
  const cleaned = val.trim();
  if (row) {
    if (row[field] !== cleaned) {
      propagateRowFieldChange(row, field, cleaned, true);
      renderTopCapsuleAndKpis();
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
    propagateRowFieldChange(row, "type", val, false);
    autoSave(true);
    renderAll();
  }
}

function duplicateRow(rowId) {
  const idx = state.rows.findIndex((r) => r.id === rowId);
  if (idx < 0) return;
  const source = state.rows[idx];
  const copy = cloneData(source);
  copy.id = Date.now() + Math.floor(Math.random() * 1000);
  delete copy.linkGroupId;
  state.rows.splice(idx + 1, 0, copy);
  autoSave(true);
  renderAll();
  showToast("คัดลอกแถวงานเรียบร้อยแล้ว");
}

function deleteRow(rowId) {
  state.rows = state.rows.filter((r) => r.id !== rowId);
  cleanupSingletonLinkGroups();
  autoSave(true);
  renderAll();
}

/* Modal เพิ่มแถวงานใหม่ (เลือกได้หลายคนพร้อมลิ้งก์ข้อมูลร่วมกัน) */
function openAddRowModal() {
  if (state.staff.length === 0) {
    showToast("กรุณาเพิ่มบุคลากรอย่างน้อย 1 คนก่อนเพิ่มแถวงาน");
    openStaffModal(null);
    return;
  }

  addRowSelectedStaffIds = new Set([state.staff[0].id]);
  renderAddRowStaffGrid();

  const dateInput = document.getElementById("addRowDateInput");
  const companyInput = document.getElementById("addRowCompanyInput");
  const districtInput = document.getElementById("addRowDistrictInput");
  const detailInput = document.getElementById("addRowDetailInput");
  const typeSelect = document.getElementById("addRowTypeSelect");

  const sampleDate = state.rows.length > 0 ? toIsoDate(state.rows[state.rows.length - 1].date) : getTodayIso();
  dateInput.value = sampleDate;
  companyInput.value = "TMC";
  districtInput.value = "-";
  detailInput.value = "";
  document.getElementById("addRowAutoLinkCheck").checked = true;

  const chosenType = state.filter !== "ALL"
    ? state.filter
    : (state.jobTypes[0] ? state.jobTypes[0].name : "In Lab");

  typeSelect.innerHTML = state.jobTypes.map((t) => `
    <option value="${escapeHtml(t.name)}" ${t.name === chosenType ? "selected" : ""}>${escapeHtml(t.name)}</option>
  `).join("");

  document.getElementById("addRowModal").classList.add("open");
}

function renderAddRowStaffGrid() {
  const grid = document.getElementById("addRowStaffGrid");
  if (!grid) return;

  grid.innerHTML = state.staff.map((s) => {
    const isSel = addRowSelectedStaffIds.has(s.id);
    const avatarSrc = s.avatar || FALLBACK_AVATAR_SVG;
    const tf = getAvatarTransformCss(s.zoom, s.posX, s.posY);

    return `
      <div class="staff-pick-card ${isSel ? "selected" : ""}" onclick="toggleAddRowStaff(${s.id})">
        <div class="staff-pick-avatar">
          <img src="${avatarSrc}" style="${tf}" alt="${escapeHtml(s.name)}">
        </div>
        <div class="staff-pick-info">
          <span class="staff-pick-name">${escapeHtml(s.name)}</span>
          <span class="staff-pick-sub">${isSel ? "เลือกแล้ว" : "คลิกเพื่อเลือก"}</span>
        </div>
      </div>
    `;
  }).join("");

  const linkWrap = document.getElementById("addRowAutoLinkWrap");
  if (linkWrap) {
    linkWrap.style.opacity = addRowSelectedStaffIds.size > 1 ? "1" : "0.55";
  }
}

function toggleAddRowStaff(staffId) {
  if (addRowSelectedStaffIds.has(staffId)) {
    if (addRowSelectedStaffIds.size > 1) {
      addRowSelectedStaffIds.delete(staffId);
    }
  } else {
    addRowSelectedStaffIds.add(staffId);
  }
  renderAddRowStaffGrid();
}

function closeAddRowModal() {
  document.getElementById("addRowModal").classList.remove("open");
}

function confirmAddRow() {
  const selectedIds = Array.from(addRowSelectedStaffIds);
  if (selectedIds.length === 0 && state.staff[0]) {
    selectedIds.push(state.staff[0].id);
  }

  const isoDate = document.getElementById("addRowDateInput").value || getTodayIso();
  const company = document.getElementById("addRowCompanyInput").value.trim() || "TMC";
  const district = document.getElementById("addRowDistrictInput").value.trim() || "-";
  const detail = document.getElementById("addRowDetailInput").value.trim() || "รายละเอียดงาน...";
  const type = document.getElementById("addRowTypeSelect").value || (state.jobTypes[0] ? state.jobTypes[0].name : "In Lab");
  const shouldLink = selectedIds.length > 1 && document.getElementById("addRowAutoLinkCheck").checked;

  const sharedGroupId = shouldLink ? `grp_${Date.now()}` : undefined;
  const formattedDate = formatDisplayDate(isoDate);

  selectedIds.forEach((staffId, idx) => {
    const newRow = {
      id: Date.now() + idx + Math.floor(Math.random() * 500),
      staffId,
      date: formattedDate,
      company,
      district,
      detail,
      type
    };
    if (sharedGroupId) {
      newRow.linkGroupId = sharedGroupId;
    }
    state.rows.push(newRow);
  });

  syncRowOrderWithStaff();
  closeAddRowModal();
  autoSave(true);
  renderAll();
  showToast(
    selectedIds.length > 1
      ? `เพิ่มและลิ้งก์แถวงานร่วมกัน ${selectedIds.length} คนเรียบร้อยแล้ว`
      : "เพิ่มแถวงานใหม่เรียบร้อยแล้ว"
  );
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

  const uniqueCustomerSites = new Set(
    state.rows
      .filter((r) => !r.type.toLowerCase().includes("in lab") && (r.company || "").trim().toUpperCase() !== "TMC")
      .map((r) => (r.company || "").trim().toLowerCase())
      .filter(Boolean)
  ).size;

  cardsHtml += `
    <div class="sum-card" style="background:#f8f9fb;">
      <div class="sum-card-title">สถานที่ออกหน้างานรวม</div>
      <div class="sum-card-val">${uniqueCustomerSites} แห่ง</div>
    </div>
    <div class="sum-card" style="background:#f8f9fb;">
      <div class="sum-card-title">จำนวนบุคลากรทั้งหมด</div>
      <div class="sum-card-val">${state.staff.length} คน</div>
    </div>
  `;
  container.innerHTML = cardsHtml;
}

/* ==========================================================================
   7. การจัดการข้อมูลบุคลากร + ระบบลากขยับและซูมรูปโปรไฟล์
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
  cleanupSingletonLinkGroups();
  autoSave(true);
  renderAll();
}

/* ==========================================================================
   8. การจัดการประเภทงาน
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
   9. การนำเข้าและส่งออกข้อมูล (PNG, Excel CSV, JSON)
   ========================================================================== */
function exportCSV() {
  flushPendingEditsBeforeUnload();
  const viewMode = (state.tableSettings && state.tableSettings.reportViewMode) || "individual";
  const filtered = getFilteredRows();

  const headers = ["ลำดับ", "เจ้าหน้าที่", "วันที่", "ชื่อบริษัท / สถานที่", "อำเภอ / จังหวัด", "รายละเอียด", "ประเภทงาน"];
  const csvRows = [headers];

  if (viewMode === "grouped") {
    const groups = buildConsolidatedReportGroups(filtered);
    groups.forEach((g, idx) => {
      const names = g.staffMembers.map((s) => s.name).join(", ");
      const r = g.representative;
      csvRows.push([idx + 1, names, r.date, r.company, r.district, r.detail, r.type]);
    });
  } else {
    filtered.forEach((r, idx) => {
      const s = state.staff.find((x) => x.id === r.staffId);
      csvRows.push([idx + 1, s ? s.name : "ไม่ระบุ", r.date, r.company, r.district, r.detail, r.type]);
    });
  }

  const escapeCsvCell = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const csvContent = "\uFEFF" + csvRows.map((line) => line.map(escapeCsvCell).join(",")).join("\r\n");

  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "Service_Schedule_Report.csv";
  a.click();
  URL.revokeObjectURL(a.href);
  showToast("ส่งออกรายงานตารางเป็นไฟล์ Excel CSV สำเร็จ");
}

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
      showToast("บันทึกรูปภาพตารางรายงาน (PNG) เรียบร้อยแล้ว");
    } catch (_) {
      restoreAvatars();
      board.classList.remove("exporting");
      alert("ไม่สามารถสร้างรูปภาพได้ กรุณากดปุ่ม พิมพ์ PDF แทน");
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
      alert("ไม่พบการเชื่อมต่ออินเทอร์เน็ตสำหรับโหลดตัวจับภาพ กรุณาใช้ปุ่ม พิมพ์ PDF แทนครับ");
    };
    document.body.appendChild(s);
  }
}

/* ==========================================================================
   10. เริ่มต้นการทำงาน (Initialize + Cloud Live Sync)
   ========================================================================== */
loadSavedStateSync();
renderAll();
syncBatchDatePicker();
fetchLatestFromCloud(true);
setInterval(pollCloudMeta, 5000);

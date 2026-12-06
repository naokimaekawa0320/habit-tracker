import { firebaseConfig } from "./firebase-config.js";

const PROFILE_STORAGE_KEY = "habit_tracker_profile_v2";
const DEMO_STORAGE_KEY = "habit_tracker_demo_v2";
const DEFAULT_ROOM_ID = "futari-2026";
const WEEKDAYS_JA = ["日曜日", "月曜日", "火曜日", "水曜日", "木曜日", "金曜日", "土曜日"];
const WEEKDAYS_SHORT = ["日", "月", "火", "水", "木", "金", "土"];

const state = {
  profile: {
    roomId: DEFAULT_ROOM_ID,
    role: "userA",
    displayNames: {
      userA: "ユーザーA",
      userB: "ユーザーB",
    },
  },
  roomData: {
    userA: createEmptyMember("ユーザーA"),
    userB: createEmptyMember("ユーザーB"),
  },
  viewerMode: "self", // "self" | "partner"
  selectedDate: "",
  activeTab: "today",
  chartType: "line",
  chartInstance: null,
  syncMode: "demo", // "demo" | "firebase"
  syncStatus: "demo", // "demo" | "connecting" | "live" | "error"
  syncError: "",
};

let firebaseApi = null;
let firestoreDb = null;
let unsubscribeRoom = null;
const seededRoomRoles = new Set();

let toastTimer = null;
let modalConfirmResolver = null;

// --- 初期化ヘルパー ---
function createEmptyMember(displayName) {
  return {
    displayName,
    habits: [],
    records: {},
    updatedAt: "",
  };
}

function isFirebaseConfigured(cfg) {
  if (!cfg || typeof cfg !== "object") return false;
  const required = ["apiKey", "projectId", "appId"];
  return required.every((key) => {
    const val = String(cfg[key] || "").trim();
    return val.length > 0 && !val.startsWith("YOUR_");
  });
}

function sanitizeRoomId(raw) {
  const cleaned = String(raw || "")
    .trim()
    .replace(/[/\\#?]+/g, "-")
    .slice(0, 40);
  if (!cleaned || cleaned === "." || cleaned === "..") {
    return "";
  }
  return cleaned;
}

function formatFirebaseError(err, fallbackMsg = "Firestore への接続に失敗しました") {
  if (!err) return fallbackMsg;
  const code = err.code ? `code=${err.code}` : "code=unknown";
  const message = err.message || String(err) || fallbackMsg;
  return `${code} / message=${message}`;
}

// --- 日付ユーティリティ（ローカル時刻基準） ---
function formatDateKey(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function parseDateKey(dateKey) {
  const [y, m, d] = dateKey.split("-").map(Number);
  return new Date(y, m - 1, d);
}

function addDays(dateKey, delta) {
  const d = parseDateKey(dateKey);
  d.setDate(d.getDate() + delta);
  return formatDateKey(d);
}

function getTodayKey() {
  return formatDateKey(new Date());
}

function getWeekStartKey(dateKey) {
  const d = parseDateKey(dateKey);
  const day = d.getDay();
  const diffToMonday = day === 0 ? -6 : 1 - day;
  d.setDate(d.getDate() + diffToMonday);
  return formatDateKey(d);
}

function getMonthRange(dateKey) {
  const d = parseDateKey(dateKey);
  const year = d.getFullYear();
  const month = d.getMonth();
  const start = new Date(year, month, 1);
  const end = new Date(year, month + 1, 0);
  return {
    startKey: formatDateKey(start),
    endKey: formatDateKey(end),
    daysInMonth: end.getDate(),
    monthNumber: month + 1,
  };
}

function formatDisplayDate(dateKey) {
  const d = parseDateKey(dateKey);
  return {
    full: `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`,
    short: `${d.getMonth() + 1}/${d.getDate()}(${WEEKDAYS_SHORT[d.getDay()]})`,
    weekday: WEEKDAYS_JA[d.getDay()],
  };
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// --- サンプルデータ生成 ---
function createSampleMember(role, customDisplayName) {
  const today = getTodayKey();
  const todayDate = parseDateKey(today);
  const monthStart = getMonthRange(today).startKey;
  const records = {};

  const addRecord = (dateKey, habitId) => {
    if (!records[dateKey]) records[dateKey] = [];
    if (!records[dateKey].includes(habitId)) records[dateKey].push(habitId);
  };

  if (role === "userA") {
    const habits = [
      {
        id: "sample-a-stretch",
        name: "毎日のストレッチ",
        period: "daily",
        targetCount: 1,
        isSample: true,
        createdAt: addDays(today, -6),
      },
      {
        id: "sample-a-run",
        name: "ランニング",
        period: "weekly",
        targetCount: 3,
        isSample: true,
        createdAt: addDays(today, -6),
      },
      {
        id: "sample-a-books",
        name: "本の整理",
        period: "weekly",
        targetCount: 1,
        isSample: true,
        createdAt: addDays(today, -6),
      },
      {
        id: "sample-a-filter",
        name: "フィルター掃除",
        period: "monthly",
        targetCount: 1,
        isSample: true,
        createdAt: addDays(today, -6),
      },
    ];

    addRecord(addDays(today, -5), "sample-a-stretch");
    addRecord(addDays(today, -5), "sample-a-run");
    addRecord(addDays(today, -4), "sample-a-stretch");
    addRecord(addDays(today, -4), "sample-a-books");
    addRecord(addDays(today, -3), "sample-a-stretch");
    addRecord(addDays(today, -3), "sample-a-run");
    addRecord(addDays(today, -2), "sample-a-stretch");
    addRecord(addDays(today, -1), "sample-a-stretch");

    const filterDate = todayDate.getDate() > 2 ? addDays(today, -2) : monthStart;
    addRecord(filterDate, "sample-a-filter");

    return {
      displayName: customDisplayName || "ユーザーA",
      habits,
      records,
      updatedAt: new Date().toISOString(),
    };
  }

  const habits = [
    {
      id: "sample-b-water",
      name: "朝の白湯・水分補給",
      period: "daily",
      targetCount: 1,
      isSample: true,
      createdAt: addDays(today, -6),
    },
    {
      id: "sample-b-yoga",
      name: "ヨガ・筋トレ",
      period: "weekly",
      targetCount: 3,
      isSample: true,
      createdAt: addDays(today, -6),
    },
    {
      id: "sample-b-english",
      name: "英語リスニング",
      period: "weekly",
      targetCount: 4,
      isSample: true,
      createdAt: addDays(today, -6),
    },
    {
      id: "sample-b-budget",
      name: "家計簿の整理",
      period: "monthly",
      targetCount: 1,
      isSample: true,
      createdAt: addDays(today, -6),
    },
  ];

  addRecord(addDays(today, -6), "sample-b-water");
  addRecord(addDays(today, -5), "sample-b-water");
  addRecord(addDays(today, -5), "sample-b-english");
  addRecord(addDays(today, -4), "sample-b-yoga");
  addRecord(addDays(today, -3), "sample-b-water");
  addRecord(addDays(today, -3), "sample-b-english");
  addRecord(addDays(today, -2), "sample-b-water");
  addRecord(addDays(today, -2), "sample-b-yoga");
  addRecord(addDays(today, -1), "sample-b-water");
  addRecord(addDays(today, -1), "sample-b-english");
  addRecord(today, "sample-b-water");

  const budgetDate = todayDate.getDate() > 1 ? addDays(today, -1) : monthStart;
  addRecord(budgetDate, "sample-b-budget");

  return {
    displayName: customDisplayName || "ユーザーB",
    habits,
    records,
    updatedAt: new Date().toISOString(),
  };
}

function normalizeMemberDoc(raw, fallbackName) {
  const habits = Array.isArray(raw?.habits)
    ? raw.habits.map((h) => ({
        id: String(h.id),
        name: String(h.name || "無題の目標"),
        period: ["daily", "weekly", "monthly"].includes(h.period) ? h.period : "daily",
        targetCount: h.period === "daily" ? 1 : Math.max(1, Number(h.targetCount) || 1),
        isSample: Boolean(h.isSample),
        createdAt: h.createdAt || getTodayKey(),
      }))
    : [];

  const records = {};
  if (raw?.records && typeof raw.records === "object") {
    for (const [dateKey, ids] of Object.entries(raw.records)) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(dateKey) && Array.isArray(ids)) {
        records[dateKey] = ids.map(String);
      }
    }
  }

  return {
    displayName: String(raw?.displayName || "").trim() || fallbackName,
    habits,
    records,
    updatedAt: raw?.updatedAt || "",
  };
}

// --- プロフィール永続化 ---
function loadProfile() {
  try {
    const raw = localStorage.getItem(PROFILE_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    const roomId = sanitizeRoomId(parsed.roomId) || DEFAULT_ROOM_ID;
    const role = parsed.role === "userB" ? "userB" : "userA";
    const displayNames = {
      userA: String(parsed.displayNames?.userA || "ユーザーA").trim() || "ユーザーA",
      userB: String(parsed.displayNames?.userB || "ユーザーB").trim() || "ユーザーB",
    };
    state.profile = { roomId, role, displayNames };
  } catch {
    // 初期値のまま続行
  }
}

function saveProfile() {
  localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(state.profile));
}

// --- 役割アクセス補助 ---
function getMyRole() {
  return state.profile.role;
}

function getPartnerRole() {
  return state.profile.role === "userA" ? "userB" : "userA";
}

function getActiveViewingRole() {
  return state.viewerMode === "self" ? getMyRole() : getPartnerRole();
}

function getMember(role) {
  return state.roomData[role] || createEmptyMember(role === "userA" ? "ユーザーA" : "ユーザーB");
}

function getMemberDisplayName(role) {
  const member = getMember(role);
  if (member.displayName) return member.displayName;
  return state.profile.displayNames[role] || (role === "userA" ? "ユーザーA" : "ユーザーB");
}

// --- デモモード永続化 ---
function loadDemoStore() {
  try {
    const raw = localStorage.getItem(DEMO_STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function saveDemoStore(store) {
  localStorage.setItem(DEMO_STORAGE_KEY, JSON.stringify(store));
}

function connectDemoRoom(roomId) {
  const store = loadDemoStore();
  if (!store[roomId]) {
    store[roomId] = {
      userA: createSampleMember("userA", state.profile.displayNames.userA),
      userB: createSampleMember("userB", state.profile.displayNames.userB),
    };
    saveDemoStore(store);
  }

  state.roomData = {
    userA: normalizeMemberDoc(store[roomId].userA, "ユーザーA"),
    userB: normalizeMemberDoc(store[roomId].userB, "ユーザーB"),
  };
  state.syncMode = "demo";
  state.syncStatus = "demo";
  state.syncError = "";
  renderAll();
}

// --- Firebase 接続・同期 ---
async function initSyncEngine() {
  if (!isFirebaseConfigured(firebaseConfig)) {
    state.syncMode = "demo";
    connectDemoRoom(state.profile.roomId);
    return;
  }

  state.syncMode = "firebase";
  state.syncStatus = "connecting";
  renderHeader();

  try {
    const [appMod, fsMod] = await Promise.all([
      import("https://www.gstatic.com/firebasejs/11.6.0/firebase-app.js"),
      import("https://www.gstatic.com/firebasejs/11.6.0/firebase-firestore.js"),
    ]);
    firebaseApi = fsMod;
    const app = appMod.getApps().length ? appMod.getApp() : appMod.initializeApp(firebaseConfig);
    try {
      firestoreDb = fsMod.initializeFirestore(app, {
        experimentalForceLongPolling: true,
      });
    } catch {
      firestoreDb = fsMod.getFirestore(app);
    }
    subscribeFirebaseRoom(state.profile.roomId);
  } catch (err) {
    console.error("[HabitTracker Firebase Init Error]", err);
    state.syncStatus = "error";
    state.syncError = formatFirebaseError(err, "Firebase SDK の読み込みに失敗しました");
    renderAll();
  }
}

function subscribeFirebaseRoom(roomId) {
  if (unsubscribeRoom) {
    unsubscribeRoom();
    unsubscribeRoom = null;
  }

  state.syncStatus = "connecting";
  state.syncError = "";
  renderHeader();
  if (state.activeTab === "manage") renderSyncSettingsUI();

  const roles = ["userA", "userB"];
  const unsubs = roles.map((role) => {
    const docRef = firebaseApi.doc(firestoreDb, "rooms", roomId, "members", role);
    const fallbackName = role === "userA" ? "ユーザーA" : "ユーザーB";

    return firebaseApi.onSnapshot(
      docRef,
      async (docSnap) => {
        let writeFailed = false;

        if (docSnap.exists()) {
          state.roomData[role] = normalizeMemberDoc(docSnap.data(), fallbackName);
        } else {
          state.roomData[role] = createEmptyMember(fallbackName);
          const myRole = getMyRole();
          const seedKey = `${roomId}:${myRole}`;
          if (role === myRole && !seededRoomRoles.has(seedKey)) {
            seededRoomRoles.add(seedKey);
            const initialMember = createSampleMember(myRole, state.profile.displayNames[myRole]);
            state.roomData[myRole] = initialMember;
            try {
              await firebaseApi.setDoc(docRef, initialMember);
            } catch (err) {
              console.error("[HabitTracker Firestore Initial Write Error]", err);
              writeFailed = true;
              state.syncStatus = "error";
              state.syncError = formatFirebaseError(err, "初期データの書き込みに失敗しました");
            }
          }
        }

        if (!writeFailed) {
          state.syncStatus = "live";
          state.syncError = "";
        }
        renderAll();
      },
      (err) => {
        console.error(`[HabitTracker Firestore Snapshot Error (${role})]`, err);
        state.syncStatus = "error";
        state.syncError = formatFirebaseError(err, "Firestore への接続に失敗しました");
        renderAll();
      }
    );
  });

  unsubscribeRoom = () => {
    unsubs.forEach((unsub) => {
      if (typeof unsub === "function") unsub();
    });
  };
}

async function persistMyMemberData() {
  const myRole = getMyRole();
  const roomId = state.profile.roomId;
  const member = getMember(myRole);
  member.updatedAt = new Date().toISOString();

  if (state.syncMode === "demo") {
    const store = loadDemoStore();
    if (!store[roomId]) {
      store[roomId] = {
        userA: state.roomData.userA,
        userB: state.roomData.userB,
      };
    } else {
      store[roomId][myRole] = member;
    }
    saveDemoStore(store);
    return;
  }

  try {
    const myDocRef = firebaseApi.doc(firestoreDb, "rooms", roomId, "members", myRole);
    await firebaseApi.setDoc(myDocRef, member);
    state.syncStatus = "live";
    state.syncError = "";
  } catch (err) {
    console.error("[HabitTracker Firestore Save Error]", err);
    state.syncStatus = "error";
    state.syncError = formatFirebaseError(err, "データの保存に失敗しました");
    showToast("同期保存に失敗しました。画面上部のエラー表示を確認してください");
    renderHeader();
    if (state.activeTab === "manage") renderSyncSettingsUI();
  }
}

// --- 集計ロジック（任意のメンバーデータに対して計算可能） ---
function isCheckedOn(member, habitId, dateKey) {
  const list = member.records[dateKey];
  return Array.isArray(list) && list.includes(habitId);
}

function countChecksInRange(member, habitId, startKey, endKey) {
  let count = 0;
  let cursor = startKey;
  while (cursor <= endKey) {
    if (isCheckedOn(member, habitId, cursor)) count += 1;
    cursor = addDays(cursor, 1);
  }
  return count;
}

async function toggleMyHabitCheck(habitId, dateKey) {
  const myMember = getMember(getMyRole());
  const current = Array.isArray(myMember.records[dateKey]) ? [...myMember.records[dateKey]] : [];
  const idx = current.indexOf(habitId);
  let checked = false;

  if (idx >= 0) {
    current.splice(idx, 1);
    if (current.length === 0) {
      delete myMember.records[dateKey];
    } else {
      myMember.records[dateKey] = current;
    }
  } else {
    current.push(habitId);
    myMember.records[dateKey] = current;
    checked = true;
  }

  renderTodayTab();
  await persistMyMemberData();
  return checked;
}

function getPeriodBadgeText(habit) {
  if (habit.period === "daily") return "毎日";
  if (habit.period === "weekly") return `週${habit.targetCount}回`;
  return `月${habit.targetCount}回`;
}

function getPeriodBadgeClass(habit) {
  if (habit.period === "daily") return "badge-daily";
  if (habit.period === "weekly") return "badge-weekly";
  return "badge-monthly";
}

function getPeriodProgress(member, habit, dateKey) {
  const todayKey = getTodayKey();
  if (habit.period === "daily") {
    const done = isCheckedOn(member, habit.id, dateKey) ? 1 : 0;
    return {
      label: dateKey === todayKey ? "今日" : "この日",
      done,
      target: 1,
      achieved: done >= 1,
      ratio: done,
    };
  }

  if (habit.period === "weekly") {
    const weekStart = getWeekStartKey(dateKey);
    const weekEnd = addDays(weekStart, 6);
    const done = countChecksInRange(member, habit.id, weekStart, weekEnd);
    const target = Math.max(1, Number(habit.targetCount) || 1);
    const isThisWeek = weekStart === getWeekStartKey(todayKey);
    return {
      label: isThisWeek ? "今週" : "この週",
      done,
      target,
      achieved: done >= target,
      ratio: Math.min(done / target, 1),
    };
  }

  const monthInfo = getMonthRange(dateKey);
  const done = countChecksInRange(member, habit.id, monthInfo.startKey, monthInfo.endKey);
  const target = Math.max(1, Number(habit.targetCount) || 1);
  const isThisMonth = dateKey.slice(0, 7) === todayKey.slice(0, 7);
  return {
    label: isThisMonth ? "今月" : `${monthInfo.monthNumber}月`,
    done,
    target,
    achieved: done >= target,
    ratio: Math.min(done / target, 1),
  };
}

function calculateDailyOverallRate(member, dateKey) {
  if (!member.habits || member.habits.length === 0) return 0;
  let totalRatio = 0;

  for (const habit of member.habits) {
    if (habit.period === "daily") {
      totalRatio += isCheckedOn(member, habit.id, dateKey) ? 1 : 0;
    } else if (habit.period === "weekly") {
      const weekStart = getWeekStartKey(dateKey);
      const done = countChecksInRange(member, habit.id, weekStart, dateKey);
      const target = Math.max(1, Number(habit.targetCount) || 1);
      totalRatio += Math.min(done / target, 1);
    } else {
      const monthStart = getMonthRange(dateKey).startKey;
      const done = countChecksInRange(member, habit.id, monthStart, dateKey);
      const target = Math.max(1, Number(habit.targetCount) || 1);
      totalRatio += Math.min(done / target, 1);
    }
  }

  return Math.round((totalRatio / member.habits.length) * 100);
}

// --- UI補助（トースト・モーダル） ---
function showToast(message) {
  const toast = document.getElementById("toast");
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.hidden = true;
  }, 2400);
}

function openConfirmModal({ title = "確認", message, confirmText = "実行する", danger = true }) {
  const modal = document.getElementById("confirmModal");
  const titleEl = document.getElementById("modalTitle");
  const msgEl = document.getElementById("modalMessage");
  const confirmBtn = document.getElementById("modalConfirmBtn");

  titleEl.textContent = title;
  msgEl.textContent = message;
  confirmBtn.textContent = confirmText;
  confirmBtn.className = danger ? "btn btn-danger" : "btn btn-primary";
  modal.hidden = false;

  return new Promise((resolve) => {
    modalConfirmResolver = resolve;
  });
}

function closeConfirmModal(result) {
  const modal = document.getElementById("confirmModal");
  modal.hidden = true;
  if (modalConfirmResolver) {
    const resolve = modalConfirmResolver;
    modalConfirmResolver = null;
    resolve(result);
  }
}

// --- タブ・表示モード切り替え ---
function switchTab(tabName) {
  state.activeTab = tabName;
  document.querySelectorAll(".tab-panel").forEach((panel) => {
    const isTarget = panel.id === `tab-${tabName}`;
    panel.hidden = !isTarget;
    panel.classList.toggle("active", isTarget);
  });

  document.querySelectorAll(".nav-tab").forEach((btn) => {
    const isTarget = btn.dataset.tab === tabName;
    btn.classList.toggle("active", isTarget);
    btn.setAttribute("aria-selected", String(isTarget));
  });

  renderCurrentTab();
}

function setViewerMode(mode) {
  state.viewerMode = mode === "partner" ? "partner" : "self";
  renderHeader();
  if (state.activeTab === "today") {
    renderTodayTab();
  }
}

function renderAll() {
  renderHeader();
  renderCurrentTab();
}

function renderCurrentTab() {
  if (state.activeTab === "analytics") {
    renderAnalyticsTab();
  } else if (state.activeTab === "manage") {
    renderManageTab();
  } else {
    renderTodayTab();
  }
}

// --- 描画: ヘッダー ---
function renderHeader() {
  const myRole = getMyRole();
  const partnerRole = getPartnerRole();
  const myName = getMemberDisplayName(myRole);
  const partnerName = getMemberDisplayName(partnerRole);
  const isPartnerView = state.viewerMode === "partner";

  const header = document.querySelector(".app-header");
  header.classList.toggle("is-partner-view", isPartnerView);

  document.getElementById("headerSubtitle").textContent =
    `自分: ${myName} ・ 合言葉: ${state.profile.roomId}`;

  const syncPill = document.getElementById("headerSyncPill");
  if (state.syncStatus === "live") {
    syncPill.textContent = "同期中";
    syncPill.className = "sync-pill is-live";
  } else if (state.syncStatus === "connecting") {
    syncPill.textContent = "接続中";
    syncPill.className = "sync-pill";
  } else if (state.syncStatus === "error") {
    syncPill.textContent = "同期エラー";
    syncPill.className = "sync-pill is-error";
  } else {
    syncPill.textContent = "デモモード";
    syncPill.className = "sync-pill";
  }

  const errorBanner = document.getElementById("syncErrorBanner");
  if (errorBanner) {
    if (state.syncStatus === "error" && state.syncError) {
      errorBanner.textContent = `⚠️ 同期エラー詳細: ${state.syncError}`;
      errorBanner.hidden = false;
    } else {
      errorBanner.textContent = "";
      errorBanner.hidden = true;
    }
  }

  document.getElementById("viewSelfBtnText").textContent = `自分の記録 (${myName})`;
  document.getElementById("viewPartnerBtnText").textContent = `相手の状況 (${partnerName})`;

  const selfBtn = document.getElementById("viewSelfBtn");
  const partnerBtn = document.getElementById("viewPartnerBtn");
  selfBtn.classList.toggle("active", !isPartnerView);
  selfBtn.setAttribute("aria-pressed", String(!isPartnerView));
  partnerBtn.classList.toggle("active", isPartnerView);
  partnerBtn.setAttribute("aria-pressed", String(isPartnerView));
}

// --- 描画: 今日の記録タブ ---
function renderTodayTab() {
  const todayKey = getTodayKey();
  const dateKey = state.selectedDate;
  const formatted = formatDisplayDate(dateKey);

  const isPartnerView = state.viewerMode === "partner";
  const targetRole = getActiveViewingRole();
  const targetMember = getMember(targetRole);
  const targetName = getMemberDisplayName(targetRole);

  const readOnlyBanner = document.getElementById("readOnlyBanner");
  readOnlyBanner.hidden = !isPartnerView;
  if (isPartnerView) {
    document.getElementById("readOnlyBannerText").textContent =
      `${targetName} の記録を表示中（閲覧専用・変更できません）`;
  }

  document.getElementById("selectedDateText").textContent = formatted.full;
  document.getElementById("selectedWeekdayText").textContent = formatted.weekday;

  const badgeEl = document.getElementById("selectedDateBadge");
  const jumpTodayBtn = document.getElementById("jumpTodayBtn");

  if (dateKey === todayKey) {
    badgeEl.textContent = "今日";
    badgeEl.className = "date-tag";
    badgeEl.hidden = false;
    jumpTodayBtn.hidden = true;
  } else {
    const diffDays = Math.round(
      (parseDateKey(dateKey) - parseDateKey(todayKey)) / (1000 * 60 * 60 * 24)
    );
    badgeEl.textContent =
      diffDays === -1
        ? "昨日"
        : diffDays === 1
          ? "明日"
          : diffDays < 0
            ? `${Math.abs(diffDays)}日前`
            : `${diffDays}日後`;
    badgeEl.className = "date-tag is-past";
    badgeEl.hidden = false;
    jumpTodayBtn.hidden = false;
  }

  document.getElementById("todaySummaryLabel").textContent = isPartnerView
    ? `${targetName} の達成状況`
    : "この日の達成状況";

  const habits = targetMember.habits || [];
  const total = habits.length;
  let achievedCount = 0;

  const listEl = document.getElementById("todayHabitList");
  const summaryValue = document.getElementById("todaySummaryValue");
  const summaryBar = document.getElementById("todaySummaryBar");

  summaryValue.classList.toggle("is-partner", isPartnerView);

  if (total === 0) {
    summaryValue.textContent = "0 / 0 目標";
    summaryBar.style.width = "0%";
    summaryBar.classList.remove("is-complete");
    summaryBar.classList.toggle("is-partner", isPartnerView);

    if (isPartnerView) {
      listEl.innerHTML = `
        <div class="empty-state">
          <p class="empty-state-title">${escapeHtml(targetName)} の目標がまだありません</p>
          <p class="empty-state-desc">相手が同じ合言葉「${escapeHtml(state.profile.roomId)}」でアクセスして目標を登録すると、ここに表示されます。</p>
        </div>
      `;
    } else {
      listEl.innerHTML = `
        <div class="empty-state">
          <p class="empty-state-title">まだ目標が登録されていません</p>
          <p class="empty-state-desc">「目標設定・管理」タブから、毎日や週単位の目標を追加してみましょう。</p>
          <button type="button" class="btn btn-primary" id="goManageFromEmptyBtn">目標を追加する</button>
        </div>
      `;
      document.getElementById("goManageFromEmptyBtn").addEventListener("click", () => switchTab("manage"));
    }
    return;
  }

  const cardsHtml = habits
    .map((habit) => {
      const checkedToday = isCheckedOn(targetMember, habit.id, dateKey);
      const progress = getPeriodProgress(targetMember, habit, dateKey);
      if (progress.achieved) achievedCount += 1;

      const percent = Math.round(progress.ratio * 100);
      const periodBadgeClass = getPeriodBadgeClass(habit);
      const periodBadgeText = getPeriodBadgeText(habit);

      const checkButtonHtml = isPartnerView
        ? `
          <button
            type="button"
            class="check-btn is-readonly ${checkedToday ? "is-checked" : ""}"
            disabled
            aria-label="${escapeHtml(habit.name)}は${checkedToday ? "達成済み" : "未記録"}（閲覧専用）"
          >
            <span class="check-btn-icon" aria-hidden="true">${checkedToday ? "✓" : "−"}</span>
            <span class="check-btn-label">${checkedToday ? "達成" : "未記録"}</span>
          </button>
        `
        : `
          <button
            type="button"
            class="check-btn ${checkedToday ? "is-checked" : ""}"
            data-action="toggle-check"
            data-habit-id="${escapeHtml(habit.id)}"
            aria-pressed="${checkedToday}"
            aria-label="${escapeHtml(habit.name)}を${checkedToday ? "未達成に戻す" : "達成にする"}"
          >
            <span class="check-btn-icon" aria-hidden="true">${checkedToday ? "✓" : "○"}</span>
            <span class="check-btn-label">${checkedToday ? "達成!" : "記録"}</span>
          </button>
        `;

      return `
        <article class="habit-card ${checkedToday ? "is-checked" : ""}" data-habit-id="${escapeHtml(habit.id)}">
          <div class="habit-info">
            <div class="habit-title-row">
              <h2 class="habit-name">${escapeHtml(habit.name)}</h2>
              <span class="badge ${periodBadgeClass}">${escapeHtml(periodBadgeText)}</span>
              ${progress.achieved ? '<span class="badge badge-done">✓ 達成済み</span>' : ""}
            </div>
            <div class="habit-progress-row">
              <span class="habit-progress-text">
                ${escapeHtml(progress.label)} <strong>${progress.done}/${progress.target}回</strong>
              </span>
              <span>${percent}%</span>
            </div>
            <div class="progress-track small" aria-hidden="true">
              <div
                class="progress-fill ${isPartnerView ? "is-partner" : ""} ${progress.achieved ? "is-complete" : ""}"
                style="width: ${percent}%"
              ></div>
            </div>
          </div>
          ${checkButtonHtml}
        </article>
      `;
    })
    .join("");

  listEl.innerHTML = cardsHtml;

  const summaryPct = Math.round((achievedCount / total) * 100);
  summaryValue.textContent = `${achievedCount} / ${total} 目標達成 (${summaryPct}%)`;
  summaryBar.style.width = `${summaryPct}%`;
  summaryBar.classList.toggle("is-partner", isPartnerView);
  summaryBar.classList.toggle("is-complete", achievedCount === total);
}

// --- 描画: グラフ・分析タブ ---
function computeMemberSummary(member, last7Keys, todayKey) {
  const habits = member.habits || [];
  const validIds = new Set(habits.map((h) => h.id));
  const todayChecks = (member.records[todayKey] || []).filter((id) => validIds.has(id)).length;

  const rates = last7Keys.map((key) => calculateDailyOverallRate(member, key));
  const avg = rates.length ? Math.round(rates.reduce((sum, v) => sum + v, 0) / rates.length) : 0;

  let totalChecks = 0;
  for (const ids of Object.values(member.records || {})) {
    if (Array.isArray(ids)) {
      totalChecks += ids.filter((id) => validIds.has(id)).length;
    }
  }

  return { rates, avg, todayChecks, totalChecks };
}

function renderAnalyticsTab() {
  const todayKey = getTodayKey();
  const last7Keys = [];
  for (let i = 6; i >= 0; i -= 1) {
    last7Keys.push(addDays(todayKey, -i));
  }

  const myRole = getMyRole();
  const partnerRole = getPartnerRole();
  const myMember = getMember(myRole);
  const partnerMember = getMember(partnerRole);
  const myName = getMemberDisplayName(myRole);
  const partnerName = getMemberDisplayName(partnerRole);

  const mySummary = computeMemberSummary(myMember, last7Keys, todayKey);
  const partnerSummary = computeMemberSummary(partnerMember, last7Keys, todayKey);

  document.getElementById("kpiSelfName").textContent = `自分 (${myName})`;
  document.getElementById("kpiSelfAvg").textContent = `${mySummary.avg}%`;
  document.getElementById("kpiSelfSub").textContent =
    `今日 ${mySummary.todayChecks}件 ・ 累計 ${mySummary.totalChecks}回`;

  document.getElementById("kpiPartnerName").textContent = `相手 (${partnerName})`;
  document.getElementById("kpiPartnerAvg").textContent = `${partnerSummary.avg}%`;
  document.getElementById("kpiPartnerSub").textContent =
    `今日 ${partnerSummary.todayChecks}件 ・ 累計 ${partnerSummary.totalChecks}回`;

  renderComparisonChart(last7Keys, myName, mySummary.rates, partnerName, partnerSummary.rates);

  document.getElementById("analyticsSelfHeading").textContent = `自分（${myName}）の達成状況`;
  document.getElementById("analyticsPartnerHeading").textContent = `相手（${partnerName}）の達成状況`;

  renderPersonAnalyticsList("analyticsSelfList", myMember, todayKey, false);
  renderPersonAnalyticsList("analyticsPartnerList", partnerMember, todayKey, true);
}

function renderComparisonChart(dateKeys, myName, myRates, partnerName, partnerRates) {
  const canvas = document.getElementById("weeklyChart");
  const fallback = document.getElementById("chartFallbackMsg");

  if (typeof Chart === "undefined") {
    canvas.hidden = true;
    fallback.hidden = false;
    return;
  }

  canvas.hidden = false;
  fallback.hidden = true;

  const labels = dateKeys.map((k) => formatDisplayDate(k).short);
  const isLine = state.chartType === "line";

  if (state.chartInstance) {
    state.chartInstance.destroy();
    state.chartInstance = null;
  }

  const ctx = canvas.getContext("2d");
  state.chartInstance = new Chart(ctx, {
    type: isLine ? "line" : "bar",
    data: {
      labels,
      datasets: [
        {
          label: `自分 (${myName})`,
          data: myRates,
          backgroundColor: isLine ? "rgba(37, 99, 235, 0.12)" : "rgba(37, 99, 235, 0.85)",
          borderColor: "#2563eb",
          borderWidth: isLine ? 3 : 0,
          borderRadius: isLine ? 0 : 6,
          fill: false,
          tension: 0.3,
          pointRadius: isLine ? 4 : 0,
          pointBackgroundColor: "#2563eb",
        },
        {
          label: `相手 (${partnerName})`,
          data: partnerRates,
          backgroundColor: isLine ? "rgba(249, 115, 22, 0.12)" : "rgba(249, 115, 22, 0.85)",
          borderColor: "#f97316",
          borderWidth: isLine ? 3 : 0,
          borderRadius: isLine ? 0 : 6,
          fill: false,
          tension: 0.3,
          pointRadius: isLine ? 4 : 0,
          pointBackgroundColor: "#f97316",
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: {
        mode: "index",
        intersect: false,
      },
      plugins: {
        legend: {
          display: true,
          position: "top",
          labels: {
            usePointStyle: true,
            boxWidth: 8,
            font: { size: 11, weight: "bold" },
          },
        },
        tooltip: {
          callbacks: {
            label: (context) => `${context.dataset.label}: ${context.parsed.y}%`,
          },
        },
      },
      scales: {
        y: {
          beginAtZero: true,
          max: 100,
          ticks: {
            stepSize: 25,
            callback: (val) => `${val}%`,
            font: { size: 11 },
          },
          grid: { color: "#e2e8f0" },
        },
        x: {
          ticks: { font: { size: 10 } },
          grid: { display: false },
        },
      },
    },
  });
}

function renderPersonAnalyticsList(containerId, member, todayKey, isPartner) {
  const container = document.getElementById(containerId);
  const habits = member.habits || [];

  if (habits.length === 0) {
    container.innerHTML = `<p class="form-hint">${isPartner ? "相手の目標はまだ登録されていません。" : "自分の目標がまだ登録されていません。"}</p>`;
    return;
  }

  const weekStart = getWeekStartKey(todayKey);
  const weekEnd = addDays(weekStart, 6);
  const monthInfo = getMonthRange(todayKey);
  const partnerFillClass = isPartner ? "is-partner" : "";

  container.innerHTML = habits
    .map((habit) => {
      if (habit.period === "daily") {
        const weekDone = countChecksInRange(member, habit.id, weekStart, weekEnd);
        const monthDone = countChecksInRange(member, habit.id, monthInfo.startKey, monthInfo.endKey);
        const weekRate = Math.round((weekDone / 7) * 100);
        return `
          <div class="analytics-item">
            <div class="analytics-item-top">
              <span class="analytics-item-name">${escapeHtml(habit.name)}</span>
              <span class="badge badge-daily">毎日</span>
            </div>
            <div class="progress-track small" aria-hidden="true">
              <div class="progress-fill ${partnerFillClass} ${weekDone >= 7 ? "is-complete" : ""}" style="width: ${weekRate}%"></div>
            </div>
            <div class="analytics-item-stats">
              <span>今週 ${weekDone}/7日（今月 ${monthDone}/${monthInfo.daysInMonth}日）</span>
              <span class="analytics-rate">${weekRate}%</span>
            </div>
          </div>
        `;
      }

      if (habit.period === "weekly") {
        const done = countChecksInRange(member, habit.id, weekStart, weekEnd);
        const target = Math.max(1, Number(habit.targetCount) || 1);
        const rate = Math.min(Math.round((done / target) * 100), 100);
        return `
          <div class="analytics-item">
            <div class="analytics-item-top">
              <span class="analytics-item-name">${escapeHtml(habit.name)}</span>
              <span class="badge badge-weekly">週${target}回</span>
            </div>
            <div class="progress-track small" aria-hidden="true">
              <div class="progress-fill ${partnerFillClass} ${done >= target ? "is-complete" : ""}" style="width: ${rate}%"></div>
            </div>
            <div class="analytics-item-stats">
              <span>今週 ${done}/${target}回</span>
              <span class="analytics-rate">${rate}%</span>
            </div>
          </div>
        `;
      }

      const done = countChecksInRange(member, habit.id, monthInfo.startKey, monthInfo.endKey);
      const target = Math.max(1, Number(habit.targetCount) || 1);
      const rate = Math.min(Math.round((done / target) * 100), 100);
      return `
        <div class="analytics-item">
          <div class="analytics-item-top">
            <span class="analytics-item-name">${escapeHtml(habit.name)}</span>
            <span class="badge badge-monthly">月${target}回</span>
          </div>
          <div class="progress-track small" aria-hidden="true">
            <div class="progress-fill ${partnerFillClass} ${done >= target ? "is-complete" : ""}" style="width: ${rate}%"></div>
          </div>
          <div class="analytics-item-stats">
            <span>今月 ${done}/${target}回</span>
            <span class="analytics-rate">${rate}%</span>
          </div>
        </div>
      `;
    })
    .join("");
}

// --- 描画・操作: 目標設定・管理タブ ---
function renderSyncSettingsUI() {
  const badge = document.getElementById("settingsSyncBadge");
  const detail = document.getElementById("settingsSyncDetail");

  if (state.syncStatus === "live") {
    badge.textContent = "Firebase 同期中";
    badge.className = "sync-status-badge is-live";
    detail.textContent = `Firebase Firestore と接続済みです。合言葉「${state.profile.roomId}」を共有した2人のスマホでリアルタイム同期します。`;
  } else if (state.syncStatus === "connecting") {
    badge.textContent = "接続中...";
    badge.className = "sync-status-badge";
    detail.textContent = "Firebase Firestore へ接続しています...";
  } else if (state.syncStatus === "error") {
    badge.textContent = "接続エラー";
    badge.className = "sync-status-badge is-error";
    detail.textContent = `Firebase 同期でエラーが発生しました: ${state.syncError}`;
  } else {
    badge.textContent = "デモモード";
    badge.className = "sync-status-badge is-demo";
    detail.textContent =
      "現在はデモモード（この端末内のみに保存）で動作中です。firebase-config.js に設定値を入力すると2人のスマホでリアルタイム同期します。";
  }

  const roleRadio = document.querySelector(`input[name="userRole"][value="${state.profile.role}"]`);
  if (roleRadio) roleRadio.checked = true;

  const displayNameInput = document.getElementById("displayNameInput");
  if (document.activeElement !== displayNameInput) {
    displayNameInput.value = getMemberDisplayName(getMyRole());
  }

  const roomIdInput = document.getElementById("roomIdInput");
  if (document.activeElement !== roomIdInput) {
    roomIdInput.value = state.profile.roomId;
  }
}

function renderManageTab() {
  renderSyncSettingsUI();

  const myRole = getMyRole();
  const myMember = getMember(myRole);
  const myName = getMemberDisplayName(myRole);
  const habits = myMember.habits || [];

  document.getElementById("manageListHeading").textContent = `${myName} の目標一覧`;
  document.getElementById("manageHabitCount").textContent = `${habits.length}件`;
  const listEl = document.getElementById("manageHabitList");

  if (habits.length === 0) {
    listEl.innerHTML = `<p class="form-hint">登録済みの目標はありません。上のフォームから追加してください。</p>`;
  } else {
    listEl.innerHTML = habits
      .map(
        (habit) => `
          <div class="manage-item" data-habit-id="${escapeHtml(habit.id)}">
            <div class="manage-item-info">
              <div class="manage-item-name">${escapeHtml(habit.name)}</div>
              <div class="manage-item-badges">
                <span class="badge ${getPeriodBadgeClass(habit)}">${escapeHtml(getPeriodBadgeText(habit))}</span>
                ${habit.isSample ? '<span class="badge badge-sample">サンプル</span>' : ""}
              </div>
            </div>
            <div class="manage-item-actions">
              <button type="button" class="btn btn-secondary btn-sm" data-action="edit-habit" data-habit-id="${escapeHtml(habit.id)}">編集</button>
              <button type="button" class="btn btn-ghost btn-sm" data-action="delete-habit" data-habit-id="${escapeHtml(habit.id)}">削除</button>
            </div>
          </div>
        `
      )
      .join("");
  }

  const sampleCount = habits.filter((h) => h.isSample).length;
  const deleteSamplesBtn = document.getElementById("deleteSamplesBtn");
  const sampleHint = document.getElementById("sampleStatusHint");
  deleteSamplesBtn.disabled = sampleCount === 0;
  if (sampleCount === 0) {
    deleteSamplesBtn.textContent = "サンプル目標は削除済みです";
    sampleHint.textContent = "現在、自分のサンプル目標は登録されていません。";
  } else {
    deleteSamplesBtn.textContent = `自分のサンプル目標を一括削除（${sampleCount}件）`;
    sampleHint.textContent = "自分の初期サンプル目標とダミー記録をまとめて削除できます。";
  }
}

function updateFormPeriodUI() {
  const period = document.querySelector('input[name="habitPeriod"]:checked').value;
  const countGroup = document.getElementById("targetCountGroup");
  const countInput = document.getElementById("targetCountInput");
  const countLabel = document.getElementById("targetCountLabel");
  const countUnit = document.getElementById("targetCountUnit");
  const countHint = document.getElementById("targetCountHint");
  const dailyHint = document.getElementById("dailyHint");

  if (period === "daily") {
    countGroup.hidden = true;
    dailyHint.hidden = false;
    return;
  }

  countGroup.hidden = false;
  dailyHint.hidden = true;

  if (period === "weekly") {
    countLabel.textContent = "目標回数（週あたり）";
    countUnit.textContent = "回 / 週";
    countHint.textContent = "1〜7回の範囲で指定できます（例：週3回）";
    countInput.min = "1";
    countInput.max = "7";
    const val = Number(countInput.value) || 3;
    countInput.value = String(Math.min(Math.max(val, 1), 7));
  } else {
    countLabel.textContent = "目標回数（月あたり）";
    countUnit.textContent = "回 / 月";
    countHint.textContent = "1〜31回の範囲で指定できます（例：月1回）";
    countInput.min = "1";
    countInput.max = "31";
    const val = Number(countInput.value) || 1;
    countInput.value = String(Math.min(Math.max(val, 1), 31));
  }
}

function resetHabitForm() {
  document.getElementById("editingHabitId").value = "";
  document.getElementById("habitNameInput").value = "";
  document.querySelector('input[name="habitPeriod"][value="daily"]').checked = true;
  document.getElementById("targetCountInput").value = "3";
  document.getElementById("formHeading").textContent = "自分の新しい目標を追加";
  document.getElementById("submitHabitBtn").textContent = "目標を追加する";
  document.getElementById("cancelEditBtn").hidden = true;
  updateFormPeriodUI();
}

function startEditHabit(habitId) {
  const myMember = getMember(getMyRole());
  const habit = myMember.habits.find((h) => h.id === habitId);
  if (!habit) return;

  document.getElementById("editingHabitId").value = habit.id;
  document.getElementById("habitNameInput").value = habit.name;
  const radio = document.querySelector(`input[name="habitPeriod"][value="${habit.period}"]`);
  if (radio) radio.checked = true;
  document.getElementById("targetCountInput").value = String(habit.targetCount || 1);
  updateFormPeriodUI();

  document.getElementById("formHeading").textContent = "自分の目標を編集";
  document.getElementById("submitHabitBtn").textContent = "変更を保存する";
  document.getElementById("cancelEditBtn").hidden = false;

  document.getElementById("formHeading").scrollIntoView({ behavior: "smooth", block: "center" });
  document.getElementById("habitNameInput").focus();
}

async function deleteHabit(habitId) {
  const myMember = getMember(getMyRole());
  const habit = myMember.habits.find((h) => h.id === habitId);
  if (!habit) return;

  const ok = await openConfirmModal({
    title: "目標を削除",
    message: `「${habit.name}」を削除しますか？\nこの目標の達成記録もあわせて整理されます。`,
    confirmText: "削除する",
  });
  if (!ok) return;

  myMember.habits = myMember.habits.filter((h) => h.id !== habitId);
  for (const [dateKey, ids] of Object.entries(myMember.records)) {
    const filtered = ids.filter((id) => id !== habitId);
    if (filtered.length === 0) {
      delete myMember.records[dateKey];
    } else {
      myMember.records[dateKey] = filtered;
    }
  }

  if (document.getElementById("editingHabitId").value === habitId) {
    resetHabitForm();
  }

  renderManageTab();
  await persistMyMemberData();
  showToast(`「${habit.name}」を削除しました`);
}

async function deleteAllSamples() {
  const myMember = getMember(getMyRole());
  const sampleIds = new Set(myMember.habits.filter((h) => h.isSample).map((h) => h.id));
  if (sampleIds.size === 0) return;

  const ok = await openConfirmModal({
    title: "サンプル目標を一括削除",
    message: `自分の初期サンプル目標（${sampleIds.size}件）と関連するダミー記録を削除しますか？\nご自身で追加した目標は残ります。`,
    confirmText: "一括削除する",
  });
  if (!ok) return;

  myMember.habits = myMember.habits.filter((h) => !h.isSample);
  for (const [dateKey, ids] of Object.entries(myMember.records)) {
    const filtered = ids.filter((id) => !sampleIds.has(id));
    if (filtered.length === 0) {
      delete myMember.records[dateKey];
    } else {
      myMember.records[dateKey] = filtered;
    }
  }

  resetHabitForm();
  renderManageTab();
  await persistMyMemberData();
  showToast("サンプルデータを削除しました");
}

function exportJson() {
  const myRole = getMyRole();
  const myMember = getMember(myRole);
  const payload = {
    version: 2,
    exportedAt: new Date().toISOString(),
    role: myRole,
    displayName: myMember.displayName,
    habits: myMember.habits,
    records: myMember.records,
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `habit-tracker-${myRole}-${getTodayKey()}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  showToast("バックアップファイルを書き出しました");
}

function isValidImportData(data) {
  if (!data || typeof data !== "object") return false;
  if (!Array.isArray(data.habits) || !data.records || typeof data.records !== "object") {
    return false;
  }
  const validPeriods = new Set(["daily", "weekly", "monthly"]);
  return data.habits.every(
    (h) =>
      h &&
      typeof h.id === "string" &&
      typeof h.name === "string" &&
      h.name.trim().length > 0 &&
      validPeriods.has(h.period)
  );
}

async function importJsonFile(file) {
  if (!file) return;
  try {
    const text = await file.text();
    const parsed = JSON.parse(text);
    if (!isValidImportData(parsed)) {
      showToast("JSONの形式が正しくありません");
      return;
    }

    const myName = getMemberDisplayName(getMyRole());
    const ok = await openConfirmModal({
      title: "データを読み込み",
      message: `ファイル内の目標（${parsed.habits.length}件）で「${myName}」のデータを置き換えますか？`,
      confirmText: "読み込む",
      danger: false,
    });
    if (!ok) return;

    const myMember = getMember(getMyRole());
    myMember.habits = parsed.habits.map((h) => ({
      id: String(h.id),
      name: h.name.trim(),
      period: h.period,
      targetCount: h.period === "daily" ? 1 : Math.max(1, Number(h.targetCount) || 1),
      isSample: Boolean(h.isSample),
      createdAt: h.createdAt || getTodayKey(),
    }));

    const cleanRecords = {};
    for (const [dateKey, ids] of Object.entries(parsed.records)) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(dateKey) && Array.isArray(ids)) {
        cleanRecords[dateKey] = ids.map(String);
      }
    }
    myMember.records = cleanRecords;

    resetHabitForm();
    renderManageTab();
    await persistMyMemberData();
    showToast("バックアップを読み込みました");
  } catch {
    showToast("ファイルの読み込みに失敗しました");
  }
}

// --- 共有設定操作 ---
async function handleRoleChange(nextRole) {
  if (nextRole !== "userA" && nextRole !== "userB") return;
  if (nextRole === state.profile.role) return;

  state.profile.role = nextRole;
  saveProfile();
  resetHabitForm();

  if (state.syncMode === "firebase") {
    subscribeFirebaseRoom(state.profile.roomId);
  } else {
    renderAll();
  }

  const label = nextRole === "userA" ? "ユーザーA" : "ユーザーB";
  showToast(`あなたの担当を「${label}」に切り替えました`);
}

async function handleSaveDisplayName() {
  const input = document.getElementById("displayNameInput");
  const nextName = input.value.trim();
  if (!nextName) {
    showToast("表示名を入力してください");
    input.focus();
    return;
  }

  const myRole = getMyRole();
  state.profile.displayNames[myRole] = nextName;
  saveProfile();

  const myMember = getMember(myRole);
  myMember.displayName = nextName;

  renderHeader();
  renderManageTab();
  await persistMyMemberData();
  showToast(`表示名を「${nextName}」に更新しました`);
}

function handleApplyRoomId() {
  const input = document.getElementById("roomIdInput");
  const nextRoomId = sanitizeRoomId(input.value);
  if (!nextRoomId) {
    showToast("合言葉（ルームID）を入力してください");
    input.focus();
    return;
  }

  input.value = nextRoomId;
  state.profile.roomId = nextRoomId;
  saveProfile();
  resetHabitForm();

  if (state.syncMode === "firebase") {
    subscribeFirebaseRoom(nextRoomId);
  } else {
    connectDemoRoom(nextRoomId);
  }
  showToast(`合言葉「${nextRoomId}」に切り替えました`);
}

async function handleCopyRoomId() {
  const roomId = state.profile.roomId;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(roomId);
    } else {
      const input = document.getElementById("roomIdInput");
      input.select();
      document.execCommand("copy");
    }
    showToast(`合言葉「${roomId}」をコピーしました`);
  } catch {
    showToast(`合言葉: ${roomId}`);
  }
}

// --- イベント初期化 ---
function bindEvents() {
  // ヘッダー 自分/相手 切り替え
  document.getElementById("viewSelfBtn").addEventListener("click", () => setViewerMode("self"));
  document.getElementById("viewPartnerBtn").addEventListener("click", () => setViewerMode("partner"));

  // 下部タブ
  document.querySelectorAll(".nav-tab").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  // 日付ナビゲーション
  document.getElementById("prevDateBtn").addEventListener("click", () => {
    state.selectedDate = addDays(state.selectedDate, -1);
    renderTodayTab();
  });

  document.getElementById("nextDateBtn").addEventListener("click", () => {
    state.selectedDate = addDays(state.selectedDate, 1);
    renderTodayTab();
  });

  document.getElementById("jumpTodayBtn").addEventListener("click", () => {
    state.selectedDate = getTodayKey();
    renderTodayTab();
  });

  // 今日の記録: チェックボタン（自分の記録のみ変更可能）
  document.getElementById("todayHabitList").addEventListener("click", async (event) => {
    const btn = event.target.closest('[data-action="toggle-check"]');
    if (!btn || state.viewerMode !== "self") return;

    const habitId = btn.dataset.habitId;
    const checked = await toggleMyHabitCheck(habitId, state.selectedDate);
    const habit = getMember(getMyRole()).habits.find((h) => h.id === habitId);
    if (habit) {
      showToast(checked ? `「${habit.name}」を達成にしました！` : `「${habit.name}」のチェックを外しました`);
    }
  });

  // グラフ種類切り替え
  document.querySelectorAll(".toggle-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      state.chartType = chip.dataset.chartType;
      document.querySelectorAll(".toggle-chip").forEach((c) => {
        c.classList.toggle("active", c === chip);
      });
      renderAnalyticsTab();
    });
  });

  // 共有設定イベント
  document.querySelectorAll('input[name="userRole"]').forEach((radio) => {
    radio.addEventListener("change", () => handleRoleChange(radio.value));
  });
  document.getElementById("saveDisplayNameBtn").addEventListener("click", handleSaveDisplayName);
  document.getElementById("applyRoomIdBtn").addEventListener("click", handleApplyRoomId);
  document.getElementById("copyRoomIdBtn").addEventListener("click", handleCopyRoomId);

  // 期間タイプ選択 & 回数ステッパー
  document.querySelectorAll('input[name="habitPeriod"]').forEach((radio) => {
    radio.addEventListener("change", updateFormPeriodUI);
  });

  const stepCount = (delta) => {
    const input = document.getElementById("targetCountInput");
    const min = Number(input.min) || 1;
    const max = Number(input.max) || 31;
    const next = Math.min(Math.max((Number(input.value) || min) + delta, min), max);
    input.value = String(next);
  };

  document.getElementById("decreaseTargetBtn").addEventListener("click", () => stepCount(-1));
  document.getElementById("increaseTargetBtn").addEventListener("click", () => stepCount(1));

  // 目標追加・編集フォーム送信
  document.getElementById("habitForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const nameInput = document.getElementById("habitNameInput");
    const name = nameInput.value.trim();
    if (!name) {
      showToast("目標名を入力してください");
      nameInput.focus();
      return;
    }

    const period = document.querySelector('input[name="habitPeriod"]:checked').value;
    const countInput = document.getElementById("targetCountInput");
    const max = period === "weekly" ? 7 : period === "monthly" ? 31 : 1;
    const rawCount = Number(countInput.value) || 1;
    const targetCount = period === "daily" ? 1 : Math.min(Math.max(rawCount, 1), max);

    const myMember = getMember(getMyRole());
    const editingId = document.getElementById("editingHabitId").value;

    if (editingId) {
      const target = myMember.habits.find((h) => h.id === editingId);
      if (target) {
        target.name = name;
        target.period = period;
        target.targetCount = targetCount;
        target.isSample = false;
      }
      resetHabitForm();
      renderManageTab();
      await persistMyMemberData();
      showToast("目標を更新しました");
    } else {
      const newHabit = {
        id: `habit-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name,
        period,
        targetCount,
        isSample: false,
        createdAt: getTodayKey(),
      };
      myMember.habits.push(newHabit);
      resetHabitForm();
      renderManageTab();
      await persistMyMemberData();
      showToast(`「${name}」を追加しました`);
    }
  });

  document.getElementById("cancelEditBtn").addEventListener("click", resetHabitForm);

  // 目標一覧の編集・削除
  document.getElementById("manageHabitList").addEventListener("click", (event) => {
    const editBtn = event.target.closest('[data-action="edit-habit"]');
    if (editBtn) {
      startEditHabit(editBtn.dataset.habitId);
      return;
    }
    const delBtn = event.target.closest('[data-action="delete-habit"]');
    if (delBtn) {
      deleteHabit(delBtn.dataset.habitId);
    }
  });

  // バックアップ・サンプル削除
  document.getElementById("exportJsonBtn").addEventListener("click", exportJson);
  const fileInput = document.getElementById("importFileInput");
  document.getElementById("importJsonBtn").addEventListener("click", () => {
    fileInput.value = "";
    fileInput.click();
  });
  fileInput.addEventListener("change", () => {
    if (fileInput.files && fileInput.files[0]) {
      importJsonFile(fileInput.files[0]);
    }
  });
  document.getElementById("deleteSamplesBtn").addEventListener("click", deleteAllSamples);

  // 確認モーダル
  document.getElementById("modalCancelBtn").addEventListener("click", () => closeConfirmModal(false));
  document.getElementById("modalConfirmBtn").addEventListener("click", () => closeConfirmModal(true));
  document.getElementById("confirmModal").addEventListener("click", (event) => {
    if (event.target.id === "confirmModal") closeConfirmModal(false);
  });
}

function registerServiceWorker() {
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.protocol === "http:")) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("./sw.js").catch(() => {
        // ローカル確認時の登録エラーは無視して通常動作させる
      });
    });
  }
}

// --- アプリ起動 ---
document.addEventListener("DOMContentLoaded", () => {
  state.selectedDate = getTodayKey();
  loadProfile();
  bindEvents();
  updateFormPeriodUI();
  initSyncEngine();
  registerServiceWorker();
});

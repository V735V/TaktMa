const PHASES = {
  focus: { label: "Focus",       color: "var(--focus)" },
  short: { label: "Short break", color: "var(--short)" },
  long:  { label: "Long break",  color: "var(--long)"  },
};

const DEFAULTS = { focusMin: 25, shortMin: 5, longMin: 15, rounds: 4, autoStart: true, sound: true, theme: "system" };
const LIMITS = { focusMin: [1, 180], shortMin: [1, 60], longMin: [1, 90], rounds: [1, 12] };
const THEMES = ["system", "light", "dark"];
const SETTINGS_KEY = "pomoSettings";
const STATE_KEY = "pomoState";
const STALE_MS = 60 * 60000; // a running session that ended over an hour ago isn't resumed

const $ = id => document.getElementById(id);

let settings = loadSettings();

// ---------- timer state ----------
let phase = "focus";
let completedFocus = 0;   // focus sessions that ran to the end in this cycle (skips don't count)
let phaseTotal = phaseMs("focus"); // length of the current phase, fixed when the phase begins
let remainingMs = phaseTotal;
let endTime = null;       // planned end timestamp of the running phase; null = paused

// ---------- settings ----------
function clampSetting(key, value) {
  const [min, max] = LIMITS[key];
  const n = parseInt(value, 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : DEFAULTS[key];
}
function loadSettings() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}") || {}; } catch {}
  const s = { ...DEFAULTS };
  for (const key of Object.keys(LIMITS)) if (key in saved) s[key] = clampSetting(key, saved[key]);
  for (const key of ["autoStart", "sound"]) if (typeof saved[key] === "boolean") s[key] = saved[key];
  if (THEMES.includes(saved.theme)) s.theme = saved.theme;
  return s;
}
function saveSettings() {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch {}
}
function bindSettings() {
  for (const key of Object.keys(LIMITS)) {
    const input = $(key);
    [input.min, input.max] = LIMITS[key];
    input.value = settings[key];
    input.addEventListener("change", () => {
      settings[key] = clampSetting(key, input.value);
      input.value = settings[key];
      saveSettings();
      applySettingChange(key);
    });
  }
  for (const key of ["autoStart", "sound"]) {
    $(key).checked = settings[key];
    $(key).addEventListener("change", e => { settings[key] = e.target.checked; saveSettings(); });
  }
  for (const radio of document.querySelectorAll('input[name="theme"]')) {
    radio.checked = radio.value === settings.theme;
    radio.addEventListener("change", () => { settings.theme = radio.value; saveSettings(); applyTheme(); });
  }
}
// New durations take effect from the next phase, so a session in progress is never reset.
// The one exception: a phase that hasn't been started yet picks up its new length right away.
function applySettingChange(key) {
  if (key === "rounds") {
    completedFocus = Math.min(completedFocus, phase === "long" ? settings.rounds : settings.rounds - 1);
  } else {
    const untouched = endTime === null && remainingMs === phaseTotal;
    const forCurrentPhase = { focusMin: "focus", shortMin: "short", longMin: "long" }[key] === phase;
    if (untouched && forCurrentPhase) { phaseTotal = phaseMs(phase); remainingMs = phaseTotal; }
  }
  saveState();
  render();
}

// ---------- appearance ----------
// "system" follows the device's light/dark mode; "light" / "dark" force one.
const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");
function applyTheme() {
  const root = document.documentElement;
  if (settings.theme === "system") delete root.dataset.theme;
  else root.dataset.theme = settings.theme;
  const dark = settings.theme === "dark" || (settings.theme === "system" && darkQuery.matches);
  $("themeColor").content = dark ? "#000000" : "#f2f2f7"; // browser / mobile toolbar colour
}
darkQuery.addEventListener("change", applyTheme);

// ---------- saved session (survives refresh) ----------
function saveState() {
  try {
    localStorage.setItem(STATE_KEY, JSON.stringify({ phase, completedFocus, phaseTotal, remainingMs, endTime }));
  } catch {}
}
function restoreState() {
  let s;
  try { s = JSON.parse(localStorage.getItem(STATE_KEY) || "null"); } catch {}
  if (!s || !(s.phase in PHASES)) return;
  const maxTotal = LIMITS.focusMin[1] * 60000;
  const num = (v, min, max) => typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;
  if (!num(s.phaseTotal, 1, maxTotal) || !num(s.remainingMs, 0, s.phaseTotal)) return;
  if (!(s.endTime === null || num(s.endTime, 0, Infinity))) return;

  phase = s.phase;
  phaseTotal = s.phaseTotal;
  completedFocus = Number.isInteger(s.completedFocus)
    ? Math.min(Math.max(0, s.completedFocus), phase === "long" ? settings.rounds : settings.rounds - 1) : 0;
  if (s.endTime === null) {
    remainingMs = s.remainingMs;
  } else if (Date.now() - s.endTime > STALE_MS) {
    // Ended long ago (page closed overnight, say): move on one phase and wait for Start.
    remainingMs = 0;
    advancePhase(true);
    saveState();
  } else {
    // Running when the page closed: keep the same planned end (clamped in case the clock moved back).
    endTime = Math.min(s.endTime, Date.now() + phaseTotal);
    catchUp(Date.now(), false);
    if (endTime !== null) startTicking();
  }
}

// ---------- timer logic ----------
function phaseMs(p) {
  return (p === "focus" ? settings.focusMin : p === "short" ? settings.shortMin : settings.longMin) * 60000;
}
function nextPhase() {
  if (phase !== "focus") return "focus";
  return completedFocus + 1 >= settings.rounds ? "long" : "short";
}
// Move to the following phase. Only a focus session that ran to the end counts towards the long break.
function advancePhase(completed) {
  if (phase === "focus") {
    if (completed) completedFocus++;
    phase = completedFocus >= settings.rounds ? "long" : "short";
  } else {
    if (phase === "long") completedFocus = 0; // the cycle starts over after a long break
    phase = "focus";
  }
  phaseTotal = phaseMs(phase);
  remainingMs = phaseTotal;
}

// Finish every phase whose planned end has passed. The next phase starts from the planned end,
// not from "now", so a late tick (background tab, sleep, refresh) doesn't push the schedule back.
function catchUp(now, notify) {
  let finished = null;
  for (let guard = 0; endTime !== null && now >= endTime && guard < 1000; guard++) {
    const plannedEnd = endTime;
    finished = phase;
    advancePhase(true);
    endTime = settings.autoStart ? plannedEnd + phaseTotal : null;
  }
  if (finished === null) return false;
  if (endTime === null) stopTicking();
  saveState();
  if (notify) announce(finished, phase);
  return true;
}

function start() {
  if (endTime !== null) return;
  endTime = Date.now() + remainingMs;
  startTicking();
  saveState();
  render();
}
function pause() {
  if (endTime === null) return;
  remainingMs = Math.max(0, endTime - Date.now());
  endTime = null;
  stopTicking();
  saveState();
  render();
}
function reset() {
  endTime = null;
  stopTicking();
  phase = "focus"; completedFocus = 0;
  phaseTotal = phaseMs("focus"); remainingMs = phaseTotal;
  saveState();
  render();
}
function skip() {
  const wasRunning = endTime !== null;
  advancePhase(false);
  endTime = wasRunning ? Date.now() + phaseTotal : null;
  if (!wasRunning) stopTicking();
  saveState();
  render();
}

function tick() {
  if (endTime === null) return;
  const now = Date.now();
  catchUp(now, true);
  remainingMs = endTime === null ? remainingMs : Math.max(0, endTime - now);
  render();
}

// ---------- tick source ----------
// A Web Worker drives the ticks: Chrome throttles timers in a hidden tab to about once a minute,
// but not timers inside a dedicated worker. Falls back to a normal interval if a worker can't start.
let worker = null, intervalId = null, ticking = false;
try {
  const src = "let id;onmessage=e=>{clearInterval(id);if(e.data==='start')id=setInterval(()=>postMessage(0),250);};";
  worker = new Worker(URL.createObjectURL(new Blob([src], { type: "text/javascript" })));
  worker.onmessage = tick;
  worker.onerror = () => { worker = null; if (ticking) { ticking = false; startTicking(); } };
} catch { worker = null; }

function startTicking() {
  if (ticking) return;
  ticking = true;
  if (worker) worker.postMessage("start");
  else intervalId = setInterval(tick, 250);
}
function stopTicking() {
  ticking = false;
  if (worker) worker.postMessage("stop");
  clearInterval(intervalId);
}
// Catch up straight away when the tab comes back into view.
document.addEventListener("visibilitychange", () => { if (!document.hidden) tick(); });

// ---------- notifications ----------
// Chrome on Android only allows notifications sent through a service worker, so register one
// (needs https or localhost) and fall back to the page-level Notification API elsewhere.
let notifyError = null;
const swRegistered = "serviceWorker" in navigator && window.isSecureContext
  ? navigator.serviceWorker.register("sw.js").then(() => true, () => false)
  : Promise.resolve(false);

// The active service worker registration, or null (none supported, e.g. opened as a local file).
async function serviceWorkerRegistration() {
  if (!(await swRegistered)) return null;
  const timeout = new Promise(resolve => setTimeout(() => resolve(null), 3000));
  return Promise.race([navigator.serviceWorker.ready, timeout]);
}

async function showNotification(title, body) {
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  const options = { body, tag: "taktma", renotify: true };
  try {
    const reg = await serviceWorkerRegistration();
    if (reg) await reg.showNotification(title, options);
    else new Notification(title, options);
    notifyError = null;
  } catch (err) {
    notifyError = (err && err.message) || String(err);
  }
  updateNotice();
}

function announce(finished, upcoming) {
  const mins = Math.round(phaseTotal / 60000);
  const running = endTime !== null;
  let title, body;
  if (finished === "focus") {
    title = "Focus session over 🎉";
    body = running ? `${PHASES[upcoming].label} started: ${mins} min.`
                   : `${PHASES[upcoming].label} next: ${mins} min. Press Start when ready.`;
  } else {
    title = "Break over ⏰";
    body = running ? `Focus session started: ${mins} min.`
                   : `Next focus session: ${mins} min. Press Start when ready.`;
  }
  showNotification(title, body);
  if (settings.sound) beep();
}

function beep() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    [0, 0.25, 0.5].forEach(t => {
      const osc = ctx.createOscillator(), gain = ctx.createGain();
      osc.frequency.value = 880;
      gain.gain.setValueAtTime(0.0001, ctx.currentTime + t);
      gain.gain.exponentialRampToValueAtTime(0.3, ctx.currentTime + t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + t + 0.2);
      osc.connect(gain).connect(ctx.destination);
      osc.start(ctx.currentTime + t); osc.stop(ctx.currentTime + t + 0.22);
    });
  } catch {}
}

function requestPermission() {
  Notification.requestPermission().then(result => {
    // Send a confirmation straight away, so a browser that rejects notifications shows its error now.
    if (result === "granted") showNotification("Notifications are on", "Taktma will let you know when each session ends.");
    updateNotice();
  });
}

function updateNotice() {
  const n = $("notice");
  if (!("Notification" in window)) {
    n.textContent = "This browser doesn't support desktop notifications.";
  } else if (Notification.permission === "default") {
    n.innerHTML = 'Desktop notifications are off.<button id="permBtn">Turn On</button>';
    $("permBtn").onclick = requestPermission;
  } else if (Notification.permission === "denied") {
    n.textContent = "Notifications are blocked. Allow them in your browser's site settings.";
  } else if (notifyError) {
    n.textContent = `Notifications are allowed, but this browser couldn't show one (${notifyError}).`;
  } else {
    n.textContent = "Desktop notifications on ✓";
  }
}

// ---------- UI ----------
function fmt(ms) {
  const s = Math.ceil(ms / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}
function render() {
  const p = PHASES[phase];
  const running = endTime !== null;
  document.documentElement.style.setProperty("--accent", p.color);
  $("phase").textContent = p.label;
  $("phase").style.color = p.color;
  $("time").textContent = fmt(remainingMs);
  const ring = $("progress"), circ = 2 * Math.PI * ring.r.baseVal.value;
  const left = Math.min(1, Math.max(0, remainingMs / phaseTotal));
  ring.style.strokeDasharray = circ;
  ring.style.strokeDashoffset = circ * (1 - left);
  $("next").textContent = "Next: " + PHASES[nextPhase()].label.toLowerCase();
  $("startBtn").textContent = running ? "Pause" : "Start";
  document.title = `${fmt(remainingMs)} · ${p.label}`;

  $("dots").innerHTML = Array.from({ length: settings.rounds }, (_, i) =>
    `<div class="dot ${i < completedFocus ? "done" : ""}"></div>`).join("");
}

$("startBtn").onclick = () => {
  if ("Notification" in window && Notification.permission === "default") requestPermission();
  endTime === null ? start() : pause();
};
$("resetBtn").onclick = reset;
$("skipBtn").onclick = skip;

// Space starts/pauses, except when focus is on something Space already operates
// (buttons, links, the Settings toggle, form fields).
const SPACE_OWNERS = ["INPUT", "TEXTAREA", "SELECT", "BUTTON", "A", "SUMMARY"];
document.addEventListener("keydown", e => {
  if (e.code !== "Space" || e.repeat) return;
  if (SPACE_OWNERS.includes(e.target.tagName) || e.target.isContentEditable) return;
  e.preventDefault();
  $("startBtn").click();
});

bindSettings();
applyTheme();
restoreState();
updateNotice();
render();

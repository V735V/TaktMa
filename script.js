const PHASES = {
  focus: { label: "Focus",       color: "var(--focus)" },
  short: { label: "Short break", color: "var(--short)" },
  long:  { label: "Long break",  color: "var(--long)"  },
};

const DEFAULTS = { focusMin: 25, shortMin: 5, longMin: 15, rounds: 4, autoStart: true, sound: true, theme: "system" };
const THEMES = ["system", "light", "dark"];
let settings = loadSettings();

let phase = "focus";
let completedFocus = 0;          // focus sessions finished in the current cycle
let remainingMs = settings.focusMin * 60000;
let endTime = null;              // timestamp when the running phase ends; null = paused
let tickId = null;

const $ = id => document.getElementById(id);

// ---------- settings ----------
function loadSettings() {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem("pomoSettings") || "{}") };
  } catch { return { ...DEFAULTS }; }
}
function saveSettings() {
  try { localStorage.setItem("pomoSettings", JSON.stringify(settings)); } catch {}
}
function bindSettings() {
  for (const key of ["focusMin", "shortMin", "longMin", "rounds"]) {
    $(key).value = settings[key];
    $(key).addEventListener("change", e => {
      const v = Math.max(1, parseInt(e.target.value) || DEFAULTS[key]);
      settings[key] = v; e.target.value = v; saveSettings();
      if (endTime === null) { remainingMs = phaseMs(phase); render(); } // apply if not running
    });
  }
  for (const key of ["autoStart", "sound"]) {
    $(key).checked = settings[key];
    $(key).addEventListener("change", e => { settings[key] = e.target.checked; saveSettings(); });
  }
  if (!THEMES.includes(settings.theme)) settings.theme = DEFAULTS.theme;
  for (const radio of document.querySelectorAll('input[name="theme"]')) {
    radio.checked = radio.value === settings.theme;
    radio.addEventListener("change", () => { settings.theme = radio.value; saveSettings(); applyTheme(); });
  }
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

// ---------- timer logic ----------
function phaseMs(p) {
  return (p === "focus" ? settings.focusMin : p === "short" ? settings.shortMin : settings.longMin) * 60000;
}
function nextPhase() {
  if (phase !== "focus") return "focus";
  return (completedFocus + 1) % settings.rounds === 0 ? "long" : "short";
}

function start() {
  if (endTime !== null) return;
  endTime = Date.now() + remainingMs;
  tickId = setInterval(tick, 250);
  render();
}
function pause() {
  if (endTime === null) return;
  remainingMs = Math.max(0, endTime - Date.now());
  endTime = null;
  clearInterval(tickId);
  render();
}
function reset() {
  pause();
  phase = "focus"; completedFocus = 0;
  remainingMs = phaseMs("focus");
  render();
}

function tick() {
  // Uses real clock time, so it stays accurate even if the browser throttles a background tab.
  remainingMs = Math.max(0, endTime - Date.now());
  if (remainingMs <= 0) finishPhase(true);
  else render();
}

function finishPhase(naturally) {
  clearInterval(tickId);
  endTime = null;

  const finished = phase;
  const upcoming = nextPhase();
  if (finished === "focus") completedFocus = (completedFocus + 1) % settings.rounds;

  phase = upcoming;
  remainingMs = phaseMs(upcoming);

  if (naturally) announce(finished, upcoming);
  if (naturally && settings.autoStart) start(); else render();
}

// ---------- notifications ----------
function announce(finished, upcoming) {
  const mins = Math.round(phaseMs(upcoming) / 60000);
  let title, body;
  if (finished === "focus") {
    title = "Focus session over 🎉";
    body = `${PHASES[upcoming].label} started — ${mins} min.` +
           (settings.autoStart ? "" : " Press Start when ready.");
  } else {
    title = "Break over ⏰";
    body = `Next focus session: ${mins} min.` +
           (settings.autoStart ? " It has started." : " Press Start when ready.");
  }

  if ("Notification" in window && Notification.permission === "granted") {
    try { new Notification(title, { body, tag: "pomodoro", requireInteraction: false }); } catch {}
  }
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

function updateNotice() {
  const n = $("notice");
  if (!("Notification" in window)) {
    n.textContent = "This browser doesn't support desktop notifications.";
  } else if (Notification.permission === "default") {
    n.innerHTML = 'Desktop notifications are off.<button id="permBtn">Turn On</button>';
    $("permBtn").onclick = () => Notification.requestPermission().then(updateNotice);
  } else if (Notification.permission === "denied") {
    n.textContent = "Notifications are blocked — allow them in your browser's site settings.";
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
  ring.style.strokeDasharray = circ;
  ring.style.strokeDashoffset = circ * (1 - remainingMs / phaseMs(phase));
  $("next").textContent = "Next: " + PHASES[nextPhase()].label.toLowerCase();
  $("startBtn").textContent = running ? "Pause" : "Start";
  document.title = `${fmt(remainingMs)} · ${p.label}`;

  $("dots").innerHTML = Array.from({ length: settings.rounds }, (_, i) =>
    `<div class="dot ${i < completedFocus ? "done" : ""}"></div>`).join("");
}

$("startBtn").onclick = () => {
  if ("Notification" in window && Notification.permission === "default") {
    Notification.requestPermission().then(updateNotice);
  }
  endTime === null ? start() : pause();
};
$("resetBtn").onclick = reset;
$("skipBtn").onclick = () => { const wasRunning = endTime !== null; finishPhase(false); if (wasRunning) start(); };

document.addEventListener("keydown", e => {
  if (e.code === "Space" && e.target.tagName !== "INPUT") { e.preventDefault(); $("startBtn").click(); }
});

bindSettings();
applyTheme();
updateNotice();
remainingMs = phaseMs("focus");
render();

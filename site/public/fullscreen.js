const root = document.documentElement;
const activeFullscreenElement = () => document.fullscreenElement || document.webkitFullscreenElement;
const requestFullscreen = root.requestFullscreen || root.webkitRequestFullscreen;
const exitFullscreen = document.exitFullscreen || document.webkitExitFullscreen;
const isTouch = window.matchMedia && window.matchMedia("(pointer: coarse)").matches;
const standalone = (window.matchMedia && (window.matchMedia("(display-mode: fullscreen)").matches || window.matchMedia("(display-mode: standalone)").matches)) || window.navigator.standalone === true;

if (standalone) root.classList.add("gn-standalone");

async function enterFullscreen() {
  if (!requestFullscreen || activeFullscreenElement()) return;
  try {
    const pending = requestFullscreen.call(root, { navigationUI: "hide" });
    if (pending && pending.then) await pending;
    if (screen.orientation && screen.orientation.lock) {
      try { await screen.orientation.lock("landscape"); } catch {}
    }
  } catch {}
}

function leaveFullscreen() {
  if (exitFullscreen && activeFullscreenElement()) {
    try { exitFullscreen.call(document); } catch {}
  }
}

let leftFullscreen = false;

function syncFullscreenClass() {
  const active = !!activeFullscreenElement();
  root.classList.toggle("gn-is-fs", active);
  const button = document.getElementById("gn-fs");
  if (button) button.setAttribute("aria-pressed", active ? "true" : "false");
}

function showFullscreenHelp() {
  let help = document.getElementById("gn-fs-help");
  if (!help) {
    help = document.createElement("div");
    help.id = "gn-fs-help";
    help.className = "gn-fs-help";
    help.setAttribute("role", "dialog");
    help.setAttribute("aria-modal", "true");
    const text = document.createElement("p");
    text.className = "gn-fs-help-text";
    text.textContent = "FULL SCREEN ON IPHONE: TAP SHARE, THEN ADD TO HOME SCREEN, AND OPEN THE NINJA FROM YOUR HOME SCREEN.";
    const close = document.createElement("button");
    close.type = "button";
    close.className = "gn-fs-help-close";
    close.textContent = "GOT IT";
    close.addEventListener("click", () => { help.classList.add("gn-fs-help--off"); });
    help.append(text, close);
    document.body.append(help);
  } else {
    help.classList.remove("gn-fs-help--off");
  }
}

function onFullscreenButtonClick(event) {
  const button = event.target && event.target.closest && event.target.closest("#gn-fs");
  if (!button) return;
  if (activeFullscreenElement()) {
    leftFullscreen = true;
    leaveFullscreen();
  } else if (requestFullscreen) {
    leftFullscreen = false;
    enterFullscreen();
  } else {
    showFullscreenHelp();
  }
}

function autoEnterFullscreenFromStage(event) {
  if (!isTouch || !requestFullscreen || activeFullscreenElement() || leftFullscreen) return;
  if (event.target && event.target.closest && event.target.closest("canvas")) enterFullscreen();
}

let wakeLock = null;

async function keepScreenAwake() {
  if (wakeLock || !("wakeLock" in navigator) || document.visibilityState !== "visible") return;
  try {
    wakeLock = await navigator.wakeLock.request("screen");
    wakeLock.addEventListener("release", () => { wakeLock = null; });
  } catch {}
}

function blockIosPinchZoom(event) {
  event.preventDefault();
}

document.addEventListener("click", onFullscreenButtonClick);
document.addEventListener("fullscreenchange", syncFullscreenClass);
document.addEventListener("pointerdown", autoEnterFullscreenFromStage, { capture: true });
document.addEventListener("pointerdown", () => { keepScreenAwake(); }, { capture: true });
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") wakeLock = null;
});
document.addEventListener("gesturestart", blockIosPinchZoom, { passive: false });
document.addEventListener("gesturechange", blockIosPinchZoom, { passive: false });

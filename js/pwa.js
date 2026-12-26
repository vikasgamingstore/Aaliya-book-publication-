// ============================================================
// PWA: service worker, install prompt, device notifications
// ============================================================

// ---------- Service worker ----------
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/service-worker.js").catch(err => {
      console.warn("Service worker registration failed:", err.message);
    });
  });
}

// ---------- Install prompt (Add to Home Screen) ----------
// The install card is NOT shown on the homepage. Customers see it on their dashboard (from the 2nd visit),
// and an "Install app" link in the footer lets anyone install the app whenever they want.
let deferredInstallPrompt = null;
const ON_DASHBOARD = /\/dashboard(\.html)?\/?$/.test(location.pathname);

let dashboardVisits = 0;
if (ON_DASHBOARD) {
  try {
    dashboardVisits = (parseInt(localStorage.getItem("abp-dash-visits") || "0", 10) || 0) + 1;
    localStorage.setItem("abp-dash-visits", String(dashboardVisits));
  } catch (e) { /* storage unavailable */ }
}

// Footer "Install app" links are hidden until the browser says the app can be installed.
function refreshInstallLinks() {
  document.querySelectorAll("[data-install-app]").forEach(el => {
    el.style.display = deferredInstallPrompt ? "" : "none";
  });
}
document.addEventListener("DOMContentLoaded", refreshInstallLinks);

async function runInstall() {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  await deferredInstallPrompt.userChoice;
  deferredInstallPrompt = null;
  refreshInstallLinks();
  document.getElementById("install-banner")?.remove();
}

document.addEventListener("click", e => {
  const link = e.target.closest("[data-install-link]");
  if (!link) return;
  e.preventDefault();
  runInstall();
});

window.addEventListener("beforeinstallprompt", e => {
  e.preventDefault();
  deferredInstallPrompt = e;
  refreshInstallLinks();
  if (ON_DASHBOARD && dashboardVisits >= 2) showInstallBanner();
});

function showInstallBanner() {
  if (document.getElementById("install-banner")) return;
  if (localStorage.getItem("abp-install-dismissed") === "1") return;

  const banner = document.createElement("div");
  banner.id = "install-banner";
  banner.className = "install-banner";
  banner.innerHTML = `
    <img src="/icons/icon-192.png" alt="" width="40" height="40">
    <div class="install-text">
      <strong>Install app</strong>
      <span>Works like an app</span>
    </div>
    <button class="btn btn-brass btn-sm" id="install-yes">Install</button>
    <button class="install-close" id="install-no" aria-label="Close">&times;</button>
  `;
  document.body.appendChild(banner);

  document.getElementById("install-yes").addEventListener("click", runInstall);

  document.getElementById("install-no").addEventListener("click", () => {
    localStorage.setItem("abp-install-dismissed", "1");
    banner.remove();
  });
}

window.addEventListener("appinstalled", () => {
  deferredInstallPrompt = null;
  refreshInstallLinks();
  document.getElementById("install-banner")?.remove();
});

// ---------- Device notifications for new updates ----------
async function enableDeviceNotifications() {
  if (!("Notification" in window)) {
    alert("Your browser does not support notifications.");
    return false;
  }
  const permission = await Notification.requestPermission();
  if (permission === "granted") {
    localStorage.setItem("abp-notifications", "on");
    new Notification("Aaliya Book Publication", {
      body: "Notifications on ho gaye — ab project updates orhan milenge.",
      icon: "/icons/icon-192.png",
    });
    return true;
  }
  return false;
}

function notificationsEnabled() {
  return "Notification" in window
    && Notification.permission === "granted"
    && localStorage.getItem("abp-notifications") === "on";
}

// Show a device notification for unread items the user hasn't been alerted about yet
function showDeviceNotification(notification) {
  if (!notificationsEnabled()) return;
  const seenKey = "abp-notified-" + notification.id;
  if (localStorage.getItem(seenKey)) return;

  try {
    new Notification("Aaliya Book Publication", {
      body: notification.message,
      icon: "/icons/icon-192.png",
      tag: notification.id,
    });
    localStorage.setItem(seenKey, "1");
  } catch (err) {
    console.warn("Notification failed:", err.message);
  }
}

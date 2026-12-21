// URL policy for tabs the extension is allowed to attach chrome.debugger to.
//
// Only ordinary web pages and about:blank are controllable. Browser internals,
// extension pages, DevTools, view-source/file/data URLs and the Chrome Web Store
// are rejected before chrome.debugger.attach is attempted.

const BLOCKED_CHROME_WEBSTORE_HOSTS = new Set(["chromewebstore.google.com"]);

function normalizedHost(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

export function isAllowedTabUrl(url) {
  if (typeof url !== "string") return false;
  const value = url.trim();
  if (!value) return false;
  if (value === "about:blank") return true;

  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;

  const host = normalizedHost(value);
  if (BLOCKED_CHROME_WEBSTORE_HOSTS.has(host)) return false;
  if (host === "chrome.google.com" && parsed.pathname.toLowerCase().startsWith("/webstore")) {
    return false;
  }
  return true;
}

export function isRestrictedTabUrl(url) {
  return !isAllowedTabUrl(url);
}

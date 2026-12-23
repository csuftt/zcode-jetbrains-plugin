import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifestPath = path.join(root, "manifest.json");
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));

test("manifest is MV3 with the official stable-key placeholder and minimal permissions", () => {
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.key, "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA0/YHnQ+v6iLr+PmM13Fyt1090NsMpBIDsxEzxOS1YTylpl8r1jRIb6ZPfFfCVVjBDRAlJvccPuIyOd0oaeDXmRpxhjON8/q2XkZt3yTGKt+WNomrB7J8tkc2k+KBKCmB+kFATfq1FdarhbFp2WW9cUgkk9fySQ5q+K4kSteKbnyA/y/49lW5V7QyDMxz2marfVlpKnGPZPhvKMVZ/jFGKBlrFYkMPiD1lh9fNmEucAEtv3TG/k2oDe+7XjbtN1zVKjY5qgxPoxm+qMnQi7Xc+v2vX+TPC/RA83PsqulxtlW5yvn3Ne3jPhaS8qrXlj1Q97X9/jQ1Un7lK4FUDdcvIwIDAQAB");
  assert.equal(manifest.minimum_chrome_version, "125");
  assert.equal(manifest.default_locale, "en");
  assert.deepEqual(manifest.permissions, ["debugger", "tabs", "tabGroups", "storage", "alarms"]);
  assert.deepEqual(manifest.host_permissions, ["http://127.0.0.1/*"]);
  assert.deepEqual(manifest.background, {
    service_worker: "service-worker.js",
    type: "module",
  });
  assert.equal(manifest.action.default_popup, "popup.html");
  assert.equal(manifest.content_scripts, undefined);
  assert.equal(manifest.nativeMessaging, undefined);
  assert.equal(manifest.externally_connectable, undefined);
  assert.equal(manifest.web_accessible_resources, undefined);
});

test("manifest declares only loopback host access", () => {
  for (const permission of manifest.permissions) {
    assert.doesNotMatch(permission, /<all_urls>|\*:\/\//);
  }
  for (const host of manifest.host_permissions) {
    assert.match(host, /^http:\/\/127\.0\.0\.1\//);
  }
});

test("all manifest source files and icons exist", () => {
  const requiredFiles = [
    manifest.background.service_worker,
    manifest.action.default_popup,
    "popup.js",
    "popup.css",
    "lib/worker.js",
    "lib/protocol.js",
    "lib/url-policy.js",
    "_locales/en/messages.json",
    "_locales/zh_CN/messages.json",
  ];
  for (const file of requiredFiles) {
    assert.ok(fs.existsSync(path.join(root, file)), `missing ${file}`);
  }

  const iconPaths = [
    ...Object.values(manifest.icons ?? {}),
    ...Object.values(manifest.action.default_icon ?? {}),
  ];
  assert.ok(iconPaths.length >= 6);
  for (const icon of iconPaths) {
    const file = path.join(root, icon);
    assert.ok(fs.existsSync(file), `missing ${icon}`);
    const bytes = fs.readFileSync(file);
    assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  }
});

test("localized extension name and description exist for all declared locales", () => {
  for (const locale of ["en", "zh_CN"]) {
    const messages = JSON.parse(
      fs.readFileSync(path.join(root, "_locales", locale, "messages.json"), "utf8"),
    );
    for (const key of [
      "extensionName",
      "extensionDescription",
      "popupTitle",
      "statusConnected",
      "statusDisconnected",
      "statusConnecting",
      "controlledTabs",
      "popupHint",
      "reconnect",
    ]) {
      assert.equal(typeof messages[key]?.message, "string", `${locale}.${key}`);
      assert.ok(messages[key].message.length > 0, `${locale}.${key}`);
    }
  }
});

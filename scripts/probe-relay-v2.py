# -*- coding: utf-8 -*-
"""diag-remote-v2-probe.py — 手机远程 relay V2 协议直连探针。

背景（2026-12-14）：官方客户端 4.2.0 起手机远程切 V2——旧 WS 端点
wss://zcode.z.ai/ws 已下线（404），新面为：
  POST /api/v1/remote/device         注册 {device_mid} → deviceSid（Bearer JWT）
  POST /api/v1/remote/token          换短时设备 token（Bearer JWT）
  WS   /api/v1/remote/ws2?token=&mid=  握手后发 auth_init{device_sid, meta}

本探针验证：CLI credentials.json 的 oauth access token 解密后能否直接作
Bearer 调 remote API（决定插件 V2 适配的 JWT 来源，只读探测不发注册）。

用法：
  python diag-remote-v2-probe.py                 # 默认探测 GET 设备列表
  python diag-remote-v2-probe.py --origin URL    # 换源
解密逻辑与 protocol-client CredentialCipher（官方 credential-security 包复刻）同源：
v2 os 档 key 存 Windows 凭据管理器，target = sha256hex(凭证文件路径) + ".ZCode Credential
Encryption"，blob = 43 字符 base64url 密码的 UTF-16LE；AES-256-GCM iv.tag.ct base64url。
"""
import argparse
import base64
import hashlib
import json
import os
import subprocess
import sys

os.environ.setdefault("PYTHONUTF8", "1")

SERVICE = "ZCode Credential Encryption"


def sha256_hex(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def read_credential_blob(target: str) -> bytes:
    """PowerShell P/Invoke CredReadW 读凭据管理器 blob（对齐插件实现）。"""
    script = r"""
$t = '__TARGET__'
$sig = @"
using System;using System.Runtime.InteropServices;
public class ZCodeCredReader {
  [DllImport("advapi32.dll", EntryPoint="CredReadW", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern bool CredReadNative(string target, int type, int flags, out IntPtr credPtr);
  [DllImport("advapi32.dll")] static extern void CredFree(IntPtr cred);
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  struct CREDENTIAL { public int Flags; public int Type; public string TargetName; public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten; public int CredentialBlobSize;
    public IntPtr CredentialBlob; public int Persist; public int AttributeCount; public IntPtr Attributes;
    public string TargetAlias; public string UserName; }
  public static byte[] Read(string target) {
    IntPtr p;
    if (!CredReadNative(target, 1, 0, out p)) throw new Exception("CredRead failed: " + Marshal.GetLastWin32Error());
    var c = (CREDENTIAL)Marshal.PtrToStructure(p, typeof(CREDENTIAL));
    var b = new byte[c.CredentialBlobSize];
    Marshal.Copy(c.CredentialBlob, b, 0, b.Length); CredFree(p); return b;
  }
}
"@
Add-Type -TypeDefinition $sig
[Convert]::ToBase64String([ZCodeCredReader]::Read($t))
""".replace("__TARGET__", target)
    encoded = base64.b64encode(script.encode("utf-16-le")).decode("ascii")
    out = subprocess.run(
        ["powershell", "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
        capture_output=True, timeout=20,
    )
    if out.returncode != 0:
        return b""
    return base64.b64decode(out.stdout.decode("ascii", "ignore").strip())


def os_key_candidates(cred_path: str) -> list:
    """凭证文件路径多形态 → (形态, 32字节key)；指纹校验定谳。"""
    keys = []
    seen = set()
    for cand in (
        cred_path,
        os.path.abspath(cred_path),
        os.path.abspath(cred_path).replace("\\", "/"),
    ):
        if cand in seen:
            continue
        seen.add(cand)
        user = sha256_hex(cand.encode("utf-8"))
        blob = read_credential_blob(f"{user}.{SERVICE}")
        if not blob:
            continue
        secret = blob.decode("utf-16-le")
        try:
            key = base64.urlsafe_b64decode(secret + "=" * ((4 - len(secret) % 4) % 4))
        except Exception:
            continue
        if len(key) == 32:
            keys.append((cand, key))
    return keys


def decrypt_v2(value: str, keys: list) -> str:
    """enc:v2:os:{fp}:{iv.tag.ct} → 明文；keys 里指纹匹配的生效。"""
    if not value.startswith("enc:v2:os:"):
        return value  # 非目标档原样返回（env 档本探针不处理）
    body = value[len("enc:v2:os:"):]
    fingerprint, payload = body.split(":", 1)
    for _, key in keys:
        if sha256_hex(key)[:24] != fingerprint:
            continue
        iv_b64, tag_b64, ct_b64 = payload.split(".")
        dec = lambda s: base64.urlsafe_b64decode(s + "=" * ((4 - len(s) % 4) % 4))
        from cryptography.hazmat.primitives.ciphers.aead import AESGCM
        return AESGCM(key).decrypt(dec(iv_b64), dec(ct_b64) + dec(tag_b64), None).decode("utf-8")
    raise RuntimeError(f"no matching os key for fingerprint {fingerprint}")


def http(method: str, url: str, token: str, body: dict | None = None):
    import urllib.request
    headers = {"Authorization": "Bearer " + token, "Content-Type": "application/json",
               "User-Agent": "zcode-idea-plugin-diag"}
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        r = urllib.request.urlopen(req, timeout=15)
        return r.status, r.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8", "replace")


def redact(text: str, limit=500) -> str:
    """响应体里可能带 token/密钥，长 base64/JWT 段打码后截断。"""
    import re
    text = re.sub(r"[A-Za-z0-9_\-]{40,}", "<redacted>", text)
    return text[:limit]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--cred", default=os.path.expanduser(r"~\.zcode\v2\credentials.json"))
    ap.add_argument("--origin", default="https://zcode.z.ai")
    args = ap.parse_args()

    cred_path = os.path.abspath(args.cred)
    print(f"cred file: {cred_path}")
    keys = os_key_candidates(cred_path)
    if keys:
        print(f"os keyring keys matched: {len(keys)} (path forms tried: {[os.path.basename(c) for c, _ in keys]})")
    else:
        print("os keyring keys matched: 0 — 凭据管理器条目没读到")
    if not keys:
        sys.exit(1)

    cred = json.load(open(cred_path, encoding="utf-8"))
    # 只看 oauth:* 候选（remote API 鉴权方为 Z.ai 账号体系）
    for name, value in cred.items():
        if not name.startswith("oauth:"):
            continue
        try:
            plain = decrypt_v2(value, keys)
        except Exception as e:
            print(f"  [{name}] decrypt failed: {e}")
            continue
        kind = "access_token" if "access_token" in name else ("other" if len(plain) < 2000 else "blob")
        print(f"  [{name}] decrypted ok (len={len(plain)}, kind={kind})")
        if kind != "access_token":
            continue
        for path, method, body in (
            ("/api/v1/remote/device", "GET", None),
        ):
            status, text = http(method, args.origin + path, plain, body)
            print(f"    {method} {path} -> {status}: {redact(text)}")

    print("done（只读探测：未注册设备、未申请 token）")


if __name__ == "__main__":
    main()

// @vitest-environment node
import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { catalogSignMessage } from "../src/shared/plugin-sign";
import {
  annotateCatalogSignatures,
  catalogSignatureBlocksInstall,
  evaluateCatalogSignature,
  parseEd25519PublicKey,
  parseSignatureBytes,
  resolveTrustRoots,
  verifyEd25519Detached,
} from "../src/main/plugin-sign";
import { installFromCatalogEntry } from "../src/main/plugin-catalog";
import { readPlugin } from "../src/main/plugins";

function writePlugin(dir: string, manifest: unknown): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "vca-plugin.json"), JSON.stringify(manifest));
  const skillDir = path.join(dir, "skills", "hello");
  fs.mkdirSync(skillDir, { recursive: true });
  fs.writeFileSync(path.join(skillDir, "SKILL.md"), "---\nname: hello\ndescription: \"d\"\n---\n");
}

describe("plugin Ed25519 sign helpers", () => {
  it("parseSignatureBytes 接受 base64 与 hex", () => {
    const { privateKey } = generateKeyPairSync("ed25519");
    const msg = Buffer.from(catalogSignMessage("a".repeat(64)), "utf8");
    const sig = sign(null, msg, privateKey);
    expect(parseSignatureBytes(sig.toString("base64"))?.equals(sig)).toBe(true);
    expect(parseSignatureBytes(sig.toString("hex"))?.equals(sig)).toBe(true);
    expect(parseSignatureBytes("not-a-sig")).toBeNull();
  });

  it("PEM / raw32 公钥可验签", () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const sha = "b".repeat(64);
    const msg = Buffer.from(catalogSignMessage(sha), "utf8");
    const sig = sign(null, msg, privateKey);
    const pem = publicKey.export({ type: "spki", format: "pem" }).toString();
    expect(verifyEd25519Detached(msg, sig, pem)).toBe(true);
    const raw32 = Buffer.from(publicKey.export({ type: "spki", format: "der" })).subarray(-32);
    expect(verifyEd25519Detached(msg, sig, raw32.toString("base64"))).toBe(true);
    expect(parseEd25519PublicKey("zzzz")).toBeNull();
  });

  it("evaluateCatalogSignature 状态机", () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const sha = "c".repeat(64);
    const msg = Buffer.from(catalogSignMessage(sha), "utf8");
    const sigB64 = sign(null, msg, privateKey).toString("base64");
    const pem = publicKey.export({ type: "spki", format: "pem" }).toString();

    expect(evaluateCatalogSignature({ sha256: sha }, [])).toBe("unsigned");
    expect(evaluateCatalogSignature({ sha256: sha, signature: sigB64 }, [])).toBe("unverified");
    expect(evaluateCatalogSignature({ sha256: sha, signature: sigB64 }, [pem])).toBe("verified");
    expect(evaluateCatalogSignature({ sha256: sha, signature: sigB64 }, ["d".repeat(64)])).toBe(
      "invalid",
    );
    expect(evaluateCatalogSignature({ sha256: "e".repeat(64), signature: sigB64 }, [pem])).toBe(
      "invalid",
    );
  });

  it("annotate + requireSigned 门闸", () => {
    const cat = annotateCatalogSignatures(
      {
        schemaVersion: 1,
        plugins: [
          {
            name: "u",
            version: "1.0.0",
            downloadUrl: "https://example.com/u.zip",
            sha256: "f".repeat(64),
          },
        ],
      },
      [],
    );
    expect(cat.plugins[0]?.signatureStatus).toBe("unsigned");
    expect(catalogSignatureBlocksInstall("unsigned", false)).toBe(false);
    expect(catalogSignatureBlocksInstall("unsigned", true)).toBe(true);
    expect(catalogSignatureBlocksInstall("verified", true)).toBe(false);
    expect(resolveTrustRoots(["  k1  ", "k1", "k2"])).toEqual(["k1", "k2"]);
  });
});

describe("catalog install with signature", () => {
  let tmp = "";
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vca-sig-"));
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("未签名默认可装；requireSigned 拒绝", async () => {
    const src = path.join(tmp, "pkg");
    writePlugin(src, { name: "sig-demo", version: "1.0.0", skills: ["skills/hello"] });
    const zipPath = path.join(tmp, "sig-demo.zip");
    execFileSync("zip", ["-qr", zipPath, "."], { cwd: src });
    const sha = createHash("sha256").update(fs.readFileSync(zipPath)).digest("hex");
    const entry = {
      name: "sig-demo",
      version: "1.0.0",
      downloadUrl: pathToFileURL(zipPath).href,
      sha256: sha,
    };

    const ok = await installFromCatalogEntry(entry, path.join(tmp, "ud1"));
    expect(ok).toMatchObject({ ok: true, name: "sig-demo", signatureStatus: "unsigned" });

    const blocked = await installFromCatalogEntry(entry, path.join(tmp, "ud2"), {
      requireSigned: true,
    });
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.error).toMatch(/需要已验证的 Ed25519/);
  });

  it("信任根验签通过后可在 requireSigned 下安装", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const pem = publicKey.export({ type: "spki", format: "pem" }).toString();
    const src = path.join(tmp, "pkg2");
    writePlugin(src, { name: "signed-demo", version: "1.0.0", skills: ["skills/hello"] });
    const zipPath = path.join(tmp, "signed.zip");
    execFileSync("zip", ["-qr", zipPath, "."], { cwd: src });
    const sha = createHash("sha256").update(fs.readFileSync(zipPath)).digest("hex");
    const sig = sign(null, Buffer.from(catalogSignMessage(sha), "utf8"), privateKey).toString(
      "base64",
    );

    const r = await installFromCatalogEntry(
      {
        name: "signed-demo",
        version: "1.0.0",
        downloadUrl: pathToFileURL(zipPath).href,
        sha256: sha,
        signature: sig,
      },
      path.join(tmp, "ud3"),
      { trustRoots: [pem], requireSigned: true },
    );
    expect(r).toMatchObject({ ok: true, name: "signed-demo", signatureStatus: "verified" });
    expect(readPlugin(path.join(tmp, "ud3", "plugins", "signed-demo"), true)?.name).toBe(
      "signed-demo",
    );
  });
});

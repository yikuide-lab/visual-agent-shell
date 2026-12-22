/** VAS Host ASP 总线：默认 in-process；external 为 TLS/TCP 长度前缀 ASP protobuf。 */

import { readFileSync } from "node:fs";
import {
  CollabBus,
  createInProcessAspBridge,
  createTcpFramedAspBridge,
  parseAspTcpEndpoint,
  type AspAuthOptions,
  type AspBridgeStatus,
  type AspTlsOptions,
  type TcpFramedAspBridge,
} from "./bus";
import type { CollabEnvelope, CollabPayload } from "./types";

let bus: CollabBus | undefined;
let bridgeMode: AspBridgeStatus["mode"] = "in-process";
let bridgeEndpoint: string | undefined;
let lastBridgeError: string | undefined;
let externalBridge: TcpFramedAspBridge | undefined;

function env(name: string): string | undefined {
  return process.env[`VAS_COLLAB_${name}`] ?? process.env[`DSH_COLLAB_${name}`];
}

function ensureBus(): CollabBus {
  if (!bus) bus = new CollabBus();
  return bus;
}

function readEnvTlsOptions(): AspTlsOptions | undefined {
  const caFile = env("ASP_TLS_CA");
  const certFile = env("ASP_TLS_CERT");
  const keyFile = env("ASP_TLS_KEY");
  const servername = env("ASP_TLS_SERVERNAME");
  const reject = env("ASP_TLS_REJECT_UNAUTHORIZED");
  const options: AspTlsOptions = {};
  let used = false;
  if (caFile) {
    options.ca = readFileSync(caFile);
    used = true;
  }
  if (certFile && keyFile) {
    options.cert = readFileSync(certFile);
    options.key = readFileSync(keyFile);
    used = true;
  }
  if (servername) {
    options.servername = servername;
    used = true;
  }
  if (reject === "0" || reject === "false") {
    options.rejectUnauthorized = false;
    used = true;
  }
  return used ? options : undefined;
}

function readEnvAuthOptions(): AspAuthOptions | undefined {
  const jid = env("ASP_JID")?.trim();
  const password = env("ASP_PASSWORD");
  if (!jid || password === undefined) return undefined;
  return { jid, password, mechanism: "PLAIN" };
}

function syncBridgeToBus(collabBus: CollabBus): void {
  if (bridgeMode === "in-process") {
    void externalBridge?.close();
    externalBridge = undefined;
    collabBus.setAspBridge(createInProcessAspBridge(collabBus));
    return;
  }
  if (bridgeMode === "disconnected") {
    void externalBridge?.close();
    externalBridge = undefined;
    collabBus.setAspBridge(undefined);
    return;
  }
  if (!bridgeEndpoint?.trim()) {
    collabBus.setAspBridge(undefined);
    return;
  }
  if (!externalBridge || externalBridge.endpoint !== bridgeEndpoint) {
    void externalBridge?.close();
    const parsed = parseAspTcpEndpoint(bridgeEndpoint);
    const envTls = readEnvTlsOptions();
    let tlsOption: boolean | AspTlsOptions = false;
    if (parsed.tls) {
      const rejectUnauthorized = !(env("ASP_TLS_REJECT_UNAUTHORIZED") === "0" || env("ASP_TLS_REJECT_UNAUTHORIZED") === "false");
      tlsOption = { ...(envTls ?? {}), rejectUnauthorized: envTls?.rejectUnauthorized ?? rejectUnauthorized };
    } else if (envTls) {
      tlsOption = envTls;
    }
    const auth = readEnvAuthOptions();
    externalBridge = createTcpFramedAspBridge(bridgeEndpoint, {
      codec: "protobuf",
      ...(tlsOption !== false ? { tls: tlsOption } : {}),
      ...(auth ? { auth } : {}),
      onError: (message) => {
        lastBridgeError = message;
      },
      onInbound: (envelope) => {
        collabBus.deliverLocal(envelope);
      },
    });
  }
  collabBus.setAspBridge(externalBridge);
}

function applyAspBridgeMode(mode: AspBridgeStatus["mode"], endpoint?: string): void {
  bridgeMode = mode;
  bridgeEndpoint = endpoint;
  lastBridgeError = undefined;
  syncBridgeToBus(ensureBus());
}

export function getCollabBus(): CollabBus {
  const collabBus = ensureBus();
  syncBridgeToBus(collabBus);
  return collabBus;
}

export function getAspBridgeStatus(): AspBridgeStatus {
  const status: AspBridgeStatus = { mode: bridgeMode };
  if (bridgeEndpoint !== undefined) status.endpoint = bridgeEndpoint;
  if (bridgeMode === "in-process") {
    status.connected = true;
  } else if (bridgeMode === "disconnected") {
    status.connected = false;
  } else if (externalBridge) {
    status.tls = externalBridge.useTls;
    status.codec = externalBridge.codec;
    status.authenticated = externalBridge.authenticated;
    const needsAuth = Boolean(env("ASP_PASSWORD") !== undefined && env("ASP_JID")?.trim());
    status.connected = externalBridge.connected && (!needsAuth || externalBridge.authenticated);
  } else {
    status.connected = false;
  }
  const err = lastBridgeError ?? externalBridge?.lastError;
  if (err !== undefined) status.lastError = err;
  return status;
}

export function setAspBridgeMode(
  mode: "in-process" | "disconnected" | "external",
  endpoint?: string,
): AspBridgeStatus | { error: string } {
  if (mode === "external" && !endpoint?.trim()) {
    return { error: "ASP 外部总线需要 endpoint（[tls://]host:port）" };
  }
  try {
    if (mode === "external" && endpoint?.trim()) parseAspTcpEndpoint(endpoint.trim());
    applyAspBridgeMode(mode, endpoint?.trim());
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
  return getAspBridgeStatus();
}

export function sendCollabEnvelope(input: {
  from_jid: string;
  to_jid: string;
  payload: CollabPayload;
}): CollabEnvelope {
  return getCollabBus().send(input);
}

/** Poll ASP bus inbox for renderer (AspChatPanel / collab UI). */
export function pollCollabInbox(afterId?: string): CollabEnvelope[] {
  return getCollabBus().pollInbox(afterId);
}

export function resetCollabBusForTests(): void {
  void externalBridge?.close();
  externalBridge = undefined;
  bus = undefined;
  bridgeMode = "in-process";
  bridgeEndpoint = undefined;
  lastBridgeError = undefined;
}

export { parseAspTcpEndpoint };
export type { AspBridgeStatus, CollabEnvelope, CollabPayload };

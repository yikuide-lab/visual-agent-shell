/** ASP / Collab bus wire types. */

export type AspShow = "ONLINE" | "AWAY" | "DND" | "XA" | "OFFLINE";

export interface CollabEnvelope {
  id: string;
  from_jid: string;
  to_jid: string;
  timestamp: string;
  payload: CollabPayload;
  sender_did?: string;
}

export type CollabPayload =
  | { kind: "message"; body: string; thread_id?: string }
  | { kind: "presence"; show: AspShow; status?: string }
  | { kind: "iq"; name: string; data?: unknown };

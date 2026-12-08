import { requireOptionalNativeModule } from "expo-modules-core";

/**
 * JavaScript side of the native mail connection (android/.../ArthMailModule.kt). It only opens an
 * encrypted connection to a listed server, with the server's name checked; IMAP itself lives in
 * services/email/imap.
 */

interface NativeMail {
  open(host: string, port: number): Promise<{ id: number; protocol: string; cipher: string }>;
  write(id: number, base64: string): Promise<void>;
  read(id: number): Promise<string | null>;
  close(id: number): Promise<void>;
}

const Native = requireOptionalNativeModule<NativeMail>("ArthMail");

/** False in a build without the native module (iPhone, Expo Go, web). */
export const isMailConnectionAvailable = Native != null;

/** A byte pipe to the server. Tests use a fake with the same shape. */
export interface MailTransport {
  write(bytes: Uint8Array): Promise<void>;
  /** The next chunk, or null once the server has closed the connection. */
  read(): Promise<Uint8Array | null>;
  close(): Promise<void>;
}

export interface MailConnection extends MailTransport {
  /** e.g. "TLSv1.3" */
  protocol: string;
  cipher: string;
}

function bytesToBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    s += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + 0x8000)));
  }
  return btoa(s);
}

function base64ToBytes(text: string): Uint8Array {
  const s = atob(text);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/** Opens an encrypted connection. Refused (rejects) for a server not on the native list. */
export async function openMailConnection(host: string, port: number): Promise<MailConnection> {
  if (!Native) throw new Error("Reading email isn't available in this build.");
  const native = Native;
  const { id, protocol, cipher } = await native.open(host, port);
  return {
    protocol,
    cipher,
    write: (bytes) => native.write(id, bytesToBase64(bytes)),
    read: async () => {
      const chunk = await native.read(id);
      return chunk == null ? null : base64ToBytes(chunk);
    },
    close: () => native.close(id),
  };
}

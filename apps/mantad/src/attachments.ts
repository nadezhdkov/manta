import { randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
export const MAX_ATTACHMENTS_PER_RUN = 4;
const ID = /^att_[0-9a-f]{16}$/;
const STALE_MS = 24 * 3600_000;

export class AttachmentError extends Error {
  readonly code: "too_large" | "not_a_picture" | "unknown_attachment" | "too_many";
  constructor(code: AttachmentError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

/** The kind of picture, from the first bytes (never from the name or the header the client sent). */
export function pictureKind(b: Buffer): "png" | "jpg" | "gif" | "webp" | undefined {
  if (b.length > 12 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpg";
  if (b.length > 10 && (b.subarray(0, 6).toString("latin1") === "GIF87a" || b.subarray(0, 6).toString("latin1") === "GIF89a")) return "gif";
  if (b.length > 12 && b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP") return "webp";
  return undefined;
}

/**
 * Pictures waiting to go with a prompt (ADR 0020): kept in `<home>/attachments` (mode 0600) until a run takes them or a
 * day passes. Only pictures, by content; SVG and everything else is refused, so nothing here can carry script or be run.
 */
export class AttachmentStore {
  private readonly dir: string;
  constructor(home: string) {
    this.dir = join(home, "attachments");
  }

  add(bytes: Buffer): { id: string; type: string; size: number } {
    if (bytes.length > MAX_ATTACHMENT_BYTES) throw new AttachmentError("too_large", `a picture may be at most ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB`);
    const ext = pictureKind(bytes);
    if (!ext) throw new AttachmentError("not_a_picture", "only PNG, JPEG, GIF and WebP pictures can be attached");
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    this.sweep();
    const id = `att_${randomBytes(8).toString("hex")}`;
    writeFileSync(join(this.dir, `${id}.${ext}`), bytes, { mode: 0o600 });
    return { id, type: ext, size: bytes.length };
  }

  /** The stored files for these ids, or an error naming the first unknown one. */
  resolve(ids: readonly string[]): Array<{ id: string; path: string; ext: string }> {
    if (ids.length > MAX_ATTACHMENTS_PER_RUN) throw new AttachmentError("too_many", `at most ${MAX_ATTACHMENTS_PER_RUN} pictures per run`);
    const files = (() => { try { return readdirSync(this.dir); } catch { return []; } })();
    return ids.map((id) => {
      const file = ID.test(id) ? files.find((f) => f.startsWith(`${id}.`)) : undefined;
      if (!file) throw new AttachmentError("unknown_attachment", `no attachment ${id.slice(0, 24)} (pictures wait for a day)`);
      return { id, path: join(this.dir, file), ext: file.split(".")[1]! };
    });
  }

  /** Forgets the pictures a run has taken. */
  release(ids: readonly string[]): void {
    for (const f of this.resolveQuiet(ids)) rmSync(f, { force: true });
  }

  private resolveQuiet(ids: readonly string[]): string[] {
    try {
      return this.resolve(ids).map((r) => r.path);
    } catch {
      return [];
    }
  }

  private sweep(): void {
    for (const f of readdirSync(this.dir)) {
      try {
        if (Date.now() - statSync(join(this.dir, f)).mtimeMs > STALE_MS) rmSync(join(this.dir, f), { force: true });
      } catch {
        // gone already
      }
    }
  }
}

import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { join } from "node:path";

export const ATTACHMENT_DIR = ".manta-attachments";

/**
 * Puts the owner's pictures into a workspace, in a folder that ignores itself (a `.gitignore` holding `*`), so `git add -A`
 * never commits them and the owner's repository is not touched. Returns the paths relative to the workspace.
 */
export async function placeAttachments(workspace: string, files: ReadonlyArray<{ path: string; ext: string }>): Promise<string[]> {
  if (!files.length) return [];
  const dir = join(workspace, ATTACHMENT_DIR);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, ".gitignore"), "*\n");
  const out: string[] = [];
  for (const f of files) {
    const name = `${randomBytes(4).toString("hex")}.${f.ext}`;
    await copyFile(f.path, join(dir, name));
    out.push(`${ATTACHMENT_DIR}/${name}`);
  }
  return out;
}

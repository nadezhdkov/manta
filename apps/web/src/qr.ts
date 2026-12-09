import qrcode from "qrcode-generator";

/** Modules of white around the code that the QR standard asks for; scanners need it to find the edges. */
export const QUIET_ZONE = 4;

export type Qr = {
  /** Side of the square, in modules, quiet zone included. */
  size: number;
  /** One SVG path for every dark module (`M x y h1 v1 h-1 z` each). */
  path: string;
  /** Whether the module at (row, column) of the code itself (no quiet zone) is dark. */
  dark: (row: number, col: number) => boolean;
};

/**
 * A QR code for `text`, as data to draw (the page builds the SVG itself: no HTML string from a library is ever inserted).
 * Error correction M survives a scuffed screen; the version grows to fit the text.
 */
export function makeQr(text: string): Qr {
  if (!text) throw new Error("nothing to encode");
  const code = qrcode(0, "M");
  code.addData(text);
  code.make();
  const n = code.getModuleCount();
  let path = "";
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) if (code.isDark(r, c)) path += `M${c + QUIET_ZONE} ${r + QUIET_ZONE}h1v1h-1z`;
  }
  return { size: n + 2 * QUIET_ZONE, path, dark: (r, c) => code.isDark(r, c) };
}

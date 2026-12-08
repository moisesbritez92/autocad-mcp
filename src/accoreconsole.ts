/**
 * Headless AutoCAD (accoreconsole.exe) helpers: script builders for exports, a runner that
 * isolates every run in its own temp folder, and output decoding.
 *
 * Lessons verified against AutoCAD 2026 accoreconsole (see CLAUDE.md):
 *  - In a .scr each LINE is one input. File names go in double quotes; paper names must NOT be
 *    quoted (a quoted paper name is rejected and the rest of the script runs as commands).
 *  - A trailing blank line at the end of a script repeats the last command (Enter at the
 *    Command: prompt). After a -PLOT that made accoreconsole crash and write <dwg>_recover.dwg.
 *  - If the script ends while a command still waits for input, accoreconsole waits forever,
 *    so every run has a timeout and kills the process tree.
 */
import { spawn, execFile } from "child_process";
import { Buffer } from "buffer";
import os from "os";
import path from "path";
import fs from "fs/promises";

export const AUTOCAD_CONSOLE_PATH =
  process.env.AUTOCAD_CONSOLE_PATH || "C:\\Program Files\\Autodesk\\AutoCAD 2026\\accoreconsole.exe";

/** Temp folder for generated .scr/.lsp files. Never the client's working directory. */
export function getTempDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.AUTOCAD_TEMP_DIR && env.AUTOCAD_TEMP_DIR.trim()
    ? env.AUTOCAD_TEMP_DIR
    : path.join(os.tmpdir(), "autocad-mcp");
}

// ── Output decoding ─────────────────────────────────────────────────────────

export function decodeAutoCADOutput(output: string | Buffer | null | undefined): string {
  if (output == null) return "";

  if (Buffer.isBuffer(output)) {
    if (output.length === 0) return "";
    // accoreconsole writes UTF-16LE; detect it by the share of NUL bytes in odd positions.
    let nulOdd = 0;
    for (let i = 1; i < Math.min(output.length, 2000); i += 2) if (output[i] === 0) nulOdd++;
    const looksUtf16 = nulOdd > Math.min(output.length, 2000) / 8;
    const text = looksUtf16 ? output.toString("utf16le") : output.toString("utf8");
    return text.replace(/\u0000/g, "").replace(/^\uFEFF/, "").trim();
  }

  if (typeof output === "string") return output.replace(/\u0000/g, "").trim();
  return String(output).trim();
}

const NOISE_PATTERNS = [
  /^Redirect stdout /i,
  /^AcCoreConsole: /i,
  /^AutoCAD Core Engine Console /i,
  /^Execution Path:/i,
  /^[A-Z]:\\Program Files\\Autodesk\\.*accoreconsole\.exe$/i,
  /^Current Directory:/i,
  /^Version Number:/i,
  /^LogFilePath has been set to the working folder\.?$/i,
  /^LogFilePath has been restored to .*$/i,
  /^CoreHeartBeat$/i,
  /^Regenerating model\.?$/i,
  /^Loading Modeler DLLs\.?$/i,
  /^\*\*\*\* System Variable Changed \*\*\*\*$/i,
  /^1 of the monitored system variables has changed from the preferred value\..*$/i,
  /^AutoCAD menu utilities loaded\.?$/i,
  /^Command:$/i,
];

export function cleanAutoCADOutput(output: string): string {
  if (!output) return "";
  return output
    .split(/\r?\n/)
    .map(line => line.trimEnd())
    .filter(line => line.trim() !== "")
    .filter(line => !NOISE_PATTERNS.some(pattern => pattern.test(line)))
    .join("\n")
    .trim();
}

/** Lines that reveal a script went off the rails even when the exit code is 0. */
export function findScriptProblems(cleanOutput: string): string[] {
  const patterns = [
    /Unknown command/i,
    /Invalid option keyword/i,
    /Yes or No, please/i,
    /Invalid (file name|input|plotter|paper|media)/i,
    /cannot (be found|find)/i,
    /Can't find file/i,
    /AutoCAD cannot continue/i,
    /^\*Invalid/i,
    /not a valid/i,
    /<[^>]*> not found/i,          // -PLOT "Enter a layout name": unknown layout
    /MCP-LAYOUT-NOT-FOUND/,        // guard emitted by buildLayoutPlotScript (the echo of the script line never matches: it is built with strcat)
    /Can not use None device/i,
  ];
  return cleanOutput.split("\n").filter(l => patterns.some(p => p.test(l)));
}

// ── Script builders (pure; unit-tested in src/tests) ────────────────────────

/** Path for use inside a .scr: forward slashes, wrapped in double quotes. */
export function scrPath(p: string): string {
  if (p.includes('"')) throw new Error(`Paths with double quotes are not supported: ${p}`);
  return `"${p.replace(/\\/g, "/")}"`;
}

/** Joins script lines WITHOUT a trailing blank line (a final Enter would repeat the last command). */
export function joinScript(lines: string[]): string {
  const trimmed = [...lines];
  while (trimmed.length && trimmed[trimmed.length - 1].trim() === "") trimmed.pop();
  return trimmed.join("\r\n") + "\r\n";
}

const SCRIPT_PREAMBLE = ['(setvar "FILEDIA" 0)', '(setvar "BACKGROUNDPLOT" 0)', '(setvar "CMDECHO" 1)'];

/** Model-space plot area: the drawing extents or a window in drawing coordinates. */
export type PlotArea =
  | { kind: "extents" }
  | { kind: "window"; minX: number; minY: number; maxX: number; maxY: number };

export interface PlotOptions {
  outputPath: string;
  plotter: string;          // e.g. "DWG To PDF.pc3"
  paperSize: string;        // canonical (ISO_A4_(210.00_x_297.00_MM)) or display name, unquoted
  orientation: "landscape" | "portrait";
  plotStyle?: string;       // e.g. "monochrome.ctb"; "." = none
  units?: "mm" | "in" | null; // null = the plotter has no units prompt (raster PNG/JPG)
  area?: PlotArea;          // default extents
  scale?: string;           // answer to "Plotted Millimeters=Drawing Units" (see plotScaleAnswer); default Fit
}

// ── Plot scales ─────────────────────────────────────────────────────────────

/** Millimetres per drawing unit. */
export const MM_PER_UNIT: Record<string, number> = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };

/** "1:500", "1/500", "2:1" → {num, den}; "fit" (or empty) → null. Throws on anything else. */
export function parsePlotScale(text: unknown): { num: number; den: number } | null {
  const s = String(text ?? "").replace(/\s+/g, "");
  if (s === "" || /^fit$/i.test(s)) return null;
  const m = /^(\d+(?:[.,]\d+)?)[:/](\d+(?:[.,]\d+)?)$/.exec(s);
  if (!m) throw new Error(`scale must be "fit" or a ratio such as "1:500" (got '${text}')`);
  const num = Number(m[1].replace(",", ".")), den = Number(m[2].replace(",", "."));
  if (!(num > 0) || !(den > 0)) throw new Error(`scale values must be positive (got '${text}')`);
  return { num, den };
}

/** Plotted mm per drawing unit for a scale, e.g. 1:500 in metres → 2. */
export function plotMmPerUnit(scale: { num: number; den: number }, drawingUnits: string): number {
  const mm = MM_PER_UNIT[drawingUnits];
  if (!mm) throw new Error(`drawingUnits must be one of ${Object.keys(MM_PER_UNIT).join(", ")} (got '${drawingUnits}')`);
  return (scale.num / scale.den) * mm;
}

/**
 * Answer for "Enter plot scale (Plotted Millimeters=Drawing Units) or [Fit]": "1=<drawing units>".
 * 1:500 in metres → "1=0.5" (1 mm of paper = 0.5 m), verified with accoreconsole.
 */
export function plotScaleAnswer(scale: { num: number; den: number }, drawingUnits: string): string {
  const unitsPerMm = 1 / plotMmPerUnit(scale, drawingUnits);
  if (!(unitsPerMm > 1e-9 && unitsPerMm < 1e12)) throw new Error("scale out of range");
  return `1=${Number(unitsPerMm.toPrecision(12))}`;
}

/** "Effective plotting area:  190.00 wide by 160.00 high" → {width, height} (paper mm or pixels). */
export function parseEffectiveArea(output: string): { width: number; height: number } | null {
  const m = /Effective plotting area:\s*([\d.]+)\s*wide by\s*([\d.]+)\s*high/i.exec(output);
  return m ? { width: Number(m[1]), height: Number(m[2]) } : null;
}

function num(v: number, what: string): string {
  if (!Number.isFinite(v)) throw new Error(`${what} must be a finite number`);
  return String(v);
}

/**
 * -PLOT for the Model layout. Prompt order verified on AutoCAD 2026:
 * Detailed? → layout → device → paper → [units] → orientation → upside down → area [→ window corners] →
 * scale → offset → plot styles? → style table → lineweights? → shade plot → file name → save page setup → proceed.
 * (Model has no "Scale lineweights" or "Plot stamp" prompts.)
 */
export function buildModelPlotScript(o: PlotOptions): string {
  for (const [k, v] of Object.entries({ plotter: o.plotter, paperSize: o.paperSize })) {
    if (!v || /["\r\n]/.test(v)) throw new Error(`Invalid ${k}: must be non-empty and contain no quotes or line breaks`);
  }
  if (o.scale !== undefined && !/^(_F|1=[\d.]+)$/.test(o.scale)) throw new Error(`Invalid plot scale answer '${o.scale}'`);
  const area = o.area ?? { kind: "extents" };
  if (area.kind === "window" && !(area.maxX > area.minX && area.maxY > area.minY)) {
    throw new Error("Plot window: max must be greater than min");
  }
  const lines = [
    ...SCRIPT_PREAMBLE,
    "._-PLOT",
    "_Y",                                   // detailed plot configuration
    "Model",                                // layout
    o.plotter,                              // device (spaces allowed, one line = one input)
    o.paperSize,                            // paper (must not be quoted)
  ];
  if (o.units !== null) lines.push(o.units === "in" ? "_I" : "_M");
  lines.push(
    o.orientation === "portrait" ? "_P" : "_L",
    "_N",                                   // upside down
  );
  if (area.kind === "window") {
    lines.push("_W", `${num(area.minX, "minX")},${num(area.minY, "minY")}`, `${num(area.maxX, "maxX")},${num(area.maxY, "maxY")}`);
  } else {
    lines.push("_E");                       // area: extents
  }
  lines.push(
    o.scale ?? "_F",                        // scale: fit or "1=<drawing units>"
    "_C",                                   // offset: center
    "_Y",                                   // plot with plot styles
    o.plotStyle && o.plotStyle.trim() ? o.plotStyle.trim() : "monochrome.ctb",
    "_Y",                                   // plot with lineweights
    "_A",                                   // shade plot: as displayed
    scrPath(o.outputPath),                  // file name
    "_N",                                   // save changes to page setup
    "_Y",                                   // proceed
  );
  return joinScript(lines);
}

/** String literal for AutoLISP. Backslashes become forward slashes when asPath. */
export function lispString(s: string, asPath = false): string {
  if (/["\r\n]/.test(s)) throw new Error(`Quotes and line breaks are not supported: ${s}`);
  return `"${asPath ? s.replace(/\\/g, "/") : s.replace(/\\/g, "\\\\")}"`;
}

export interface LayoutPlotOptions {
  layout: string;
  outputPath: string;
  plotter: string;
  /**
   * Omitted: plot with the page setup stored in the layout (create_layout sets it).
   * Given: detailed configuration, area Layout at 1:1 (fit: area Extents, fitted and centred, for raster plotters).
   */
  detailed?: {
    paperSize: string;
    orientation: "landscape" | "portrait";
    plotStyle?: string;
    units: "mm" | "in" | null;
    fit?: boolean;
  };
}

/**
 * -PLOT of a paper-space layout, run through (command …) after checking that the layout exists:
 * in a line-based .scr a layout name with spaces is split at the space ("Lamina 1" → <Lamina> not
 * found) and an unknown layout made the remaining lines run as commands. accoreconsole has no
 * (layoutlist), so the check uses the ACAD_LAYOUT dictionary (case-insensitive).
 * Prompt order for a layout (verified, AutoCAD 2026):
 *  page setup: N → layout → page setup name (Enter) → device → file → save page setup → proceed
 *  detailed:   Y → layout → device → paper → [units] → orientation → upside down → area → scale →
 *              offset (with area Layout it has no [Center] option) → plot styles? → style table → lineweights? → scale lineweights? →
 *              paper space first? → hide paperspace objects? → file → save page setup → proceed
 */
export function buildLayoutPlotScript(o: LayoutPlotOptions): string {
  if (!o.layout.trim() || /^model$/i.test(o.layout.trim())) throw new Error("layout must be a paper layout name");
  const L = lispString(o.layout.trim());
  let args: string[];
  if (!o.detailed) {
    args = ['"_N"', L, '""', lispString(o.plotter), lispString(o.outputPath, true), '"_N"', '"_Y"'];
  } else {
    const d = o.detailed;
    args = ['"_Y"', L, lispString(o.plotter), lispString(d.paperSize)];
    if (d.units !== null) args.push(d.units === "in" ? '"_I"' : '"_M"');
    args.push(
      d.orientation === "portrait" ? '"_P"' : '"_L"',
      '"_N"',                                   // upside down
      // Raster plotters: area Layout + Fit drew the sheet at ~1 px per mm in a corner (verified);
      // Extents + Fit + Center fills the image. Paper: area Layout at 1:1, offset 0,0 (no Center option).
      ...(d.fit ? ['"_E"', '"_F"', '"_C"'] : ['"_L"', '"1:1"', '"0,0"']),
      '"_Y"', lispString(d.plotStyle && d.plotStyle.trim() ? d.plotStyle.trim() : "monochrome.ctb"),
      '"_Y"',                                   // lineweights
      '"_N"',                                   // scale lineweights
      '"_N"',                                   // plot paper space first
      '"_N"',                                   // hide paperspace objects
      lispString(o.outputPath, true),
      '"_N"', '"_Y"',
    );
  }
  const listLayouts =
    '(setq mcpE (dictnext mcpLd T)) (while mcpE (princ (strcat " [" (cdr (assoc 1 (cdr (member (quote (100 . "AcDbLayout")) mcpE)))) "]")) (setq mcpE (dictnext mcpLd)))';
  return joinScript([
    ...SCRIPT_PREAMBLE,
    '(setq mcpLd (cdr (assoc -1 (dictsearch (namedobjdict) "ACAD_LAYOUT"))))',
    `(if (dictsearch mcpLd ${L}) (command "_.-PLOT" ${args.join(" ")}) (progn (princ (strcat "\\nMCP-LAYOUT-" "NOT-FOUND, layouts:")) ${listLayouts} (princ)))`,
  ]);
}

export const DXF_VERSIONS = ["R12", "2000", "2004", "2007", "2010", "2013", "2018"] as const;
export type DxfVersion = typeof DXF_VERSIONS[number];

/** DXFOUT: the version keywords are R12, 2000 … 2018 ("R2018" is rejected by AutoCAD). */
export function buildDxfScript(outputPath: string, version: string = "2018"): string {
  const v = (DXF_VERSIONS as readonly string[]).includes(version) ? version : "2018";
  return joinScript(['(setvar "FILEDIA" 0)', "._DXFOUT", scrPath(outputPath), "_V", v, "16"]);
}

/** Pixel media of "PublishToWeb PNG.pc3"/"PublishToWeb JPG.pc3" (AutoCAD 2026 defaults). */
export const RASTER_MEDIA: Array<{ name: string; w: number; h: number }> = [
  { name: "Super VGA (800.00 x 600.00 Pixels)", w: 800, h: 600 },
  { name: "Super VGA (600.00 x 800.00 Pixels)", w: 600, h: 800 },
  { name: "Sun Standard (1152.00 x 900.00 Pixels)", w: 1152, h: 900 },
  { name: "Sun Standard (900.00 x 1152.00 Pixels)", w: 900, h: 1152 },
  { name: "Super XGA (1280.00 x 1024.00 Pixels)", w: 1280, h: 1024 },
  { name: "Super XGA (1024.00 x 1280.00 Pixels)", w: 1024, h: 1280 },
  { name: "HD (1280.00 x 1080.00 Pixels)", w: 1280, h: 1080 },
  { name: "Sun Hi-Res (1600.00 x 1280.00 Pixels)", w: 1600, h: 1280 },
  { name: "Sun Hi-Res (1280.00 x 1600.00 Pixels)", w: 1280, h: 1600 },
  { name: "FHD (1920.00 x 1080.00 Pixels)", w: 1920, h: 1080 },
  { name: "QHD (2560.00 x 1440.00 Pixels)", w: 2560, h: 1440 },
  { name: "QHD+ (3200.00 x 1800.00 Pixels)", w: 3200, h: 1800 },
  { name: "4K UHD (3840.00 x 2160.00 Pixels)", w: 3840, h: 2160 },
  { name: "DCI 4K (4096.00 x 2160.00 Pixels)", w: 4096, h: 2160 },
  { name: "5K (5120.00 x 2880.00 Pixels)", w: 5120, h: 2880 },
  { name: "8K UHD (7680.00 x 4320.00 Pixels)", w: 7680, h: 4320 },
];

/** Closest predefined raster medium to the requested size (same orientation preferred). */
export function pickRasterMedia(width: number, height: number): { name: string; w: number; h: number } {
  const wantPortrait = height > width;
  const candidates = RASTER_MEDIA.filter(m => (m.h > m.w) === wantPortrait);
  const pool = candidates.length ? candidates : RASTER_MEDIA;
  let best = pool[0];
  let bestScore = Infinity;
  for (const m of pool) {
    const score = Math.abs(Math.log(m.w / width)) + Math.abs(Math.log(m.h / height));
    if (score < bestScore) { bestScore = score; best = m; }
  }
  return best;
}

export function rasterPlotterFor(outputPath: string): string | null {
  const ext = path.extname(outputPath).toLowerCase();
  if (ext === ".png") return "PublishToWeb PNG.pc3";
  if (ext === ".jpg" || ext === ".jpeg") return "PublishToWeb JPG.pc3";
  return null;
}

// ── Runner ──────────────────────────────────────────────────────────────────

export interface ConsoleRunResult {
  exitCode: number | null;
  timedOut: boolean;
  stdout: string;   // decoded and cleaned
  stderr: string;   // decoded and cleaned
  problems: string[];
}

function killTree(pid: number | undefined): void {
  if (!pid) return;
  if (process.platform === "win32") {
    execFile("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true }, () => { /* ignore */ });
  } else {
    try { process.kill(pid, "SIGKILL"); } catch { /* already gone */ }
  }
}

/**
 * Environment for accoreconsole. MCP clients start servers with a reduced environment (the MCP SDK
 * passes only a whitelist; TMP is not in it). accoreconsole redirects its stdout to a file in the
 * temp folder and, without TMP/TEMP, fails with "Can't redirect stdout (file: \accc…)" and exit
 * code 1 — the bare "Command failed" seen in real use. Guarantee both variables.
 */
export function consoleEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const valid = (v?: string) => !!v && v.trim() !== "" && path.isAbsolute(v);
  const tmp = [env.TMP, env.TEMP, os.tmpdir()].find(valid)
    ?? path.join(env.LOCALAPPDATA || env.USERPROFILE || "C:\\Windows", "Temp");
  return { ...env, TMP: valid(env.TMP) ? env.TMP : tmp, TEMP: valid(env.TEMP) ? env.TEMP : tmp };
}

/** Spawns accoreconsole without a shell (no quoting/injection issues) and kills it on timeout. */
export function spawnConsole(args: string[], opts: { cwd?: string; timeoutMs: number; consolePath?: string }): Promise<ConsoleRunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(opts.consolePath ?? AUTOCAD_CONSOLE_PATH, args, {
      cwd: opts.cwd,
      env: consoleEnv(),
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let timedOut = false;
    child.stdout.on("data", d => out.push(d));
    child.stderr.on("data", d => err.push(d));
    const timer = setTimeout(() => { timedOut = true; killTree(child.pid); }, opts.timeoutMs);
    child.on("error", e => { clearTimeout(timer); reject(e); });
    child.on("close", code => {
      clearTimeout(timer);
      const stdout = cleanAutoCADOutput(decodeAutoCADOutput(Buffer.concat(out)));
      const stderr = cleanAutoCADOutput(decodeAutoCADOutput(Buffer.concat(err)));
      resolve({ exitCode: code, timedOut, stdout, stderr, problems: findScriptProblems(`${stdout}\n${stderr}`) });
    });
  });
}

let runCounter = 0;

/**
 * Runs a generated script against a COPY of the drawing inside a private run folder under the
 * temp dir (so a DWG open in AutoCAD is not a problem, and plot.log/recover files never land next
 * to the user's DWG). The run folder, including the .scr, is always deleted afterwards.
 */
export async function runScriptOnCopy(
  drawingPath: string,
  scriptContent: string,
  opts: { timeoutMs?: number; tempDir?: string } = {}
): Promise<ConsoleRunResult & { runDir: string }> {
  const base = opts.tempDir ?? getTempDir();
  const runDir = path.join(base, `run_${process.pid}_${Date.now()}_${++runCounter}`);
  await fs.mkdir(runDir, { recursive: true });
  try {
    const dwgCopy = path.join(runDir, "source.dwg");
    await fs.copyFile(drawingPath, dwgCopy);
    const scr = path.join(runDir, "export.scr");
    await fs.writeFile(scr, scriptContent, "utf-8");
    const result = await spawnConsole(["/i", dwgCopy, "/s", scr], {
      cwd: runDir,
      timeoutMs: opts.timeoutMs ?? 120_000,
    });
    return { ...result, runDir };
  } finally {
    await fs.rm(runDir, { recursive: true, force: true }).catch(() => { /* best effort */ });
  }
}

export async function fileSize(p: string): Promise<number> {
  try { return (await fs.stat(p)).size; } catch { return 0; }
}

/** Formats a failed run for the MCP client: exit code, timeout and the console output. */
export function describeFailure(what: string, r: ConsoleRunResult, extra = ""): string {
  return [
    `${what} failed.${extra ? " " + extra : ""}`,
    `Exit code: ${r.exitCode ?? "n/a"}${r.timedOut ? " (killed after timeout: the script probably left a command waiting for input)" : ""}`,
    r.problems.length ? `Problems detected:\n  ${r.problems.join("\n  ")}` : "",
    `accoreconsole output:\n${r.stdout || "(no output)"}`,
    r.stderr ? `STDERR:\n${r.stderr}` : "",
  ].filter(Boolean).join("\n\n");
}

/**
 * Reader for survey point files (CSV/TXT): PENZD, PNEZD, ENZ… in any column order, with the
 * delimiter and decimal separator detected (tab, ";", ",", spaces; "," or "." decimals).
 * Pure functions, unit-tested in src/tests/points.test.ts.
 */
import fs from "fs/promises";

export interface SurveyPoint {
  name?: string;
  x: number;          // East
  y: number;          // North
  z?: number;
  description?: string;
  line: number;       // 1-based line in the file
}

export interface ParseOptions {
  /** Column order with P (name), E/X (east), N/Y (north), Z (elevation), D (description), "-" (ignore). Default PENZD. */
  format?: string;
  delimiter?: "auto" | "," | ";" | "tab" | "space";
  decimalSeparator?: "auto" | "." | ",";
}

export interface ParseResult {
  points: SurveyPoint[];
  errors: string[];
  warnings: string[];
  format: string;
  delimiter: string;          // "tab" | ";" | "," | "space"
  decimalSeparator: "." | ",";
  headerSkipped: boolean;
}

type Field = "P" | "E" | "N" | "Z" | "D" | "-";

/** "PENZD" / "P,E,N,Z,D" / "pnez" / "XYZ" → fields. X = E and Y = N. */
export function parseFormat(format: string): Field[] {
  const letters = format.toUpperCase().replace(/[\s,;]/g, "").split("");
  const fields = letters.map(c => (c === "X" ? "E" : c === "Y" ? "N" : c)) as Field[];
  for (const f of fields) {
    if (!"PENZD-".includes(f)) throw new Error(`format: unknown column '${f}' (use P, E/X, N/Y, Z, D or - to skip)`);
  }
  for (const f of ["P", "E", "N", "Z", "D"] as const) {
    if (fields.filter(x => x === f).length > 1) throw new Error(`format: column ${f} appears twice`);
  }
  if (!fields.includes("E") || !fields.includes("N")) throw new Error("format must include E (or X) and N (or Y)");
  return fields;
}

const NUM = /^[+-]?(\d+(\.\d*)?|\.\d+)$/;

/** Parses a number with the given decimal separator; with "," a "." is a thousands separator. */
export function parseNumber(token: string, decimal: "." | ","): number | null {
  let t = token.trim();
  if (decimal === ",") t = t.replace(/\./g, "").replace(",", ".");
  if (!NUM.test(t)) return null;
  const v = Number(t);
  return Number.isFinite(v) ? v : null;
}

function split(line: string, delim: string): string[] {
  if (delim === "space") return line.trim().split(/\s+/);
  return line.split(delim === "tab" ? "\t" : delim).map(s => s.trim());
}

function isComment(line: string): boolean {
  const t = line.trim();
  return t === "" || t.startsWith("#") || t.startsWith("//");
}

/** True when the line's E and N columns parse as numbers with this delimiter/decimal. */
function lineFits(line: string, fields: Field[], delim: string, decimal: "." | ","): boolean {
  const parts = split(line, delim);
  const iE = fields.indexOf("E"), iN = fields.indexOf("N");
  if (parts.length < Math.max(iE, iN) + 1) return false;
  return parseNumber(parts[iE], decimal) !== null && parseNumber(parts[iN], decimal) !== null;
}

export function parsePointsText(text: string, opts: ParseOptions = {}): ParseResult {
  const fields = parseFormat(opts.format ?? "PENZD");
  const lines = text.replace(/^﻿/, "").split(/\r\n|\n|\r/);
  const data = lines.map((l, i) => ({ l, n: i + 1 })).filter(x => !isComment(x.l));
  const errors: string[] = [];
  const warnings: string[] = [];

  // Delimiter/decimal candidates, most specific first. A comma delimiter forces "." decimals.
  const delims = opts.delimiter && opts.delimiter !== "auto" ? [opts.delimiter] : ["tab", ";", ",", "space"];
  const decimals: Array<"." | ","> = opts.decimalSeparator && opts.decimalSeparator !== "auto" ? [opts.decimalSeparator] : [".", ","];
  const sample = data.slice(0, 50);
  let best: { delim: string; decimal: "." | ","; score: number } | null = null;
  for (const delim of delims) {
    if (delim === "tab" && !sample.some(x => x.l.includes("\t"))) continue;
    if ((delim === ";" || delim === ",") && !sample.some(x => x.l.includes(delim))) continue;
    for (const decimal of decimals) {
      if (delim === "," && decimal === ",") continue;
      const score = sample.filter(x => lineFits(x.l, fields, delim, decimal)).length;
      if (!best || score > best.score) best = { delim, decimal, score };
    }
  }
  if (!best || best.score === 0) {
    return {
      points: [], warnings, format: fields.join(""), delimiter: "?", decimalSeparator: ".", headerSkipped: false,
      errors: [data.length === 0 ? "The file has no data lines." : `No line matches the format ${fields.join("")} (first data line: "${data[0].l.slice(0, 80)}"). Check format, delimiter and decimalSeparator.`],
    };
  }
  // A decimal comma only wins when it is actually used: "557367,858" vs "557367.858".
  const { delim, decimal } = best;

  const points: SurveyPoint[] = [];
  let headerSkipped = false;
  data.forEach(({ l, n }, idx) => {
    if (!lineFits(l, fields, delim, decimal)) {
      if (idx === 0) { headerSkipped = true; return; }
      errors.push(`Line ${n}: E/N are not numbers: "${l.slice(0, 80)}"`);
      return;
    }
    const parts = split(l, delim);
    const p: SurveyPoint = { x: 0, y: 0, line: n };
    fields.forEach((f, i) => {
      if (f === "D") {
        // The description may contain the delimiter (spaces): when it is the last column, take the rest.
        const rest = i === fields.length - 1 ? parts.slice(i).join(delim === "space" ? " " : delim === "tab" ? "\t" : delim) : parts[i];
        if (rest !== undefined && rest.trim() !== "") p.description = rest.trim();
        return;
      }
      const tok = parts[i];
      if (tok === undefined || tok.trim() === "") return;
      if (f === "P") { p.name = tok.trim(); return; }
      if (f === "-") return;
      const v = parseNumber(tok, decimal);
      if (f === "E") p.x = v!;
      else if (f === "N") p.y = v!;
      else if (f === "Z") {
        if (v === null) errors.push(`Line ${n}: Z '${tok}' is not a number`);
        else p.z = v;
      }
    });
    points.push(p);
  });

  // UTM sanity check: northings are millions (7 digits), eastings are 6 digits.
  if (points.length) {
    const med = (a: number[]) => [...a].sort((p, q) => p - q)[Math.floor(a.length / 2)];
    const mx = med(points.map(p => Math.abs(p.x))), my = med(points.map(p => Math.abs(p.y)));
    if (mx >= 1_000_000 && my < 1_000_000) {
      warnings.push(`E values (~${Math.round(mx)}) look like northings and N values (~${Math.round(my)}) like eastings: is the format really ${fields.join("")}? Try swapping E and N.`);
    }
    const seen = new Map<string, number>();
    for (const p of points) if (p.name) seen.set(p.name, (seen.get(p.name) ?? 0) + 1);
    const dupes = [...seen].filter(([, c]) => c > 1).map(([k]) => k);
    if (dupes.length) warnings.push(`Duplicate point names: ${dupes.slice(0, 20).join(", ")}${dupes.length > 20 ? " …" : ""}`);
  }

  return { points, errors, warnings, format: fields.join(""), delimiter: delim, decimalSeparator: decimal, headerSkipped };
}

/** Reads a points file as UTF-8 (BOM stripped), UTF-16LE, or Windows-1252/Latin-1 when it is not valid UTF-8. */
export async function readPointsFile(filePath: string): Promise<string> {
  const buf = await fs.readFile(filePath);
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString("utf16le");
  let nulOdd = 0;
  for (let i = 1; i < Math.min(buf.length, 2000); i += 2) if (buf[i] === 0) nulOdd++;
  if (nulOdd > Math.min(buf.length, 2000) / 8) return buf.toString("utf16le");
  const utf8 = buf.toString("utf8");
  return utf8.includes("�") ? buf.toString("latin1") : utf8.replace(/^﻿/, "");
}

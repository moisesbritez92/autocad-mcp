/**
 * Unit tests for the survey points reader (no AutoCAD needed). Run: npm test
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import os from "os";
import path from "path";
import fs from "fs/promises";
import { parsePointsText, parseFormat, parseNumber, readPointsFile } from "../pointsParser.js";
// The UTM 21S terrain of prompt.md
const P = [
    ["P1", 557367.858, 7186887.924, 125.3, "Mojón"],
    ["P2", 557421.769, 7186941.493, 126.1, "Mojón"],
    ["P3", 557413.993, 7186950.632, 126.4, "Esquina alambrado"],
    ["P4", 557352.460, 7186899.392, 125.0, "Mojón"],
];
test("format letters: P E/X N/Y Z D and - to skip", () => {
    assert.deepEqual(parseFormat("PENZD"), ["P", "E", "N", "Z", "D"]);
    assert.deepEqual(parseFormat("p,x,y,z"), ["P", "E", "N", "Z"]);
    assert.deepEqual(parseFormat("P-NE"), ["P", "-", "N", "E"]);
    assert.throws(() => parseFormat("PEZ"), /must include E/);
    assert.throws(() => parseFormat("PEEN"), /twice/);
    assert.throws(() => parseFormat("PENQ"), /unknown column/);
});
test("numbers with decimal point or comma (and thousands dots with comma)", () => {
    assert.equal(parseNumber("557367.858", "."), 557367.858);
    assert.equal(parseNumber("557367,858", ","), 557367.858);
    assert.equal(parseNumber("7.186.887,924", ","), 7186887.924);
    assert.equal(parseNumber("12a", "."), null);
    assert.equal(parseNumber("-3.5", "."), -3.5);
});
test("CSV with comma delimiter and header (PENZD)", () => {
    const text = "Punto,Este,Norte,Cota,Desc\n" + P.map(p => p.join(",")).join("\n") + "\n";
    const r = parsePointsText(text);
    assert.deepEqual(r.errors, []);
    assert.equal(r.headerSkipped, true);
    assert.equal(r.delimiter, ",");
    assert.equal(r.decimalSeparator, ".");
    assert.equal(r.points.length, 4);
    assert.deepEqual(r.points[0], { name: "P1", x: 557367.858, y: 7186887.924, z: 125.3, description: "Mojón", line: 2 });
});
test("semicolon + decimal comma (Spanish Excel export)", () => {
    const text = P.map(p => p.map(v => String(v).replace(".", ",")).join(";")).join("\r\n");
    const r = parsePointsText(text);
    assert.deepEqual(r.errors, []);
    assert.equal(r.delimiter, ";");
    assert.equal(r.decimalSeparator, ",");
    assert.equal(r.points[2].x, 557413.993);
    assert.equal(r.points[2].z, 126.4);
});
test("space-delimited with decimal comma and descriptions with spaces", () => {
    const text = P.map(p => p.map(v => String(v).replace(".", ",")).join("  ")).join("\n");
    const r = parsePointsText(text);
    assert.deepEqual(r.errors, []);
    assert.equal(r.delimiter, "space");
    assert.equal(r.decimalSeparator, ",");
    assert.equal(r.points[2].description, "Esquina alambrado");
    assert.equal(r.points[1].y, 7186941.493);
});
test("tab-delimited PNEZ (northing first)", () => {
    const text = P.map(p => [p[0], p[2], p[1], p[3]].join("\t")).join("\n");
    const r = parsePointsText(text, { format: "PNEZ" });
    assert.deepEqual(r.errors, []);
    assert.equal(r.delimiter, "tab");
    assert.equal(r.points[0].x, 557367.858);
    assert.equal(r.points[0].y, 7186887.924);
    assert.deepEqual(r.warnings, []);
});
test("swapped E/N is detected for UTM values", () => {
    const text = P.map(p => [p[0], p[2], p[1]].join(",")).join("\n");
    const r = parsePointsText(text, { format: "PEN" });
    assert.match(r.warnings.join(" "), /look like northings/);
});
test("comments and blank lines are skipped; bad lines are reported with their number", () => {
    const text = "# levantamiento\n\nP1,1,2,3\nP2,abc,5,6\n// fin\nP3,7,8,9\n";
    const r = parsePointsText(text, { format: "PENZ" });
    assert.equal(r.points.length, 2);
    assert.deepEqual(r.errors, ['Line 4: E/N are not numbers: "P2,abc,5,6"']);
});
test("nothing matches → one clear error", () => {
    const r = parsePointsText("a b c\nd e f\n");
    assert.equal(r.points.length, 0);
    assert.match(r.errors[0], /No line matches the format PENZD/);
});
test("duplicate names warn", () => {
    const r = parsePointsText("A,1,1\nA,2,2\nB,3,3\n", { format: "PEN" });
    assert.match(r.warnings.join(" "), /Duplicate point names: A/);
});
test("files in UTF-8 with BOM, UTF-16LE and Windows-1252 are read", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pts-"));
    try {
        const line = "P1,557367.858,7186887.924,125.3,Mojón\n";
        await fs.writeFile(path.join(dir, "u8.csv"), "﻿" + line, "utf8");
        await fs.writeFile(path.join(dir, "u16.csv"), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(line, "utf16le")]));
        await fs.writeFile(path.join(dir, "l1.csv"), Buffer.from(line, "latin1"));
        for (const f of ["u8.csv", "u16.csv", "l1.csv"]) {
            const r = parsePointsText(await readPointsFile(path.join(dir, f)));
            assert.equal(r.points[0]?.description, "Mojón", f);
            assert.equal(r.points[0]?.name, "P1", f);
        }
    }
    finally {
        await fs.rm(dir, { recursive: true, force: true });
    }
});

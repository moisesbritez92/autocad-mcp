/**
 * Unit tests for the headless export helpers (no AutoCAD needed).
 * Run: npm test
 *
 * Set AUTOCAD_IT=1 to also run the integration test that calls the real accoreconsole
 * (creates a DWG with the UTM terrain and exports PDF/PNG/JPG/DXF from it).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import os from "os";
import path from "path";
import fs from "fs/promises";
import { buildModelPlotScript, buildDxfScript, joinScript, getTempDir, pickRasterMedia, rasterPlotterFor, findScriptProblems, decodeAutoCADOutput, scrPath, spawnConsole, runScriptOnCopy, fileSize, AUTOCAD_CONSOLE_PATH, consoleEnv, buildLayoutPlotScript, parsePlotScale, plotScaleAnswer, parseEffectiveArea, } from "../accoreconsole.js";
import { getPluginTimeoutMs } from "../autocadClient.js";
const lines = (s) => s.replace(/\r\n$/, "").split("\r\n");
test("PDF -PLOT script matches the Model-space prompt sequence", () => {
    const scr = buildModelPlotScript({
        outputPath: "C:\\out dir\\terreno.pdf",
        plotter: "DWG To PDF.pc3",
        paperSize: "ISO full bleed A3 (420.00 x 297.00 MM)",
        orientation: "landscape",
        plotStyle: "monochrome.ctb",
        units: "mm",
    });
    const l = lines(scr);
    const plot = l.slice(l.indexOf("._-PLOT"));
    assert.deepEqual(plot, [
        "._-PLOT", "_Y", "Model", "DWG To PDF.pc3",
        "ISO full bleed A3 (420.00 x 297.00 MM)", // paper NOT quoted
        "_M", "_L", "_N", "_E", "_F", "_C", "_Y", "monochrome.ctb", "_Y",
        "_A", // shade plot (the old script sent "N" here)
        '"C:/out dir/terreno.pdf"', // file name quoted, forward slashes
        "_N", // save page setup
        "_Y", // proceed
    ]);
    // no "Scale lineweights" / "Plot stamp" answers, no trailing blank line
    assert.ok(!scr.endsWith("\r\n\r\n"), "no trailing blank line (would repeat -PLOT)");
});
test("raster -PLOT has no paper-units answer", () => {
    const l = lines(buildModelPlotScript({
        outputPath: "C:/x.png", plotter: "PublishToWeb PNG.pc3",
        paperSize: "FHD (1920.00 x 1080.00 Pixels)", orientation: "landscape", units: null,
    }));
    const i = l.indexOf("FHD (1920.00 x 1080.00 Pixels)");
    assert.equal(l[i + 1], "_L");
});
test("plot script rejects quoted paper names", () => {
    assert.throws(() => buildModelPlotScript({
        outputPath: "C:/x.pdf", plotter: "DWG To PDF.pc3", paperSize: '"ISO A4"', orientation: "landscape", units: "mm",
    }));
});
test("DXF script uses AutoCAD version keywords (2018, not R2018)", () => {
    assert.deepEqual(lines(buildDxfScript("C:\\a\\b.dxf", "2018")).slice(1), ["._DXFOUT", '"C:/a/b.dxf"', "_V", "2018", "16"]);
    assert.equal(lines(buildDxfScript("C:/b.dxf", "R12"))[4], "R12");
    assert.equal(lines(buildDxfScript("C:/b.dxf", "R2018"))[4], "2018", "unknown values fall back to 2018");
});
test("joinScript drops trailing blank lines", () => {
    assert.equal(joinScript(["A", "B", "", ""]), "A\r\nB\r\n");
});
test("scrPath quotes and normalises; refuses embedded quotes", () => {
    assert.equal(scrPath("C:\\a b\\c.pdf"), '"C:/a b/c.pdf"');
    assert.throws(() => scrPath('C:\\a"b.pdf'));
});
test("temp dir defaults to the OS temp folder, not the client's cwd", () => {
    assert.equal(getTempDir({}), path.join(os.tmpdir(), "autocad-mcp"));
    assert.notEqual(path.dirname(getTempDir({})), process.cwd());
    assert.equal(getTempDir({ AUTOCAD_TEMP_DIR: "D:\\custom" }), "D:\\custom");
});
test("accoreconsole always gets TMP and TEMP (MCP clients do not pass TMP)", () => {
    // Same whitelist the MCP SDK uses on Windows: TEMP but no TMP.
    const env = consoleEnv({ TEMP: "C:\\Users\\x\\AppData\\Local\\Temp", PATH: "C:\\Windows" });
    assert.equal(env.TMP, "C:\\Users\\x\\AppData\\Local\\Temp");
    assert.equal(env.TEMP, "C:\\Users\\x\\AppData\\Local\\Temp");
    const none = consoleEnv({ PATH: "C:\\Windows" });
    assert.ok(none.TMP && path.isAbsolute(none.TMP) && none.TEMP === none.TMP);
    assert.equal(consoleEnv({ TMP: "D:\\t", TEMP: "E:\\t" }).TMP, "D:\\t", "existing values are kept");
});
test("plugin timeout defaults to 30 s and honours AUTOCAD_PLUGIN_TIMEOUT_MS", () => {
    assert.equal(getPluginTimeoutMs({}), 30_000);
    assert.equal(getPluginTimeoutMs({ AUTOCAD_PLUGIN_TIMEOUT_MS: "90000" }), 90_000);
    assert.equal(getPluginTimeoutMs({ AUTOCAD_PLUGIN_TIMEOUT_MS: "abc" }), 30_000);
});
test("raster media and plotter selection", () => {
    assert.equal(pickRasterMedia(1920, 1080).name, "FHD (1920.00 x 1080.00 Pixels)");
    assert.equal(pickRasterMedia(2048, 1536).name, "QHD (2560.00 x 1440.00 Pixels)");
    assert.ok(pickRasterMedia(1000, 1300).h > pickRasterMedia(1000, 1300).w, "portrait request → portrait media");
    assert.equal(rasterPlotterFor("a.PNG"), "PublishToWeb PNG.pc3");
    assert.equal(rasterPlotterFor("a.jpeg"), "PublishToWeb JPG.pc3");
    assert.equal(rasterPlotterFor("a.bmp"), null);
});
test("console problems are detected", () => {
    const out = 'Enter shade plot setting [...]: N\nProceed with plot [Yes/No] <Y>: "C:/x.pdf"\nYes or No, please.';
    assert.deepEqual(findScriptProblems(out), ["Yes or No, please."]);
    assert.deepEqual(findScriptProblems("Unknown command \"M\".  Press F1 for help."), ['Unknown command "M".  Press F1 for help.']);
});
test("UTF-16 console output is decoded", () => {
    assert.equal(decodeAutoCADOutput(Buffer.from("Command: ok", "utf16le")), "Command: ok");
    assert.equal(decodeAutoCADOutput(Buffer.from("plain utf8", "utf8")), "plain utf8");
});
test("plot scales: ratio → 'plotted mm = drawing units' answer", () => {
    assert.equal(parsePlotScale("fit"), null);
    assert.equal(parsePlotScale(undefined), null);
    assert.deepEqual(parsePlotScale(" 1:500 "), { num: 1, den: 500 });
    assert.deepEqual(parsePlotScale("1/1000"), { num: 1, den: 1000 });
    assert.throws(() => parsePlotScale("500"));
    assert.throws(() => parsePlotScale("1:0"));
    assert.equal(plotScaleAnswer({ num: 1, den: 500 }, "m"), "1=0.5", "1 mm of paper = 0.5 m (verified: 95 x 80 m → 190 x 160 mm)");
    assert.equal(plotScaleAnswer({ num: 1, den: 50 }, "mm"), "1=50");
    assert.equal(plotScaleAnswer({ num: 1, den: 100 }, "cm"), "1=10");
    assert.equal(plotScaleAnswer({ num: 2, den: 1 }, "mm"), "1=0.5");
    assert.throws(() => plotScaleAnswer({ num: 1, den: 500 }, "yd"));
});
test("Model -PLOT with a window and a fixed scale", () => {
    const l = lines(buildModelPlotScript({
        outputPath: "C:/o.pdf", plotter: "DWG To PDF.pc3", paperSize: "ISO full bleed A3 (420.00 x 297.00 MM)",
        orientation: "landscape", units: "mm",
        area: { kind: "window", minX: 557340, minY: 7186880, maxX: 557435, maxY: 7186960 }, scale: "1=0.5",
    }));
    const i = l.indexOf("_W");
    assert.deepEqual(l.slice(i - 1, i + 6), ["_N", "_W", "557340,7186880", "557435,7186960", "1=0.5", "_C", "_Y"]);
    assert.throws(() => buildModelPlotScript({
        outputPath: "C:/o.pdf", plotter: "DWG To PDF.pc3", paperSize: "A3", orientation: "landscape",
        area: { kind: "window", minX: 1, minY: 1, maxX: 0, maxY: 2 },
    }), "inverted window");
    assert.throws(() => buildModelPlotScript({
        outputPath: "C:/o.pdf", plotter: "DWG To PDF.pc3", paperSize: "A3", orientation: "landscape", scale: "1:500",
    }), "raw ratios are not a valid answer");
});
test("layout -PLOT goes through (command) behind an existence check", () => {
    const scr = buildLayoutPlotScript({ layout: "Lamina 1", outputPath: "C:\\out\\l.pdf", plotter: "DWG To PDF.pc3" });
    const l = lines(scr);
    const last = l[l.length - 1];
    assert.match(last, /^\(if \(dictsearch mcpLd "Lamina 1"\) \(command "_\.-PLOT" "_N" "Lamina 1" "" "DWG To PDF\.pc3" "C:\/out\/l\.pdf" "_N" "_Y"\)/);
    assert.ok(!scr.includes("MCP-LAYOUT-NOT-FOUND"), "the marker is built with strcat so the echoed script line never matches");
    assert.ok(!scr.endsWith("\r\n\r\n"));
    const d = lines(buildLayoutPlotScript({
        layout: "L", outputPath: "C:/l.pdf", plotter: "DWG To PDF.pc3",
        detailed: { paperSize: "ISO full bleed A3 (420.00 x 297.00 MM)", orientation: "landscape", units: "mm" },
    })).pop();
    assert.match(d, /"_Y" "L" "DWG To PDF\.pc3" "ISO full bleed A3 \(420\.00 x 297\.00 MM\)" "_M" "_L" "_N" "_L" "1:1" "0,0" "_Y" "monochrome\.ctb" "_Y" "_N" "_N" "_N" "C:\/l\.pdf" "_N" "_Y"/);
    const img = lines(buildLayoutPlotScript({
        layout: "L", outputPath: "C:/l.png", plotter: "PublishToWeb PNG.pc3",
        detailed: { paperSize: "FHD (1920.00 x 1080.00 Pixels)", orientation: "landscape", units: null, fit: true },
    })).pop();
    assert.match(img, /"FHD \(1920\.00 x 1080\.00 Pixels\)" "_L" "_N" "_E" "_F" "_C"/, "raster: no units answer, extents fitted and centred");
    assert.throws(() => buildLayoutPlotScript({ layout: "Model", outputPath: "C:/a.pdf", plotter: "x" }));
    assert.throws(() => buildLayoutPlotScript({ layout: 'a"b', outputPath: "C:/a.pdf", plotter: "x" }));
});
test("effective plotting area and layout problems are read from the console", () => {
    assert.deepEqual(parseEffectiveArea("Proceed with plot [Yes/No] <Y>: _Y\nEffective plotting area:  190.00 wide by 160.00 high"), { width: 190, height: 160 });
    assert.equal(parseEffectiveArea("nothing"), null);
    assert.equal(findScriptProblems("Enter a layout name or [?] <Model>: Lamina <Lamina> not found.").length, 1);
    assert.equal(findScriptProblems("MCP-LAYOUT-NOT-FOUND, layouts: [Layout1]").length, 1);
    assert.equal(findScriptProblems('Command: (if (dictsearch mcpLd "X") (command) (princ (strcat "\\nMCP-LAYOUT-" "NOT-FOUND, layouts:")))').length, 0);
});
// ── Integration (real accoreconsole) ─────────────────────────────────────────
const IT = process.env.AUTOCAD_IT === "1";
test("integration: export the UTM terrain to PDF/PNG/JPG/DXF with accoreconsole", { skip: !IT && "set AUTOCAD_IT=1" }, async () => {
    await fs.access(AUTOCAD_CONSOLE_PATH);
    const work = await fs.mkdtemp(path.join(os.tmpdir(), "acad-it-"));
    const tempDir = path.join(work, "tmp");
    try {
        // 1) build the DWG
        const dwg = path.join(work, "terreno.dwg");
        const mk = path.join(work, "mk.scr");
        await fs.writeFile(mk, joinScript([
            '(setvar "FILEDIA" 0)',
            '(command "_.PLINE" "557367.858,7186887.924" "557421.769,7186941.493" "557413.993,7186950.632" "557352.460,7186899.392" "_C")',
            `(command "_.SAVEAS" "2018" ${scrPath(dwg)})`,
        ]));
        const mkRun = await spawnConsole(["/s", mk], { cwd: work, timeoutMs: 60_000 });
        assert.ok(await fileSize(dwg) > 0, `DWG not created:\n${mkRun.stdout}`);
        // 2) exports
        const jobs = [
            ["terreno.pdf", buildModelPlotScript({ outputPath: path.join(work, "terreno.pdf"), plotter: "DWG To PDF.pc3", paperSize: "ISO_A4_(210.00_x_297.00_MM)", orientation: "landscape", units: "mm" })],
            ["terreno_a3.pdf", buildModelPlotScript({ outputPath: path.join(work, "terreno_a3.pdf"), plotter: "DWG To PDF.pc3", paperSize: "ISO full bleed A3 (420.00 x 297.00 MM)", orientation: "landscape", units: "mm" })],
            ["terreno.png", buildModelPlotScript({ outputPath: path.join(work, "terreno.png"), plotter: "PublishToWeb PNG.pc3", paperSize: "FHD (1920.00 x 1080.00 Pixels)", orientation: "landscape", units: null })],
            ["terreno.jpg", buildModelPlotScript({ outputPath: path.join(work, "terreno.jpg"), plotter: "PublishToWeb JPG.pc3", paperSize: "Super XGA (1024.00 x 1280.00 Pixels)", orientation: "portrait", units: null })],
            ["terreno.dxf", buildDxfScript(path.join(work, "terreno.dxf"), "2018")],
        ];
        for (const [file, script] of jobs) {
            const r = await runScriptOnCopy(dwg, script, { tempDir, timeoutMs: 90_000 });
            assert.ok(!r.timedOut, `${file}: timed out`);
            assert.ok(await fileSize(path.join(work, file)) > 0, `${file} not produced:\n${r.stdout}`);
            assert.deepEqual(r.problems, [], `${file}: ${r.problems.join("; ")}`);
        }
        // 3) nothing left behind: run folders removed, no recover/plot.log next to the DWG
        const leftovers = await fs.readdir(tempDir).catch(() => []);
        assert.deepEqual(leftovers, [], "temp run folders must be deleted");
        const besideDwg = await fs.readdir(work);
        assert.ok(!besideDwg.some(f => /_recover\.dwg$|^plot\.log$/i.test(f)), `unexpected files: ${besideDwg.join(", ")}`);
    }
    finally {
        if (process.env.AUTOCAD_IT_KEEP !== "1")
            await fs.rm(work, { recursive: true, force: true });
        else
            console.log(`kept: ${work}`);
    }
});
test("integration: layouts and fixed-scale plots with accoreconsole", { skip: !IT && "set AUTOCAD_IT=1" }, async () => {
    await fs.access(AUTOCAD_CONSOLE_PATH);
    const work = await fs.mkdtemp(path.join(os.tmpdir(), "acad-it-"));
    const tempDir = path.join(work, "tmp");
    try {
        // DWG in metres with the terrain and a layout "Lamina 1" whose page setup is A3 landscape.
        const dwg = path.join(work, "terreno.dwg");
        const mk = path.join(work, "mk.scr");
        await fs.writeFile(mk, joinScript([
            '(setvar "FILEDIA" 0)',
            '(setvar "BACKGROUNDPLOT" 0)',
            '(setvar "INSUNITS" 6)',
            '(command "_.PLINE" "557367.858,7186887.924" "557421.769,7186941.493" "557413.993,7186950.632" "557352.460,7186899.392" "_C")',
            '(command "_.-LAYOUT" "_R" "Layout1" "Lamina 1")',
            `(command "_.-PLOT" "_Y" "Lamina 1" "DWG To PDF.pc3" "ISO full bleed A3 (420.00 x 297.00 MM)" "_M" "_L" "_N" "_L" "1:1" "0,0" "_Y" "monochrome.ctb" "_Y" "_N" "_N" "_N" ${scrPath(path.join(work, "setup.pdf"))} "_Y" "_Y")`,
            `(command "_.SAVEAS" "2018" ${scrPath(dwg)})`,
        ]));
        const mkRun = await spawnConsole(["/s", mk], { cwd: work, timeoutMs: 60_000 });
        assert.ok(await fileSize(dwg) > 0, `DWG not created:\n${mkRun.stdout}`);
        const run = async (file, script) => {
            const r = await runScriptOnCopy(dwg, script, { tempDir, timeoutMs: 90_000 });
            assert.ok(!r.timedOut, `${file}: timed out`);
            return { r, size: await fileSize(path.join(work, file)) };
        };
        const a3 = "ISO full bleed A3 (420.00 x 297.00 MM)";
        // Model, extents at 1:500 → the polygon (69.31 x 62.71 m) is 138.62 x 125.42 mm
        let { r, size } = await run("ext500.pdf", buildModelPlotScript({
            outputPath: path.join(work, "ext500.pdf"), plotter: "DWG To PDF.pc3", paperSize: a3, orientation: "landscape", units: "mm",
            scale: plotScaleAnswer({ num: 1, den: 500 }, "m"),
        }));
        assert.ok(size > 0 && r.problems.length === 0, r.stdout);
        assert.deepEqual(parseEffectiveArea(r.stdout), { width: 138.62, height: 125.42 });
        // Model, window 95 x 80 m at 1:500 → 190 x 160 mm
        ({ r, size } = await run("win500.pdf", buildModelPlotScript({
            outputPath: path.join(work, "win500.pdf"), plotter: "DWG To PDF.pc3", paperSize: a3, orientation: "landscape", units: "mm",
            area: { kind: "window", minX: 557340, minY: 7186880, maxX: 557435, maxY: 7186960 }, scale: "1=0.5",
        })));
        assert.ok(size > 0, r.stdout);
        assert.deepEqual(parseEffectiveArea(r.stdout), { width: 190, height: 160 });
        // Layout with its page setup (name with a space)
        ({ r, size } = await run("lamina.pdf", buildLayoutPlotScript({ layout: "lamina 1", outputPath: path.join(work, "lamina.pdf"), plotter: "DWG To PDF.pc3" })));
        assert.ok(size > 0 && r.problems.length === 0, r.stdout);
        assert.deepEqual(parseEffectiveArea(r.stdout), { width: 420, height: 297 });
        // Layout image, fitted
        ({ r, size } = await run("lamina.png", buildLayoutPlotScript({
            layout: "Lamina 1", outputPath: path.join(work, "lamina.png"), plotter: "PublishToWeb PNG.pc3",
            detailed: { paperSize: "FHD (1920.00 x 1080.00 Pixels)", orientation: "landscape", units: null, fit: true },
        })));
        assert.ok(size > 0 && r.problems.length === 0, r.stdout);
        // Unknown layout: nothing plotted, the guard reports it and lists the layouts
        ({ r, size } = await run("nope.pdf", buildLayoutPlotScript({ layout: "Nope", outputPath: path.join(work, "nope.pdf"), plotter: "DWG To PDF.pc3" })));
        assert.equal(size, 0);
        assert.match(r.stdout, /MCP-LAYOUT-NOT-FOUND, layouts:.*\[Lamina 1\]/);
    }
    finally {
        if (process.env.AUTOCAD_IT_KEEP !== "1")
            await fs.rm(work, { recursive: true, force: true });
        else
            console.log(`kept: ${work}`);
    }
});

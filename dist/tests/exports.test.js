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
import { buildModelPlotScript, buildDxfScript, joinScript, getTempDir, pickRasterMedia, rasterPlotterFor, findScriptProblems, decodeAutoCADOutput, scrPath, spawnConsole, runScriptOnCopy, fileSize, AUTOCAD_CONSOLE_PATH, consoleEnv, } from "../accoreconsole.js";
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

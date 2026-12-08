// Live test of layouts, viewports and plotting at scale, through the MCP server with AutoCAD + plugin.
// usage: node tests/live/layout-live.mjs <drawing.dwg open in AutoCAD, in metres> <output folder>
// Needs AutoCAD running with the plugin loaded. ERASES ALL model-space entities of the open drawing,
// draws the UTM terrain of prompt.md, creates/deletes layouts "MCP Lamina 1" and "MCP Temp" and saves the drawing.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";

const [dwgArg, outArg] = process.argv.slice(2);
if (!dwgArg || !outArg) { console.error("usage: node tests/live/layout-live.mjs <dwg> <outDir>"); process.exit(2); }
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const t = new StdioClientTransport({ command: "node", args: [path.join(REPO, "dist", "index.js")], cwd: os.tmpdir(), stderr: "ignore" });
const c = new Client({ name: "layout-live", version: "1" });
await c.connect(t);

let fails = 0;
const ok = (cond, msg) => { console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`); if (!cond) fails++; };
const near = (a, b, tol = 0.01) => Math.abs(a - b) <= tol;
async function call(name, args = {}) {
  try {
    const r = await c.callTool({ name, arguments: args });
    const txt = r.content[0].text;
    let json; try { json = JSON.parse(txt); } catch { json = null; }
    if (r.isError) console.log(`   [${name}] ${txt.slice(0, 400)}`);
    return { isError: !!r.isError, txt, json };
  } catch (e) { console.log(`   [${name}] THROW ${e.message.slice(0, 400)}`); return { isError: true, txt: e.message, json: null }; }
}

const P = [[557367.858, 7186887.924], [557421.769, 7186941.493], [557413.993, 7186950.632], [557352.460, 7186899.392]];
const LAY = "MCP Lamina 1";

// 0. clean model space and leftovers of a previous run
await call("set_current_layout", { name: "Model" });
const all = await call("query_entities", { limit: 1000 });
if (all.json?.entities?.length) await call("erase_entities", { handles: all.json.entities.map(e => e.handle) });
for (const n of [LAY, "MCP Temp"]) await call("delete_layout", { name: n });
await call("create_polyline", { points: P.map(([x, y]) => ({ x, y })), closed: true });

// 1. create_layout: A3 full bleed landscape with a frame
const lay = await call("create_layout", { name: LAY, paperSize: "ISO full bleed A3 (420.00 x 297.00 MM)", orientation: "landscape", border: true, borderMargin: 10 });
ok(!lay.isError && lay.json?.created === true, `create_layout → ${lay.json?.message}`);
const pa = lay.json?.sheetSetup?.printableArea;
ok(pa && near(pa.width, 420) && near(pa.height, 297), `printable area 420 x 297 (got ${pa?.width} x ${pa?.height})`);
ok(lay.json?.sheetSetup?.orientation === "landscape", `orientation landscape (rotation ${lay.json?.sheetSetup?.rotation})`);
ok(!!lay.json?.borderHandle, `frame drawn (${lay.json?.borderHandle})`);

// portrait A4 (non full-bleed: has margins), then removed
const a4 = await call("create_layout", { name: "MCP Temp", paperSize: "ISO_A4_(210.00_x_297.00_MM)", orientation: "portrait" });
const a4pa = a4.json?.sheetSetup?.printableArea;
ok(!a4.isError && a4pa && a4pa.height > a4pa.width && a4pa.width < 210, `A4 portrait printable ${a4pa?.width} x ${a4pa?.height}`);
const a4l = await call("create_layout", { name: "MCP Temp", paperSize: "ISO_A4_(210.00_x_297.00_MM)", orientation: "landscape" });
const a4lpa = a4l.json?.sheetSetup?.printableArea;
ok(a4l.json?.created === false && a4lpa && a4lpa.width > a4lpa.height, `reconfigured to landscape ${a4lpa?.width} x ${a4lpa?.height}`);

// bad paper → 400 with suggestions
const bad = await call("create_layout", { name: "MCP Bad", paperSize: "A3 grande" });
ok(bad.isError && /not available/.test(bad.txt), "unknown paper rejected with a list");
const afterBad = await call("list_layouts");
ok(!afterBad.json?.layouts?.some(l => l.name === "MCP Bad"), "a rejected create_layout leaves no layout behind");

// 2. add_viewport: window 95 x 80 m at 1:500 → 190 x 160 mm, centred
const vp = await call("add_viewport", { layout: LAY, scale: "1:500", modelMinX: 557340, modelMinY: 7186880, modelMaxX: 557435, modelMaxY: 7186960 });
ok(!vp.isError && vp.json?.scale === "1:500" && near(vp.json?.customScale, 2), `add_viewport 1:500 → ${vp.json?.handle}`);
ok(vp.json && near(vp.json.paper.width, 190) && near(vp.json.paper.height, 160), `viewport 190 x 160 mm (got ${vp.json?.paper?.width} x ${vp.json?.paper?.height})`);
ok(vp.json && near(vp.json.paper.minX, 115) && near(vp.json.paper.minY, 68.5), `centred at (115, 68.5) (got ${vp.json?.paper?.minX}, ${vp.json?.paper?.minY})`);
ok(vp.json && near(vp.json.modelVisible.minX, 557340) && near(vp.json.modelVisible.maxY, 7186960), "visible model area = the window");
ok(vp.json?.notes?.length === 0, `no warnings (${vp.json?.notes?.join(" | ")})`);

// auto scale of the extents in a 120 x 100 mm box at the top-left → 1:750 (62.71 m / 100 mm needs 1:627)
const auto = await call("add_viewport", { layout: LAY, scale: "auto", paperX: 15, paperY: 180, width: 120, height: 100 });
ok(!auto.isError && auto.json?.scale === "1:750", `auto scale → ${auto.json?.scale}`);

// too big → warning
const big = await call("add_viewport", { layout: LAY, scale: "1:100", modelCenterX: 557390, modelCenterY: 7186920, paperX: 300, paperY: 200, width: 200, height: 150 });
ok(!big.isError && big.json?.notes?.some(n => /printable area/.test(n)), "viewport outside the printable area warns");
await call("erase_entities", { handles: [big.json?.handle].filter(Boolean) });

// argument errors
const e1 = await call("add_viewport", { layout: LAY, scale: "1:500", modelMinX: 1 });
ok(e1.isError && /together/.test(e1.txt), "partial model window → 400");
const e2 = await call("add_viewport", { layout: "Nope", scale: "1:500" });
ok(e2.isError && /not found/.test(e2.txt), "unknown layout → 400 listing layouts");
const e3 = await call("add_viewport", { layout: LAY, scale: "500" });
ok(e3.isError && /1:500/.test(e3.txt), "bad scale → 400");

// 3. list_layouts
const ls = await call("list_layouts");
const L = ls.json?.layouts?.find(l => l.name === LAY);
ok(!!L, `list_layouts has ${LAY} (current: ${ls.json?.current})`);
ok(L?.viewports?.length === 2, `2 viewports listed (got ${L?.viewports?.length})`);
const v1 = L?.viewports?.find(v => v.handle === vp.json?.handle);
ok(v1 && v1.scale === "1:500" && v1.locked && v1.on, `viewport listed at 1:500, locked, on=${v1?.on}`);
ok(v1 && near(v1.modelCenter.x, 557387.5) && near(v1.modelCenter.y, 7186920), "viewport model centre");

// 4. switch tabs
const sc = await call("set_current_layout", { name: LAY });
ok(!sc.isError && sc.json?.current === LAY, `set_current_layout → ${sc.json?.current}`);
const ls2 = await call("list_layouts");
const v1b = ls2.json?.layouts?.find(l => l.name === LAY)?.viewports?.find(v => v.handle === vp.json?.handle);
ok(v1b?.on && v1b?.scale === "1:500", "viewport still on and at 1:500 after activating the layout");
await call("set_current_layout", { name: "Model" });

const del = await call("delete_layout", { name: "MCP Temp" });
ok(!del.isError, "delete_layout");

// 5. save + export the layout headless
const saved = await call("save_drawing");
ok(!saved.isError, `save_drawing → ${saved.json?.path}`);
fs.mkdirSync(outArg, { recursive: true });
const pdf = path.join(outArg, "lamina.pdf");
const ex = await call("export_to_pdf", { drawingPath: dwgArg, outputPath: pdf, layout: LAY });
ok(!ex.isError && /Plotted area: 420 x 297 mm/.test(ex.txt), `export_to_pdf layout → ${ex.txt.split("\n").slice(-1)[0]}`);
const png = path.join(outArg, "lamina.png");
const im = await call("export_to_image", { drawingPath: dwgArg, outputPath: png, layout: LAY });
ok(!im.isError && fs.existsSync(png), `export_to_image layout → ${png}`);

await c.close();
console.log(fails === 0 ? "ALL PASS" : `${fails} FAILED`);
process.exit(fails === 0 ? 0 : 1);

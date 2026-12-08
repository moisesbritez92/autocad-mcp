// Live test of survey points and bearing/distance tables, through the MCP server with AutoCAD + plugin.
// usage: node tests/live/survey-live.mjs <drawing.dwg open in AutoCAD, in metres> <output folder>
// Needs AutoCAD running with the plugin loaded. ERASES ALL model-space entities of the open drawing and saves it.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";

const [dwgArg, outArg] = process.argv.slice(2);
if (!dwgArg || !outArg) { console.error("usage: node tests/live/survey-live.mjs <dwg> <outDir>"); process.exit(2); }
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const t = new StdioClientTransport({ command: "node", args: [path.join(REPO, "dist", "index.js")], cwd: os.tmpdir(), stderr: "ignore" });
const c = new Client({ name: "survey-live", version: "1" });
await c.connect(t);

let fails = 0;
const ok = (cond, msg) => { console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`); if (!cond) fails++; };
const near = (a, b, tol = 1e-3) => Math.abs(a - b) <= tol;
async function call(name, args = {}) {
  try {
    const r = await c.callTool({ name, arguments: args });
    const txt = r.content[0].text;
    let json; try { json = JSON.parse(txt.slice(txt.indexOf("{"))); } catch { json = null; }
    if (r.isError) console.log(`   [${name}] ${txt.slice(0, 400)}`);
    return { isError: !!r.isError, txt, json };
  } catch (e) { console.log(`   [${name}] THROW ${e.message.slice(0, 400)}`); return { isError: true, txt: e.message, json: null }; }
}

// UTM 21S terrain of prompt.md and the interior angles AutoCAD measured for it
const P = [[557367.858, 7186887.924], [557421.769, 7186941.493], [557413.993, 7186950.632], [557352.460, 7186899.392]];
const ANGLES = ["98°30'17\"", "94°25'29\"", "90°36'29\"", "76°27'46\""];
const dist = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
let area = 0; for (let i = 0; i < 4; i++) { const a = P[i], b = P[(i + 1) % 4]; area += (a[0] - P[0][0]) * (b[1] - P[0][1]) - (b[0] - P[0][0]) * (a[1] - P[0][1]); } area /= 2;

fs.mkdirSync(outArg, { recursive: true });
// Spanish Excel export: ';' and decimal comma, Windows-1252 accents, header line
const csv = path.join(outArg, "terreno.csv");
fs.writeFileSync(csv, Buffer.from("Punto;Este;Norte;Cota;Descripcion\r\n" +
  P.map((p, i) => `P${i + 1};${String(p[0]).replace(".", ",")};${String(p[1]).replace(".", ",")};${(125 + i * 0.4).toFixed(2).replace(".", ",")};Mojón`).join("\r\n"), "latin1"));

// 0. clean model space
await call("set_current_layout", { name: "Model" });
const all = await call("query_entities", { limit: 2000 });
if (all.json?.entities?.length) await call("erase_entities", { handles: all.json.entities.map(e => e.handle) });

// 1. import_points
const imp = await call("import_points", {
  filePath: csv, layer: "PUNTOS", lineLayer: "LINDERO", connect: "closed",
  labelFields: ["name", "z"], textHeight: 0.8, pdmode: 35, pdsize: 0.5,
});
ok(!imp.isError && /4 points read/.test(imp.txt) && /delimiter ';', decimal ','/.test(imp.txt), "import_points detects ';' and decimal comma");
ok(imp.json?.count === 4 && imp.json?.labels === 8, `4 points and 8 labels (got ${imp.json?.count}, ${imp.json?.labels})`);
ok(!!imp.json?.polylineHandle, `closed boundary polyline ${imp.json?.polylineHandle}`);
ok(imp.json && near(imp.json.extents.minX, 557352.460) && near(imp.json.extents.maxY, 7186950.632), "extents = the UTM terrain");
const p1 = await call("get_entity_properties", { handle: imp.json?.points?.[0]?.handle });
const e = p1.json?.entity;
ok(e?.type === "DBPoint" && e?.layer === "PUNTOS", `P1 is a POINT on layer PUNTOS (${e?.type}, ${e?.layer})`);
const pl = await call("measure_area", { handle: imp.json?.polylineHandle });
ok(near(pl.json?.area, area, 1e-3), `boundary area ${pl.json?.area?.toFixed(3)} m² = ${area.toFixed(3)}`);

// 2. add_survey_table from the polyline
const st = await call("add_survey_table", {
  handle: imp.json?.polylineHandle, layer: "CUADROS", labelLayer: "ROTULOS", textHeight: 1,
  labelSides: "both", labelVertices: true, areaFormat: "both", includeAzimuth: true,
});
ok(!st.isError && st.json?.closed && st.json?.orientation === "counter-clockwise", `add_survey_table: ${st.json?.message}`);
const sides = st.json?.sides ?? [];
ok(sides.length === 4 && sides.every((s, i) => near(s.distance, dist(P[i], P[(i + 1) % 4]), 1e-6)), "side distances");
ok(sides[0]?.from === "P1" && sides[0]?.to === "P2" && /^N 45°10'\d\d" E$/.test(sides[0]?.bearing ?? ""), `P1-P2 bearing ${sides[0]?.bearing}`);
ok(/^S \d+°\d\d'\d\d" O$/.test(sides[3]?.bearing ?? "") || /^S \d+°\d\d'\d\d" E$/.test(sides[3]?.bearing ?? ""), `P4-P1 bearing ${sides[3]?.bearing}`);
const angs = (st.json?.vertices ?? []).map(v => v.interiorAngleDms);
ok(JSON.stringify(angs) === JSON.stringify(ANGLES), `interior angles ${angs.join(" ")}`);
ok(near(st.json?.area, area, 1e-3) && near(st.json?.perimeter, P.reduce((s, p, i) => s + dist(p, P[(i + 1) % 4]), 0), 1e-6), `area ${st.json?.area?.toFixed(2)} and perimeter ${st.json?.perimeter?.toFixed(2)}`);
ok(st.json?.labels === 12, `8 side labels + 4 vertex labels (got ${st.json?.labels})`);
const bt = st.json?.bearingTable, ct = st.json?.coordinateTable;
ok(!!bt && !!ct && bt.width > 0 && bt.height > 0, `bearing table ${bt?.width?.toFixed(1)} x ${bt?.height?.toFixed(1)}`);
ok(!!ct && near(ct.y, bt.y - bt.height - 2, 1e-6), "coordinate table placed below the bearing table");
ok(bt && bt.x > 557421.769, "tables to the right of the terrain");
// 8 single-line rows (title 1.2 m, 7 rows of 1 m text): no wrapped cells
ok(bt && bt.height < 20 && bt.width < 80, `tables sized for 1 m text (bearing table ${bt?.width?.toFixed(1)} x ${bt?.height?.toFixed(1)} m)`);
ok(ct && ct.height < 14, `coordinate table has single-line rows (${ct?.height?.toFixed(1)} m for 6 rows)`);

// 3. computation only, open figure, from points, reversed order
const calc = await call("add_survey_table", { points: P.map(([x, y]) => ({ x, y })), closed: false, bearingTable: false, coordinateTable: false, vertexNames: ["A", "B", "C", "D"] });
ok(!calc.isError && calc.json?.closed === false && calc.json?.sides?.length === 3 && !calc.json?.bearingTable, "open figure: 3 sides, no tables");
const rev = await call("add_survey_table", { handle: imp.json?.polylineHandle, reverse: true, bearingTable: false, coordinateTable: false });
ok(rev.json?.orientation === "clockwise" && JSON.stringify(rev.json?.vertices?.map(v => v.interiorAngleDms)) === JSON.stringify([...ANGLES].reverse()), "reversed: clockwise, same interior angles");

// 4. errors
const e1 = await call("add_survey_table", { handle: imp.json?.points?.[0]?.handle });
ok(e1.isError && /must be a polyline/.test(e1.txt), "a POINT handle is rejected");
const e2 = await call("add_survey_table", { handle: imp.json?.polylineHandle, points: [{ x: 0, y: 0 }] });
ok(e2.isError && /either/.test(e2.txt), "handle and points together are rejected");
const e3 = await call("create_points", { points: [{ x: 1 }] });
ok(e3.isError && /needs both/.test(e3.txt), "point without y is rejected");

// 5. save and render the model to an image to look at it
await call("zoom_extents");
const saved = await call("save_drawing");
ok(!saved.isError, "save_drawing");
const png = path.join(outArg, "survey.png");
const im = await call("export_to_image", { drawingPath: dwgArg, outputPath: png, width: 2560, height: 1440 });
ok(!im.isError && fs.existsSync(png), `export_to_image → ${png}`);

await c.close();
console.log(fails === 0 ? "ALL PASS" : `${fails} FAILED`);
process.exit(fails === 0 ? 0 : 1);

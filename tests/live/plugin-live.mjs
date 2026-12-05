// Live test of the prompt.md case (UTM terrain) through the MCP server with AutoCAD + plugin.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import fs from "fs";

// usage: node tests/live/plugin-live.mjs <drawing.dwg open in AutoCAD> <output folder>
// Needs AutoCAD running with the plugin loaded. ERASES ALL model-space entities of the open drawing.
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
const [dwgArg, outArg] = process.argv.slice(2);
if (!dwgArg || !outArg) { console.error("usage: node tests/live/plugin-live.mjs <dwg> <outDir>"); process.exit(2); }
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const t = new StdioClientTransport({ command: "node", args: [path.join(REPO, "dist", "index.js")], cwd: os.tmpdir(), stderr: "ignore" });
const c = new Client({ name: "live", version: "1" });
await c.connect(t);

let fails = 0;
const ok = (cond, msg) => { console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`); if (!cond) fails++; };
async function call(name, args = {}) {
  try {
    const r = await c.callTool({ name, arguments: args });
    const txt = r.content[0].text;
    let json; try { json = JSON.parse(txt); } catch { json = null; }
    if (r.isError || !json) console.log(`   [${name}] ${txt.slice(0, 300)}`);
    return { isError: !!r.isError, txt, json };
  } catch (e) { console.log(`   [${name}] THROW ${e.message.slice(0, 300)}`); return { isError: true, txt: e.message, json: null }; }
}

const P = [[557367.858, 7186887.924], [557421.769, 7186941.493], [557413.993, 7186950.632], [557352.460, 7186899.392]];
const cx = P.reduce((a, p) => a + p[0], 0) / 4, cy = P.reduce((a, p) => a + p[1], 0) / 4;

// 0. clean model space
const all = await call("query_entities", { limit: 1000 });
if (all.json?.entities?.length) await call("erase_entities", { handles: all.json.entities.map(e => e.handle) });

// 1. closed polyline + area/perimeter
const pl = await call("create_polyline", { points: P.map(([x, y]) => ({ x, y })), closed: true });
ok(!pl.isError, `create_polyline → ${pl.json?.handle}`);
const area = await call("measure_area", { handle: pl.json.handle });
ok(Math.abs(area.json.area - 1201.95) < 0.01 && Math.abs(area.json.perimeter - 187.27) < 0.01,
  `measure_area area=${area.json.area.toFixed(2)} m² perimeter=${area.json.perimeter.toFixed(2)} m (expected 1201,95 / 187,27)`);

// 2. angular dimensions, arc inside
const expected = ["98°30'17\"", "94°25'29\"", "90°36'29\"", "76°27'46\""];
const dimHandles = [];
for (let i = 0; i < 4; i++) {
  const [x, y] = P[i], [px, py] = P[(i + 3) % 4], [nx, ny] = P[(i + 1) % 4];
  const dx = cx - x, dy = cy - y, len = Math.hypot(dx, dy);
  const d = await call("add_angular_dimension", {
    centerX: x, centerY: y, pt1X: px, pt1Y: py, pt2X: nx, pt2Y: ny,
    arcX: x + 4 * dx / len, arcY: y + 4 * dy / len, textHeight: 0.8, angleFormat: "dms",
  });
  dimHandles.push(d.json?.handle);
  if (d.isError || !d.json) console.log("   ERROR TEXT:", d.txt.slice(0, 400));
  ok(!d.isError && d.json.measurementDms === expected[i],
    `P${i + 1} angular: ${d.json?.measurementDms} (expected ${expected[i]}), displayed "${d.json?.displayedText}", textHeight ${d.json?.textHeight}`);
}

// 3. extents without ZOOM
let ext = await call("get_drawing_extents");
const e = ext.json;
ok(!ext.isError && e.minX > 557340 && e.maxX < 557435 && e.minY > 7186875 && e.maxY < 7186965,
  `extents (${e.minX?.toFixed(1)}, ${e.minY?.toFixed(1)}) – (${e.maxX?.toFixed(1)}, ${e.maxY?.toFixed(1)}) size ${e.width?.toFixed(1)} x ${e.height?.toFixed(1)}`);

// 3b. stale extents after erasing: add a far line, erase it, extents must shrink back
const far = await call("create_line", { startX: 0, startY: 0, endX: 1, endY: 1 });
const bigR = await call("get_drawing_extents"); const big = bigR.json ?? {}; if (!bigR.json) console.log("   ERROR TEXT:", bigR.txt.slice(0, 400));
await call("erase_entities", { handles: [far.json.handle] });
const backR = await call("get_drawing_extents"); const back = backR.json ?? { minX: NaN }; if (!backR.json) console.log("   ERROR TEXT:", backR.txt.slice(0, 400));
ok(big.minX < 1 && Math.abs(back.minX - e.minX) < 1e-6, `extents follow erase (with far line minX=${big.minX}, after erase minX=${back.minX.toFixed(3)})`);

// 4. entity properties of a dimension
const props = await call("get_entity_properties", { handle: dimHandles[0] });
const pe = props.json?.entity ?? {};
ok(pe.dimensionKind === "angular3point" && pe.centerPoint && pe.arcPoint && pe.textPosition && pe.displayedText,
  `get_entity_properties dim: kind=${pe.dimensionKind} center=(${pe.centerPoint?.x?.toFixed(3)},${pe.centerPoint?.y?.toFixed(3)}) text="${pe.displayedText}" at (${pe.textPosition?.x?.toFixed(2)},${pe.textPosition?.y?.toFixed(2)})`);

// 5. aligned dimension with precision/decimal separator, offset sign (P1→P2 CCW polygon: negative = outside)
const al = await call("add_aligned_dimension", { x1: P[0][0], y1: P[0][1], x2: P[1][0], y2: P[1][1], offset: -3, textHeight: 0.8, precision: 2, decimalSeparator: "," });
ok(!al.isError && /^\d+,\d\d$/.test(al.json?.displayedText ?? ""), `aligned dim displayed "${al.json?.displayedText}" (measurement ${al.json?.measurement?.toFixed(3)})`);
const dlp = al.json?.dimLinePoint;
// outside = on the right of P1→P2: cross product (P2-P1)x(dlp-P1) < 0
const cross = (P[1][0] - P[0][0]) * (dlp.y - P[0][1]) - (P[1][1] - P[0][1]) * (dlp.x - P[0][0]);
ok(cross < 0, `offset -3 places the dimension line to the right of P1→P2 (outside)`);

// 6. table in metres
const tb = await call("create_table", { x: e.maxX + 5, y: e.maxY, rows: 5, columns: 3, textHeight: 0.8, columnWidths: [10, 12, 10],
  data: [["Vértice", "E", "N"], ...P.map((p, i) => [`P${i + 1}`, p[0].toFixed(3), p[1].toFixed(3)])] });
ok(!tb.isError && tb.json.height < 15 && Math.abs(tb.json.width - 32) < 1e-6, `create_table width=${tb.json?.width} height=${tb.json?.height?.toFixed(2)} (before: ~300 m)`);
const tprops = await call("get_entity_properties", { handle: tb.json?.handle });

// 7. missing required parameter → error, nothing created
const before = (await call("count_entities")).json.count;
const bad = await call("add_angular_dimension", { centerX: P[0][0], centerY: P[0][1], pt1X: P[3][0], pt1Y: P[3][1], pt2Y: P[1][1], arcX: cx, arcY: cy });
const after = (await call("count_entities")).json.count;
ok(bad.isError && /pt2X/.test(bad.txt) && before === after, `missing pt2X → error "${bad.txt.slice(0, 90)}" and no entity created`);
const bad2 = await call("create_line", { startX: 1, startY: 1, endX: 2 });
ok(bad2.isError && /endY/.test(bad2.txt), `create_line without endY → error`);

// 8. legacy keys still work
const leg = await call("add_angular_dimension", { centerX: P[0][0], centerY: P[0][1], x1: P[3][0], y1: P[3][1], x2: P[1][0], y2: P[1][1], offset: 4, angleFormat: "dms", textHeight: 0.8 });
ok(!leg.isError && leg.json.measurementDms === expected[0] && leg.json.arcPointSource === "bisector(offset)", `legacy x1/y1/x2/y2/offset → ${leg.json?.measurementDms}`);
await call("erase_entities", { handles: [leg.json.handle] });

// 9. zoom + run_command wait
const z = await call("zoom_extents");
ok(!z.isError && z.json.status === "success", `zoom_extents: ${z.json?.message}`);
const rc = await call("run_command", { command: "_.REGEN", wait: true });
ok(!rc.isError && rc.json.status === "success", `run_command wait=true REGEN → ${rc.json?.status} lastPrompt="${rc.json?.lastPrompt}"`);
const rcq = await call("run_command", { command: "_.REGEN" });
ok(rcq.json?.status === "queued", `run_command without wait → ${rcq.json?.status}`);

// 10. save without path
const dwg = path.resolve(dwgArg);
const m0 = fs.statSync(dwg).mtimeMs;
const sv = await call("save_drawing");
const m1 = fs.statSync(dwg).mtimeMs;
ok(!sv.isError && m1 > m0, `save_drawing (no path) → ${sv.json?.path} ${sv.json?.bytes} bytes, file updated: ${m1 > m0}`);

// 11. exports of the open DWG
for (const [tool, out, extra] of [["export_to_pdf", "live.pdf", { paperSize: "ISO full bleed A3 (420.00 x 297.00 MM)" }], ["export_to_image", "live.png", { width: 1920, height: 1080 }]]) {
  const p = path.join(path.resolve(outArg), out); try { fs.rmSync(p); } catch {}
  const r = await call(tool, { drawingPath: dwg, outputPath: p, ...extra });
  const size = fs.existsSync(p) ? fs.statSync(p).size : 0;
  ok(!r.isError && size > 0, `${tool} → ${out} ${size} bytes`);
  if (r.isError) console.log(r.txt.slice(0, 800));
}

// 12. extras: auto_dimension_room / trim / block definition
const room = await call("auto_dimension_room", { minX: e.maxX + 5, minY: e.minY, maxX: e.maxX + 15, maxY: e.minY + 8, offset: 1, textHeight: 0.5 });
ok(!room.isError && room.json.handles.length === 4 && room.json.dimensions.width === 10, `auto_dimension_room (minX..) → ${room.json?.handles?.length} dims, ${room.json?.dimensions?.width} x ${room.json?.dimensions?.height}`);
const roomExt = (await call("get_drawing_extents")).json;
ok(roomExt.minX > 557300, `auto_dimension_room did not create anything at (0,0) (minX=${roomExt.minX.toFixed(1)})`);
await call("erase_entities", { handles: room.json.handles });

const l1 = await call("create_line", { startX: e.maxX + 20, startY: e.minY, endX: e.maxX + 30, endY: e.minY });
const l2 = await call("create_line", { startX: e.maxX + 25, startY: e.minY - 3, endX: e.maxX + 25, endY: e.minY + 3 });
const tr = await call("trim_entity", { handle: l1.json.handle, cuttingHandles: [l2.json.handle], pickPointX: e.maxX + 21, pickPointY: e.minY });
const piece = tr.json?.newHandles?.[0] ? (await call("get_entity_properties", { handle: tr.json.newHandles[0] })).json.entity : {};
ok(!tr.isError && Math.abs(piece.length - 5) < 1e-6, `trim_entity keep → piece length ${piece.length}`);
const l3 = await call("create_line", { startX: e.maxX + 20, startY: e.minY + 2, endX: e.maxX + 23, endY: e.minY + 2 });
const ex = await call("extend_entity", { handle: l3.json.handle, boundaryHandles: [l2.json.handle], pickPointX: e.maxX + 22.9, pickPointY: e.minY + 2 });
ok(!ex.isError && Math.abs(ex.json.endPoint.x - (e.maxX + 25)) < 1e-6, `extend_entity → end x = ${ex.json?.endPoint?.x?.toFixed(3)}`);
const bd = await call("create_block_definition", { name: `MCP_TEST_${Date.now()}`, baseX: e.maxX + 25, baseY: e.minY, entityHandles: [l2.json.handle, l3.json.handle] });
ok(!bd.isError && bd.json.entitiesCloned === 2, `create_block_definition (entityHandles) → ${bd.json?.entitiesCloned} entities`);
const ins = await call("insert_block", { blockName: bd.json.blockName, x: e.maxX + 25, y: e.minY });
const insExt = (await call("get_entity_properties", { handle: ins.json?.handle })).json?.entity;
ok(!ins.isError && Math.abs(insExt.x - (e.maxX + 25)) < 1e-6, `insert_block at base point → handle ${ins.json?.handle}`);
await call("erase_entities", { handles: [ins.json.handle, l2.json.handle, l3.json.handle, ...tr.json.newHandles] });
await call("zoom_extents");
await call("save_drawing");

console.log(`\n${fails === 0 ? "ALL PASS" : fails + " FAILED"}`);

await c.close();
process.exit(fails === 0 ? 0 : 1);

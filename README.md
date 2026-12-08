# AutoCAD MCP Server & Plugin

Model Context Protocol (MCP) server for **Autodesk AutoCAD 2026**.
Two modes of operation:
1.  **Headless** — `accoreconsole.exe` runs `.scr` / `.lsp` scripts against `.dwg` files (batch / CI).
2.  **Live Plugin** — .NET plugin loaded into AutoCAD, communicated via HTTP on `localhost:12345`.

## Project Structure

```
src/              Node.js MCP Server (TypeScript)
autocad-plugin/   C# .NET Plugin for AutoCAD 2026
scripts/          Automation scripts (.scr, .lsp)
blocks/           Block library (.dwg) with index.json
outputs/          Generated DWG/PDF outputs
semantic_cad/     Python semantic analysis pipeline
rules/            Architecture validation rules
```

## Prerequisites

-   **Node.js** v18+
-   **Autodesk AutoCAD 2026**
-   **.NET SDK 8.0** (for building the plugin)

## Setup

### 1. Build the Node.js Server
```bash
npm install
npm run build
```

### 2. Install the AutoCAD Plugin
Recommended installer (builds the plugin, creates an AutoCAD autoload bundle, and ensures `MCP_AUTOCAD_TOKEN` exists):

```powershell
pwsh -ExecutionPolicy Bypass -File .\scripts\install-plugin.ps1
```

Default bundle path:

```text
%APPDATA%\Autodesk\ApplicationPlugins\AutoCAD.MCP.Plugin.bundle
```

Then restart AutoCAD 2026 and run:

```text
MCP_STATUS
```

Expected response:

```text
[MCP] Plugin is loaded and running.
```

Manual fallback, if AutoCAD autoload is disabled:

1. Open AutoCAD 2026.
2. Type `NETLOAD`.
3. Select:

```text
C:\Users\<you>\AppData\Roaming\Autodesk\ApplicationPlugins\AutoCAD.MCP.Plugin.bundle\Contents\Windows\AutoCAD.MCP.Plugin.dll
```

Type the full path: NETLOAD does not expand environment variables such as `%APPDATA%`. `install-plugin.ps1` prints the exact path at the end ("Manual fallback").
(Not `autocad-plugin\bin\Release\…`: that copy is versioned and may be outdated. .NET cannot unload a loaded plugin, so restart AutoCAD before loading a new build.)

4. Wait for: `[MCP] Server listening on http://localhost:12345/`.

## Usage

```bash
npm start
```

### Available Tools

#### Geometry Creation (10)
| Tool | Description |
|------|-------------|
| `create_line` | Line from two points |
| `create_circle` | Circle by center + radius |
| `create_arc` | Arc by center, radius, start/end angles |
| `create_polyline` | Polyline with optional bulge (arcs) |
| `create_rectangle` | Rectangle from two corners |
| `create_ellipse` | Ellipse by center + radii |
| `create_spline` | Spline through fit points |
| `create_hatch` | Hatch fill inside boundary entities |
| `create_mtext` | Multiline text (MText) |
| `create_text` | Single-line text (DBText) |

#### Query & Measurement (6)
| Tool | Description |
|------|-------------|
| `query_entities` | Search by type/layer with limit |
| `get_entity_properties` | Full properties by handle (dimensions: definition points, text position, displayed text) |
| `measure_distance` | Distance between two points |
| `measure_area` | Area & perimeter of closed entity |
| `count_entities` | Count + breakdown by type/layer |
| `get_drawing_extents` | Bounding box computed entity by entity (always current, no ZOOM/REGEN needed) |

#### Modify & Transform (9)
| Tool | Description |
|------|-------------|
| `move_entities` | Translate by delta vector |
| `rotate_entities` | Rotate around base point |
| `scale_entities` | Scale from base point |
| `copy_entities` | Duplicate with offset |
| `mirror_entities` | Mirror across axis line |
| `offset_entity` | Offset curve at distance |
| `trim_entity` | Trim a curve at cutting entities (`mode`: keep / remove the picked piece) |
| `extend_entity` | Extend a line/arc/open polyline end to a boundary |
| `erase_entities` | Delete by handles |
| `change_layer` | Move entities to layer |
| `change_color` | Change ACI color |

#### Block Management (5)
| Tool | Description |
|------|-------------|
| `insert_block` | Insert block by name/path |
| `list_blocks` | List definitions in drawing |
| `list_available_blocks` | List blocks from library |
| `explode_block` | Explode into components |
| `get_block_attributes` / `set_block_attribute` | Read/write attributes |

#### Dimensions & Annotations (6)
| Tool | Description |
|------|-------------|
| `add_linear_dimension` | H/V/auto dimension |
| `add_aligned_dimension` | Aligned dimension. `offset` > 0 = left of p1→p2, < 0 = right |
| `add_angular_dimension` | 3-point angle: `centerX/Y`, `pt1X/Y`, `pt2X/Y`, `arcX/Y` (the arc point picks the measured angle); `angleFormat`: decimal / dms |
| `auto_dimension_room` | 4 aligned dimensions around `minX/minY/maxX/maxY` |
| `add_radial_dimension` | Radius dimension on circle/arc |
| `create_leader` | Leader with text |
| `create_table` | Table with data; `textHeight`, `columnWidths`, `rowHeight`, `titleRow` |
| `update_text` | Modify existing text |

#### Layer Management (5)
| Tool | Description |
|------|-------------|
| `get_layers` | List all layers + properties |
| `create_layer` | Create layer with color/weight |
| `set_layer_properties` | Modify on/off/freeze/lock/color |
| `delete_layer` | Remove layer |
| `set_current_layer` | Set active layer |

#### Document & Export (6)
| Tool | Description |
|------|-------------|
| `save_drawing` | Save in place (no `path`) or Save As; returns the saved path |
| `zoom_extents` | Zoom to the real extents (synchronous) |
| `undo` | Undo N operations (queued) |
| `run_command` | Raw command / LISP expression. Queued by default (`status: queued`); `wait: true` waits for the command to finish (no LISP) |
| `export_to_pdf` | DWG → PDF (headless); `paperSize` (unquoted), `orientation`, `plotStyle`, `plotter`. Model: `area`/`window`, `scale` (`fit` or `1:500` + `drawingUnits`). Paper: `layout` |
| `export_to_dxf` | DWG → DXF (headless), versions R12…2018 |
| `export_to_image` | DWG → PNG/JPG (headless, PublishToWeb plotters, nearest predefined pixel size); `window` or `layout` |
| `batch_export` | Several DWGs → PDF/DXF/PNG/JPG, each output verified |

#### Survey: Points & Coordinate Tables (3)
| Tool | Description |
|------|-------------|
| `create_points` | POINT entities with labels (name, elevation, description) in one transaction; optional polyline joining them |
| `import_points` | CSV/TXT survey file (PENZD, PNEZD, ENZ… any order; delimiter and decimal comma detected) → points. `dryRun` to check |
| `add_survey_table` | Bearing/distance table (N 45°10'56" E), coordinate table with interior angles, area and perimeter; side and vertex labels |

#### Layouts & Paper Space (5)
| Tool | Description |
|------|-------------|
| `create_layout` | Create or reconfigure a layout: plotter, paper, orientation, plot style; optional frame. Returns the printable area (mm) |
| `add_viewport` | Viewport at an exact scale (`1:500`) or `auto`, showing a model window, a centre or the extents |
| `list_layouts` | Layouts with page setup and viewports (paper rectangle, scale, model centre) |
| `set_current_layout` | Switch tab (`Model` for model space) |
| `delete_layout` | Delete a paper layout |

#### Batch & Generation (3)
| Tool | Description |
|------|-------------|
| `execute_script_file` | Run .scr on .dwg (headless) |
| `list_available_scripts` | List .scr/.lsp in scripts dir |
| `generate_house_plan` | NL → full floor plan DWG |

### Prompts

-   **`house_generator`** — Guides the assistant to call `generate_house_plan`.

## Quick Example

```json
{
  "name": "house_generator",
  "arguments": {
    "bedrooms": "3",
    "bathrooms": "2",
    "lot_width": "12",
    "lot_depth": "9",
    "style": "open",
    "requirements": "Incluye terraza trasera y cocina integrada"
  }
}
```

## Configuration (.env)

```env
AUTOCAD_CONSOLE_PATH="C:\Program Files\Autodesk\AutoCAD 2026\accoreconsole.exe"
AUTOCAD_SCRIPTS_DIR="./scripts"
AUTOCAD_PLUGIN_URL="http://localhost:12345"
MCP_AUTOCAD_TOKEN="default-secret-token"
# Optional
AUTOCAD_PLUGIN_TIMEOUT_MS=30000      # per plugin request (default 30 s)
AUTOCAD_TEMP_DIR="C:\Temp\autocad-mcp" # generated .scr/.lsp (default: %TEMP%\autocad-mcp)
AUTOCAD_EXPORT_TIMEOUT_MS=120000     # per accoreconsole export
MCP_AUTOCAD_BUSY_WAIT_MS=20000       # plugin side: how long a request waits for an active AutoCAD command
```

## Dimensions in metre drawings

All dimension tools accept optional overrides so sizes are usable without a custom style:
`dimStyle`, `textHeight`, `arrowSize`, `precision` (trailing zeros kept: `76,00`), `decimalSeparator`,
and for angular dimensions `angleFormat` (`decimal` | `dms`). Example for a terrain in UTM metres:

```json
{ "name": "add_angular_dimension", "arguments": {
  "centerX": 557367.858, "centerY": 7186887.924,
  "pt1X": 557352.460, "pt1Y": 7186899.392, "pt2X": 557421.769, "pt2Y": 7186941.493,
  "arcX": 557370.9, "arcY": 7186892.0,
  "textHeight": 0.8, "angleFormat": "dms" } }
```

Missing required parameters now return an error (HTTP 400 from the plugin) instead of silently using 0.

## Survey points and bearing/distance tables

```jsonc
// terreno.csv:  Punto;Este;Norte;Cota;Descripcion  /  P1;557367,858;7186887,924;125,30;Mojón …
{ "name": "import_points", "arguments": { "filePath": "C:/obra/terreno.csv", "layer": "PUNTOS", "lineLayer": "LINDERO",
  "connect": "closed", "labelFields": ["name", "z"], "textHeight": 0.8, "pdmode": 35, "pdsize": 0.5 } }
{ "name": "add_survey_table", "arguments": { "handle": "<polylineHandle>", "layer": "CUADROS",
  "labelSides": "both", "areaFormat": "both" } }
```

Bearings are quadrant bearings (`N 45°10'56" E`, west as `O` or `W`), distances and area in drawing units,
interior angles from the polygon orientation (a reflex vertex gives > 180°). Defaults are Spanish
(decimal comma, "CUADRO DE RUMBOS Y DISTANCIAS"); every value is also returned as JSON.

## Sheets at scale (layouts)

Paper-space units are mm and the origin (0,0) is the lower-left corner of the printable area.
A viewport's scale is paper mm per drawing unit: `1:500` in a drawing in metres shows 1 m as 2 mm.
The drawing units come from `INSUNITS` (or `drawingUnits` when the drawing is unitless).

```jsonc
{ "name": "create_layout", "arguments": { "name": "Lamina 1", "paperSize": "ISO full bleed A3 (420.00 x 297.00 MM)", "border": true } }
{ "name": "add_viewport",  "arguments": { "layout": "Lamina 1", "scale": "1:500",
  "modelMinX": 557340, "modelMinY": 7186880, "modelMaxX": 557435, "modelMaxY": 7186960 } }   // → 190 x 160 mm, centred
{ "name": "save_drawing" }
{ "name": "export_to_pdf", "arguments": { "drawingPath": "C:/obra/terreno.dwg", "outputPath": "C:/obra/lamina1.pdf", "layout": "Lamina 1" } }
```

Without a layout, Model can also be plotted at scale: `{"window": {...}, "scale": "1:500", "drawingUnits": "m"}`.
The response reports the plotted size and warns when the window does not fit on the paper (AutoCAD clips it without saying so).

## Headless exports (accoreconsole)

- Every export runs on a **copy** of the DWG in its own temp folder (the DWG may be open in AutoCAD, but save it first), plots to a temp file and only writes `outputPath` when the file exists and is not empty. On failure the tool returns the exit code and the accoreconsole output.
- Script rules learned the hard way: one input per line; file names in double quotes; **paper names without quotes**; never end a `.scr` with a blank line (it repeats the last command; after `-PLOT` accoreconsole crashed and left `*_recover.dwg`).
- Generated `.scr`/`.lsp` files go to `%TEMP%\autocad-mcp` (or `AUTOCAD_TEMP_DIR`), never to the client's working directory, and are deleted after each export.
- `scripts/`, `blocks/` and `outputs/` default to the repository folder (not the client's working directory); override them with `AUTOCAD_SCRIPTS_DIR`, `AUTOCAD_BLOCKS_DIR`, `AUTOCAD_OUTPUTS_DIR`.

## Tests

```powershell
npm test                      # TS unit tests (no AutoCAD)
$env:AUTOCAD_IT=1; npm test   # + real exports with accoreconsole
npm run test:plugin           # plugin math (angular mapping, extents) without AutoCAD
npm run test:live -- <open.dwg> <outDir>   # prompt.md UTM case against AutoCAD + plugin (erases model space!)
node tests/live/layout-live.mjs <open.dwg in m> <outDir>   # layouts, viewports, layout PDF (erases model space, saves the drawing)
node tests/live/survey-live.mjs <open.dwg in m> <outDir>   # points import, bearing/distance tables (erases model space, saves the drawing)
```

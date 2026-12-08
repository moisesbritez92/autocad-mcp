import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema, ListResourcesRequestSchema, ReadResourceRequestSchema, ListPromptsRequestSchema, GetPromptRequestSchema, ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { spawn } from "child_process";
import path from "path";
import fs from "fs/promises";
import { fileURLToPath } from "url";
import dotenv from "dotenv";
import { sendAutoCADCommand } from "./autocadClient.js";
import { parsePointsText, readPointsFile } from "./pointsParser.js";
import { resolveHouseSpec } from "./nlpParser.js";
import { generateLayout } from "./layoutEngine.js";
import { generateLSP, writeLSPToTemp, writeRunScript } from "./lspGenerator.js";
import { validateDrawing, validateLayoutQuick, extractValidation, runSemanticPipeline } from "./validationPipeline.js";
import { AUTOCAD_CONSOLE_PATH, getTempDir, spawnConsole, runScriptOnCopy, buildModelPlotScript, buildDxfScript, buildLayoutPlotScript, parsePlotScale, plotScaleAnswer, plotMmPerUnit, parseEffectiveArea, MM_PER_UNIT, pickRasterMedia, rasterPlotterFor, fileSize, describeFailure, DXF_VERSIONS, } from "./accoreconsole.js";
// Repository root (dist/index.js → ..). Resources default to it, not to the client's cwd:
// MCP clients launch the server from their own project folder.
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Load environment variables (.env in the cwd, then the repo's .env)
dotenv.config();
dotenv.config({ path: path.join(REPO_ROOT, ".env") });
// Configuration
// AUTOCAD_CONSOLE_PATH comes from ./accoreconsole.ts (env var or the AutoCAD 2026 default).
const SCRIPTS_DIR = process.env.AUTOCAD_SCRIPTS_DIR || path.join(REPO_ROOT, "scripts");
const BLOCKS_DIR = process.env.AUTOCAD_BLOCKS_DIR || path.join(REPO_ROOT, "blocks");
// Generated .scr/.lsp files go to the OS temp folder, never to the client's working directory.
const TEMP_DIR = getTempDir();
const OUTPUTS_DIR = process.env.AUTOCAD_OUTPUTS_DIR || path.join(REPO_ROOT, "outputs");
const SEMANTIC_SCRIPT = process.env.SEMANTIC_EXTRACT_SCRIPT || path.join(REPO_ROOT, "scripts", "semantic_extract.py");
const HOUSE_PROMPT_NAME = "house_generator";
const EXPORT_TIMEOUT_MS = Number(process.env.AUTOCAD_EXPORT_TIMEOUT_MS) || 120_000;
function summarizeExecution(stdout, stderr, hadError = false) {
    const combined = `${stdout}\n${stderr}`.trim();
    const lines = combined.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    const successHints = [
        /loaded successfully!?/i,
        /completed successfully/i,
        /success/i
    ];
    const failureHints = [
        /error/i,
        /exception/i,
        /invalid/i,
        /failed/i,
        /fatal/i,
        /not found/i
    ];
    const successLine = lines.find(line => successHints.some(pattern => pattern.test(line)));
    const failureLine = lines.find(line => failureHints.some(pattern => pattern.test(line)));
    if (hadError || failureLine) {
        return `Summary: FAILED${failureLine ? ` — ${failureLine}` : ""}`;
    }
    if (successLine) {
        return `Summary: OK — ${successLine}`;
    }
    if (stdout && !stderr) {
        return "Summary: OK — command completed with output";
    }
    if (!stdout && !stderr) {
        return "Summary: OK — no output";
    }
    return "Summary: OK — command completed";
}
const server = new Server({
    name: "autocad-mcp-server",
    version: "1.0.0",
}, {
    capabilities: {
        resources: {},
        prompts: {},
        tools: {},
    },
});
/**
 * Helper to list script files in a directory
 */
async function listScripts(dir) {
    const results = [];
    try {
        // Check if directory exists first
        try {
            await fs.access(dir);
        }
        catch {
            return [];
        }
        const list = await fs.readdir(dir, { withFileTypes: true });
        for (const file of list) {
            const fullPath = path.join(dir, file.name);
            if (file.isDirectory()) {
                const subResults = await listScripts(fullPath);
                results.push(...subResults);
            }
            else if (file.name.endsWith(".scr") || file.name.endsWith(".lsp")) {
                results.push(fullPath);
            }
        }
    }
    catch (error) {
        console.error(`Error listing scripts in ${dir}:`, error);
    }
    return results;
}
// Handler for listing resources
server.setRequestHandler(ListResourcesRequestSchema, async () => {
    const scripts = await listScripts(SCRIPTS_DIR);
    return {
        resources: scripts.map(scriptPath => ({
            uri: `autocad://scripts/${path.basename(scriptPath)}`,
            name: path.basename(scriptPath),
            mimeType: "text/plain",
            description: `AutoCAD Script: ${scriptPath}`
        }))
    };
});
// Handler for reading resources
server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
    const url = new URL(request.params.uri);
    if (url.protocol !== "autocad:" || url.pathname.indexOf("/scripts/") !== 0) {
        throw new McpError(ErrorCode.InvalidRequest, `Invalid URI: ${request.params.uri}`);
    }
    const scriptName = path.basename(url.pathname);
    // Scan to find the full path again (security: prevent path traversal)
    const scripts = await listScripts(SCRIPTS_DIR);
    const foundScript = scripts.find(s => path.basename(s) === scriptName);
    if (!foundScript) {
        throw new McpError(ErrorCode.InvalidRequest, `Script not found: ${scriptName}`);
    }
    const content = await fs.readFile(foundScript, "utf-8");
    return {
        contents: [{
                uri: request.params.uri,
                mimeType: "text/plain",
                text: content
            }]
    };
});
// Prompt templates for MCP clients
server.setRequestHandler(ListPromptsRequestSchema, async () => {
    return {
        prompts: [
            {
                name: HOUSE_PROMPT_NAME,
                title: "Generar Casa 2D en AutoCAD",
                description: "Construye un prompt guiado para generar una casa usando la tool generate_house_plan.",
                arguments: [
                    { name: "bedrooms", description: "Cantidad de dormitorios (ej. 3)", required: false },
                    { name: "bathrooms", description: "Cantidad de banos (ej. 2)", required: false },
                    { name: "lot_width", description: "Ancho del lote en metros (ej. 10)", required: false },
                    { name: "lot_depth", description: "Fondo del lote en metros (ej. 8)", required: false },
                    { name: "style", description: "Estilo de distribucion: compact | linear | open", required: false },
                    { name: "requirements", description: "Requisitos extra en lenguaje natural", required: false },
                    { name: "output_path", description: "Ruta completa opcional del DWG de salida", required: false }
                ]
            }
        ]
    };
});
server.setRequestHandler(GetPromptRequestSchema, async (request) => {
    if (request.params.name !== HOUSE_PROMPT_NAME) {
        throw new McpError(ErrorCode.InvalidParams, `Prompt not found: ${request.params.name}`);
    }
    const args = request.params.arguments ?? {};
    const bedrooms = args.bedrooms ?? "3";
    const bathrooms = args.bathrooms ?? "2";
    const lotWidth = args.lot_width ?? "10";
    const lotDepth = args.lot_depth ?? "8";
    const style = args.style ?? "linear";
    const requirements = args.requirements ?? "Cocina-sala integrada y buena ventilacion";
    const outputPath = args.output_path;
    const description = `Casa de ${bedrooms} dormitorios, ${bathrooms} banos, lote ${lotWidth}x${lotDepth}, estilo ${style}. ${requirements}`.trim();
    const payload = {
        description,
        lot_width: Number(lotWidth),
        lot_depth: Number(lotDepth),
        style,
        ...(typeof outputPath === "string" && outputPath ? { output_path: outputPath } : {})
    };
    return {
        description: "Prompt para generar una casa en AutoCAD mediante generate_house_plan.",
        messages: [
            {
                role: "user",
                content: {
                    type: "text",
                    text: [
                        "Genera una casa 2D en AutoCAD usando la tool generate_house_plan.",
                        "No inventes herramientas ni comandos fuera del MCP disponible.",
                        "Usa exactamente este payload JSON como argumentos:",
                        JSON.stringify(payload, null, 2),
                        "Despues de ejecutar, resume capas, habitaciones y ruta final del DWG generado."
                    ].join("\n\n")
                }
            }
        ]
    };
});
// Optional formatting shared by the dimension tools (applied as per-dimension overrides).
const DIM_FORMAT_PROPS = {
    dimStyle: { type: "string", description: "Existing dimension style name (default: current style)" },
    textHeight: { type: "number", description: "Text height in drawing units (e.g. 0.25 for metres). Also scales gaps/extension offsets; arrows default to the same size" },
    arrowSize: { type: "number", description: "Arrowhead size in drawing units" },
    precision: { type: "number", description: "Decimal places (0-8). Trailing zeros are kept, e.g. 76,00" },
    decimalSeparator: { type: "string", description: "Decimal separator: \",\" or \".\"" },
};
// Plot area options shared by export_to_pdf / export_to_image / batch_export.
const PLOT_AREA_PROPS = {
    layout: { type: "string", description: "Paper-space layout to plot instead of Model (e.g. one made with create_layout). Without paperSize the layout's own page setup is used (plotter, paper, orientation and the viewport scales); with paperSize the layout is plotted at 1:1 on that paper. Names with spaces are fine." },
    area: { type: "string", enum: ["extents", "window"], description: "Model only. extents (default) or window (needs 'window')" },
    window: {
        type: "object",
        description: "Model only. Area to plot in drawing coordinates",
        properties: { minX: { type: "number" }, minY: { type: "number" }, maxX: { type: "number" }, maxY: { type: "number" } },
        required: ["minX", "minY", "maxX", "maxY"],
    },
};
// Options shared by create_points and import_points (passed to the plugin's CreatePoints).
const POINT_DRAW_PROPS = {
    layer: { type: "string", description: "Layer for the points (created if missing), e.g. 'PUNTOS'" },
    labelLayer: { type: "string", description: "Layer for the labels (default: same as layer; created if missing)" },
    lineLayer: { type: "string", description: "Layer for the connecting polyline (default: same as layer)" },
    labels: { type: "boolean", description: "Write labels next to each point (default true)" },
    labelFields: { type: "array", items: { type: "string", enum: ["name", "z", "description"] }, description: "Label lines, in order (default ['name'])" },
    textHeight: { type: "number", description: "Label height in drawing units (default 1.0; in a drawing in metres 1.0 = 2 mm at 1:500)" },
    elevationPrecision: { type: "number", description: "Decimals of the elevation label (default 2)" },
    decimalSeparator: { type: "string", enum: [",", "."], description: "Decimal separator in labels (default ',')" },
    use3d: { type: "boolean", description: "Place points at their elevation (Z). Default false: Z = 0, elevation only in the label" },
    connect: { type: "string", enum: ["none", "open", "closed"], description: "Join the points in order with a polyline (default none). 'closed' for a parcel boundary" },
    pdmode: { type: "number", description: "Point style for the drawing (PDMODE), e.g. 3 = X, 35 = circle with cross. Points are dots with 0" },
    pdsize: { type: "number", description: "Point size (PDSIZE): > 0 drawing units, < 0 % of the screen" },
};
// Handler for listing tools
server.setRequestHandler(ListToolsRequestSchema, async () => {
    return {
        tools: [
            // ── Existing Core Tools ─────────────────────────────────────────
            {
                name: "execute_script_file",
                description: "Executes an AutoCAD script (.scr) against a drawing (.dwg) using accoreconsole (headless). Best for batch processing.",
                inputSchema: {
                    type: "object",
                    properties: {
                        drawingPath: { type: "string", description: "Full path to the .dwg file to process" },
                        scriptPath: { type: "string", description: "Full path to the .scr script to run" },
                        timeout: { type: "number", description: "Timeout in seconds (default: 60)" }
                    },
                    required: ["drawingPath", "scriptPath"]
                }
            },
            {
                name: "list_available_scripts",
                description: "Lists all available .scr and .lsp files in the configured scripts directory.",
                inputSchema: { type: "object", properties: {} }
            },
            {
                name: "create_line",
                description: "Creates a line in the active AutoCAD document (requires running Plugin).",
                inputSchema: {
                    type: "object",
                    properties: {
                        startX: { type: "number", description: "Start X coordinate" },
                        startY: { type: "number", description: "Start Y coordinate" },
                        endX: { type: "number", description: "End X coordinate" },
                        endY: { type: "number", description: "End Y coordinate" },
                        layer: { type: "string", description: "Target layer name (optional)" }
                    },
                    required: ["startX", "startY", "endX", "endY"]
                }
            },
            {
                name: "get_layers",
                description: "Gets all layers with their properties (color, state, lineweight) in the active document.",
                inputSchema: { type: "object", properties: {} }
            },
            {
                name: "create_layer",
                description: "Creates a new layer in the active AutoCAD document.",
                inputSchema: {
                    type: "object",
                    properties: {
                        name: { type: "string", description: "Name of the new layer" },
                        color: { type: "number", description: "ACI color index (default: 7 white)" },
                        lineWeight: { type: "string", description: "Line weight e.g. 'LineWeight025' (optional)" }
                    },
                    required: ["name"]
                }
            },
            {
                name: "insert_block",
                description: "Inserts a block (DWG) into the current drawing.",
                inputSchema: {
                    type: "object",
                    properties: {
                        blockName: { type: "string", description: "Name of the block definition." },
                        blockPath: { type: "string", description: "Full path to DWG file if block is not loaded." },
                        x: { type: "number", description: "Insertion X coordinate" },
                        y: { type: "number", description: "Insertion Y coordinate" },
                        scale: { type: "number", description: "Uniform scale factor (default 1.0)" },
                        rotation: { type: "number", description: "Rotation in degrees (default 0.0)" }
                    },
                    required: ["blockName", "x", "y"]
                }
            },
            {
                name: "run_command",
                description: "Sends a command string to the AutoCAD command line (supports LISP expressions). By default the command is QUEUED and runs after the response (status 'queued'): verify the result afterwards. With wait=true it runs via Editor.CommandAsync and returns only when AutoCAD has consumed every input (no LISP; separate inputs with spaces, quote inputs that contain spaces, \"\" = Enter), returning the last prompt. If the inputs run out, AutoCAD ends the command (e.g. LINE without a final \"\") — check lastPrompt.",
                inputSchema: {
                    type: "object",
                    properties: {
                        command: { type: "string", description: "AutoCAD command or LISP expression, e.g. '-PLOT Y Model \"DWG To PDF.pc3\" ...'" },
                        wait: { type: "boolean", description: "Wait until the command finishes (default false = queued). Not for LISP expressions." }
                    },
                    required: ["command"]
                }
            },
            {
                name: "generate_house_plan",
                description: "Generates a complete 2D architectural floor plan from natural language or structured JSON. Applies zones, proportions, lighting rules. Produces wall shells via REGION/SUBTRACT, inserts door/window blocks, labels rooms, saves DWG.",
                inputSchema: {
                    type: "object",
                    properties: {
                        description: { type: "string", description: "Natural language description OR JSON string with HouseSpec fields." },
                        lot_width: { type: "number", description: "Lot width in metres" },
                        lot_depth: { type: "number", description: "Lot depth in metres" },
                        rooms: {
                            type: "array",
                            description: "Explicit room list",
                            items: {
                                type: "object",
                                properties: {
                                    type: { type: "string" },
                                    count: { type: "number" },
                                    label: { type: "string" }
                                },
                                required: ["type", "count"]
                            }
                        },
                        style: { type: "string", enum: ["compact", "linear", "open"] },
                        include_terrace: { type: "boolean" },
                        output_path: { type: "string", description: "Full path to output .dwg file" }
                    },
                    required: ["description"]
                }
            },
            // ── Geometry Advanced ───────────────────────────────────────────
            {
                name: "create_circle",
                description: "Creates a circle in the active drawing.",
                inputSchema: {
                    type: "object",
                    properties: {
                        centerX: { type: "number", description: "Center X" },
                        centerY: { type: "number", description: "Center Y" },
                        radius: { type: "number", description: "Radius" },
                        layer: { type: "string", description: "Target layer (optional)" }
                    },
                    required: ["centerX", "centerY", "radius"]
                }
            },
            {
                name: "create_arc",
                description: "Creates an arc by center, radius, start and end angles (degrees).",
                inputSchema: {
                    type: "object",
                    properties: {
                        centerX: { type: "number" }, centerY: { type: "number" },
                        radius: { type: "number" },
                        startAngle: { type: "number", description: "Start angle in degrees" },
                        endAngle: { type: "number", description: "End angle in degrees" },
                        layer: { type: "string" }
                    },
                    required: ["centerX", "centerY", "radius", "startAngle", "endAngle"]
                }
            },
            {
                name: "create_polyline",
                description: "Creates a polyline (open or closed) from an array of points with optional bulge values for arcs.",
                inputSchema: {
                    type: "object",
                    properties: {
                        points: {
                            type: "array",
                            description: "Array of {x, y, bulge?} objects. bulge=0 for straight, bulge=1 for semicircle",
                            items: { type: "object", properties: { x: { type: "number" }, y: { type: "number" }, bulge: { type: "number" } }, required: ["x", "y"] }
                        },
                        closed: { type: "boolean", description: "Close the polyline (default false)" },
                        layer: { type: "string" }
                    },
                    required: ["points"]
                }
            },
            {
                name: "create_rectangle",
                description: "Creates a closed rectangular polyline from two corner points.",
                inputSchema: {
                    type: "object",
                    properties: {
                        x1: { type: "number" }, y1: { type: "number" },
                        x2: { type: "number" }, y2: { type: "number" },
                        layer: { type: "string" }
                    },
                    required: ["x1", "y1", "x2", "y2"]
                }
            },
            {
                name: "create_ellipse",
                description: "Creates an ellipse by center, major/minor radii, and rotation.",
                inputSchema: {
                    type: "object",
                    properties: {
                        centerX: { type: "number" }, centerY: { type: "number" },
                        majorRadius: { type: "number" }, minorRadius: { type: "number" },
                        rotation: { type: "number", description: "Major axis rotation in degrees (default 0)" },
                        layer: { type: "string" }
                    },
                    required: ["centerX", "centerY", "majorRadius", "minorRadius"]
                }
            },
            {
                name: "create_spline",
                description: "Creates a spline curve through fit points.",
                inputSchema: {
                    type: "object",
                    properties: {
                        points: {
                            type: "array", items: { type: "object", properties: { x: { type: "number" }, y: { type: "number" } }, required: ["x", "y"] }
                        },
                        closed: { type: "boolean" },
                        layer: { type: "string" }
                    },
                    required: ["points"]
                }
            },
            {
                name: "create_hatch",
                description: "Creates a hatch fill inside boundary entities.",
                inputSchema: {
                    type: "object",
                    properties: {
                        boundaryHandles: { type: "array", items: { type: "string" }, description: "Hex handles of boundary curves" },
                        pattern: { type: "string", description: "Pattern name: SOLID, ANSI31, ANSI37, etc. (default SOLID)" },
                        scale: { type: "number", description: "Pattern scale (default 1.0)" },
                        angle: { type: "number", description: "Pattern angle in degrees" },
                        layer: { type: "string" }
                    },
                    required: ["boundaryHandles"]
                }
            },
            // ── Query & Measurement ─────────────────────────────────────────
            {
                name: "query_entities",
                description: "Searches for entities by type and/or layer. Returns handles and basic properties.",
                inputSchema: {
                    type: "object",
                    properties: {
                        entityType: { type: "string", description: "Filter by type: Line, Circle, Arc, Polyline, BlockReference, DBText, MText, Hatch, etc." },
                        layer: { type: "string", description: "Filter by layer name" },
                        limit: { type: "number", description: "Max results (default 100)" }
                    }
                }
            },
            {
                name: "get_entity_properties",
                description: "Gets detailed properties of an entity by its hex handle. For dimensions it also returns the definition points (xLine1Point, xLine2Point, dimLinePoint / centerPoint, arcPoint), textPosition, the displayed text, text height and arrow size.",
                inputSchema: {
                    type: "object",
                    properties: {
                        handle: { type: "string", description: "Hex handle of the entity" }
                    },
                    required: ["handle"]
                }
            },
            {
                name: "measure_distance",
                description: "Measures the distance between two points.",
                inputSchema: {
                    type: "object",
                    properties: {
                        x1: { type: "number" }, y1: { type: "number" },
                        x2: { type: "number" }, y2: { type: "number" }
                    },
                    required: ["x1", "y1", "x2", "y2"]
                }
            },
            {
                name: "measure_area",
                description: "Measures the area and perimeter of a closed entity (Polyline, Circle, Region, Hatch).",
                inputSchema: {
                    type: "object",
                    properties: {
                        handle: { type: "string", description: "Hex handle of the entity" }
                    },
                    required: ["handle"]
                }
            },
            {
                name: "count_entities",
                description: "Counts entities in the drawing, optionally filtered by type and/or layer. Returns total and breakdown by type.",
                inputSchema: {
                    type: "object",
                    properties: {
                        entityType: { type: "string", description: "Filter by entity type" },
                        layer: { type: "string", description: "Filter by layer" }
                    }
                }
            },
            {
                name: "get_drawing_extents",
                description: "Returns the bounding box of the model-space entities, computed entity by entity (always current, no ZOOM/REGEN needed). Returns empty=true when there are no entities.",
                inputSchema: { type: "object", properties: {} }
            },
            // ── Modify / Transform ──────────────────────────────────────────
            {
                name: "move_entities",
                description: "Moves entities by a displacement vector (deltaX, deltaY).",
                inputSchema: {
                    type: "object",
                    properties: {
                        handles: { type: "array", items: { type: "string" }, description: "Hex handles of entities to move" },
                        deltaX: { type: "number" }, deltaY: { type: "number" }
                    },
                    required: ["handles", "deltaX", "deltaY"]
                }
            },
            {
                name: "rotate_entities",
                description: "Rotates entities around a base point by an angle in degrees.",
                inputSchema: {
                    type: "object",
                    properties: {
                        handles: { type: "array", items: { type: "string" } },
                        baseX: { type: "number" }, baseY: { type: "number" },
                        angle: { type: "number", description: "Rotation angle in degrees" }
                    },
                    required: ["handles", "baseX", "baseY", "angle"]
                }
            },
            {
                name: "scale_entities",
                description: "Scales entities from a base point by a scale factor.",
                inputSchema: {
                    type: "object",
                    properties: {
                        handles: { type: "array", items: { type: "string" } },
                        baseX: { type: "number" }, baseY: { type: "number" },
                        factor: { type: "number", description: "Scale factor (e.g. 2.0 = double size)" }
                    },
                    required: ["handles", "baseX", "baseY", "factor"]
                }
            },
            {
                name: "copy_entities",
                description: "Duplicates entities with an offset displacement. Returns handles of new copies.",
                inputSchema: {
                    type: "object",
                    properties: {
                        handles: { type: "array", items: { type: "string" } },
                        deltaX: { type: "number" }, deltaY: { type: "number" }
                    },
                    required: ["handles", "deltaX", "deltaY"]
                }
            },
            {
                name: "mirror_entities",
                description: "Mirrors entities across an axis line. Optionally erases the source.",
                inputSchema: {
                    type: "object",
                    properties: {
                        handles: { type: "array", items: { type: "string" } },
                        axisX1: { type: "number" }, axisY1: { type: "number" },
                        axisX2: { type: "number" }, axisY2: { type: "number" },
                        eraseSource: { type: "boolean", description: "Delete original entities (default false)" }
                    },
                    required: ["handles", "axisX1", "axisY1", "axisX2", "axisY2"]
                }
            },
            {
                name: "offset_entity",
                description: "Creates an offset copy of a curve (line, polyline, circle, arc, spline) at a given distance.",
                inputSchema: {
                    type: "object",
                    properties: {
                        handle: { type: "string", description: "Hex handle of the curve" },
                        distance: { type: "number", description: "Offset distance (positive = one side, negative = other side)" }
                    },
                    required: ["handle", "distance"]
                }
            },
            {
                name: "erase_entities",
                description: "Deletes entities from the drawing by their handles.",
                inputSchema: {
                    type: "object",
                    properties: {
                        handles: { type: "array", items: { type: "string" }, description: "Hex handles of entities to erase" }
                    },
                    required: ["handles"]
                }
            },
            {
                name: "change_layer",
                description: "Moves entities to a different layer.",
                inputSchema: {
                    type: "object",
                    properties: {
                        handles: { type: "array", items: { type: "string" } },
                        layer: { type: "string", description: "Target layer name" }
                    },
                    required: ["handles", "layer"]
                }
            },
            {
                name: "change_color",
                description: "Changes the color of entities by ACI color index.",
                inputSchema: {
                    type: "object",
                    properties: {
                        handles: { type: "array", items: { type: "string" } },
                        color: { type: "number", description: "ACI color index (1=red, 2=yellow, 3=green, 4=cyan, 5=blue, 6=magenta, 7=white)" }
                    },
                    required: ["handles", "color"]
                }
            },
            // ── Block Management ────────────────────────────────────────────
            {
                name: "list_blocks",
                description: "Lists all block definitions in the current drawing with reference counts.",
                inputSchema: { type: "object", properties: {} }
            },
            {
                name: "list_available_blocks",
                description: "Lists available block files from the blocks library directory.",
                inputSchema: { type: "object", properties: {} }
            },
            {
                name: "explode_block",
                description: "Explodes a block reference into its component entities. Returns handles of new entities.",
                inputSchema: {
                    type: "object",
                    properties: {
                        handle: { type: "string", description: "Hex handle of the block reference to explode" }
                    },
                    required: ["handle"]
                }
            },
            {
                name: "get_block_attributes",
                description: "Gets all attribute tag/value pairs from a block reference.",
                inputSchema: {
                    type: "object",
                    properties: {
                        handle: { type: "string", description: "Hex handle of the block reference" }
                    },
                    required: ["handle"]
                }
            },
            {
                name: "set_block_attribute",
                description: "Sets the value of an attribute in a block reference by tag name.",
                inputSchema: {
                    type: "object",
                    properties: {
                        handle: { type: "string", description: "Hex handle of the block reference" },
                        tag: { type: "string", description: "Attribute tag name" },
                        value: { type: "string", description: "New value for the attribute" }
                    },
                    required: ["handle", "tag", "value"]
                }
            },
            // ── Dimensions ──────────────────────────────────────────────────
            {
                name: "add_linear_dimension",
                description: "Adds a linear (horizontal/vertical/auto) dimension between two points.",
                inputSchema: {
                    type: "object",
                    properties: {
                        x1: { type: "number" }, y1: { type: "number" },
                        x2: { type: "number" }, y2: { type: "number" },
                        offset: { type: "number", description: "Distance from measured line to dim line (default 1.0)" },
                        orientation: { type: "string", enum: ["H", "V", "auto"], description: "Horizontal, Vertical, or auto-detect" },
                        layer: { type: "string" },
                        ...DIM_FORMAT_PROPS
                    },
                    required: ["x1", "y1", "x2", "y2"]
                }
            },
            {
                name: "add_aligned_dimension",
                description: "Adds an aligned dimension between two points (follows the angle of the line).",
                inputSchema: {
                    type: "object",
                    properties: {
                        x1: { type: "number" }, y1: { type: "number" },
                        x2: { type: "number" }, y2: { type: "number" },
                        offset: { type: "number", description: "Perpendicular distance from p1→p2 to the dimension line (default 1.0). POSITIVE = to the LEFT of the direction p1→p2, negative = to the right. For a polygon listed counter-clockwise, a positive offset places dimensions inside; use a negative one to place them outside." },
                        layer: { type: "string" },
                        ...DIM_FORMAT_PROPS
                    },
                    required: ["x1", "y1", "x2", "y2"]
                }
            },
            {
                name: "add_radial_dimension",
                description: "Adds a radius dimension to a circle or arc entity.",
                inputSchema: {
                    type: "object",
                    properties: {
                        handle: { type: "string", description: "Hex handle of Circle or Arc entity" },
                        leaderLength: { type: "number", description: "Length of the leader line (default 2.0)" },
                        layer: { type: "string" },
                        ...DIM_FORMAT_PROPS
                    },
                    required: ["handle"]
                }
            },
            // ── Text & Annotations ──────────────────────────────────────────
            {
                name: "create_mtext",
                description: "Creates multiline text (MText) with formatting support.",
                inputSchema: {
                    type: "object",
                    properties: {
                        x: { type: "number" }, y: { type: "number" },
                        text: { type: "string", description: "Text content (supports \\P for newlines)" },
                        height: { type: "number", description: "Text height (default 0.25)" },
                        width: { type: "number", description: "Boundary width (default 10)" },
                        rotation: { type: "number", description: "Rotation in degrees" },
                        layer: { type: "string" }
                    },
                    required: ["x", "y", "text"]
                }
            },
            {
                name: "create_text",
                description: "Creates single-line text (DBText).",
                inputSchema: {
                    type: "object",
                    properties: {
                        x: { type: "number" }, y: { type: "number" },
                        text: { type: "string" },
                        height: { type: "number", description: "Text height (default 0.25)" },
                        rotation: { type: "number", description: "Rotation in degrees" },
                        layer: { type: "string" }
                    },
                    required: ["x", "y", "text"]
                }
            },
            {
                name: "create_leader",
                description: "Creates a leader (arrow annotation) with optional text.",
                inputSchema: {
                    type: "object",
                    properties: {
                        points: {
                            type: "array",
                            items: { type: "object", properties: { x: { type: "number" }, y: { type: "number" } }, required: ["x", "y"] },
                            description: "Leader vertices from arrow tip to text point (min 2)"
                        },
                        text: { type: "string", description: "Annotation text at the end of the leader" },
                        layer: { type: "string" }
                    },
                    required: ["points"]
                }
            },
            {
                name: "create_table",
                description: "Creates a table (insertion point = top-left corner) with specified rows, columns, and data. Row 0 is a normal header row (one cell per column) unless titleRow=true. Rows grow automatically if the text does not fit.",
                inputSchema: {
                    type: "object",
                    properties: {
                        x: { type: "number" }, y: { type: "number" },
                        rows: { type: "number" }, columns: { type: "number" },
                        textHeight: { type: "number", description: "Text height for every cell, in drawing units (e.g. 0.5 in a drawing in metres). Default: the table style's height" },
                        rowHeight: { type: "number", description: "Row height (default: textHeight + 2*cellMargin, or 0.8 without textHeight)" },
                        columnWidth: { type: "number", description: "Width for all columns (default 3.0)" },
                        columnWidths: { type: "array", items: { type: "number" }, description: "Width of each column (overrides columnWidth); length must equal columns" },
                        cellMargin: { type: "number", description: "Cell margin (default 0.4*textHeight when textHeight is given)" },
                        titleRow: { type: "boolean", description: "Make row 0 a merged title row (default false)" },
                        data: { type: "array", items: { type: "array", items: { type: "string" } }, description: "2D array of cell values" },
                        layer: { type: "string" }
                    },
                    required: ["x", "y", "rows", "columns"]
                }
            },
            {
                name: "update_text",
                description: "Updates the content of a text entity (DBText or MText).",
                inputSchema: {
                    type: "object",
                    properties: {
                        handle: { type: "string", description: "Hex handle of the text entity" },
                        text: { type: "string", description: "New text content" }
                    },
                    required: ["handle", "text"]
                }
            },
            // ── Layer Management ────────────────────────────────────────────
            {
                name: "set_layer_properties",
                description: "Modifies properties of an existing layer (color, on/off, freeze, lock, lineweight).",
                inputSchema: {
                    type: "object",
                    properties: {
                        name: { type: "string", description: "Layer name" },
                        color: { type: "number", description: "ACI color index" },
                        isOff: { type: "boolean" },
                        isFrozen: { type: "boolean" },
                        isLocked: { type: "boolean" },
                        lineWeight: { type: "string" }
                    },
                    required: ["name"]
                }
            },
            {
                name: "delete_layer",
                description: "Deletes a layer from the drawing (cannot delete layer '0' or 'Defpoints').",
                inputSchema: {
                    type: "object",
                    properties: {
                        name: { type: "string", description: "Layer name to delete" }
                    },
                    required: ["name"]
                }
            },
            {
                name: "set_current_layer",
                description: "Sets the current/active layer for new entities.",
                inputSchema: {
                    type: "object",
                    properties: {
                        name: { type: "string", description: "Layer name to set as current" }
                    },
                    required: ["name"]
                }
            },
            // ── Document Operations ─────────────────────────────────────────
            {
                name: "save_drawing",
                description: "Saves the current drawing in place (when 'path' is omitted) or to another file. Returns the final saved path. A drawing that was never saved needs 'path'.",
                inputSchema: {
                    type: "object",
                    properties: {
                        path: { type: "string", description: "Optional absolute .dwg path (omit to save over the open file)" }
                    }
                }
            },
            {
                name: "zoom_extents",
                description: "Zooms the model-space view to the real extents of all entities. Done synchronously (no queued ZOOM).",
                inputSchema: { type: "object", properties: {} }
            },
            {
                name: "undo",
                description: "Undo the last N operations. Queued: it runs after the response (status 'queued'), so verify the drawing afterwards.",
                inputSchema: {
                    type: "object",
                    properties: {
                        count: { type: "number", description: "Number of operations to undo (default 1)" }
                    }
                }
            },
            // ── Survey: points and coordinate tables (live plugin) ──────────
            {
                name: "create_points",
                description: "Creates survey points (POINT entities) in one transaction, with labels (name, elevation, description) and optionally a polyline joining them. Plan coordinates: x = East, y = North. Returns the handles and the extents.",
                inputSchema: {
                    type: "object",
                    properties: {
                        points: {
                            type: "array",
                            items: {
                                type: "object",
                                properties: { x: { type: "number", description: "East" }, y: { type: "number", description: "North" }, z: { type: "number" }, name: { type: "string" }, description: { type: "string" } },
                                required: ["x", "y"],
                            },
                        },
                        ...POINT_DRAW_PROPS,
                    },
                    required: ["points"]
                }
            },
            {
                name: "import_points",
                description: "Imports a survey points file (CSV/TXT) into the open drawing: any column order (PENZD, PNEZD, ENZ, …), delimiter (tab, ';', ',', spaces) and decimal separator (',' or '.') detected automatically, header line skipped. Warns when E and N look swapped for UTM. dryRun only parses and shows the result. Then use add_survey_table on the boundary polyline.",
                inputSchema: {
                    type: "object",
                    properties: {
                        filePath: { type: "string", description: "Absolute path of the .csv/.txt file" },
                        format: { type: "string", description: "Column order: P = name, E/X = east, N/Y = north, Z = elevation, D = description, - = ignore. Default PENZD" },
                        delimiter: { type: "string", enum: ["auto", ",", ";", "tab", "space"], description: "Default auto" },
                        fileDecimalSeparator: { type: "string", enum: ["auto", ".", ","], description: "Decimal separator used in the FILE (default auto)" },
                        skipInvalid: { type: "boolean", description: "Import the valid lines even if some are invalid (default false: nothing is drawn)" },
                        dryRun: { type: "boolean", description: "Only parse the file and report (nothing is drawn)" },
                        ...POINT_DRAW_PROPS,
                    },
                    required: ["filePath"]
                }
            },
            {
                name: "add_survey_table",
                description: "Computes and draws the bearing/distance table (CUADRO DE RUMBOS Y DISTANCIAS: side, bearing N 45°12'30\" E, distance, perimeter and area) and the coordinate table (vertex, East, North, interior angle) of a polyline or a list of points, optionally labelling each side with its distance/bearing and each vertex with its name. Returns all values (also usable with both tables off). Interior angles and inside/outside follow the polygon orientation.",
                inputSchema: {
                    type: "object",
                    properties: {
                        handle: { type: "string", description: "Polyline handle (closed for a parcel). Arcs use their chord" },
                        points: { type: "array", items: { type: "object", properties: { x: { type: "number" }, y: { type: "number" } }, required: ["x", "y"] }, description: "Vertices instead of a polyline" },
                        closed: { type: "boolean", description: "With points: closed figure (default true)" },
                        reverse: { type: "boolean", description: "Reverse the vertex order" },
                        vertexNames: { type: "array", items: { type: "string" }, description: "One name per vertex (default P1, P2, …)" },
                        vertexPrefix: { type: "string", description: "Prefix of the default names (default 'P')" },
                        startIndex: { type: "number", description: "First number of the default names (default 1)" },
                        bearingTable: { type: "boolean", description: "Draw the bearing/distance table (default true)" },
                        coordinateTable: { type: "boolean", description: "Draw the coordinate table (default true)" },
                        includeInteriorAngles: { type: "boolean", description: "Interior angle column (closed figures, default true)" },
                        includeAzimuth: { type: "boolean", description: "Azimuth column in the bearing table (default false)" },
                        areaFormat: { type: "string", enum: ["m2", "ha", "both", "none"], description: "Area row of a closed figure (default m2)" },
                        x: { type: "number", description: "Top-left corner of the tables (default: right of the figure)" },
                        y: { type: "number" },
                        textHeight: { type: "number", description: "Text height in drawing units (default 1.0)" },
                        precision: { type: "number", description: "Decimals of distances and area (default 2)" },
                        coordinatePrecision: { type: "number", description: "Decimals of coordinates (default 2)" },
                        secondsDecimals: { type: "number", description: "Decimals of the seconds in bearings and angles (default 0)" },
                        decimalSeparator: { type: "string", enum: [",", "."], description: "Default ','" },
                        westLetter: { type: "string", enum: ["O", "W"], description: "West in bearings: O (oeste, default) or W" },
                        labelSides: { type: "string", enum: ["none", "distance", "bearing", "both"], description: "Text along each side: distance outside, bearing inside (default none)" },
                        labelVertices: { type: "boolean", description: "Vertex names outside each vertex (default false)" },
                        layer: { type: "string", description: "Layer for tables and labels (created if missing)" },
                        labelLayer: { type: "string", description: "Layer for side/vertex labels (default: layer)" },
                        bearingTitle: { type: "string", description: "Default 'CUADRO DE RUMBOS Y DISTANCIAS'" },
                        coordinateTitle: { type: "string", description: "Default 'CUADRO DE COORDENADAS'" }
                    }
                }
            },
            // ── Layouts / paper space (live plugin) ─────────────────────────
            {
                name: "create_layout",
                description: "Creates a paper-space layout (or reconfigures an existing one) with its page setup: plotter, paper, orientation, plot style, plot area Layout at 1:1. Does not switch tabs unless activate=true. Removes the default viewport of a new layout, so place viewports with add_viewport. Paper-space units are mm; (0,0) is the lower-left corner of the printable area, returned as printableArea. Then save_drawing and export_to_pdf with 'layout'.",
                inputSchema: {
                    type: "object",
                    properties: {
                        name: { type: "string", description: "Layout (tab) name, e.g. 'Lamina 1'" },
                        plotter: { type: "string", description: "PC3 plotter (default 'DWG To PDF.pc3')" },
                        paperSize: { type: "string", description: "Paper, canonical or as listed (default 'ISO full bleed A3 (420.00 x 297.00 MM)'). Full-bleed papers have no margins" },
                        orientation: { type: "string", enum: ["landscape", "portrait"], description: "Default landscape" },
                        plotStyle: { type: "string", description: "Plot style table (default monochrome.ctb; '.' = none)" },
                        border: { type: "boolean", description: "Draw a closed rectangle (sheet frame) inside the printable area" },
                        borderMargin: { type: "number", description: "Frame inset from the printable area edge in mm (default 10)" },
                        borderLayer: { type: "string", description: "Existing layer for the frame" },
                        keepDefaultViewport: { type: "boolean", description: "Keep the viewport AutoCAD creates in a new layout (default false)" },
                        activate: { type: "boolean", description: "Switch to the layout tab afterwards (default false)" }
                    },
                    required: ["name"]
                }
            },
            {
                name: "add_viewport",
                description: "Adds a viewport to a paper layout showing model space at an exact scale (e.g. '1:500' in a drawing in metres → 1 m = 2 mm on paper) or 'auto' (largest standard scale that fits). The model area is a window (modelMinX…modelMaxY), a centre (modelCenterX/Y with width/height) or, by default, the model extents. Without width/height the viewport size is the model area at the scale; without paperX/paperY it is centred in the printable area. Locked by default. Warns if it leaves the printable area.",
                inputSchema: {
                    type: "object",
                    properties: {
                        layout: { type: "string", description: "Paper layout name" },
                        scale: { type: "string", description: "'1:500', '1:1000', '2:1' … or 'auto'" },
                        drawingUnits: { type: "string", enum: ["m", "cm", "mm", "in", "ft"], description: "Drawing units (default: from INSUNITS; required if the drawing is unitless)" },
                        modelMinX: { type: "number", description: "Model window to show (all four together)" },
                        modelMinY: { type: "number" }, modelMaxX: { type: "number" }, modelMaxY: { type: "number" },
                        modelCenterX: { type: "number", description: "Model point at the viewport centre (alternative to the window; needs width/height)" },
                        modelCenterY: { type: "number" },
                        paperX: { type: "number", description: "Lower-left corner of the viewport on paper, mm from the printable-area origin" },
                        paperY: { type: "number" },
                        width: { type: "number", description: "Viewport width on paper (mm)" },
                        height: { type: "number", description: "Viewport height on paper (mm)" },
                        fitMargin: { type: "number", description: "scale 'auto' without width/height: margin to keep around it inside the printable area, mm (default 10)" },
                        layer: { type: "string", description: "Existing layer for the viewport frame (e.g. a no-plot layer)" },
                        locked: { type: "boolean", description: "Lock the view so zooming inside it cannot change the scale (default true)" }
                    },
                    required: ["layout", "scale"]
                }
            },
            {
                name: "list_layouts",
                description: "Lists the layouts in tab order with their page setup (plotter, paper, orientation, sheet and printable area in mm) and viewports (paper rectangle, scale, model centre, locked). Also the current layout.",
                inputSchema: { type: "object", properties: {} }
            },
            {
                name: "set_current_layout",
                description: "Switches the active tab to a layout, or to model space with 'Model'.",
                inputSchema: {
                    type: "object",
                    properties: { name: { type: "string", description: "Layout name or 'Model'" } },
                    required: ["name"]
                }
            },
            {
                name: "delete_layout",
                description: "Deletes a paper layout with everything on it (the drawing must keep at least one paper layout).",
                inputSchema: {
                    type: "object",
                    properties: { name: { type: "string", description: "Layout name" } },
                    required: ["name"]
                }
            },
            // ── Export (headless via accoreconsole) ──────────────────────────
            {
                name: "export_to_pdf",
                description: "Exports a saved DWG to PDF with accoreconsole (headless, works on a temporary copy, so the DWG may be open in AutoCAD — save it first). Model space: extents or a window, fit to paper or at a fixed scale such as 1:500 (centered). Paper-space layout: with its page setup, or at 1:1 on a given paper. Reports the plotted size and warns when a scaled window does not fit the paper (AutoCAD clips it silently). Reports an error with the console output if the PDF is not produced.",
                inputSchema: {
                    type: "object",
                    properties: {
                        drawingPath: { type: "string", description: "Path to source .dwg file" },
                        outputPath: { type: "string", description: "Absolute path for the output .pdf file (overwritten on success)" },
                        ...PLOT_AREA_PROPS,
                        scale: { type: "string", description: "Model only. 'fit' (default) or a ratio such as '1:500', '1:1000', '2:1'. Needs drawingUnits" },
                        drawingUnits: { type: "string", enum: ["m", "cm", "mm", "in", "ft"], description: "Units of the drawing, required with a fixed scale (UTM drawings: m)" },
                        paperSize: { type: "string", description: "Paper name of the plotter, canonical or as listed by AutoCAD, WITHOUT quotes. Default 'ISO_A4_(210.00_x_297.00_MM)' for Model. Others: 'ISO_full_bleed_A3_(420.00_x_297.00_MM)', 'ISO full bleed A3 (420.00 x 297.00 MM)'. For a layout, omit it to use the layout's page setup" },
                        orientation: { type: "string", enum: ["landscape", "portrait"], description: "Default landscape" },
                        plotStyle: { type: "string", description: "Plot style table (default monochrome.ctb; '.' = none)" },
                        plotter: { type: "string", description: "PC3 plotter (default 'DWG To PDF.pc3')" }
                    },
                    required: ["drawingPath", "outputPath"]
                }
            },
            {
                name: "export_to_dxf",
                description: "Converts a DWG to DXF format using accoreconsole.",
                inputSchema: {
                    type: "object",
                    properties: {
                        drawingPath: { type: "string", description: "Path to source .dwg file" },
                        outputPath: { type: "string", description: "Path for output .dxf file" },
                        version: { type: "string", enum: ["R12", "2000", "2004", "2007", "2010", "2013", "2018"], description: "DXF version (default 2018)" }
                    },
                    required: ["drawingPath", "outputPath"]
                }
            },
            // ── Geometry Advanced (Phase 2) ─────────────────────────────────
            {
                name: "create_region",
                description: "Creates a region from closed boundary entities (polylines, circles). Returns the region handle.",
                inputSchema: {
                    type: "object",
                    properties: {
                        handles: { type: "array", items: { type: "string" }, description: "Hex handles of closed boundary curves" },
                        layer: { type: "string" }
                    },
                    required: ["handles"]
                }
            },
            {
                name: "trim_entity",
                description: "Trims a curve (line, arc, circle, polyline, spline, ellipse) at its intersections with the cutting entities. The original is replaced by the resulting piece(s); returns their handles.",
                inputSchema: {
                    type: "object",
                    properties: {
                        handle: { type: "string", description: "Hex handle of the entity to trim" },
                        cuttingHandles: { type: "array", items: { type: "string" }, description: "Hex handles of cutting boundary entities" },
                        pickPointX: { type: "number", description: "X of the pick point (selects the piece nearest to it)" },
                        pickPointY: { type: "number", description: "Y of the pick point" },
                        mode: { type: "string", enum: ["keep", "remove"], description: "keep (default): keep only the piece nearest the pick point; remove: delete that piece and keep the rest (AutoCAD TRIM behaviour)" }
                    },
                    required: ["handle", "cuttingHandles", "pickPointX", "pickPointY"]
                }
            },
            {
                name: "extend_entity",
                description: "Extends the end of a line, arc or open polyline (straight end segment) nearest the pick point to the closest boundary intersection.",
                inputSchema: {
                    type: "object",
                    properties: {
                        handle: { type: "string", description: "Hex handle of the entity to extend" },
                        boundaryHandles: { type: "array", items: { type: "string" }, description: "Hex handles of boundary entities to extend to" },
                        pickPointX: { type: "number", description: "X near the end to extend" },
                        pickPointY: { type: "number", description: "Y near the end to extend" }
                    },
                    required: ["handle", "boundaryHandles", "pickPointX", "pickPointY"]
                }
            },
            // ── Dimensions (Phase 2) ────────────────────────────────────────
            {
                name: "add_angular_dimension",
                description: "Adds a 3-point angular dimension: vertex (center) and one point on each side. The arc point selects WHICH angle is measured (the sector that contains it) and where the arc is drawn — e.g. a point inside a polygon gives the interior angle. Returns the measured angle in degrees and D°M'S\".",
                inputSchema: {
                    type: "object",
                    properties: {
                        centerX: { type: "number", description: "Vertex X" }, centerY: { type: "number", description: "Vertex Y" },
                        pt1X: { type: "number", description: "Point on the first side X" }, pt1Y: { type: "number" },
                        pt2X: { type: "number", description: "Point on the second side X" }, pt2Y: { type: "number" },
                        arcX: { type: "number", description: "Arc point X (where the dimension arc appears; its distance to the vertex is the arc radius)" },
                        arcY: { type: "number", description: "Arc point Y" },
                        angleFormat: { type: "string", enum: ["decimal", "dms"], description: "decimal degrees or degrees/minutes/seconds (dms shows whole seconds unless precision is given)" },
                        layer: { type: "string" },
                        ...DIM_FORMAT_PROPS
                    },
                    required: ["centerX", "centerY", "pt1X", "pt1Y", "pt2X", "pt2Y", "arcX", "arcY"]
                }
            },
            {
                name: "auto_dimension_room",
                description: "Automatically adds 4 aligned dimensions around a rectangular room bounding box.",
                inputSchema: {
                    type: "object",
                    properties: {
                        minX: { type: "number" }, minY: { type: "number" },
                        maxX: { type: "number" }, maxY: { type: "number" },
                        offset: { type: "number", description: "Offset for dim lines from walls (default 1.0)" },
                        layer: { type: "string" },
                        ...DIM_FORMAT_PROPS
                    },
                    required: ["minX", "minY", "maxX", "maxY"]
                }
            },
            // ── Block Management (Phase 2) ──────────────────────────────────
            {
                name: "create_block_definition",
                description: "Creates a new block definition from existing entities (copied, the originals stay). The base point becomes the block's insertion point.",
                inputSchema: {
                    type: "object",
                    properties: {
                        name: { type: "string", description: "Block definition name" },
                        baseX: { type: "number", description: "Base point X" },
                        baseY: { type: "number", description: "Base point Y" },
                        entityHandles: { type: "array", items: { type: "string" }, description: "Hex handles of entities to include" }
                    },
                    required: ["name", "baseX", "baseY", "entityHandles"]
                }
            },
            // ── Maintenance ─────────────────────────────────────────────────
            {
                name: "purge_drawing",
                description: "Purges unused blocks, layers, linetypes, text styles, and dim styles from the drawing. Multiple passes for thorough cleanup.",
                inputSchema: {
                    type: "object",
                    properties: {
                        passes: { type: "number", description: "Number of purge passes (default 3)" }
                    }
                }
            },
            // ── Export Image (headless) ─────────────────────────────────────
            {
                name: "export_to_image",
                description: "Exports the Model space of a saved DWG to a PNG or JPG image with accoreconsole (headless) by plotting extents with the 'PublishToWeb PNG/JPG.pc3' plotters. The size is the predefined plotter size closest to width x height (e.g. 1920x1080, 2560x1440, 3840x2160, 1280x1024, portrait 1024x1280).",
                inputSchema: {
                    type: "object",
                    properties: {
                        drawingPath: { type: "string", description: "Path to source .dwg file" },
                        outputPath: { type: "string", description: "Absolute path for the output image (.png, .jpg or .jpeg)" },
                        width: { type: "number", description: "Requested width in pixels (default 1920)" },
                        height: { type: "number", description: "Requested height in pixels (default 1080)" },
                        paperSize: { type: "string", description: "Exact plotter media instead of width/height, e.g. 'QHD (2560.00 x 1440.00 Pixels)'" },
                        plotStyle: { type: "string", description: "Plot style table (default monochrome.ctb)" },
                        ...PLOT_AREA_PROPS
                    },
                    required: ["drawingPath", "outputPath"]
                }
            },
            {
                name: "batch_export",
                description: "Batch exports multiple DWG files to PDF, DXF, PNG or JPG using accoreconsole (same behaviour and options as export_to_pdf / export_to_dxf / export_to_image; each output is verified).",
                inputSchema: {
                    type: "object",
                    properties: {
                        drawings: {
                            type: "array",
                            items: { type: "object", properties: { drawingPath: { type: "string" }, outputPath: { type: "string" } }, required: ["drawingPath", "outputPath"] },
                            description: "Array of {drawingPath, outputPath} pairs"
                        },
                        format: { type: "string", enum: ["pdf", "dxf", "png", "jpg"], description: "Output format (default pdf)" },
                        paperSize: { type: "string", description: "PDF/image paper (see export_to_pdf / export_to_image)" },
                        orientation: { type: "string", enum: ["landscape", "portrait"] },
                        version: { type: "string", enum: ["R12", "2000", "2004", "2007", "2010", "2013", "2018"], description: "DXF version" },
                        ...PLOT_AREA_PROPS,
                        scale: { type: "string", description: "PDF, Model only: 'fit' (default) or '1:500'" },
                        drawingUnits: { type: "string", enum: ["m", "cm", "mm", "in", "ft"], description: "Required with a fixed scale" }
                    },
                    required: ["drawings"]
                }
            },
            // ── Validation & Analysis ───────────────────────────────────────
            {
                name: "validate_drawing",
                description: "Runs the full semantic validation pipeline on a drawing context JSON. Returns rooms, openings, validation checks, and design quality scores.",
                inputSchema: {
                    type: "object",
                    properties: {
                        contextJsonPath: { type: "string", description: "Path to the context JSON file (from extract_context.lsp)" }
                    },
                    required: ["contextJsonPath"]
                }
            },
            {
                name: "validate_layout_quick",
                description: "Quick validation of a layout (rooms, doors, windows) against architecture rules without needing a DWG. Checks min areas, aspect ratios, coverage, door/window counts.",
                inputSchema: {
                    type: "object",
                    properties: {
                        rooms: {
                            type: "array",
                            items: {
                                type: "object",
                                properties: {
                                    label: { type: "string" }, type: { type: "string" },
                                    x1: { type: "number" }, y1: { type: "number" },
                                    x2: { type: "number" }, y2: { type: "number" }
                                },
                                required: ["label", "type", "x1", "y1", "x2", "y2"]
                            }
                        },
                        doors: { type: "array", items: { type: "object", properties: { x: { type: "number" }, y: { type: "number" }, width: { type: "number" } }, required: ["x", "y", "width"] } },
                        windows: { type: "array", items: { type: "object", properties: { x: { type: "number" }, y: { type: "number" }, width: { type: "number" } }, required: ["x", "y", "width"] } },
                        lot_width: { type: "number" },
                        lot_depth: { type: "number" }
                    },
                    required: ["rooms", "doors", "windows", "lot_width", "lot_depth"]
                }
            },
            {
                name: "compute_metrics",
                description: "Computes drawing metrics from a context JSON: room count, area totals, glazing ratio, circulation ratio, etc.",
                inputSchema: {
                    type: "object",
                    properties: {
                        contextJsonPath: { type: "string", description: "Path to the context JSON file" }
                    },
                    required: ["contextJsonPath"]
                }
            }
        ]
    };
});
// Handler for executing tools
server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const name = request.params.name;
    const args = (request.params.arguments ?? {});
    // ── Helper: forward a command to the AutoCAD Plugin ──────────
    const pluginForward = async (command, cmdArgs) => {
        const result = await sendAutoCADCommand(command, cmdArgs);
        return {
            content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
            ...(result?.status === "error" ? { isError: true } : {}),
        };
    };
    // ── Batch processing / headless tools ────────────────────────
    if (name === "list_available_scripts") {
        const scripts = await listScripts(SCRIPTS_DIR);
        return {
            content: [{
                    type: "text",
                    text: `Available Scripts in ${SCRIPTS_DIR}:\n${scripts.join("\n") || "No scripts found."}`
                }]
        };
    }
    if (name === "execute_script_file") {
        const drawingPath = String(args.drawingPath);
        const scriptPath = String(args.scriptPath);
        const timeoutSec = Number(args.timeout) || 60;
        if (!drawingPath || !scriptPath) {
            throw new McpError(ErrorCode.InvalidParams, "drawingPath and scriptPath are required");
        }
        try {
            await fs.access(drawingPath);
            await fs.access(scriptPath);
        }
        catch {
            throw new McpError(ErrorCode.InvalidParams, `File not found: ${drawingPath} or ${scriptPath}`);
        }
        console.error(`Executing: "${AUTOCAD_CONSOLE_PATH}" /i "${drawingPath}" /s "${scriptPath}"`);
        // spawn without a shell: paths are passed as arguments (no quoting/injection issues) and the
        // process tree is killed on timeout instead of being left running in the background.
        try {
            const run = await spawnConsole(["/i", drawingPath, "/s", scriptPath], { timeoutMs: timeoutSec * 1000 });
            const failed = run.timedOut || (run.exitCode !== 0 && run.exitCode !== null);
            const summary = summarizeExecution(run.stdout, run.stderr, failed || run.problems.length > 0);
            const header = failed
                ? `Execution failed (exit code ${run.exitCode}${run.timedOut ? `, killed after ${timeoutSec}s timeout: a command was probably left waiting for input` : ""}).`
                : "Execution Completed.";
            return {
                content: [{
                        type: "text",
                        text: [
                            header,
                            summary,
                            run.problems.length ? `Problems:\n  ${run.problems.join("\n  ")}` : "",
                            `\nSTDOUT:\n${run.stdout || "(no output)"}`,
                            `\nSTDERR:\n${run.stderr || "(no output)"}`,
                        ].filter(Boolean).join("\n"),
                    }],
                ...(failed ? { isError: true } : {}),
            };
        }
        catch (error) {
            return { content: [{ type: "text", text: `Error starting accoreconsole (${AUTOCAD_CONSOLE_PATH}): ${error.message}` }], isError: true };
        }
    }
    // ── House plan generator ─────────────────────────────────────
    if (name === "generate_house_plan") {
        return await handleGenerateHousePlan(args);
    }
    // ── List available blocks from library ───────────────────────
    if (name === "list_available_blocks") {
        try {
            const indexPath = path.join(BLOCKS_DIR, "index.json");
            const data = await fs.readFile(indexPath, "utf-8");
            return { content: [{ type: "text", text: data }] };
        }
        catch {
            return { content: [{ type: "text", text: "No block index found." }] };
        }
    }
    // ── Export tools (headless via accoreconsole) ────────────────
    // Every export: runs on a temp COPY of the DWG, deletes its .scr afterwards, checks that the
    // output file exists and is not empty, and returns the console output when it fails.
    if (name === "export_to_pdf" || name === "export_to_dxf" || name === "export_to_image") {
        const drawingPath = requireString(args, "drawingPath");
        const outputPath = requireString(args, "outputPath");
        await assertReadable(drawingPath);
        await assertOutputFolder(outputPath);
        const job = buildExportJob(name, outputPath, args);
        const outcome = await runExportJob(drawingPath, outputPath, job);
        if (!outcome.ok) {
            return { content: [{ type: "text", text: outcome.text }], isError: true };
        }
        return { content: [{ type: "text", text: [`${job.label} complete.`, `Output: ${outputPath} (${outcome.bytes} bytes)`, job.note, ...outcome.extra].filter(Boolean).join("\n") }] };
    }
    // ── Batch export ─────────────────────────────────────────────
    if (name === "batch_export") {
        const drawings = args.drawings;
        const format = String(args.format || "pdf").toLowerCase();
        const tool = format === "dxf" ? "export_to_dxf" : format === "png" || format === "jpg" ? "export_to_image" : format === "pdf" ? "export_to_pdf" : "";
        if (!Array.isArray(drawings) || drawings.length === 0) {
            throw new McpError(ErrorCode.InvalidParams, "drawings array is required and must not be empty");
        }
        if (!tool)
            throw new McpError(ErrorCode.InvalidParams, `Unsupported format '${format}' (pdf, dxf, png, jpg)`);
        const results = [];
        let failures = 0;
        for (const item of drawings) {
            const label = path.basename(String(item?.drawingPath ?? "?"));
            try {
                const drawingPath = requireString(item, "drawingPath");
                const outputPath = requireString(item, "outputPath");
                await assertReadable(drawingPath);
                await assertOutputFolder(outputPath);
                const job = buildExportJob(tool, outputPath, { ...args, ...item });
                const outcome = await runExportJob(drawingPath, outputPath, job);
                if (outcome.ok) {
                    results.push(`OK   ${label} → ${outputPath} (${outcome.bytes} bytes)${outcome.extra.length ? "\n     " + outcome.extra.join("\n     ") : ""}`);
                }
                else {
                    failures++;
                    results.push(`FAIL ${label}:\n${outcome.text.split("\n").map(l => "     " + l).join("\n")}`);
                }
            }
            catch (error) {
                failures++;
                results.push(`FAIL ${label}: ${error.message}`);
            }
        }
        return {
            content: [{ type: "text", text: `Batch Export (${format.toUpperCase()}): ${drawings.length - failures}/${drawings.length} OK\n${results.join("\n")}` }],
            ...(failures > 0 ? { isError: failures === drawings.length } : {}),
        };
    }
    // ── Import survey points (parse here, draw with the plugin) ──
    if (name === "import_points") {
        const filePath = requireString(args, "filePath");
        let text;
        try {
            text = await readPointsFile(filePath);
        }
        catch (e) {
            invalid(`Cannot read ${filePath}: ${e.message}`);
        }
        let parsed;
        try {
            parsed = parsePointsText(text, { format: optString(args, "format"), delimiter: args.delimiter, decimalSeparator: args.fileDecimalSeparator });
        }
        catch (e) {
            invalid(e.message);
        }
        const detected = `format ${parsed.format}, delimiter '${parsed.delimiter}', decimal '${parsed.decimalSeparator}'${parsed.headerSkipped ? ", header line skipped" : ""}`;
        const summary = [
            `${parsed.points.length} points read from ${path.basename(filePath)} (${detected}).`,
            ...parsed.warnings.map(w => `WARNING: ${w}`),
            ...(parsed.errors.length ? [`${parsed.errors.length} invalid line(s):`, ...parsed.errors.slice(0, 20).map(e => `  ${e}`), ...(parsed.errors.length > 20 ? ["  …"] : [])] : []),
        ];
        const preview = parsed.points.slice(0, 5).map(p => `  ${p.name ?? "(no name)"}: E ${p.x}  N ${p.y}${p.z !== undefined ? `  Z ${p.z}` : ""}${p.description ? `  ${p.description}` : ""}`);
        if (parsed.points.length === 0 || (parsed.errors.length > 0 && !args.skipInvalid)) {
            const why = parsed.points.length === 0 ? "Nothing to import." : "Nothing was drawn: fix the lines or pass skipInvalid: true.";
            return { content: [{ type: "text", text: [...summary, why].join("\n") }], isError: true };
        }
        if (args.dryRun) {
            return { content: [{ type: "text", text: [...summary, "First points:", ...preview, "dryRun: nothing was drawn."].join("\n") }] };
        }
        const drawArgs = {};
        for (const k of Object.keys(POINT_DRAW_PROPS))
            if (args[k] !== undefined)
                drawArgs[k] = args[k];
        drawArgs.points = parsed.points.map(p => ({ x: p.x, y: p.y, z: p.z, name: p.name, description: p.description }));
        const result = await sendAutoCADCommand("CreatePoints", drawArgs);
        return {
            content: [{ type: "text", text: [...summary, JSON.stringify(result, null, 2)].join("\n") }],
            ...(result?.status === "error" ? { isError: true } : {}),
        };
    }
    // ── Validation tools ─────────────────────────────────────────
    if (name === "validate_drawing") {
        const contextJsonPath = String(args.contextJsonPath);
        try {
            const result = await validateDrawing(contextJsonPath, REPO_ROOT);
            return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
        }
        catch (error) {
            return { content: [{ type: "text", text: `Validation failed: ${error.message}` }], isError: true };
        }
    }
    if (name === "validate_layout_quick") {
        const layoutData = {
            rooms: args.rooms,
            doors: args.doors,
            windows: args.windows,
            lot_width: Number(args.lot_width),
            lot_depth: Number(args.lot_depth),
        };
        const result = validateLayoutQuick(layoutData);
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    }
    if (name === "compute_metrics") {
        const contextJsonPath = String(args.contextJsonPath);
        try {
            const enriched = await runSemanticPipeline(contextJsonPath, REPO_ROOT);
            const result = extractValidation(enriched);
            return { content: [{ type: "text", text: JSON.stringify(result.metrics, null, 2) }] };
        }
        catch (error) {
            return { content: [{ type: "text", text: `Compute metrics failed: ${error.message}` }], isError: true };
        }
    }
    // ── Plugin-forwarded tools (direct pass-through) ─────────────
    // Map MCP tool names → Plugin command names
    const pluginCommandMap = {
        // Original tools
        create_line: "create_line",
        get_layers: "get_layers",
        create_layer: "create_layer",
        insert_block: "insert_block",
        run_command: "run_command",
        // Geometry
        create_circle: "CreateCircle",
        create_arc: "CreateArc",
        create_polyline: "CreatePolyline",
        create_rectangle: "CreateRectangle",
        create_ellipse: "CreateEllipse",
        create_spline: "CreateSpline",
        create_hatch: "CreateHatch",
        // Query & Measurement
        query_entities: "QueryEntities",
        get_entity_properties: "GetEntityProperties",
        measure_distance: "MeasureDistance",
        measure_area: "MeasureArea",
        count_entities: "CountEntities",
        get_drawing_extents: "GetDrawingExtents",
        // Modify / Transform
        move_entities: "MoveEntities",
        rotate_entities: "RotateEntities",
        scale_entities: "ScaleEntities",
        copy_entities: "CopyEntities",
        mirror_entities: "MirrorEntities",
        offset_entity: "OffsetEntity",
        erase_entities: "EraseEntities",
        change_layer: "ChangeLayer",
        change_color: "ChangeColor",
        // Blocks
        list_blocks: "ListBlocks",
        explode_block: "ExplodeBlock",
        get_block_attributes: "GetBlockAttributes",
        set_block_attribute: "SetBlockAttribute",
        // Dimensions
        add_linear_dimension: "AddLinearDimension",
        add_aligned_dimension: "AddAlignedDimension",
        add_radial_dimension: "AddRadialDimension",
        // Text & Annotations
        create_mtext: "CreateMText",
        create_text: "CreateText",
        create_leader: "CreateLeader",
        create_table: "CreateTable",
        update_text: "UpdateText",
        // Layer management
        set_layer_properties: "SetLayerProperties",
        delete_layer: "DeleteLayer",
        set_current_layer: "SetCurrentLayer",
        // Document operations
        save_drawing: "SaveDrawing",
        zoom_extents: "ZoomExtents",
        undo: "Undo",
        // Phase 2: Geometry Advanced
        create_region: "CreateRegion",
        trim_entity: "TrimEntity",
        extend_entity: "ExtendEntity",
        // Phase 2: Dimensions
        add_angular_dimension: "AddAngularDimension",
        auto_dimension_room: "AutoDimensionRoom",
        // Phase 2: Blocks
        create_block_definition: "CreateBlockDefinition",
        // Phase 2: Maintenance
        purge_drawing: "PurgeDrawing",
        // Survey
        create_points: "CreatePoints",
        add_survey_table: "AddSurveyTable",
        // Layouts / paper space
        create_layout: "CreateLayout",
        add_viewport: "AddViewport",
        list_layouts: "ListLayouts",
        set_current_layout: "SetCurrentLayout",
        delete_layout: "DeleteLayout",
    };
    const pluginCommand = pluginCommandMap[name];
    if (pluginCommand) {
        return pluginForward(pluginCommand, args);
    }
    throw new McpError(ErrorCode.MethodNotFound, `Tool not found: ${name}`);
});
// ── Helpers for the headless export tools ────────────────────────
function requireString(args, key) {
    const v = args?.[key];
    if (typeof v !== "string" || !v.trim()) {
        throw new McpError(ErrorCode.InvalidParams, `Missing required argument '${key}'`);
    }
    return v.trim();
}
async function assertReadable(p) {
    try {
        await fs.access(p);
    }
    catch {
        throw new McpError(ErrorCode.InvalidParams, `Drawing not found: ${p}`);
    }
}
async function assertOutputFolder(outputPath) {
    if (!path.isAbsolute(outputPath)) {
        throw new McpError(ErrorCode.InvalidParams, `outputPath must be absolute: ${outputPath}`);
    }
    try {
        await fs.access(path.dirname(outputPath));
    }
    catch {
        throw new McpError(ErrorCode.InvalidParams, `Output folder does not exist: ${path.dirname(outputPath)}`);
    }
}
function optString(args, key) {
    const v = args?.[key];
    return typeof v === "string" && v.trim() ? v.trim() : undefined;
}
function invalid(message) {
    throw new McpError(ErrorCode.InvalidParams, message);
}
/** Paper layout name from args.layout, or undefined for Model. */
function layoutArg(args) {
    const layout = optString(args, "layout");
    return layout && !/^model$/i.test(layout) ? layout : undefined;
}
/** Model plot area from args.area / args.window. */
function plotAreaArg(args) {
    const kind = optString(args, "area")?.toLowerCase() ?? (args.window ? "window" : "extents");
    if (kind === "extents")
        return { kind: "extents" };
    if (kind !== "window")
        invalid("area must be 'extents' or 'window'");
    const w = args.window;
    if (!w || typeof w !== "object")
        invalid("area 'window' needs window: {minX, minY, maxX, maxY}");
    const n = (k) => {
        const v = Number(w[k]);
        if (w[k] === undefined || w[k] === null || w[k] === "" || !Number.isFinite(v))
            invalid(`window.${k} must be a number`);
        return v;
    };
    const area = { kind: "window", minX: n("minX"), minY: n("minY"), maxX: n("maxX"), maxY: n("maxY") };
    if (!(area.maxX > area.minX && area.maxY > area.minY))
        invalid("window: maxX/maxY must be greater than minX/minY");
    return area;
}
const fmt = (v) => (Math.round(v * 100) / 100).toString();
/** Shared review: plotted size, unconfigured layouts, and clipping of a scaled window. */
function reviewPlot(output, unit, expected, pageSetupMode = false) {
    const out = [];
    const eff = parseEffectiveArea(output);
    if (eff)
        out.push(`Plotted area: ${fmt(eff.width)} x ${fmt(eff.height)} ${unit}.`);
    // Only meaningful when the layout's own page setup is used (detailed plots always name the device).
    if (pageSetupMode && /output device name or \[\?\] <None>/i.test(output)) {
        out.push("WARNING: the layout had no plotter in its page setup (device None), so the paper is the template default. Configure it with create_layout or pass paperSize.");
    }
    if (eff && expected && (eff.width < expected.width - 0.5 || eff.height < expected.height - 0.5)) {
        out.push(`WARNING: at this scale the window needs ${fmt(expected.width)} x ${fmt(expected.height)} ${unit} but only ${fmt(eff.width)} x ${fmt(eff.height)} fit on the paper: AutoCAD clipped the drawing. Use a larger paper, a smaller scale or a smaller window.`);
    }
    return out;
}
function buildExportJob(tool, outputPath, args) {
    const ext = path.extname(outputPath).toLowerCase();
    const layout = tool === "export_to_dxf" ? undefined : layoutArg(args);
    if (layout && (args.area !== undefined || args.window !== undefined || (optString(args, "scale") ?? "fit").toLowerCase() !== "fit")) {
        invalid("area, window and scale apply to Model. A layout is plotted with its page setup at 1:1; set the scale in its viewports (add_viewport).");
    }
    if (tool === "export_to_pdf") {
        if (ext !== ".pdf")
            invalid("outputPath must end in .pdf");
        const orientation = String(args.orientation ?? "landscape").toLowerCase() === "portrait" ? "portrait" : "landscape";
        const plotter = optString(args, "plotter") ?? "DWG To PDF.pc3";
        const plotStyle = optString(args, "plotStyle") ?? "monochrome.ctb";
        if (layout) {
            const paperSize = optString(args, "paperSize");
            return {
                label: "PDF Export",
                note: paperSize
                    ? `Layout '${layout}', plotter: ${plotter}, paper: ${paperSize}, ${orientation}, style: ${plotStyle}, area: layout, scale 1:1.`
                    : `Layout '${layout}' with its page setup (plotter: ${plotter}).`,
                script: target => buildLayoutPlotScript({
                    layout, outputPath: target, plotter,
                    detailed: paperSize ? { paperSize, orientation, plotStyle, units: "mm" } : undefined,
                }),
                review: output => reviewPlot(output, "mm", undefined, !paperSize),
            };
        }
        const paperSize = optString(args, "paperSize") ?? "ISO_A4_(210.00_x_297.00_MM)";
        const area = plotAreaArg(args);
        let scale;
        try {
            scale = parsePlotScale(args.scale);
        }
        catch (e) {
            invalid(e.message);
        }
        let scaleAnswer;
        let expected;
        const units = optString(args, "drawingUnits")?.toLowerCase();
        if (scale) {
            if (!units)
                invalid(`A fixed scale needs drawingUnits (${Object.keys(MM_PER_UNIT).join(", ")}); UTM drawings are in m.`);
            if (!MM_PER_UNIT[units])
                invalid(`drawingUnits must be one of ${Object.keys(MM_PER_UNIT).join(", ")}`);
            scaleAnswer = plotScaleAnswer(scale, units);
            if (area.kind === "window") {
                const k = plotMmPerUnit(scale, units);
                expected = { width: (area.maxX - area.minX) * k, height: (area.maxY - area.minY) * k };
            }
        }
        const areaText = area.kind === "window" ? `window (${area.minX},${area.minY})-(${area.maxX},${area.maxY})` : "extents";
        return {
            label: "PDF Export",
            note: `Plotter: ${plotter}, paper: ${paperSize}, ${orientation}, style: ${plotStyle}, area: ${areaText}, scale: ${scale ? `${scale.num}:${scale.den} (drawing in ${units}), centered` : "fit"}.`,
            script: target => buildModelPlotScript({ outputPath: target, plotter, paperSize, orientation, plotStyle, units: "mm", area, scale: scaleAnswer }),
            review: output => reviewPlot(output, "mm", expected),
        };
    }
    if (tool === "export_to_dxf") {
        if (ext !== ".dxf")
            invalid("outputPath must end in .dxf");
        const version = String(args.version ?? "2018");
        if (!DXF_VERSIONS.includes(version)) {
            invalid(`version must be one of ${DXF_VERSIONS.join(", ")}`);
        }
        return { label: "DXF Export", note: `DXF version ${version}.`, script: target => buildDxfScript(target, version) };
    }
    // export_to_image: -PLOT to the PublishToWeb raster plotters (PNGOUT/BMPOUT need a graphics
    // context and object selection and do nothing in accoreconsole).
    const plotter = rasterPlotterFor(outputPath);
    if (!plotter) {
        invalid("outputPath must end in .png, .jpg or .jpeg (BMP is not available headless)");
    }
    if ((optString(args, "scale") ?? "fit").toLowerCase() !== "fit")
        invalid("Images are always fitted to the pixel size; scale is only for PDF.");
    let paper;
    let w, h;
    const paperArg = optString(args, "paperSize");
    if (paperArg) {
        paper = paperArg;
        const m = /\(([\d.]+)\s*x\s*([\d.]+)/i.exec(paper);
        w = m ? Number(m[1]) : 1920;
        h = m ? Number(m[2]) : 1080;
    }
    else {
        const reqW = Number(args.width) > 0 ? Number(args.width) : 1920;
        const reqH = Number(args.height) > 0 ? Number(args.height) : 1080;
        const media = pickRasterMedia(reqW, reqH);
        paper = media.name;
        w = media.w;
        h = media.h;
    }
    const plotStyle = optString(args, "plotStyle") ?? "monochrome.ctb";
    // Verified: on portrait media "Portrait" keeps the drawing upright, "Landscape" rotates it.
    const orientation = h > w ? "portrait" : "landscape";
    const note = `Image size ${w} x ${h} px (media "${paper}", the predefined size closest to the request).`;
    if (layout) {
        return {
            label: "Image Export",
            note: `Layout '${layout}' fitted. ${note}`,
            script: target => buildLayoutPlotScript({
                layout, outputPath: target, plotter,
                detailed: { paperSize: paper, orientation, plotStyle, units: null, fit: true },
            }),
            review: output => reviewPlot(output, "px"),
        };
    }
    const area = plotAreaArg(args);
    return {
        label: "Image Export",
        note,
        script: target => buildModelPlotScript({ outputPath: target, plotter, paperSize: paper, orientation, plotStyle, units: null, area }),
    };
}
/**
 * Runs one export: the plot/DXF goes to a temp file first and is moved to outputPath only when it
 * exists and is non-empty, so a failed run never leaves (or destroys) a file at outputPath.
 */
async function runExportJob(drawingPath, outputPath, job) {
    await fs.mkdir(TEMP_DIR, { recursive: true });
    const target = path.join(TEMP_DIR, `out_${process.pid}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}${path.extname(outputPath)}`);
    let run;
    try {
        run = await runScriptOnCopy(drawingPath, job.script(target), { timeoutMs: EXPORT_TIMEOUT_MS, tempDir: TEMP_DIR });
    }
    catch (error) {
        await fs.rm(target, { force: true }).catch(() => { });
        return { ok: false, text: `Could not start accoreconsole (${AUTOCAD_CONSOLE_PATH}): ${error.message}` };
    }
    const bytes = await fileSize(target);
    if (bytes <= 0) {
        await fs.rm(target, { force: true }).catch(() => { });
        const missing = /MCP-LAYOUT-NOT-FOUND, layouts:(.*)/.exec(run.stdout);
        const reason = missing
            ? `The layout does not exist in the drawing. Layouts:${missing[1].replace(/\[\]/g, "").trim() ? " " + missing[1].trim() : " (none)"}`
            : "The output file was not created (or is empty).";
        return { ok: false, text: describeFailure("Export", run, reason) };
    }
    try {
        await fs.copyFile(target, outputPath);
    }
    catch (error) {
        return { ok: false, text: `Export produced a file but it could not be written to ${outputPath}: ${error.message} (is it open in another program?)` };
    }
    finally {
        await fs.rm(target, { force: true }).catch(() => { });
    }
    return { ok: true, bytes: await fileSize(outputPath), extra: job.review ? job.review(`${run.stdout}\n${run.stderr}`) : [] };
}
// ── generate_house_plan handler ────────────────────────────────
async function handleGenerateHousePlan(args) {
    const description = String(args.description ?? "");
    const overrides = {};
    if (typeof args.lot_width === "number")
        overrides.lot_width = args.lot_width;
    if (typeof args.lot_depth === "number")
        overrides.lot_depth = args.lot_depth;
    if (Array.isArray(args.rooms))
        overrides.rooms = args.rooms;
    if (typeof args.style === "string")
        overrides.style = args.style;
    if (typeof args.include_terrace === "boolean")
        overrides.include_terrace = args.include_terrace;
    // 1. Parse input → HouseSpec
    const spec = resolveHouseSpec(description, overrides);
    // 2. Determine output path
    const timestamp = Date.now();
    const outputPath = typeof args.output_path === "string" && args.output_path
        ? args.output_path
        : path.join(OUTPUTS_DIR, `generated_${timestamp}.dwg`);
    // Ensure output dir exists
    await fs.mkdir(path.dirname(outputPath), { recursive: true });
    // 3. Generate layout
    const { layout, warnings } = generateLayout(spec, BLOCKS_DIR);
    // 4. Generate AutoLISP code
    const lspCode = generateLSP(layout, outputPath);
    // 5. Write to temp files
    const lspPath = await writeLSPToTemp(lspCode, TEMP_DIR);
    const scrPath = await writeRunScript(lspPath);
    // 6. Choose a blank/template DWG to open as base
    //    Prefer an existing blank DWG; fall back to reuse pruebas.dwg (available in repo)
    const baseDwgCandidates = [
        path.join(REPO_ROOT, "pruebas.dwg"),
        path.join(REPO_ROOT, "outputs", "casa_8x10.dwg"),
    ];
    let baseDwg = "";
    for (const candidate of baseDwgCandidates) {
        try {
            await fs.access(candidate);
            baseDwg = candidate;
            break;
        }
        catch { /* not found */ }
    }
    if (!baseDwg) {
        throw new McpError(ErrorCode.InternalError, "No base DWG found to open with accoreconsole. Place pruebas.dwg in the project root.");
    }
    const executionLog = [];
    let dwgGenerated = false;
    let viaPlugin = false;
    // 7a. Try live plugin first (run_lsp_script command)
    try {
        await sendAutoCADCommand("run_lsp_script", { lspPath });
        viaPlugin = true;
        executionLog.push("Queued in the live AutoCAD session (run_lsp_script). The LISP runs after this response; the DWG appears when it finishes.");
    }
    catch (pluginErr) {
        executionLog.push(`Plugin unavailable: ${pluginErr?.message ?? pluginErr}. Falling back to accoreconsole.`);
        // 7b. Headless via accoreconsole
        console.error(`[generate_house_plan] Running: "${AUTOCAD_CONSOLE_PATH}" /i "${baseDwg}" /s "${scrPath}"`);
        try {
            const run = await spawnConsole(["/i", baseDwg, "/s", scrPath], { timeoutMs: 120_000 });
            const failed = run.timedOut || (run.exitCode !== 0 && run.exitCode !== null);
            executionLog.push(`accoreconsole: ${summarizeExecution(run.stdout, run.stderr, failed)}`);
            if (failed) {
                executionLog.push(`accoreconsole exit code ${run.exitCode}${run.timedOut ? " (timeout)" : ""}`);
                if (run.stdout)
                    executionLog.push(`stdout: ${run.stdout}`);
                if (run.stderr)
                    executionLog.push(`stderr: ${run.stderr}`);
            }
            else {
                dwgGenerated = true;
            }
        }
        catch (execErr) {
            executionLog.push(`accoreconsole error: ${execErr.message}`);
            // Continue — DWG might still have been written before the error
        }
    }
    // 8. Check if DWG was actually created
    let dwgExists = false;
    try {
        await fs.access(outputPath);
        dwgExists = true;
    }
    catch { /* not created */ }
    // 9. Post-process: run semantic pipeline if DWG exists
    let semanticSummary = "";
    if (dwgExists) {
        try {
            const extractLsp = path.join(SCRIPTS_DIR, "extract_context.lsp");
            const extractScr = path.join(TEMP_DIR, `extract_${timestamp}.scr`);
            const contextOut = path.join(OUTPUTS_DIR, "plano-contexto.json");
            const extractLspExists = await fs.access(extractLsp).then(() => true).catch(() => false);
            if (extractLspExists) {
                // Build a scr that opens the generated DWG and runs extract_context
                const extractContent = `(load "${lspPath.replace(/\\/g, "/")}")(load "${extractLsp.replace(/\\/g, "/")}")\n`;
                await fs.writeFile(extractScr, extractContent, "utf-8");
                await spawnConsole(["/i", outputPath, "/s", extractScr], { timeoutMs: 90_000 })
                    .catch(e => console.error("[generate_house_plan] extract_context failed:", e.message))
                    .finally(() => fs.rm(extractScr, { force: true }).catch(() => { }));
            }
            // Run Python semantic pipeline
            const semanticScriptExists = await fs.access(SEMANTIC_SCRIPT).then(() => true).catch(() => false);
            const contextExists = await fs.access(contextOut).then(() => true).catch(() => false);
            if (semanticScriptExists && contextExists) {
                await new Promise((resolve) => {
                    const py = spawn("python", [SEMANTIC_SCRIPT], { cwd: REPO_ROOT });
                    py.on("close", () => resolve());
                    py.on("error", () => resolve());
                });
                const summaryPath = path.join(OUTPUTS_DIR, "plano-resumen.md");
                const summaryExists = await fs.access(summaryPath).then(() => true).catch(() => false);
                if (summaryExists) {
                    semanticSummary = await fs.readFile(summaryPath, "utf-8");
                }
            }
        }
        catch (semanticErr) {
            console.error("[generate_house_plan] Semantic pipeline error:", semanticErr.message);
            executionLog.push(`Semantic pipeline error: ${semanticErr.message}`);
        }
    }
    // 10. Compose response
    const roomSummary = layout.rooms
        .map(r => `  • ${r.label}: ${r.area.toFixed(1)}m² (${r.x1.toFixed(2)},${r.y1.toFixed(2)}) → (${r.x2.toFixed(2)},${r.y2.toFixed(2)})`)
        .join("\n");
    const response = [
        `## House Plan Generated`,
        ``,
        `**Lot:** ${spec.lot_width}m × ${spec.lot_depth}m`,
        `**Rooms:** ${layout.rooms.length} (${layout.doors.length} doors, ${layout.windows.length} windows)`,
        `**Output DWG:** ${outputPath}`,
        `**Status:** ${dwgExists ? "✅ DWG created" : viaPlugin ? "⏳ Queued in AutoCAD — verify the DWG once the LISP finishes" : dwgGenerated ? "⚠️ accoreconsole finished but the DWG was not found" : "⚠️ DWG not confirmed (check accoreconsole output)"}`,
        ``,
        `### Room Layout`,
        roomSummary,
        warnings.length > 0 ? `\n### ⚠️ Layout Warnings\n${warnings.map(w => `  - ${w}`).join("\n")}` : "",
        ``,
        `### Execution Log`,
        executionLog.map(l => `  ${l}`).join("\n"),
        semanticSummary ? `\n### Semantic Analysis\n${semanticSummary}` : "",
        ``,
        `### Generated LSP`,
        `\`${lspPath}\``,
    ].filter(l => l !== "").join("\n");
    return { content: [{ type: "text", text: response }] };
}
// Start server
async function main() {
    const transport = new StdioServerTransport();
    await server.connect(transport);
    console.error("AutoCAD MCP Server running on stdio");
    console.error(`Configured Console Path: ${AUTOCAD_CONSOLE_PATH}`);
    console.error(`Configured Scripts Dir: ${SCRIPTS_DIR}`);
}
main().catch((error) => {
    console.error("Fatal error in main():", error);
    process.exit(1);
});

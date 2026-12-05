import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema, ListResourcesRequestSchema, ReadResourceRequestSchema, ListPromptsRequestSchema, GetPromptRequestSchema, ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { spawn } from "child_process";
import path from "path";
import fs from "fs/promises";
import { fileURLToPath } from "url";
import dotenv from "dotenv";
import { sendAutoCADCommand } from "./autocadClient.js";
import { resolveHouseSpec } from "./nlpParser.js";
import { generateLayout } from "./layoutEngine.js";
import { generateLSP, writeLSPToTemp, writeRunScript } from "./lspGenerator.js";
import { validateDrawing, validateLayoutQuick, extractValidation, runSemanticPipeline } from "./validationPipeline.js";
import { AUTOCAD_CONSOLE_PATH, getTempDir, spawnConsole, runScriptOnCopy, buildModelPlotScript, buildDxfScript, pickRasterMedia, rasterPlotterFor, fileSize, describeFailure, DXF_VERSIONS, } from "./accoreconsole.js";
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
            // ── Export (headless via accoreconsole) ──────────────────────────
            {
                name: "export_to_pdf",
                description: "Exports the Model space of a saved DWG to PDF with accoreconsole (headless, works on a temporary copy, so the DWG may be open in AutoCAD — save it first). Plots extents, fit to paper, centered. Reports an error with the console output if the PDF is not produced.",
                inputSchema: {
                    type: "object",
                    properties: {
                        drawingPath: { type: "string", description: "Path to source .dwg file" },
                        outputPath: { type: "string", description: "Absolute path for the output .pdf file (overwritten on success)" },
                        paperSize: { type: "string", description: "Paper name of the plotter, canonical or as listed by AutoCAD, WITHOUT quotes. Default 'ISO_A4_(210.00_x_297.00_MM)'. Others: 'ISO_full_bleed_A3_(420.00_x_297.00_MM)', 'ISO full bleed A3 (420.00 x 297.00 MM)'" },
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
                        plotStyle: { type: "string", description: "Plot style table (default monochrome.ctb)" }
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
                        version: { type: "string", enum: ["R12", "2000", "2004", "2007", "2010", "2013", "2018"], description: "DXF version" }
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
        const outcome = await runExportJob(drawingPath, outputPath, job.script);
        if (!outcome.ok) {
            return { content: [{ type: "text", text: outcome.text }], isError: true };
        }
        return { content: [{ type: "text", text: `${job.label} complete.\nOutput: ${outputPath} (${outcome.bytes} bytes)${job.note ? `\n${job.note}` : ""}` }] };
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
                const outcome = await runExportJob(drawingPath, outputPath, job.script);
                if (outcome.ok) {
                    results.push(`OK   ${label} → ${outputPath} (${outcome.bytes} bytes)`);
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
function buildExportJob(tool, outputPath, args) {
    const ext = path.extname(outputPath).toLowerCase();
    if (tool === "export_to_pdf") {
        if (ext !== ".pdf")
            throw new McpError(ErrorCode.InvalidParams, "outputPath must end in .pdf");
        const orientation = String(args.orientation ?? "landscape").toLowerCase() === "portrait" ? "portrait" : "landscape";
        const paperSize = typeof args.paperSize === "string" && args.paperSize.trim() ? args.paperSize.trim() : "ISO_A4_(210.00_x_297.00_MM)";
        const plotter = typeof args.plotter === "string" && args.plotter.trim() ? args.plotter.trim() : "DWG To PDF.pc3";
        const plotStyle = typeof args.plotStyle === "string" && args.plotStyle.trim() ? args.plotStyle.trim() : "monochrome.ctb";
        return {
            label: "PDF Export",
            note: `Plotter: ${plotter}, paper: ${paperSize}, ${orientation}, style: ${plotStyle}, area: extents, scale: fit.`,
            script: target => buildModelPlotScript({ outputPath: target, plotter, paperSize, orientation, plotStyle, units: "mm" }),
        };
    }
    if (tool === "export_to_dxf") {
        if (ext !== ".dxf")
            throw new McpError(ErrorCode.InvalidParams, "outputPath must end in .dxf");
        const version = String(args.version ?? "2018");
        if (!DXF_VERSIONS.includes(version)) {
            throw new McpError(ErrorCode.InvalidParams, `version must be one of ${DXF_VERSIONS.join(", ")}`);
        }
        return { label: "DXF Export", note: `DXF version ${version}.`, script: target => buildDxfScript(target, version) };
    }
    // export_to_image: -PLOT to the PublishToWeb raster plotters (PNGOUT/BMPOUT need a graphics
    // context and object selection and do nothing in accoreconsole).
    const plotter = rasterPlotterFor(outputPath);
    if (!plotter) {
        throw new McpError(ErrorCode.InvalidParams, "outputPath must end in .png, .jpg or .jpeg (BMP is not available headless)");
    }
    let paper;
    let w, h;
    if (typeof args.paperSize === "string" && args.paperSize.trim()) {
        paper = args.paperSize.trim();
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
    const plotStyle = typeof args.plotStyle === "string" && args.plotStyle.trim() ? args.plotStyle.trim() : "monochrome.ctb";
    // Verified: on portrait media "Portrait" keeps the drawing upright, "Landscape" rotates it.
    const orientation = h > w ? "portrait" : "landscape";
    return {
        label: "Image Export",
        note: `Image size ${w} x ${h} px (media "${paper}", the predefined size closest to the request).`,
        script: target => buildModelPlotScript({ outputPath: target, plotter, paperSize: paper, orientation, plotStyle, units: null }),
    };
}
/**
 * Runs one export: the plot/DXF goes to a temp file first and is moved to outputPath only when it
 * exists and is non-empty, so a failed run never leaves (or destroys) a file at outputPath.
 */
async function runExportJob(drawingPath, outputPath, makeScript) {
    await fs.mkdir(TEMP_DIR, { recursive: true });
    const target = path.join(TEMP_DIR, `out_${process.pid}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}${path.extname(outputPath)}`);
    let run;
    try {
        run = await runScriptOnCopy(drawingPath, makeScript(target), { timeoutMs: EXPORT_TIMEOUT_MS, tempDir: TEMP_DIR });
    }
    catch (error) {
        await fs.rm(target, { force: true }).catch(() => { });
        return { ok: false, text: `Could not start accoreconsole (${AUTOCAD_CONSOLE_PATH}): ${error.message}` };
    }
    const bytes = await fileSize(target);
    if (bytes <= 0) {
        await fs.rm(target, { force: true }).catch(() => { });
        return { ok: false, text: describeFailure("Export", run, "The output file was not created (or is empty).") };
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
    return { ok: true, bytes: await fileSize(outputPath) };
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

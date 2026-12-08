using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using Autodesk.AutoCAD.ApplicationServices;
using Autodesk.AutoCAD.Colors;
using Autodesk.AutoCAD.DatabaseServices;
using Autodesk.AutoCAD.Geometry;
using Autodesk.AutoCAD.EditorInput;
using Newtonsoft.Json.Linq;

namespace AutoCAD.MCP.Plugin
{
    public class CommandProcessor
    {
        public object Process(McpCommandRequest request)
        {
            // Normalize: lowercase + strip underscores so PascalCase ("CountEntities")
            // and snake_case ("count_entities") both resolve to the same key.
            switch (request.Command.ToLower().Replace("_", ""))
            {
                // ── Existing ──────────────────────────
                case "createline":           return CreateLine(request.Args);
                case "getlayers":            return GetLayers();
                case "createlayer":          return CreateLayer(request.Args);
                case "insertblock":          return InsertBlock(request.Args);
                case "runcommand":           return RunCommand(request.Args);
                case "runlspscript":        return RunLspScript(request.Args);

                // ── Geometry Advanced ─────────────────
                case "createcircle":         return CreateCircle(request.Args);
                case "createarc":            return CreateArc(request.Args);
                case "createpolyline":       return CreatePolyline(request.Args);
                case "createrectangle":      return CreateRectangle(request.Args);
                case "createhatch":          return CreateHatch(request.Args);
                case "createellipse":        return CreateEllipse(request.Args);
                case "createspline":         return CreateSpline(request.Args);
                case "createmtext":          return CreateMText(request.Args);
                case "createtext":           return CreateText(request.Args);

                // ── Query & Measurement ───────────────
                case "queryentities":        return QueryEntities(request.Args);
                case "getentityproperties": return GetEntityProperties(request.Args);
                case "measuredistance":      return MeasureDistance(request.Args);
                case "measurearea":          return MeasureArea(request.Args);
                case "countentities":        return CountEntities(request.Args);
                case "getdrawingextents":   return GetDrawingExtents();

                // ── Modify / Transform ────────────────
                case "moveentities":         return MoveEntities(request.Args);
                case "rotateentities":       return RotateEntities(request.Args);
                case "scaleentities":        return ScaleEntities(request.Args);
                case "copyentities":         return CopyEntities(request.Args);
                case "mirrorentities":       return MirrorEntities(request.Args);
                case "offsetentity":         return OffsetEntity(request.Args);
                case "eraseentities":        return EraseEntities(request.Args);
                case "changelayer":          return ChangeLayer(request.Args);
                case "changecolor":          return ChangeColor(request.Args);

                // ── Block Management ──────────────────
                case "listblocks":           return ListBlocks();
                case "explodeblock":         return ExplodeBlock(request.Args);
                case "getblockattributes":  return GetBlockAttributes(request.Args);
                case "setblockattribute":   return SetBlockAttribute(request.Args);

                // ── Dimensions ────────────────────────
                case "addlineardimension":  return AddLinearDimension(request.Args);
                case "addaligneddimension": return AddAlignedDimension(request.Args);
                case "addradialdimension":  return AddRadialDimension(request.Args);

                // ── Annotations ───────────────────────
                case "createleader":         return CreateLeader(request.Args);
                case "createtable":          return CreateTable(request.Args);
                case "updatetext":           return UpdateText(request.Args);

                // ── Layer Management ──────────────────
                case "setlayerproperties":  return SetLayerProperties(request.Args);
                case "deletelayer":          return DeleteLayer(request.Args);
                case "setcurrentlayer":     return SetCurrentLayer(request.Args);

                // ── Document ──────────────────────────
                case "savedrawing":          return SaveDrawing(request.Args);
                case "zoomextents":          return ZoomExtents();
                case "undo":                  return Undo(request.Args);

                // ── Advanced ──────────────────────────
                case "createregion":             return CreateRegion(request.Args);
                case "trimentity":               return TrimEntity(request.Args);
                case "extendentity":             return ExtendEntity(request.Args);
                case "addangulardimension":     return AddAngularDimension(request.Args);
                case "autodimensionroom":       return AutoDimensionRoom(request.Args);
                case "createblockdefinition":   return CreateBlockDefinition(request.Args);
                case "purgedrawing":             return PurgeDrawing(request.Args);

                // ── Survey ────────────────────────────
                case "createpoints":             return CreatePoints(request.Args);
                case "addsurveytable":           return AddSurveyTable(request.Args);

                // ── Layouts / paper space ─────────────
                case "createlayout":             return CreateLayout(request.Args);
                case "addviewport":              return AddViewport(request.Args);
                case "listlayouts":              return ListLayouts();
                case "setcurrentlayout":         return SetCurrentLayout(request.Args);
                case "deletelayout":             return DeleteLayout(request.Args);

                default:
                    throw new ArgumentException($"Unknown command: {request.Command}");
            }
        }

        // ═══════════════════════════════════════════════════════════════════
        //  HELPERS
        // ═══════════════════════════════════════════════════════════════════

        private static Document ActiveDoc => Application.DocumentManager.MdiActiveDocument;
        private static Database ActiveDb => ActiveDoc.Database;
        private static Editor ActiveEditor => ActiveDoc.Editor;

        private static double Deg2Rad(double degrees) => degrees * (Math.PI / 180.0);

        /// <summary>Optional number (invariant culture). Use <see cref="Req"/> for required values.</summary>
        private static double GetDouble(Dictionary<string, object>? args, string key, double fallback = 0)
            => ArgReader.OptDouble(args, key, fallback);

        /// <summary>Required number: throws a clear error instead of silently using 0.</summary>
        private static double Req(Dictionary<string, object>? args, string key, params string[] aliases)
            => ArgReader.RequireDouble(args, key, aliases);

        /// <summary>Required non-empty string.</summary>
        private static string ReqString(Dictionary<string, object>? args, string key, params string[] aliases)
            => ArgReader.RequireString(args, key, aliases);

        private static string GetString(Dictionary<string, object>? args, string key, string fallback = "")
        {
            if (args != null && args.TryGetValue(key, out var val) && val != null)
                return Convert.ToString(val, System.Globalization.CultureInfo.InvariantCulture) ?? fallback;
            return fallback;
        }

        private static int GetInt(Dictionary<string, object>? args, string key, int fallback = 0)
            => ArgReader.Has(args, key) ? (int)Math.Round(ArgReader.ToDouble(args![key], key)) : fallback;

        private static bool GetBool(Dictionary<string, object>? args, string key, bool fallback = false)
        {
            if (args != null && args.TryGetValue(key, out var val) && val != null)
            {
                if (val is bool b) return b;
                var s = Convert.ToString(val, System.Globalization.CultureInfo.InvariantCulture)?.Trim().ToLowerInvariant();
                if (s == "true" || s == "1" || s == "yes") return true;
                if (s == "false" || s == "0" || s == "no" || s == "") return false;
                throw new ToolArgumentException($"Argument '{key}' must be a boolean.");
            }
            return fallback;
        }

        private static BlockTableRecord OpenModelSpace(Transaction tr, Database db, OpenMode mode = OpenMode.ForWrite)
            => (BlockTableRecord)tr.GetObject(
                ((BlockTable)tr.GetObject(db.BlockTableId, OpenMode.ForRead))[BlockTableRecord.ModelSpace], mode);

        private static void EnsureLayerExists(Transaction tr, Database db, string layer)
        {
            if (string.IsNullOrEmpty(layer)) return;
            var lt = (LayerTable)tr.GetObject(db.LayerTableId, OpenMode.ForRead);
            if (!lt.Has(layer)) throw new ToolArgumentException($"Layer '{layer}' does not exist. Create it first with create_layer.");
        }

        private static JArray? GetArray(Dictionary<string, object>? args, string key)
        {
            if (args != null && args.TryGetValue(key, out var val) && val != null)
            {
                if (val is JArray ja) return ja;
                return JArray.FromObject(val);
            }
            return null;
        }

        /// <summary>Reads {x, y} from a JSON point; both are required.</summary>
        private static (double x, double y) ReadXY(JToken? token, string what)
        {
            if (token is not JObject p)
                throw new ToolArgumentException($"{what} must be an object {{x, y}}.");
            object? xv = p["x"]?.Type == JTokenType.Null ? null : p["x"]?.ToObject<object>();
            object? yv = p["y"]?.Type == JTokenType.Null ? null : p["y"]?.ToObject<object>();
            if (xv == null || yv == null)
                throw new ToolArgumentException($"{what} needs both 'x' and 'y'.");
            return (ArgReader.ToDouble(xv, $"{what}.x"), ArgReader.ToDouble(yv, $"{what}.y"));
        }

        /// <summary>Find an entity by its hex handle string.</summary>
        private static ObjectId HandleToObjectId(Database db, string hexHandle)
        {
            long value;
            try { value = Convert.ToInt64((hexHandle ?? "").Trim(), 16); }
            catch (Exception) { throw new ToolArgumentException($"Invalid handle '{hexHandle}' (expected a hex string such as '2A3F')."); }

            ObjectId id;
            try { id = db.GetObjectId(false, new Handle(value), 0); }
            catch (Autodesk.AutoCAD.Runtime.Exception) { throw new ToolArgumentException($"No object with handle '{hexHandle}' in the drawing."); }
            if (id.IsNull || id.IsErased) throw new ToolArgumentException($"Object with handle '{hexHandle}' does not exist or was erased.");
            return id;
        }

        private static object Pt(Point3d p) => new { x = p.X, y = p.Y, z = p.Z };

        /// <summary>Geometry of a dimension: definition points, text position and the text actually displayed.</summary>
        private static void SerialiseDimension(Dimension dim, Dictionary<string, object> d, Transaction? tr)
        {
            d["measurement"] = dim.Measurement;
            d["dimensionStyle"] = dim.DimensionStyleName;
            d["textPosition"] = Pt(dim.TextPosition);
            d["textOverride"] = dim.DimensionText ?? "";
            d["textHeight"] = dim.Dimtxt * (dim.Dimscale > 0 ? dim.Dimscale : 1);
            d["arrowSize"] = dim.Dimasz * (dim.Dimscale > 0 ? dim.Dimscale : 1);

            switch (dim)
            {
                case RotatedDimension rd:
                    d["dimensionKind"] = "rotated";
                    d["xLine1Point"] = Pt(rd.XLine1Point); d["xLine2Point"] = Pt(rd.XLine2Point);
                    d["dimLinePoint"] = Pt(rd.DimLinePoint);
                    d["rotation"] = rd.Rotation * (180.0 / Math.PI);
                    break;
                case AlignedDimension ad:
                    d["dimensionKind"] = "aligned";
                    d["xLine1Point"] = Pt(ad.XLine1Point); d["xLine2Point"] = Pt(ad.XLine2Point);
                    d["dimLinePoint"] = Pt(ad.DimLinePoint);
                    break;
                case Point3AngularDimension p3:
                    d["dimensionKind"] = "angular3point";
                    d["centerPoint"] = Pt(p3.CenterPoint);
                    d["xLine1Point"] = Pt(p3.XLine1Point); d["xLine2Point"] = Pt(p3.XLine2Point);
                    d["arcPoint"] = Pt(p3.ArcPoint);
                    d["measurementDegrees"] = p3.Measurement * (180.0 / Math.PI);
                    d["measurementDms"] = AngleMath.ToDms(p3.Measurement);
                    break;
                case LineAngularDimension2 la:
                    d["dimensionKind"] = "angular2line";
                    d["xLine1Start"] = Pt(la.XLine1Start); d["xLine1End"] = Pt(la.XLine1End);
                    d["xLine2Start"] = Pt(la.XLine2Start); d["xLine2End"] = Pt(la.XLine2End);
                    d["arcPoint"] = Pt(la.ArcPoint);
                    d["measurementDegrees"] = la.Measurement * (180.0 / Math.PI);
                    break;
                case RadialDimension rad:
                    d["dimensionKind"] = "radial";
                    d["centerPoint"] = Pt(rad.Center); d["chordPoint"] = Pt(rad.ChordPoint);
                    d["leaderLength"] = rad.LeaderLength;
                    break;
                case DiametricDimension dd:
                    d["dimensionKind"] = "diametric";
                    d["chordPoint"] = Pt(dd.ChordPoint); d["farChordPoint"] = Pt(dd.FarChordPoint);
                    break;
            }

            // Text actually shown: read the MText inside the dimension's anonymous block.
            if (tr != null && !dim.DimBlockId.IsNull)
            {
                try
                {
                    var blk = (BlockTableRecord)tr.GetObject(dim.DimBlockId, OpenMode.ForRead);
                    foreach (ObjectId id in blk)
                    {
                        if (tr.GetObject(id, OpenMode.ForRead) is MText mt)
                        {
                            d["displayedText"] = mt.Text;
                            d["textHeightActual"] = mt.TextHeight;
                            break;
                        }
                    }
                }
                catch { /* block not generated yet; ignore */ }
            }
        }

        /// <summary>Serialise essential properties of an entity to a dictionary.</summary>
        private static Dictionary<string, object> SerialiseEntity(Entity ent, Transaction? tr = null)
        {
            var d = new Dictionary<string, object>
            {
                ["handle"]     = ent.Handle.Value.ToString("X"),
                ["type"]       = ent.GetType().Name,
                ["layer"]      = ent.Layer,
                ["color"]      = ent.Color.ColorIndex,
                ["lineWeight"] = ent.LineWeight.ToString(),
            };

            switch (ent)
            {
                case Line ln:
                    d["startX"] = ln.StartPoint.X; d["startY"] = ln.StartPoint.Y;
                    d["endX"] = ln.EndPoint.X; d["endY"] = ln.EndPoint.Y;
                    d["length"] = ln.Length;
                    break;
                case Circle c:
                    d["centerX"] = c.Center.X; d["centerY"] = c.Center.Y;
                    d["radius"] = c.Radius;
                    d["area"] = c.Area;
                    break;
                case Arc a:
                    d["centerX"] = a.Center.X; d["centerY"] = a.Center.Y;
                    d["radius"] = a.Radius;
                    d["startAngle"] = a.StartAngle * (180.0 / Math.PI);
                    d["endAngle"] = a.EndAngle * (180.0 / Math.PI);
                    d["length"] = a.Length;
                    break;
                case Polyline pl:
                    d["closed"] = pl.Closed;
                    d["length"] = pl.Length;
                    d["numberOfVertices"] = pl.NumberOfVertices;
                    if (pl.Closed) d["area"] = pl.Area;
                    var verts = new List<object>();
                    for (int i = 0; i < pl.NumberOfVertices; i++)
                    {
                        var pt = pl.GetPoint2dAt(i);
                        verts.Add(new { x = pt.X, y = pt.Y, bulge = pl.GetBulgeAt(i) });
                    }
                    d["vertices"] = verts;
                    break;
                case DBText txt:
                    d["text"] = txt.TextString;
                    d["x"] = txt.Position.X; d["y"] = txt.Position.Y;
                    d["height"] = txt.Height;
                    d["rotation"] = txt.Rotation * (180.0 / Math.PI);
                    break;
                case MText mt:
                    d["text"] = mt.Contents;
                    d["x"] = mt.Location.X; d["y"] = mt.Location.Y;
                    d["width"] = mt.Width;
                    d["height"] = mt.TextHeight;
                    break;
                case Table tb: // before BlockReference (Table derives from it)
                    d["x"] = tb.Position.X; d["y"] = tb.Position.Y;
                    d["rows"] = tb.Rows.Count; d["columns"] = tb.Columns.Count;
                    d["width"] = tb.Width; d["height"] = tb.Height;
                    break;
                case BlockReference br:
                    d["blockName"] = br.Name;
                    d["x"] = br.Position.X; d["y"] = br.Position.Y;
                    d["scaleX"] = br.ScaleFactors.X; d["scaleY"] = br.ScaleFactors.Y;
                    d["rotation"] = br.Rotation * (180.0 / Math.PI);
                    break;
                case Hatch h:
                    d["patternName"] = h.PatternName;
                    d["area"] = h.Area;
                    break;
                case Ellipse el:
                    d["centerX"] = el.Center.X; d["centerY"] = el.Center.Y;
                    d["majorRadius"] = el.MajorRadius; d["minorRadius"] = el.MinorRadius;
                    d["area"] = el.Area;
                    break;
                case Spline sp:
                    d["closed"] = sp.Closed;
                    d["degree"] = sp.Degree;
                    d["numControlPoints"] = sp.NumControlPoints;
                    break;
                case Dimension dim:
                    SerialiseDimension(dim, d, tr);
                    break;
            }

            return d;
        }

        // ═══════════════════════════════════════════════════════════════════
        //  EXISTING TOOLS (preserved)
        // ═══════════════════════════════════════════════════════════════════

        private object RunCommand(Dictionary<string, object>? args)
        {
            string command = ReqString(args, "command");

            var doc = ActiveDoc;
            doc.SendStringToExecute($"{command} ", true, false, false);

            return new
            {
                status = "queued",
                message = "Command queued with SendStringToExecute; it runs after this response is sent. " +
                          "Verify the result (or use wait=true for commands that do not need LISP)."
            };
        }

        /// <summary>
        /// run_command with wait=true: runs the command through Editor.CommandAsync inside the command
        /// context and only returns after AutoCAD has consumed every input. Must run on the command
        /// context (HttpServer calls it from ExecuteInCommandContextAsync).
        /// </summary>
        private static async System.Threading.Tasks.Task<object> RunCommandAndWait(Dictionary<string, object>? args)
        {
            string command = ReqString(args, "command");
            if (command.TrimStart().StartsWith("("))
                throw new ToolArgumentException("wait=true does not support LISP expressions; send them without wait (queued).");

            var tokens = CommandTokenizer.Tokenize(command);
            if (tokens.Count == 0) throw new ToolArgumentException("Empty command.");

            await ActiveEditor.CommandAsync(tokens.Cast<object>().ToArray());
            // Whether the command really finished is decided by HttpServer AFTER the command context
            // ends (CompleteRunCommand): right after CommandAsync returns, CMDACTIVE is still set while
            // AutoCAD closes the command, even for one that completed.
            return tokens;
        }

        /// <summary>
        /// Final result of run_command wait=true, called in application context once the command
        /// context has ended. <paramref name="finished"/> = CMDACTIVE went back to 0.
        /// </summary>
        public object CompleteRunCommand(object tokensObj, bool finished)
        {
            var tokens = tokensObj as List<string> ?? new List<string>();
            string lastPrompt = Convert.ToString(Application.GetSystemVariable("LASTPROMPT")) ?? "";
            if (!finished)
            {
                // Still asking for input: cancel it so later requests are not blocked.
                try { ActiveDoc.SendStringToExecute("\x03\x03", true, false, false); } catch { /* ignore */ }
                return new
                {
                    status = "error",
                    message = "The command did not finish with the given inputs (it was still asking for input and was cancelled).",
                    inputs = tokens, lastPrompt
                };
            }
            return new { status = "success", message = "Command completed", inputs = tokens, lastPrompt };
        }

        /// <summary>True for requests that must run inside the command context (Editor.CommandAsync).</summary>
        public bool NeedsCommandContext(McpCommandRequest request)
            => request.Command.ToLower().Replace("_", "") == "runcommand" && GetBool(request.Args, "wait");

        /// <summary>Entry point used by HttpServer for requests where <see cref="NeedsCommandContext"/> is true.</summary>
        public System.Threading.Tasks.Task<object>? TryProcessAsync(McpCommandRequest request)
            => NeedsCommandContext(request) ? RunCommandAndWait(request.Args) : null;

        private object RunLspScript(Dictionary<string, object>? args)
        {
            if (args == null) throw new ArgumentNullException(nameof(args));
            string lspPath = GetString(args, "lspPath");

            if (string.IsNullOrWhiteSpace(lspPath))
                return new { status = "error", message = "lspPath is required" };

            string lispPath = lspPath.Replace('\\', '/');

            if (!File.Exists(lspPath))
                return new { status = "error", message = $"LSP file not found: {lspPath}" };

            var doc = ActiveDoc;
            if (doc == null)
                return new { status = "error", message = "No active AutoCAD document" };

            doc.SendStringToExecute($"(load \"{lispPath}\") ", true, false, false);

            return new { status = "success", message = $"LSP queued for execution: {lspPath}" };
        }

        private object InsertBlock(Dictionary<string, object>? args)
        {
            if (args == null) throw new ArgumentNullException(nameof(args));

            string blockName = ReqString(args, "blockName");
            string blockPath = GetString(args, "blockPath");
            double x = Req(args, "x");
            double y = Req(args, "y");
            double scale = GetDouble(args, "scale", 1.0);
            double rotation = GetDouble(args, "rotation");

            var db = ActiveDb;

            using (Transaction tr = db.TransactionManager.StartTransaction())
            {
                BlockTable bt = (BlockTable)tr.GetObject(db.BlockTableId, OpenMode.ForRead);
                ObjectId blockId = ObjectId.Null;

                if (bt.Has(blockName))
                {
                    blockId = bt[blockName];
                }
                else if (!string.IsNullOrEmpty(blockPath) && File.Exists(blockPath))
                {
                    using (Database tempDb = new Database(false, true))
                    {
                        tempDb.ReadDwgFile(blockPath, FileOpenMode.OpenForReadAndAllShare, true, "");
                        blockId = db.Insert(blockName, tempDb, true);
                    }
                }
                else
                {
                    return new { status = "error", message = $"Block '{blockName}' not found and no valid path provided." };
                }

                BlockTableRecord btr = (BlockTableRecord)tr.GetObject(bt[BlockTableRecord.ModelSpace], OpenMode.ForWrite);

                string handle;
                int attributeCount = 0;
                using (BlockReference br = new BlockReference(new Point3d(x, y, 0), blockId))
                {
                    br.ScaleFactors = new Scale3d(scale);
                    br.Rotation = Deg2Rad(rotation);

                    btr.AppendEntity(br);
                    tr.AddNewlyCreatedDBObject(br, true);

                    // Instantiate the block's attribute definitions; without this the inserted
                    // reference has no attributes and get/set_block_attribute find nothing.
                    var def = (BlockTableRecord)tr.GetObject(blockId, OpenMode.ForRead);
                    if (def.HasAttributeDefinitions)
                    {
                        foreach (ObjectId entId in def)
                        {
                            if (tr.GetObject(entId, OpenMode.ForRead) is AttributeDefinition ad && !ad.Constant)
                            {
                                var ar = new AttributeReference();
                                ar.SetAttributeFromBlock(ad, br.BlockTransform);
                                ar.TextString = ad.TextString;
                                br.AttributeCollection.AppendAttribute(ar);
                                tr.AddNewlyCreatedDBObject(ar, true);
                                attributeCount++;
                            }
                        }
                    }
                    handle = br.Handle.Value.ToString("X");
                }

                tr.Commit();
                return new { status = "success", message = $"Block {blockName} inserted", handle, attributeCount };
            }
        }

        private object CreateLine(Dictionary<string, object>? args)
        {
            if (args == null) throw new ArgumentNullException(nameof(args));

            double x1 = Req(args, "startX");
            double y1 = Req(args, "startY");
            double x2 = Req(args, "endX");
            double y2 = Req(args, "endY");
            string layer = GetString(args, "layer");

            var db = ActiveDb;

            using (Transaction tr = db.TransactionManager.StartTransaction())
            {
                BlockTable bt = (BlockTable)tr.GetObject(db.BlockTableId, OpenMode.ForRead);
                BlockTableRecord btr = (BlockTableRecord)tr.GetObject(bt[BlockTableRecord.ModelSpace], OpenMode.ForWrite);

                var line = new Line(new Point3d(x1, y1, 0), new Point3d(x2, y2, 0));
                if (!string.IsNullOrEmpty(layer)) line.Layer = layer;

                btr.AppendEntity(line);
                tr.AddNewlyCreatedDBObject(line, true);

                tr.Commit();

                return new { status = "success", handle = line.Handle.Value.ToString("X") };
            }
        }

        private object GetLayers()
        {
            var db = ActiveDb;
            var layers = new List<object>();

            using (Transaction tr = db.TransactionManager.StartTransaction())
            {
                LayerTable lt = (LayerTable)tr.GetObject(db.LayerTableId, OpenMode.ForRead);
                foreach (ObjectId id in lt)
                {
                    LayerTableRecord ltr = (LayerTableRecord)tr.GetObject(id, OpenMode.ForRead);
                    layers.Add(new
                    {
                        name = ltr.Name,
                        color = ltr.Color.ColorIndex,
                        isOff = ltr.IsOff,
                        isFrozen = ltr.IsFrozen,
                        isLocked = ltr.IsLocked,
                        lineWeight = ltr.LineWeight.ToString()
                    });
                }
            }
            return new { status = "success", layers };
        }

        private object CreateLayer(Dictionary<string, object>? args)
        {
            if (args == null) throw new ArgumentNullException(nameof(args));
            string name = GetString(args, "name", "NewLayer");
            int color = GetInt(args, "color", 7);
            string lw = GetString(args, "lineWeight", "");

            var db = ActiveDb;

            using (Transaction tr = db.TransactionManager.StartTransaction())
            {
                LayerTable lt = (LayerTable)tr.GetObject(db.LayerTableId, OpenMode.ForWrite);
                if (!lt.Has(name))
                {
                    LayerTableRecord ltr = new LayerTableRecord();
                    ltr.Name = name;
                    ltr.Color = Autodesk.AutoCAD.Colors.Color.FromColorIndex(ColorMethod.ByAci, (short)color);
                    if (!string.IsNullOrEmpty(lw) && Enum.TryParse<LineWeight>(lw, true, out var lwVal))
                        ltr.LineWeight = lwVal;
                    lt.Add(ltr);
                    tr.AddNewlyCreatedDBObject(ltr, true);
                    tr.Commit();
                    return new { status = "success", message = $"Layer {name} created" };
                }
                else
                {
                    return new { status = "exists", message = $"Layer {name} already exists" };
                }
            }
        }

        // ═══════════════════════════════════════════════════════════════════
        //  GEOMETRY ADVANCED
        // ═══════════════════════════════════════════════════════════════════

        private object CreateCircle(Dictionary<string, object>? args)
        {
            if (args == null) throw new ArgumentNullException(nameof(args));
            double cx = Req(args, "centerX");
            double cy = Req(args, "centerY");
            double r  = Req(args, "radius");
            if (r <= 0) throw new ToolArgumentException("radius must be > 0.");
            string layer = GetString(args, "layer");

            var db = ActiveDb;
            using (Transaction tr = db.TransactionManager.StartTransaction())
            {
                var btr = (BlockTableRecord)tr.GetObject(
                    ((BlockTable)tr.GetObject(db.BlockTableId, OpenMode.ForRead))[BlockTableRecord.ModelSpace],
                    OpenMode.ForWrite);

                var circle = new Circle(new Point3d(cx, cy, 0), Vector3d.ZAxis, r);
                if (!string.IsNullOrEmpty(layer)) circle.Layer = layer;

                btr.AppendEntity(circle);
                tr.AddNewlyCreatedDBObject(circle, true);
                tr.Commit();

                return new { status = "success", handle = circle.Handle.Value.ToString("X") };
            }
        }

        private object CreateArc(Dictionary<string, object>? args)
        {
            if (args == null) throw new ArgumentNullException(nameof(args));
            double cx = Req(args, "centerX");
            double cy = Req(args, "centerY");
            double r  = Req(args, "radius");
            if (r <= 0) throw new ToolArgumentException("radius must be > 0.");
            double startAngle = Req(args, "startAngle");
            double endAngle   = Req(args, "endAngle");
            string layer = GetString(args, "layer");

            var db = ActiveDb;
            using (Transaction tr = db.TransactionManager.StartTransaction())
            {
                var btr = (BlockTableRecord)tr.GetObject(
                    ((BlockTable)tr.GetObject(db.BlockTableId, OpenMode.ForRead))[BlockTableRecord.ModelSpace],
                    OpenMode.ForWrite);

                var arc = new Arc(new Point3d(cx, cy, 0), r, Deg2Rad(startAngle), Deg2Rad(endAngle));
                if (!string.IsNullOrEmpty(layer)) arc.Layer = layer;

                btr.AppendEntity(arc);
                tr.AddNewlyCreatedDBObject(arc, true);
                tr.Commit();

                return new { status = "success", handle = arc.Handle.Value.ToString("X") };
            }
        }

        private object CreatePolyline(Dictionary<string, object>? args)
        {
            if (args == null) throw new ArgumentNullException(nameof(args));
            var points = GetArray(args, "points");
            bool closed = GetBool(args, "closed");
            string layer = GetString(args, "layer");

            if (points == null || points.Count < 2)
                return new { status = "error", message = "At least 2 points required" };

            var db = ActiveDb;
            using (Transaction tr = db.TransactionManager.StartTransaction())
            {
                var btr = (BlockTableRecord)tr.GetObject(
                    ((BlockTable)tr.GetObject(db.BlockTableId, OpenMode.ForRead))[BlockTableRecord.ModelSpace],
                    OpenMode.ForWrite);

                var pl = new Polyline();
                for (int i = 0; i < points.Count; i++)
                {
                    var (x, y) = ReadXY(points[i], $"points[{i}]");
                    var p = (JObject)points[i];
                    double bulge = p["bulge"] != null && p["bulge"]!.Type != JTokenType.Null
                        ? ArgReader.ToDouble(p["bulge"]!.ToObject<object>()!, $"points[{i}].bulge") : 0;
                    pl.AddVertexAt(i, new Point2d(x, y), bulge, 0, 0);
                }
                pl.Closed = closed;
                if (!string.IsNullOrEmpty(layer)) pl.Layer = layer;

                btr.AppendEntity(pl);
                tr.AddNewlyCreatedDBObject(pl, true);
                tr.Commit();

                return new { status = "success", handle = pl.Handle.Value.ToString("X") };
            }
        }

        private object CreateRectangle(Dictionary<string, object>? args)
        {
            if (args == null) throw new ArgumentNullException(nameof(args));
            double x1 = Req(args, "x1");
            double y1 = Req(args, "y1");
            double x2 = Req(args, "x2");
            double y2 = Req(args, "y2");
            string layer = GetString(args, "layer");

            var db = ActiveDb;
            using (Transaction tr = db.TransactionManager.StartTransaction())
            {
                var btr = (BlockTableRecord)tr.GetObject(
                    ((BlockTable)tr.GetObject(db.BlockTableId, OpenMode.ForRead))[BlockTableRecord.ModelSpace],
                    OpenMode.ForWrite);

                var pl = new Polyline();
                pl.AddVertexAt(0, new Point2d(x1, y1), 0, 0, 0);
                pl.AddVertexAt(1, new Point2d(x2, y1), 0, 0, 0);
                pl.AddVertexAt(2, new Point2d(x2, y2), 0, 0, 0);
                pl.AddVertexAt(3, new Point2d(x1, y2), 0, 0, 0);
                pl.Closed = true;
                if (!string.IsNullOrEmpty(layer)) pl.Layer = layer;

                btr.AppendEntity(pl);
                tr.AddNewlyCreatedDBObject(pl, true);
                tr.Commit();

                return new { status = "success", handle = pl.Handle.Value.ToString("X"), area = Math.Abs((x2-x1)*(y2-y1)) };
            }
        }

        private object CreateHatch(Dictionary<string, object>? args)
        {
            if (args == null) throw new ArgumentNullException(nameof(args));
            var boundaryHandles = GetArray(args, "boundaryHandles");
            string pattern = GetString(args, "pattern", "SOLID");
            double scale = GetDouble(args, "scale", 1.0);
            double angle = GetDouble(args, "angle");
            string layer = GetString(args, "layer");

            if (boundaryHandles == null || boundaryHandles.Count == 0)
                return new { status = "error", message = "boundaryHandles required" };

            var db = ActiveDb;
            using (Transaction tr = db.TransactionManager.StartTransaction())
            {
                var btr = (BlockTableRecord)tr.GetObject(
                    ((BlockTable)tr.GetObject(db.BlockTableId, OpenMode.ForRead))[BlockTableRecord.ModelSpace],
                    OpenMode.ForWrite);

                var hatch = new Hatch();
                btr.AppendEntity(hatch);
                tr.AddNewlyCreatedDBObject(hatch, true);

                hatch.SetHatchPattern(HatchPatternType.PreDefined, pattern);
                hatch.PatternScale = scale;
                hatch.PatternAngle = Deg2Rad(angle);
                if (!string.IsNullOrEmpty(layer)) hatch.Layer = layer;

                var ids = new ObjectIdCollection();
                foreach (var h in boundaryHandles)
                {
                    ids.Add(HandleToObjectId(db, h.ToString()));
                }
                hatch.AppendLoop(HatchLoopTypes.Outermost, ids);
                hatch.EvaluateHatch(true);

                tr.Commit();
                return new { status = "success", handle = hatch.Handle.Value.ToString("X") };
            }
        }

        private object CreateEllipse(Dictionary<string, object>? args)
        {
            if (args == null) throw new ArgumentNullException(nameof(args));
            double cx = Req(args, "centerX");
            double cy = Req(args, "centerY");
            double majorR = Req(args, "majorRadius");
            double minorR = Req(args, "minorRadius");
            if (majorR <= 0 || minorR <= 0) throw new ToolArgumentException("majorRadius and minorRadius must be > 0.");
            double rotation = GetDouble(args, "rotation");
            if (minorR > majorR)
            {
                // Ellipse needs radiusRatio <= 1: the longer axis becomes the major one, turned 90°.
                (majorR, minorR) = (minorR, majorR);
                rotation += 90;
            }
            string layer = GetString(args, "layer");

            var db = ActiveDb;
            using (Transaction tr = db.TransactionManager.StartTransaction())
            {
                var btr = (BlockTableRecord)tr.GetObject(
                    ((BlockTable)tr.GetObject(db.BlockTableId, OpenMode.ForRead))[BlockTableRecord.ModelSpace],
                    OpenMode.ForWrite);

                var center = new Point3d(cx, cy, 0);
                var majorAxis = new Vector3d(Math.Cos(Deg2Rad(rotation)) * majorR, Math.Sin(Deg2Rad(rotation)) * majorR, 0);
                double ratio = minorR / majorR;

                var ellipse = new Ellipse(center, Vector3d.ZAxis, majorAxis, ratio, 0, 2 * Math.PI);
                if (!string.IsNullOrEmpty(layer)) ellipse.Layer = layer;

                btr.AppendEntity(ellipse);
                tr.AddNewlyCreatedDBObject(ellipse, true);
                tr.Commit();

                return new { status = "success", handle = ellipse.Handle.Value.ToString("X") };
            }
        }

        private object CreateSpline(Dictionary<string, object>? args)
        {
            if (args == null) throw new ArgumentNullException(nameof(args));
            var pointsArr = GetArray(args, "points");
            bool closed = GetBool(args, "closed");
            string layer = GetString(args, "layer");

            if (pointsArr == null || pointsArr.Count < 2)
                return new { status = "error", message = "At least 2 points required" };

            var fitPoints = new Point3dCollection();
            for (int i = 0; i < pointsArr.Count; i++)
            {
                var (px, py) = ReadXY(pointsArr[i], $"points[{i}]");
                fitPoints.Add(new Point3d(px, py, 0));
            }

            var db = ActiveDb;
            using (Transaction tr = db.TransactionManager.StartTransaction())
            {
                var btr = (BlockTableRecord)tr.GetObject(
                    ((BlockTable)tr.GetObject(db.BlockTableId, OpenMode.ForRead))[BlockTableRecord.ModelSpace],
                    OpenMode.ForWrite);

                // Closed: a periodic spline is smooth across the seam (duplicating the first
                // point, as before, left a kink and an open curve).
                var spline = closed && fitPoints.Count >= 3
                    ? new Spline(fitPoints, true, KnotParameterizationEnum.Chord, 3, 0.0)
                    : new Spline(fitPoints, 3, 0.0);
                if (!string.IsNullOrEmpty(layer)) spline.Layer = layer;

                btr.AppendEntity(spline);
                tr.AddNewlyCreatedDBObject(spline, true);
                tr.Commit();

                return new { status = "success", handle = spline.Handle.Value.ToString("X") };
            }
        }

        private object CreateMText(Dictionary<string, object>? args)
        {
            if (args == null) throw new ArgumentNullException(nameof(args));
            double x = Req(args, "x");
            double y = Req(args, "y");
            string text = GetString(args, "text", "");
            double height = GetDouble(args, "height", 0.25);
            double width = GetDouble(args, "width", 10);
            double rotation = GetDouble(args, "rotation");
            string layer = GetString(args, "layer");

            var db = ActiveDb;
            using (Transaction tr = db.TransactionManager.StartTransaction())
            {
                var btr = (BlockTableRecord)tr.GetObject(
                    ((BlockTable)tr.GetObject(db.BlockTableId, OpenMode.ForRead))[BlockTableRecord.ModelSpace],
                    OpenMode.ForWrite);

                var mtext = new MText();
                mtext.Location = new Point3d(x, y, 0);
                mtext.Contents = text;
                mtext.TextHeight = height;
                mtext.Width = width;
                mtext.Rotation = Deg2Rad(rotation);
                if (!string.IsNullOrEmpty(layer)) mtext.Layer = layer;

                btr.AppendEntity(mtext);
                tr.AddNewlyCreatedDBObject(mtext, true);
                tr.Commit();

                return new { status = "success", handle = mtext.Handle.Value.ToString("X") };
            }
        }

        private object CreateText(Dictionary<string, object>? args)
        {
            if (args == null) throw new ArgumentNullException(nameof(args));
            double x = Req(args, "x");
            double y = Req(args, "y");
            string text = GetString(args, "text", "");
            double height = GetDouble(args, "height", 0.25);
            double rotation = GetDouble(args, "rotation");
            string layer = GetString(args, "layer");

            var db = ActiveDb;
            using (Transaction tr = db.TransactionManager.StartTransaction())
            {
                var btr = (BlockTableRecord)tr.GetObject(
                    ((BlockTable)tr.GetObject(db.BlockTableId, OpenMode.ForRead))[BlockTableRecord.ModelSpace],
                    OpenMode.ForWrite);

                var dbText = new DBText();
                dbText.Position = new Point3d(x, y, 0);
                dbText.TextString = text;
                dbText.Height = height;
                dbText.Rotation = Deg2Rad(rotation);
                if (!string.IsNullOrEmpty(layer)) dbText.Layer = layer;

                btr.AppendEntity(dbText);
                tr.AddNewlyCreatedDBObject(dbText, true);
                tr.Commit();

                return new { status = "success", handle = dbText.Handle.Value.ToString("X") };
            }
        }

        // ═══════════════════════════════════════════════════════════════════
        //  QUERY & MEASUREMENT
        // ═══════════════════════════════════════════════════════════════════

        private object QueryEntities(Dictionary<string, object>? args)
        {
            string typeFilter = GetString(args, "entityType");
            string layerFilter = GetString(args, "layer");
            int limit = GetInt(args, "limit", 100);

            var db = ActiveDb;
            var results = new List<Dictionary<string, object>>();

            using (Transaction tr = db.TransactionManager.StartTransaction())
            {
                var btr = (BlockTableRecord)tr.GetObject(
                    ((BlockTable)tr.GetObject(db.BlockTableId, OpenMode.ForRead))[BlockTableRecord.ModelSpace],
                    OpenMode.ForRead);

                foreach (ObjectId id in btr)
                {
                    if (results.Count >= limit) break;
                    var ent = tr.GetObject(id, OpenMode.ForRead) as Entity;
                    if (ent == null) continue;

                    if (!string.IsNullOrEmpty(typeFilter) &&
                        !ent.GetType().Name.Equals(typeFilter, StringComparison.OrdinalIgnoreCase))
                        continue;

                    if (!string.IsNullOrEmpty(layerFilter) &&
                        !ent.Layer.Equals(layerFilter, StringComparison.OrdinalIgnoreCase))
                        continue;

                    results.Add(SerialiseEntity(ent, tr));
                }
            }

            return new { status = "success", count = results.Count, entities = results };
        }

        private object GetEntityProperties(Dictionary<string, object>? args)
        {
            if (args == null) throw new ArgumentNullException(nameof(args));
            string handle = ReqString(args, "handle");

            var db = ActiveDb;
            using (Transaction tr = db.TransactionManager.StartTransaction())
            {
                var objId = HandleToObjectId(db, handle);
                var ent = tr.GetObject(objId, OpenMode.ForRead) as Entity;
                if (ent == null)
                    return new { status = "error", message = "Entity not found or not an entity" };

                return new { status = "success", entity = SerialiseEntity(ent, tr) };
            }
        }

        private object MeasureDistance(Dictionary<string, object>? args)
        {
            if (args == null) throw new ArgumentNullException(nameof(args));
            double x1 = Req(args, "x1");
            double y1 = Req(args, "y1");
            double x2 = Req(args, "x2");
            double y2 = Req(args, "y2");

            var p1 = new Point3d(x1, y1, 0);
            var p2 = new Point3d(x2, y2, 0);

            return new { status = "success", distance = p1.DistanceTo(p2), deltaX = x2 - x1, deltaY = y2 - y1 };
        }

        private object MeasureArea(Dictionary<string, object>? args)
        {
            if (args == null) throw new ArgumentNullException(nameof(args));
            string handle = ReqString(args, "handle");

            var db = ActiveDb;
            using (Transaction tr = db.TransactionManager.StartTransaction())
            {
                var objId = HandleToObjectId(db, handle);
                var ent = tr.GetObject(objId, OpenMode.ForRead);

                double area = 0;
                double perimeter = 0;

                switch (ent)
                {
                    case Polyline pl:
                        area = pl.Area;
                        // Length of an open polyline omits the closing segment; report the
                        // perimeter of the closed figure whose area is returned.
                        perimeter = pl.Length;
                        if (!pl.Closed && pl.NumberOfVertices > 2)
                            perimeter += pl.GetPoint2dAt(pl.NumberOfVertices - 1).GetDistanceTo(pl.GetPoint2dAt(0));
                        break;
                    case Circle c:
                        area = c.Area;
                        perimeter = 2 * Math.PI * c.Radius;
                        break;
                    case Region r:
                        area = r.Area;
                        perimeter = r.Perimeter;
                        break;
                    case Ellipse e:
                        area = e.Area;
                        perimeter = e.GetDistanceAtParameter(e.EndParam) - e.GetDistanceAtParameter(e.StartParam);
                        break;
                    case Hatch h:
                        area = h.Area;
                        break;
                    default:
                        return new { status = "error", message = $"Entity type {ent.GetType().Name} does not support area measurement" };
                }

                return new { status = "success", area, perimeter };
            }
        }

        private object CountEntities(Dictionary<string, object>? args)
        {
            string typeFilter = GetString(args, "entityType");
            string layerFilter = GetString(args, "layer");

            var db = ActiveDb;
            int count = 0;
            var byType = new Dictionary<string, int>();

            using (Transaction tr = db.TransactionManager.StartTransaction())
            {
                var btr = (BlockTableRecord)tr.GetObject(
                    ((BlockTable)tr.GetObject(db.BlockTableId, OpenMode.ForRead))[BlockTableRecord.ModelSpace],
                    OpenMode.ForRead);

                foreach (ObjectId id in btr)
                {
                    var ent = tr.GetObject(id, OpenMode.ForRead) as Entity;
                    if (ent == null) continue;

                    if (!string.IsNullOrEmpty(typeFilter) &&
                        !ent.GetType().Name.Equals(typeFilter, StringComparison.OrdinalIgnoreCase))
                        continue;
                    if (!string.IsNullOrEmpty(layerFilter) &&
                        !ent.Layer.Equals(layerFilter, StringComparison.OrdinalIgnoreCase))
                        continue;

                    count++;
                    string tn = ent.GetType().Name;
                    byType[tn] = byType.TryGetValue(tn, out int c) ? c + 1 : 1;
                }
            }

            return new { status = "success", count, byType };
        }

        /// <summary>
        /// Bounding box of model space computed from each entity's GeometricExtents.
        /// db.Extmin/Extmax are only refreshed on regen, so after erasing entities they were stale.
        /// Infinite entities (Ray, Xline) and entities whose extents throw are skipped.
        /// </summary>
        private static ExtentsAccumulator ComputeModelSpaceExtents(Database db)
        {
            var acc = new ExtentsAccumulator();
            using (Transaction tr = db.TransactionManager.StartTransaction())
            {
                var ms = OpenModelSpace(tr, db, OpenMode.ForRead);
                foreach (ObjectId id in ms)
                {
                    if (id.IsErased) continue;
                    if (tr.GetObject(id, OpenMode.ForRead) is not Entity ent) continue;
                    if (ent is Ray || ent is Xline || !ent.Visible) continue;
                    acc.TryAdd(() =>
                    {
                        var e = ent.GeometricExtents;
                        return (e.MinPoint.X, e.MinPoint.Y, e.MaxPoint.X, e.MaxPoint.Y);
                    });
                }
                tr.Commit();
            }
            return acc;
        }

        private object GetDrawingExtents()
        {
            var acc = ComputeModelSpaceExtents(ActiveDb);
            if (!acc.HasValue)
                return new { status = "success", empty = true, message = "Model space has no entities with extents.", skipped = acc.Skipped };

            return new
            {
                status = "success",
                empty = false,
                minX = acc.MinX, minY = acc.MinY,
                maxX = acc.MaxX, maxY = acc.MaxY,
                width = acc.MaxX - acc.MinX,
                height = acc.MaxY - acc.MinY,
                entityCount = acc.Included,
                skipped = acc.Skipped
            };
        }

        // ═══════════════════════════════════════════════════════════════════
        //  MODIFY / TRANSFORM
        // ═══════════════════════════════════════════════════════════════════

        private List<ObjectId> ResolveHandles(Dictionary<string, object>? args, string key = "handles")
        {
            var arr = GetArray(args, key);
            if (arr == null || arr.Count == 0)
                throw new ArgumentException($"{key} array is required");

            var db = ActiveDb;
            return arr.Select(h => HandleToObjectId(db, h.ToString())).ToList();
        }

        private object MoveEntities(Dictionary<string, object>? args)
        {
            if (args == null) throw new ArgumentNullException(nameof(args));
            var ids = ResolveHandles(args);
            double dx = Req(args, "deltaX");
            double dy = Req(args, "deltaY");

            var displacement = new Vector3d(dx, dy, 0);
            var matrix = Matrix3d.Displacement(displacement);

            var db = ActiveDb;
            using (Transaction tr = db.TransactionManager.StartTransaction())
            {
                foreach (var id in ids)
                {
                    var ent = (Entity)tr.GetObject(id, OpenMode.ForWrite);
                    ent.TransformBy(matrix);
                }
                tr.Commit();
            }

            return new { status = "success", message = $"Moved {ids.Count} entities by ({dx}, {dy})" };
        }

        private object RotateEntities(Dictionary<string, object>? args)
        {
            if (args == null) throw new ArgumentNullException(nameof(args));
            var ids = ResolveHandles(args);
            double baseX = Req(args, "baseX");
            double baseY = Req(args, "baseY");
            double angle  = Req(args, "angle");

            var matrix = Matrix3d.Rotation(Deg2Rad(angle), Vector3d.ZAxis, new Point3d(baseX, baseY, 0));

            var db = ActiveDb;
            using (Transaction tr = db.TransactionManager.StartTransaction())
            {
                foreach (var id in ids)
                {
                    var ent = (Entity)tr.GetObject(id, OpenMode.ForWrite);
                    ent.TransformBy(matrix);
                }
                tr.Commit();
            }

            return new { status = "success", message = $"Rotated {ids.Count} entities by {angle}°" };
        }

        private object ScaleEntities(Dictionary<string, object>? args)
        {
            if (args == null) throw new ArgumentNullException(nameof(args));
            var ids = ResolveHandles(args);
            double baseX = Req(args, "baseX");
            double baseY = Req(args, "baseY");
            double factor = Req(args, "factor");
            if (factor <= 0) throw new ToolArgumentException("factor must be > 0.");

            var matrix = Matrix3d.Scaling(factor, new Point3d(baseX, baseY, 0));

            var db = ActiveDb;
            using (Transaction tr = db.TransactionManager.StartTransaction())
            {
                foreach (var id in ids)
                {
                    var ent = (Entity)tr.GetObject(id, OpenMode.ForWrite);
                    ent.TransformBy(matrix);
                }
                tr.Commit();
            }

            return new { status = "success", message = $"Scaled {ids.Count} entities by {factor}" };
        }

        private object CopyEntities(Dictionary<string, object>? args)
        {
            if (args == null) throw new ArgumentNullException(nameof(args));
            var ids = ResolveHandles(args);
            double dx = Req(args, "deltaX");
            double dy = Req(args, "deltaY");

            var displacement = new Vector3d(dx, dy, 0);
            var matrix = Matrix3d.Displacement(displacement);
            var newHandles = new List<string>();

            var db = ActiveDb;
            using (Transaction tr = db.TransactionManager.StartTransaction())
            {
                var btr = (BlockTableRecord)tr.GetObject(
                    ((BlockTable)tr.GetObject(db.BlockTableId, OpenMode.ForRead))[BlockTableRecord.ModelSpace],
                    OpenMode.ForWrite);

                foreach (var id in ids)
                {
                    var ent = (Entity)tr.GetObject(id, OpenMode.ForRead);
                    var clone = (Entity)ent.Clone();
                    clone.TransformBy(matrix);
                    btr.AppendEntity(clone);
                    tr.AddNewlyCreatedDBObject(clone, true);
                    newHandles.Add(clone.Handle.Value.ToString("X"));
                }
                tr.Commit();
            }

            return new { status = "success", message = $"Copied {ids.Count} entities", newHandles };
        }

        private object MirrorEntities(Dictionary<string, object>? args)
        {
            if (args == null) throw new ArgumentNullException(nameof(args));
            var ids = ResolveHandles(args);
            double ax1 = Req(args, "axisX1");
            double ay1 = Req(args, "axisY1");
            double ax2 = Req(args, "axisX2");
            double ay2 = Req(args, "axisY2");
            if (Math.Abs(ax2 - ax1) < 1e-12 && Math.Abs(ay2 - ay1) < 1e-12) throw new ToolArgumentException("The mirror axis needs two different points.");
            bool eraseSource = GetBool(args, "eraseSource");

            var mirrorLine = new Line3d(new Point3d(ax1, ay1, 0), new Point3d(ax2, ay2, 0));
            var matrix = Matrix3d.Mirroring(mirrorLine);
            var newHandles = new List<string>();

            var db = ActiveDb;
            using (Transaction tr = db.TransactionManager.StartTransaction())
            {
                var btr = (BlockTableRecord)tr.GetObject(
                    ((BlockTable)tr.GetObject(db.BlockTableId, OpenMode.ForRead))[BlockTableRecord.ModelSpace],
                    OpenMode.ForWrite);

                foreach (var id in ids)
                {
                    var ent = (Entity)tr.GetObject(id, eraseSource ? OpenMode.ForWrite : OpenMode.ForRead);
                    var clone = (Entity)ent.Clone();
                    clone.TransformBy(matrix);
                    btr.AppendEntity(clone);
                    tr.AddNewlyCreatedDBObject(clone, true);
                    newHandles.Add(clone.Handle.Value.ToString("X"));
                    if (eraseSource) ent.Erase();
                }
                tr.Commit();
            }

            return new { status = "success", message = $"Mirrored {ids.Count} entities", newHandles };
        }

        private object OffsetEntity(Dictionary<string, object>? args)
        {
            if (args == null) throw new ArgumentNullException(nameof(args));
            string handle = ReqString(args, "handle");
            double distance = Req(args, "distance");

            var db = ActiveDb;
            using (Transaction tr = db.TransactionManager.StartTransaction())
            {
                var objId = HandleToObjectId(db, handle);
                var curve = tr.GetObject(objId, OpenMode.ForRead) as Curve;
                if (curve == null)
                    return new { status = "error", message = "Entity is not a curve" };

                var btr = (BlockTableRecord)tr.GetObject(
                    ((BlockTable)tr.GetObject(db.BlockTableId, OpenMode.ForRead))[BlockTableRecord.ModelSpace],
                    OpenMode.ForWrite);

                var offsetCurves = curve.GetOffsetCurves(distance);
                var newHandles = new List<string>();
                foreach (Entity e in offsetCurves)
                {
                    btr.AppendEntity(e);
                    tr.AddNewlyCreatedDBObject(e, true);
                    newHandles.Add(e.Handle.Value.ToString("X"));
                }

                tr.Commit();
                return new { status = "success", message = $"Created {newHandles.Count} offset curves", newHandles };
            }
        }

        private object EraseEntities(Dictionary<string, object>? args)
        {
            if (args == null) throw new ArgumentNullException(nameof(args));
            var ids = ResolveHandles(args);

            var db = ActiveDb;
            using (Transaction tr = db.TransactionManager.StartTransaction())
            {
                foreach (var id in ids)
                {
                    var ent = (Entity)tr.GetObject(id, OpenMode.ForWrite);
                    ent.Erase();
                }
                tr.Commit();
            }

            return new { status = "success", message = $"Erased {ids.Count} entities" };
        }

        private object ChangeLayer(Dictionary<string, object>? args)
        {
            if (args == null) throw new ArgumentNullException(nameof(args));
            var ids = ResolveHandles(args);
            string layerName = ReqString(args, "layer");

            var db = ActiveDb;
            using (Transaction tr = db.TransactionManager.StartTransaction())
            {
                EnsureLayerExists(tr, db, layerName);
                foreach (var id in ids)
                {
                    var ent = (Entity)tr.GetObject(id, OpenMode.ForWrite);
                    ent.Layer = layerName;
                }
                tr.Commit();
            }

            return new { status = "success", message = $"Changed {ids.Count} entities to layer {layerName}" };
        }

        private object ChangeColor(Dictionary<string, object>? args)
        {
            if (args == null) throw new ArgumentNullException(nameof(args));
            var ids = ResolveHandles(args);
            int colorIndex = (int)Req(args, "color");
            if (colorIndex < 0 || colorIndex > 256) throw new ToolArgumentException("color must be an ACI index 0..256 (0 = ByBlock, 256 = ByLayer).");

            var db = ActiveDb;
            using (Transaction tr = db.TransactionManager.StartTransaction())
            {
                foreach (var id in ids)
                {
                    var ent = (Entity)tr.GetObject(id, OpenMode.ForWrite);
                    ent.Color = Autodesk.AutoCAD.Colors.Color.FromColorIndex(ColorMethod.ByAci, (short)colorIndex);
                }
                tr.Commit();
            }

            return new { status = "success", message = $"Changed {ids.Count} entities to color index {colorIndex}" };
        }

        // ═══════════════════════════════════════════════════════════════════
        //  BLOCK MANAGEMENT
        // ═══════════════════════════════════════════════════════════════════

        private object ListBlocks()
        {
            var db = ActiveDb;
            var blocks = new List<object>();

            using (Transaction tr = db.TransactionManager.StartTransaction())
            {
                BlockTable bt = (BlockTable)tr.GetObject(db.BlockTableId, OpenMode.ForRead);
                foreach (ObjectId id in bt)
                {
                    BlockTableRecord btrec = (BlockTableRecord)tr.GetObject(id, OpenMode.ForRead);
                    if (btrec.IsAnonymous || btrec.IsLayout) continue;

                    int refCount = 0;
                    var refs = btrec.GetBlockReferenceIds(true, false);
                    refCount = refs?.Count ?? 0;

                    blocks.Add(new
                    {
                        name = btrec.Name,
                        isFromExternalRef = btrec.IsFromExternalReference,
                        referenceCount = refCount,
                        origin = new { x = btrec.Origin.X, y = btrec.Origin.Y }
                    });
                }
            }

            return new { status = "success", blocks };
        }

        private object ExplodeBlock(Dictionary<string, object>? args)
        {
            if (args == null) throw new ArgumentNullException(nameof(args));
            string handle = ReqString(args, "handle");

            var db = ActiveDb;
            using (Transaction tr = db.TransactionManager.StartTransaction())
            {
                var objId = HandleToObjectId(db, handle);
                var br = tr.GetObject(objId, OpenMode.ForWrite) as BlockReference;
                if (br == null)
                    return new { status = "error", message = "Not a block reference" };

                var btr = (BlockTableRecord)tr.GetObject(
                    ((BlockTable)tr.GetObject(db.BlockTableId, OpenMode.ForRead))[BlockTableRecord.ModelSpace],
                    OpenMode.ForWrite);

                var exploded = new DBObjectCollection();
                br.Explode(exploded);

                var newHandles = new List<string>();
                foreach (Entity e in exploded)
                {
                    btr.AppendEntity(e);
                    tr.AddNewlyCreatedDBObject(e, true);
                    newHandles.Add(e.Handle.Value.ToString("X"));
                }

                br.Erase();
                tr.Commit();

                return new { status = "success", message = $"Exploded block into {newHandles.Count} entities", newHandles };
            }
        }

        private object GetBlockAttributes(Dictionary<string, object>? args)
        {
            if (args == null) throw new ArgumentNullException(nameof(args));
            string handle = ReqString(args, "handle");

            var db = ActiveDb;
            using (Transaction tr = db.TransactionManager.StartTransaction())
            {
                var objId = HandleToObjectId(db, handle);
                var br = tr.GetObject(objId, OpenMode.ForRead) as BlockReference;
                if (br == null)
                    return new { status = "error", message = "Not a block reference" };

                var attrs = new List<object>();
                foreach (ObjectId attId in br.AttributeCollection)
                {
                    var attRef = (AttributeReference)tr.GetObject(attId, OpenMode.ForRead);
                    attrs.Add(new { tag = attRef.Tag, value = attRef.TextString });
                }

                return new { status = "success", blockName = br.Name, attributes = attrs };
            }
        }

        private object SetBlockAttribute(Dictionary<string, object>? args)
        {
            if (args == null) throw new ArgumentNullException(nameof(args));
            string handle = ReqString(args, "handle");
            string tag = GetString(args, "tag");
            string value = GetString(args, "value");

            var db = ActiveDb;
            using (Transaction tr = db.TransactionManager.StartTransaction())
            {
                var objId = HandleToObjectId(db, handle);
                var br = tr.GetObject(objId, OpenMode.ForRead) as BlockReference;
                if (br == null)
                    return new { status = "error", message = "Not a block reference" };

                foreach (ObjectId attId in br.AttributeCollection)
                {
                    var attRef = (AttributeReference)tr.GetObject(attId, OpenMode.ForRead);
                    if (attRef.Tag.Equals(tag, StringComparison.OrdinalIgnoreCase))
                    {
                        attRef.UpgradeOpen();
                        attRef.TextString = value;
                        tr.Commit();
                        return new { status = "success", message = $"Attribute '{tag}' set to '{value}'" };
                    }
                }

                return new { status = "error", message = $"Attribute tag '{tag}' not found" };
            }
        }

        // ═══════════════════════════════════════════════════════════════════
        //  DIMENSIONS
        // ═══════════════════════════════════════════════════════════════════

        /// <summary>Dimension style to use: 'dimStyle' if given (must exist), else the current style.</summary>
        private static ObjectId ResolveDimStyle(Transaction tr, Database db, Dictionary<string, object>? args)
        {
            string name = GetString(args, "dimStyle");
            if (string.IsNullOrWhiteSpace(name)) return db.Dimstyle;
            var dst = (DimStyleTable)tr.GetObject(db.DimStyleTableId, OpenMode.ForRead);
            if (!dst.Has(name)) throw new ToolArgumentException($"Dimension style '{name}' does not exist.");
            return dst[name];
        }

        /// <summary>
        /// Applies optional size/format overrides to a dimension (stored as per-dimension overrides,
        /// the style itself is not modified):
        ///   textHeight  → DIMTXT (plus DIMGAP/DIMEXO/DIMEXE proportional to it, DIMSCALE = 1)
        ///   arrowSize   → DIMASZ (defaults to textHeight when only textHeight is given)
        ///   precision   → DIMDEC (DIMADEC for angular), trailing zeros kept (DIMZIN/DIMAZIN = 0)
        ///   decimalSeparator → DIMDSEP ("," or ".")
        ///   angleFormat → DIMAUNIT: "decimal" (0) or "dms" (1, degrees/minutes/seconds)
        /// </summary>
        private static void ApplyDimOverrides(Dimension dim, Dictionary<string, object>? args, bool angular)
        {
            double? textHeight = ArgReader.OptNullableDouble(args, "textHeight");
            double? arrowSize = ArgReader.OptNullableDouble(args, "arrowSize");
            string decSep = GetString(args, "decimalSeparator");
            string angleFormat = GetString(args, "angleFormat").Trim().ToLowerInvariant();

            if (textHeight.HasValue)
            {
                if (textHeight.Value <= 0) throw new ToolArgumentException("textHeight must be > 0.");
                double h = textHeight.Value;
                dim.Dimscale = 1.0;
                dim.Dimtxt = h;
                dim.Dimgap = h * 0.25;
                dim.Dimexo = h * 0.25;
                dim.Dimexe = h * 0.5;
                if (!arrowSize.HasValue) dim.Dimasz = h;
            }
            if (arrowSize.HasValue)
            {
                if (arrowSize.Value <= 0) throw new ToolArgumentException("arrowSize must be > 0.");
                if (!textHeight.HasValue) dim.Dimscale = 1.0;
                dim.Dimasz = arrowSize.Value;
            }

            if (ArgReader.Has(args, "precision"))
            {
                int precision = GetInt(args, "precision");
                if (precision < 0 || precision > 8) throw new ToolArgumentException("precision must be between 0 and 8.");
                if (angular) { dim.Dimadec = precision; dim.Dimazin = 0; }
                else { dim.Dimdec = precision; dim.Dimzin = 0; }
            }

            if (!string.IsNullOrEmpty(decSep))
            {
                if (decSep.Length != 1) throw new ToolArgumentException("decimalSeparator must be a single character, e.g. \",\" or \".\".");
                dim.Dimdsep = decSep[0];
            }

            if (!string.IsNullOrEmpty(angleFormat))
            {
                if (!angular) throw new ToolArgumentException("angleFormat only applies to angular dimensions.");
                dim.Dimaunit = angleFormat switch
                {
                    "decimal" or "decimaldegrees" => 0,
                    "dms" or "degrees-minutes-seconds" => 1,
                    _ => throw new ToolArgumentException("angleFormat must be 'decimal' or 'dms'.")
                };
                // DMS with DIMADEC < 4 hides the seconds: show whole seconds unless precision was given.
                if (dim.Dimaunit == 1 && !ArgReader.Has(args, "precision")) { dim.Dimadec = 4; dim.Dimazin = 0; }
            }
        }

        private static object DimResult(Dimension dim, Transaction tr, string message = "")
        {
            dim.RecomputeDimensionBlock(true);
            var info = new Dictionary<string, object>();
            SerialiseDimension(dim, info, tr);
            info["status"] = "success";
            info["handle"] = dim.Handle.Value.ToString("X");
            if (!string.IsNullOrEmpty(message)) info["message"] = message;
            return info;
        }

        private object AddLinearDimension(Dictionary<string, object>? args)
        {
            if (args == null) throw new ArgumentNullException(nameof(args));
            double x1 = Req(args, "x1");
            double y1 = Req(args, "y1");
            double x2 = Req(args, "x2");
            double y2 = Req(args, "y2");
            double dimLineOffset = GetDouble(args, "offset", 1.0);
            string orientation = GetString(args, "orientation", "auto");
            string layer = GetString(args, "layer");

            var db = ActiveDb;
            using (Transaction tr = db.TransactionManager.StartTransaction())
            {
                var btr = OpenModelSpace(tr, db);
                var styleId = ResolveDimStyle(tr, db, args);

                double rotation = 0;
                Point3d dimLinePoint;

                if (orientation.Equals("V", StringComparison.OrdinalIgnoreCase) || orientation.Equals("vertical", StringComparison.OrdinalIgnoreCase))
                {
                    rotation = Math.PI / 2;
                    dimLinePoint = new Point3d(x1 + dimLineOffset, (y1 + y2) / 2, 0);
                }
                else if (orientation.Equals("H", StringComparison.OrdinalIgnoreCase) || orientation.Equals("horizontal", StringComparison.OrdinalIgnoreCase))
                {
                    rotation = 0;
                    dimLinePoint = new Point3d((x1 + x2) / 2, y1 + dimLineOffset, 0);
                }
                else if (orientation.Equals("auto", StringComparison.OrdinalIgnoreCase))
                {
                    if (Math.Abs(x2 - x1) >= Math.Abs(y2 - y1))
                    {
                        rotation = 0;
                        dimLinePoint = new Point3d((x1 + x2) / 2, Math.Min(y1, y2) - Math.Abs(dimLineOffset), 0);
                    }
                    else
                    {
                        rotation = Math.PI / 2;
                        dimLinePoint = new Point3d(Math.Max(x1, x2) + Math.Abs(dimLineOffset), (y1 + y2) / 2, 0);
                    }
                }
                else throw new ToolArgumentException("orientation must be 'H', 'V' or 'auto'.");

                var dim = new RotatedDimension(rotation,
                    new Point3d(x1, y1, 0),
                    new Point3d(x2, y2, 0),
                    dimLinePoint,
                    "", styleId);

                if (!string.IsNullOrEmpty(layer)) dim.Layer = layer;
                ApplyDimOverrides(dim, args, angular: false);

                btr.AppendEntity(dim);
                tr.AddNewlyCreatedDBObject(dim, true);
                var result = DimResult(dim, tr);
                tr.Commit();
                return result;
            }
        }

        private object AddAlignedDimension(Dictionary<string, object>? args)
        {
            if (args == null) throw new ArgumentNullException(nameof(args));
            double x1 = Req(args, "x1");
            double y1 = Req(args, "y1");
            double x2 = Req(args, "x2");
            double y2 = Req(args, "y2");
            // Sign convention: positive offset puts the dimension line on the LEFT of the
            // direction p1→p2 (normal = (-dy, dx)); negative puts it on the right.
            double offset = GetDouble(args, "offset", 1.0);
            string layer = GetString(args, "layer");

            double dx = x2 - x1, dy = y2 - y1;
            double len = Math.Sqrt(dx * dx + dy * dy);
            if (len < 1e-12) throw new ToolArgumentException("p1 and p2 must be different points.");

            var db = ActiveDb;
            using (Transaction tr = db.TransactionManager.StartTransaction())
            {
                var btr = OpenModelSpace(tr, db);
                var styleId = ResolveDimStyle(tr, db, args);

                double nx = -dy / len * offset, ny = dx / len * offset;
                var dimLinePoint = new Point3d((x1 + x2) / 2 + nx, (y1 + y2) / 2 + ny, 0);

                var dim = new AlignedDimension(
                    new Point3d(x1, y1, 0),
                    new Point3d(x2, y2, 0),
                    dimLinePoint, "", styleId);

                if (!string.IsNullOrEmpty(layer)) dim.Layer = layer;
                ApplyDimOverrides(dim, args, angular: false);

                btr.AppendEntity(dim);
                tr.AddNewlyCreatedDBObject(dim, true);
                var result = DimResult(dim, tr);
                tr.Commit();
                return result;
            }
        }

        private object AddRadialDimension(Dictionary<string, object>? args)
        {
            if (args == null) throw new ArgumentNullException(nameof(args));
            string handle = ReqString(args, "handle");
            double leaderLength = GetDouble(args, "leaderLength", 2.0);
            string layer = GetString(args, "layer");

            var db = ActiveDb;
            using (Transaction tr = db.TransactionManager.StartTransaction())
            {
                var objId = HandleToObjectId(db, handle);
                var ent = tr.GetObject(objId, OpenMode.ForRead);

                Point3d center;
                double radius;
                double angle = 0;

                switch (ent)
                {
                    case Circle c:
                        center = c.Center; radius = c.Radius; break;
                    case Arc a:
                        // Put the chord point on the arc itself (angle 0 may lie outside a partial arc).
                        center = a.Center; radius = a.Radius;
                        angle = a.StartAngle + AngleMath.Normalize(a.EndAngle - a.StartAngle) / 2;
                        break;
                    default:
                        return new { status = "error", message = "Entity must be a Circle or Arc" };
                }

                var btr = OpenModelSpace(tr, db);
                var styleId = ResolveDimStyle(tr, db, args);

                var chordPoint = new Point3d(center.X + radius * Math.Cos(angle), center.Y + radius * Math.Sin(angle), 0);
                var dim = new RadialDimension(center, chordPoint, leaderLength, "", styleId);
                if (!string.IsNullOrEmpty(layer)) dim.Layer = layer;
                ApplyDimOverrides(dim, args, angular: false);

                btr.AppendEntity(dim);
                tr.AddNewlyCreatedDBObject(dim, true);
                var result = DimResult(dim, tr);
                tr.Commit();
                return result;
            }
        }

        // ═══════════════════════════════════════════════════════════════════
        //  ANNOTATIONS
        // ═══════════════════════════════════════════════════════════════════

        private object CreateLeader(Dictionary<string, object>? args)
        {
            if (args == null) throw new ArgumentNullException(nameof(args));
            var pointsArr = GetArray(args, "points");
            string text = GetString(args, "text", "");
            string layer = GetString(args, "layer");

            if (pointsArr == null || pointsArr.Count < 2)
                return new { status = "error", message = "At least 2 points needed" };

            var db = ActiveDb;
            using (Transaction tr = db.TransactionManager.StartTransaction())
            {
                var btr = (BlockTableRecord)tr.GetObject(
                    ((BlockTable)tr.GetObject(db.BlockTableId, OpenMode.ForRead))[BlockTableRecord.ModelSpace],
                    OpenMode.ForWrite);

                var leader = new Leader();
                foreach (JObject p in pointsArr)
                {
                    leader.AppendVertex(new Point3d(p.Value<double>("x"), p.Value<double>("y"), 0));
                }
                leader.HasArrowHead = true;
                if (!string.IsNullOrEmpty(layer)) leader.Layer = layer;

                btr.AppendEntity(leader);
                tr.AddNewlyCreatedDBObject(leader, true);

                if (!string.IsNullOrEmpty(text))
                {
                    var lastPt = pointsArr.Last as JObject;
                    double tx = lastPt?.Value<double>("x") ?? 0;
                    double ty = lastPt?.Value<double>("y") ?? 0;

                    var mtext = new MText();
                    mtext.Location = new Point3d(tx + 0.3, ty, 0);
                    mtext.Contents = text;
                    mtext.TextHeight = 0.25;
                    if (!string.IsNullOrEmpty(layer)) mtext.Layer = layer;
                    btr.AppendEntity(mtext);
                    tr.AddNewlyCreatedDBObject(mtext, true);

                    leader.Annotation = mtext.ObjectId;
                }

                tr.Commit();
                return new { status = "success", handle = leader.Handle.Value.ToString("X") };
            }
        }

        private object CreateTable(Dictionary<string, object>? args)
        {
            if (args == null) throw new ArgumentNullException(nameof(args));
            double x = Req(args, "x");
            double y = Req(args, "y");
            int rows = (int)Req(args, "rows");
            int cols = (int)Req(args, "columns");
            if (rows < 1 || cols < 1) throw new ToolArgumentException("rows and columns must be >= 1.");
            double? textHeight = ArgReader.OptNullableDouble(args, "textHeight");
            if (textHeight.HasValue && textHeight.Value <= 0) throw new ToolArgumentException("textHeight must be > 0.");
            // Default row height: fits one line of the requested text (text + margins), else the old 0.8.
            double? cellMargin = ArgReader.OptNullableDouble(args, "cellMargin");
            double margin = cellMargin ?? (textHeight.HasValue ? textHeight.Value * 0.4 : -1);
            double rowHeight = GetDouble(args, "rowHeight", textHeight.HasValue ? textHeight.Value + 2 * margin : 0.8);
            double colWidth = GetDouble(args, "columnWidth", 3.0);
            var colWidths = GetArray(args, "columnWidths");
            bool titleRow = GetBool(args, "titleRow", false);
            string layer = GetString(args, "layer");
            var data = GetArray(args, "data");

            if (colWidths != null && colWidths.Count != cols)
                throw new ToolArgumentException($"columnWidths has {colWidths.Count} values but the table has {cols} columns.");

            var db = ActiveDb;
            using (Transaction tr = db.TransactionManager.StartTransaction())
            {
                var btr = OpenModelSpace(tr, db);

                var table = new Table();
                table.TableStyle = db.Tablestyle;
                table.Position = new Point3d(x, y, 0);
                table.SetSize(rows, cols);
                table.SetRowHeight(rowHeight);
                table.SetColumnWidth(colWidth);
                if (colWidths != null)
                    for (int c = 0; c < cols; c++)
                        table.Columns[c].Width = ArgReader.ToDouble(colWidths[c]!.ToObject<object>()!, $"columnWidths[{c}]");
                if (!string.IsNullOrEmpty(layer)) table.Layer = layer;

                // The default table style makes row 0 a merged "Title" row. Unless a title is requested,
                // turn it into a normal header row with one cell per column.
                if (!titleRow)
                {
                    try { table.UnmergeCells(CellRange.Create(table, 0, 0, 0, cols - 1)); } catch { /* not merged */ }
                    table.Rows[0].Style = rows > 1 ? "_HEADER" : "_DATA";
                }

                for (int r = 0; r < rows; r++)
                {
                    for (int c = 0; c < cols; c++)
                    {
                        var cell = table.Cells[r, c];
                        if (textHeight.HasValue) cell.TextHeight = textHeight.Value;
                        if (margin >= 0)
                        {
                            cell.Borders.Top.Margin = margin; cell.Borders.Bottom.Margin = margin;
                            cell.Borders.Left.Margin = margin; cell.Borders.Right.Margin = margin;
                        }
                    }
                }

                if (data != null)
                {
                    for (int r = 0; r < Math.Min(data.Count, rows); r++)
                    {
                        var row = data[r] as JArray;
                        if (row == null) continue;
                        for (int c = 0; c < Math.Min(row.Count, cols); c++)
                        {
                            table.Cells[r, c].TextString = row[c]?.ToString() ?? "";
                        }
                    }
                }

                table.GenerateLayout();
                btr.AppendEntity(table);
                tr.AddNewlyCreatedDBObject(table, true);
                tr.Commit();

                return new
                {
                    status = "success",
                    handle = table.Handle.Value.ToString("X"),
                    width = table.Width,
                    height = table.Height
                };
            }
        }

        private object UpdateText(Dictionary<string, object>? args)
        {
            if (args == null) throw new ArgumentNullException(nameof(args));
            string handle = ReqString(args, "handle");
            string newText = GetString(args, "text");

            var db = ActiveDb;
            using (Transaction tr = db.TransactionManager.StartTransaction())
            {
                var objId = HandleToObjectId(db, handle);
                var ent = tr.GetObject(objId, OpenMode.ForWrite);

                switch (ent)
                {
                    case DBText t:
                        t.TextString = newText;
                        break;
                    case MText mt:
                        mt.Contents = newText;
                        break;
                    default:
                        return new { status = "error", message = "Entity is not a text object" };
                }

                tr.Commit();
                return new { status = "success", message = "Text updated" };
            }
        }

        // ═══════════════════════════════════════════════════════════════════
        //  LAYER MANAGEMENT
        // ═══════════════════════════════════════════════════════════════════

        private object SetLayerProperties(Dictionary<string, object>? args)
        {
            if (args == null) throw new ArgumentNullException(nameof(args));
            string name = GetString(args, "name");
            var db = ActiveDb;

            using (Transaction tr = db.TransactionManager.StartTransaction())
            {
                LayerTable lt = (LayerTable)tr.GetObject(db.LayerTableId, OpenMode.ForRead);
                if (!lt.Has(name))
                    return new { status = "error", message = $"Layer '{name}' not found" };

                LayerTableRecord ltr = (LayerTableRecord)tr.GetObject(lt[name], OpenMode.ForWrite);

                if (args.ContainsKey("color"))
                    ltr.Color = Autodesk.AutoCAD.Colors.Color.FromColorIndex(ColorMethod.ByAci, (short)GetInt(args, "color"));
                if (args.ContainsKey("isOff"))
                    ltr.IsOff = GetBool(args, "isOff");
                if (args.ContainsKey("isFrozen"))
                    ltr.IsFrozen = GetBool(args, "isFrozen");
                if (args.ContainsKey("isLocked"))
                    ltr.IsLocked = GetBool(args, "isLocked");
                if (args.ContainsKey("lineWeight") && Enum.TryParse<LineWeight>(GetString(args, "lineWeight"), true, out var lw))
                    ltr.LineWeight = lw;

                tr.Commit();
                return new { status = "success", message = $"Layer '{name}' properties updated" };
            }
        }

        private object DeleteLayer(Dictionary<string, object>? args)
        {
            if (args == null) throw new ArgumentNullException(nameof(args));
            string name = GetString(args, "name");

            if (name == "0" || name.Equals("Defpoints", StringComparison.OrdinalIgnoreCase))
                return new { status = "error", message = "Cannot delete layer '0' or 'Defpoints'" };

            var db = ActiveDb;
            using (Transaction tr = db.TransactionManager.StartTransaction())
            {
                LayerTable lt = (LayerTable)tr.GetObject(db.LayerTableId, OpenMode.ForRead);
                if (!lt.Has(name))
                    return new { status = "error", message = $"Layer '{name}' not found" };

                ObjectId layerId = lt[name];
                if (layerId == db.Clayer)
                    return new { status = "error", message = $"Layer '{name}' is the current layer; set another current layer first." };

                // Purge filters out anything still referenced; erasing a referenced layer corrupts the drawing.
                var check = new ObjectIdCollection { layerId };
                db.Purge(check);
                if (check.Count == 0)
                    return new { status = "error", message = $"Layer '{name}' is in use (entities or block definitions reference it)." };

                LayerTableRecord ltr = (LayerTableRecord)tr.GetObject(layerId, OpenMode.ForWrite);
                ltr.Erase();
                tr.Commit();
                return new { status = "success", message = $"Layer '{name}' deleted" };
            }
        }

        private object SetCurrentLayer(Dictionary<string, object>? args)
        {
            if (args == null) throw new ArgumentNullException(nameof(args));
            string name = GetString(args, "name");

            var db = ActiveDb;
            using (Transaction tr = db.TransactionManager.StartTransaction())
            {
                LayerTable lt = (LayerTable)tr.GetObject(db.LayerTableId, OpenMode.ForRead);
                if (!lt.Has(name))
                    return new { status = "error", message = $"Layer '{name}' not found" };

                db.Clayer = lt[name];
                tr.Commit();
                return new { status = "success", message = $"Current layer set to '{name}'" };
            }
        }

        // ═══════════════════════════════════════════════════════════════════
        //  SURVEY: points, bearing/distance and coordinate tables
        //  Plan coordinates: X = East, Y = North. Layers are created if missing.
        // ═══════════════════════════════════════════════════════════════════

        private static string GetOrCreateLayer(Transaction tr, Database db, string name)
        {
            if (string.IsNullOrWhiteSpace(name)) return "";
            name = name.Trim();
            var lt = (LayerTable)tr.GetObject(db.LayerTableId, OpenMode.ForRead);
            if (lt.Has(name)) return name;
            try { SymbolUtilityServices.ValidateSymbolName(name, false); }
            catch (Exception) { throw new ToolArgumentException($"Invalid layer name '{name}'."); }
            lt.UpgradeOpen();
            var ltr = new LayerTableRecord { Name = name };
            lt.Add(ltr);
            tr.AddNewlyCreatedDBObject(ltr, true);
            return name;
        }

        private static string DecimalSep(Dictionary<string, object>? args)
        {
            string sep = GetString(args, "decimalSeparator", ",");
            if (sep != "," && sep != ".") throw new ToolArgumentException("decimalSeparator must be \",\" or \".\".");
            return sep;
        }

        private DBText AddText(Transaction tr, BlockTableRecord btr, Database db, string text, double x, double y,
                               double height, double rotationDeg, string layer, bool centered)
        {
            var t = new DBText { TextString = text, Height = height, Rotation = Deg2Rad(rotationDeg), Position = new Point3d(x, y, 0) };
            if (centered)
            {
                t.HorizontalMode = TextHorizontalMode.TextCenter;
                t.VerticalMode = TextVerticalMode.TextVerticalMid;
                t.AlignmentPoint = new Point3d(x, y, 0);
            }
            if (!string.IsNullOrEmpty(layer)) t.Layer = layer;
            btr.AppendEntity(t);
            tr.AddNewlyCreatedDBObject(t, true);
            if (centered) t.AdjustAlignment(db);
            return t;
        }

        private object CreatePoints(Dictionary<string, object>? args)
        {
            var pts = GetArray(args, "points");
            if (pts == null || pts.Count == 0) throw new ToolArgumentException("points is required: [{x, y, z?, name?, description?}, …].");
            if (pts.Count > 50000) throw new ToolArgumentException("At most 50000 points per call.");
            double h = GetDouble(args, "textHeight", 1.0);
            if (h <= 0) throw new ToolArgumentException("textHeight must be > 0.");
            bool use3d = GetBool(args, "use3d", false);
            bool labels = GetBool(args, "labels", true);
            string connect = GetString(args, "connect", "none").Trim().ToLowerInvariant();
            if (connect != "none" && connect != "open" && connect != "closed")
                throw new ToolArgumentException("connect must be none, open or closed.");
            int zPrec = GetInt(args, "elevationPrecision", 2);
            string sep = DecimalSep(args);

            var fieldsArr = GetArray(args, "labelFields");
            var fields = fieldsArr != null
                ? fieldsArr.Select(f => (f?.ToString() ?? "").Trim().ToLowerInvariant()).ToList()
                : new List<string> { "name" };
            foreach (var f in fields)
                if (f != "name" && f != "z" && f != "description")
                    throw new ToolArgumentException($"labelFields: unknown field '{f}' (name, z, description).");

            // Parse everything first: no partial drawing on a bad point.
            var parsed = new List<(double x, double y, double? z, string name, string desc)>(pts.Count);
            for (int i = 0; i < pts.Count; i++)
            {
                var (x, y) = ReadXY(pts[i], $"points[{i}]");
                var p = (JObject)pts[i]!;
                double? z = p["z"] != null && p["z"]!.Type != JTokenType.Null ? ArgReader.ToDouble(p["z"]!.ToObject<object>()!, $"points[{i}].z") : null;
                parsed.Add((x, y, z, p["name"]?.ToString() ?? "", p["description"]?.ToString() ?? ""));
            }
            if (connect != "none" && parsed.Count < 2) throw new ToolArgumentException("connect needs at least 2 points.");

            var db = ActiveDb;
            var created = new List<object>();
            string? plHandle = null;
            int labelCount = 0;
            var acc = new ExtentsAccumulator();
            using (Transaction tr = db.TransactionManager.StartTransaction())
            {
                string layer = GetOrCreateLayer(tr, db, GetString(args, "layer"));
                string labelLayer = ArgReader.Has(args, "labelLayer") ? GetOrCreateLayer(tr, db, GetString(args, "labelLayer")) : layer;
                string lineLayer = ArgReader.Has(args, "lineLayer") ? GetOrCreateLayer(tr, db, GetString(args, "lineLayer")) : layer;
                var btr = OpenModelSpace(tr, db);

                foreach (var p in parsed)
                {
                    var dp = new DBPoint(new Point3d(p.x, p.y, use3d ? p.z ?? 0 : 0));
                    if (layer != "") dp.Layer = layer;
                    btr.AppendEntity(dp);
                    tr.AddNewlyCreatedDBObject(dp, true);
                    acc.Add(p.x, p.y, p.x, p.y);

                    if (labels)
                    {
                        int line = 0;
                        foreach (var f in fields)
                        {
                            string text = f switch
                            {
                                "name" => p.name,
                                "z" => p.z.HasValue ? SurveyMath.FormatNumber(p.z.Value, zPrec, sep) : "",
                                _ => p.desc,
                            };
                            if (string.IsNullOrWhiteSpace(text)) continue;
                            AddText(tr, btr, db, text, p.x + 0.6 * h, p.y + 0.3 * h - line * 1.6 * h, h, 0, labelLayer, false);
                            line++; labelCount++;
                        }
                    }
                    if (created.Count < 500) created.Add(new { name = p.name, handle = dp.Handle.ToString() });
                }

                if (connect != "none")
                {
                    var pl = new Polyline();
                    for (int i = 0; i < parsed.Count; i++) pl.AddVertexAt(i, new Point2d(parsed[i].x, parsed[i].y), 0, 0, 0);
                    pl.Closed = connect == "closed";
                    if (lineLayer != "") pl.Layer = lineLayer;
                    btr.AppendEntity(pl);
                    tr.AddNewlyCreatedDBObject(pl, true);
                    plHandle = pl.Handle.ToString();
                }

                if (ArgReader.Has(args, "pdmode")) db.Pdmode = GetInt(args, "pdmode");
                if (ArgReader.Has(args, "pdsize")) db.Pdsize = GetDouble(args, "pdsize");
                tr.Commit();
            }

            var dupes = parsed.Where(p => p.name != "").GroupBy(p => p.name).Where(g => g.Count() > 1).Select(g => g.Key).Take(20).ToList();
            var notes = new List<string>();
            if (dupes.Count > 0) notes.Add($"Duplicate point names: {string.Join(", ", dupes)}.");
            if (db.Pdmode == 0) notes.Add("PDMODE is 0 (points show as dots): pass pdmode 3 (X) or 35 to see them.");
            return new
            {
                status = "success",
                message = $"{parsed.Count} points created",
                count = parsed.Count,
                labels = labelCount,
                points = created,
                pointsListed = created.Count,
                polylineHandle = plHandle,
                extents = acc.HasValue ? new { minX = acc.MinX, minY = acc.MinY, maxX = acc.MaxX, maxY = acc.MaxY } : null,
                notes,
            };
        }

        /// <summary>Builds a table: title row (merged), header row, data rows and merged footer rows.</summary>
        private Table MakeTable(Transaction tr, BlockTableRecord btr, Database db, double x, double y, string title,
                                string[] header, List<string[]> rows, List<string> footer, double h, string layer)
        {
            int cols = header.Length;
            int nRows = 2 + rows.Count + footer.Count;
            double margin = h * 0.4;
            // The per-cell margins only took effect vertically (verified): the style's horizontal margin
            // (1.5 in acadiso, i.e. 1.5 m in a drawing in metres) still applied and wrapped "P1-P2".
            // Size the columns with the larger of both so the text never wraps.
            var ts = (TableStyle)tr.GetObject(db.Tablestyle, OpenMode.ForRead);
            double hMargin = Math.Max(margin, ts.HorizontalCellMargin);
            var widths = new double[cols];
            for (int c = 0; c < cols; c++)
            {
                double w = SurveyMath.TextWidth(header[c], h);
                foreach (var r in rows) w = Math.Max(w, SurveyMath.TextWidth(r[c], h));
                widths[c] = w + 2 * hMargin + 0.5 * h;
            }
            double needed = Math.Max(SurveyMath.TextWidth(title, h * 1.2), footer.Select(f => SurveyMath.TextWidth(f, h)).DefaultIfEmpty(0).Max()) + 2 * hMargin + 0.5 * h;
            if (widths.Sum() < needed) { double k = needed / widths.Sum(); for (int c = 0; c < cols; c++) widths[c] *= k; }

            var t = new Table { TableStyle = db.Tablestyle, Position = new Point3d(x, y, 0) };
            t.SetSize(nRows, cols);
            t.SetRowHeight(h + 2 * margin);
            for (int c = 0; c < cols; c++) t.Columns[c].Width = widths[c];
            if (layer != "") t.Layer = layer;

            try { t.MergeCells(CellRange.Create(t, 0, 0, 0, cols - 1)); } catch { /* already merged by the style */ }
            t.Rows[0].Style = "_TITLE";
            t.Rows[1].Style = "_HEADER";
            for (int r = 2; r < nRows; r++) t.Rows[r].Style = "_DATA";
            for (int r = 0; r < nRows; r++)
                for (int c = 0; c < cols; c++)
                {
                    var cell = t.Cells[r, c];
                    cell.TextHeight = r == 0 ? h * 1.2 : h;
                    cell.Alignment = CellAlignment.MiddleCenter;
                    cell.Borders.Top.Margin = margin; cell.Borders.Bottom.Margin = margin;
                    cell.Borders.Left.Margin = margin; cell.Borders.Right.Margin = margin;
                }
            t.Rows[0].Height = h * 1.2 + 2 * margin;
            t.Cells[0, 0].TextString = title;
            for (int c = 0; c < cols; c++) t.Cells[1, c].TextString = header[c];
            for (int r = 0; r < rows.Count; r++)
                for (int c = 0; c < cols; c++) t.Cells[2 + r, c].TextString = rows[r][c];
            for (int f = 0; f < footer.Count; f++)
            {
                int r = 2 + rows.Count + f;
                if (cols > 1) t.MergeCells(CellRange.Create(t, r, 0, r, cols - 1));
                t.Cells[r, 0].TextString = footer[f];
                t.Cells[r, 0].Alignment = CellAlignment.MiddleLeft;
            }
            t.GenerateLayout();
            // Safety net: a row much taller than the shortest one has wrapped text → widen and retry.
            for (int pass = 0; pass < 5; pass++)
            {
                double minH = double.MaxValue, maxH = 0;
                for (int r = 1; r < nRows; r++) { minH = Math.Min(minH, t.Rows[r].Height); maxH = Math.Max(maxH, t.Rows[r].Height); }
                if (maxH <= minH * 1.4) break;
                for (int c = 0; c < cols; c++) t.Columns[c].Width *= 1.2;
                t.GenerateLayout();
            }
            btr.AppendEntity(t);
            tr.AddNewlyCreatedDBObject(t, true);
            return t;
        }

        private object AddSurveyTable(Dictionary<string, object>? args)
        {
            var db = ActiveDb;
            string sep = DecimalSep(args);
            int distPrec = GetInt(args, "precision", 2);
            int coordPrec = GetInt(args, "coordinatePrecision", 2);
            int secDec = GetInt(args, "secondsDecimals", 0);
            string west = GetString(args, "westLetter", "O").Trim();
            if (west != "O" && west != "W") throw new ToolArgumentException("westLetter must be \"O\" or \"W\".");
            double h = GetDouble(args, "textHeight", 1.0);
            if (h <= 0) throw new ToolArgumentException("textHeight must be > 0.");
            string labelMode = GetString(args, "labelSides", "none").Trim().ToLowerInvariant();
            if (labelMode != "none" && labelMode != "distance" && labelMode != "bearing" && labelMode != "both")
                throw new ToolArgumentException("labelSides must be none, distance, bearing or both.");
            bool labelVertices = GetBool(args, "labelVertices", false);
            bool wantBearings = GetBool(args, "bearingTable", true);
            bool wantCoords = GetBool(args, "coordinateTable", true);
            bool wantAzimuth = GetBool(args, "includeAzimuth", false);
            string areaFormat = GetString(args, "areaFormat", "m2").Trim().ToLowerInvariant();
            if (areaFormat != "m2" && areaFormat != "ha" && areaFormat != "both" && areaFormat != "none")
                throw new ToolArgumentException("areaFormat must be m2, ha, both or none.");
            string? units = ScaleMath.UnitsFromInsunits((int)db.Insunits);
            string u = units ?? "";

            // ── vertices ──
            var verts = new List<(double x, double y)>();
            bool closed;
            var notes = new List<string>();
            bool hasHandle = ArgReader.Has(args, "handle"), hasPoints = ArgReader.Has(args, "points");
            if (hasHandle == hasPoints) throw new ToolArgumentException("Give either 'handle' (a polyline) or 'points', not both.");
            if (hasHandle)
            {
                using var tr0 = db.TransactionManager.StartTransaction();
                var obj = tr0.GetObject(HandleToObjectId(db, ReqString(args, "handle")), OpenMode.ForRead);
                if (obj is not Polyline pl) throw new ToolArgumentException($"handle must be a polyline (got {obj.GetType().Name}).");
                for (int i = 0; i < pl.NumberOfVertices; i++)
                {
                    var p = pl.GetPoint2dAt(i);
                    verts.Add((p.X, p.Y));
                    if (Math.Abs(pl.GetBulgeAt(i)) > 1e-12 && (pl.Closed || i < pl.NumberOfVertices - 1))
                        notes.Add($"Side {i + 1} is an arc: its chord is used.");
                }
                closed = pl.Closed;
                tr0.Commit();
            }
            else
            {
                var arr = GetArray(args, "points")!;
                for (int i = 0; i < arr.Count; i++) verts.Add(ReadXY(arr[i], $"points[{i}]"));
                closed = GetBool(args, "closed", true);
            }
            // A closing vertex repeated at the end closes the figure.
            if (verts.Count > 2 && Math.Abs(verts[0].x - verts[^1].x) < 1e-9 && Math.Abs(verts[0].y - verts[^1].y) < 1e-9)
            {
                verts.RemoveAt(verts.Count - 1);
                closed = true;
            }
            if (verts.Count < 2) throw new ToolArgumentException("At least 2 vertices are needed.");
            if (closed && verts.Count < 3) throw new ToolArgumentException("A closed figure needs at least 3 vertices.");
            if (GetBool(args, "reverse", false)) verts.Reverse();

            var nameArr = GetArray(args, "vertexNames");
            var names = SurveyMath.VertexNames(verts.Count,
                nameArr?.Select(t => t?.ToString() ?? "").ToList(),
                GetString(args, "vertexPrefix", "P"), GetInt(args, "startIndex", 1));

            double signed = closed ? SurveyMath.SignedArea(verts) : 0;
            bool? ccw = closed ? signed > 0 : (bool?)null;

            // ── sides ──
            int nSides = closed ? verts.Count : verts.Count - 1;
            var sides = new List<(string from, string to, double az, string bearing, double dist)>();
            double perimeter = 0;
            for (int i = 0; i < nSides; i++)
            {
                var a = verts[i]; var b = verts[(i + 1) % verts.Count];
                double d = Math.Sqrt((b.x - a.x) * (b.x - a.x) + (b.y - a.y) * (b.y - a.y));
                if (d < 1e-9) throw new ToolArgumentException($"Vertices {names[i]} and {names[(i + 1) % verts.Count]} coincide.");
                double az = SurveyMath.Azimuth(a.x, a.y, b.x, b.y);
                sides.Add((names[i], names[(i + 1) % verts.Count], az, SurveyMath.FormatBearing(az, secDec, sep, west), d));
                perimeter += d;
            }
            var angles = new double?[verts.Count];
            if (closed)
                for (int i = 0; i < verts.Count; i++)
                    angles[i] = SurveyMath.InteriorAngle(verts[(i + verts.Count - 1) % verts.Count], verts[i], verts[(i + 1) % verts.Count], ccw!.Value);
            double area = Math.Abs(signed);
            bool wantAngles = closed && GetBool(args, "includeInteriorAngles", true);

            string Dist(double v) => SurveyMath.FormatNumber(v, distPrec, sep);
            string Coord(double v) => SurveyMath.FormatNumber(v, coordPrec, sep);

            var handles = new List<string>();
            object? bearingTableInfo = null, coordTableInfo = null;
            using (Transaction tr = db.TransactionManager.StartTransaction())
            {
                string layer = GetOrCreateLayer(tr, db, GetString(args, "layer"));
                string labelLayer = ArgReader.Has(args, "labelLayer") ? GetOrCreateLayer(tr, db, GetString(args, "labelLayer")) : layer;
                var btr = OpenModelSpace(tr, db);

                double minX = verts.Min(v => v.x), maxX = verts.Max(v => v.x), maxY = verts.Max(v => v.y);
                double tx = ArgReader.Has(args, "x") ? Req(args, "x") : maxX + 6 * h;
                double ty = ArgReader.Has(args, "y") ? Req(args, "y") : maxY;
                double gap = 2 * h;

                if (wantBearings)
                {
                    var header = new List<string> { "Lado", "Rumbo", u != "" ? $"Distancia ({u})" : "Distancia" };
                    if (wantAzimuth) header.Add("Azimut");
                    var rows = sides.Select(s =>
                    {
                        var r = new List<string> { $"{s.from}-{s.to}", s.bearing, Dist(s.dist) };
                        if (wantAzimuth) r.Add(SurveyMath.FormatDms(s.az, secDec, sep));
                        return r.ToArray();
                    }).ToList();
                    var footer = new List<string> { $"Perímetro: {Dist(perimeter)}{(u != "" ? " " + u : "")}" };
                    if (closed && areaFormat != "none")
                    {
                        string m2 = $"{SurveyMath.FormatNumber(area, distPrec, sep)}{(u != "" ? $" {u}²" : "")}";
                        string ha = u == "m" ? $"{SurveyMath.FormatNumber(area / 10000, 4, sep)} ha" : "";
                        if (areaFormat == "ha" && ha == "") notes.Add("areaFormat 'ha' needs a drawing in metres; m² shown.");
                        footer.Insert(0, "Superficie: " + (areaFormat == "both" && ha != "" ? $"{m2} ({ha})" : areaFormat == "ha" && ha != "" ? ha : m2));
                    }
                    var t = MakeTable(tr, btr, db, tx, ty, GetString(args, "bearingTitle", "CUADRO DE RUMBOS Y DISTANCIAS"),
                                      header.ToArray(), rows, footer, h, layer);
                    handles.Add(t.Handle.ToString());
                    bearingTableInfo = new { handle = t.Handle.ToString(), x = tx, y = ty, width = t.Width, height = t.Height };
                    ty -= t.Height + gap;
                }
                if (wantCoords)
                {
                    var header = new List<string> { "Vértice", "Este (X)", "Norte (Y)" };
                    if (wantAngles) header.Add("Ángulo interno");
                    var rows = verts.Select((v, i) =>
                    {
                        var r = new List<string> { names[i], Coord(v.x), Coord(v.y) };
                        if (wantAngles) r.Add(SurveyMath.FormatDms(angles[i]!.Value, secDec, sep));
                        return r.ToArray();
                    }).ToList();
                    var t = MakeTable(tr, btr, db, tx, ty, GetString(args, "coordinateTitle", "CUADRO DE COORDENADAS"),
                                      header.ToArray(), rows, new List<string>(), h, layer);
                    handles.Add(t.Handle.ToString());
                    coordTableInfo = new { handle = t.Handle.ToString(), x = tx, y = ty, width = t.Width, height = t.Height };
                }

                int labelCount = 0;
                if (labelMode != "none")
                {
                    double off = 0.9 * h;
                    for (int i = 0; i < nSides; i++)
                    {
                        var a = verts[i]; var b = verts[(i + 1) % verts.Count];
                        var (outside, inside, rot) = SurveyMath.SideLabel(a.x, a.y, b.x, b.y, ccw, off);
                        if (labelMode == "distance" || labelMode == "both")
                        {
                            AddText(tr, btr, db, Dist(sides[i].dist) + (u != "" ? " " + u : ""), outside.x, outside.y, h, rot, labelLayer, true);
                            labelCount++;
                        }
                        if (labelMode == "bearing" || labelMode == "both")
                        {
                            var pos = labelMode == "both" ? inside : outside;
                            AddText(tr, btr, db, sides[i].bearing, pos.x, pos.y, h * 0.8, rot, labelLayer, true);
                            labelCount++;
                        }
                    }
                }
                if (labelVertices)
                {
                    for (int i = 0; i < verts.Count; i++)
                    {
                        (double x, double y) dir;
                        if (closed) dir = SurveyMath.VertexOutward(verts[(i + verts.Count - 1) % verts.Count], verts[i], verts[(i + 1) % verts.Count], ccw!.Value);
                        else if (i == 0) dir = Unit(verts[0].x - verts[1].x, verts[0].y - verts[1].y);
                        else if (i == verts.Count - 1) dir = Unit(verts[i].x - verts[i - 1].x, verts[i].y - verts[i - 1].y);
                        else dir = SurveyMath.VertexOutward(verts[i - 1], verts[i], verts[i + 1], true);
                        AddText(tr, btr, db, names[i], verts[i].x + dir.x * 1.5 * h, verts[i].y + dir.y * 1.5 * h, h, 0, labelLayer, true);
                        labelCount++;
                    }
                }
                tr.Commit();

                return new
                {
                    status = "success",
                    message = $"{(closed ? "Closed" : "Open")} figure with {verts.Count} vertices" +
                              (handles.Count > 0 ? $", {handles.Count} table(s)" : "") + (labelCount > 0 ? $", {labelCount} labels" : ""),
                    closed,
                    orientation = closed ? (ccw == true ? "counter-clockwise" : "clockwise") : null,
                    drawingUnits = units,
                    area = closed ? area : (double?)null,
                    perimeter,
                    sides = sides.Select(s => new { from = s.from, to = s.to, bearing = s.bearing, azimuth = s.az, distance = s.dist }),
                    vertices = verts.Select((v, i) => new { name = names[i], x = v.x, y = v.y, interiorAngle = angles[i], interiorAngleDms = angles[i].HasValue ? SurveyMath.FormatDms(angles[i]!.Value, secDec, sep) : null }),
                    bearingTable = bearingTableInfo,
                    coordinateTable = coordTableInfo,
                    labels = labelCount,
                    notes,
                };
            }

            static (double x, double y) Unit(double x, double y)
            {
                double l = Math.Sqrt(x * x + y * y);
                return l < 1e-12 ? (0, 1) : (x / l, y / l);
            }
        }

        // ═══════════════════════════════════════════════════════════════════
        //  LAYOUTS / PAPER SPACE
        //  Paper-space units are mm. The origin (0,0) is the lower-left corner of the
        //  printable area (plot offset 0,0 relative to the printable area).
        // ═══════════════════════════════════════════════════════════════════

        private static readonly char[] InvalidLayoutChars = "<>/\\\":;?*|,=`".ToCharArray();

        private static ObjectId FindLayoutId(Transaction tr, Database db, string name)
        {
            var dict = (DBDictionary)tr.GetObject(db.LayoutDictionaryId, OpenMode.ForRead);
            foreach (DBDictionaryEntry e in dict)
                if (string.Equals(e.Key, name, StringComparison.OrdinalIgnoreCase)) return e.Value;
            return ObjectId.Null;
        }

        private static List<string> LayoutNames(Transaction tr, Database db)
        {
            var dict = (DBDictionary)tr.GetObject(db.LayoutDictionaryId, OpenMode.ForRead);
            var list = new List<(int order, string name)>();
            foreach (DBDictionaryEntry e in dict)
                list.Add((((Layout)tr.GetObject(e.Value, OpenMode.ForRead)).TabOrder, e.Key));
            return list.OrderBy(t => t.order).Select(t => t.name).ToList();
        }

        private static Layout OpenPaperLayout(Transaction tr, Database db, string name, OpenMode mode)
        {
            var id = FindLayoutId(tr, db, name);
            if (id.IsNull)
                throw new ToolArgumentException($"Layout '{name}' not found. Layouts: {string.Join(", ", LayoutNames(tr, db))}.");
            var lay = (Layout)tr.GetObject(id, mode);
            if (lay.ModelType) throw new ToolArgumentException("'Model' is model space, not a paper layout.");
            return lay;
        }

        /// <summary>Viewports of a layout; the first one in the block is the overall paper-space viewport.</summary>
        private static (ObjectId overall, List<ObjectId> user) LayoutViewports(Transaction tr, Layout lay)
        {
            var btr = (BlockTableRecord)tr.GetObject(lay.BlockTableRecordId, OpenMode.ForRead);
            var all = new List<ObjectId>();
            foreach (ObjectId id in btr)
                if (!id.IsErased && id.ObjectClass.IsDerivedFrom(Autodesk.AutoCAD.Runtime.RXObject.GetClass(typeof(Viewport))))
                    all.Add(id);
            if (all.Count == 0) return (ObjectId.Null, all);
            return (all[0], all.Skip(1).ToList());
        }

        private static (double width, double height) Printable(PlotSettings ps)
        {
            var size = ps.PlotPaperSize;
            var m = ps.PlotPaperMargins;
            int rot = ps.PlotRotation switch
            {
                PlotRotation.Degrees090 => 90, PlotRotation.Degrees180 => 180, PlotRotation.Degrees270 => 270, _ => 0
            };
            return SheetMath.PrintableSize(size.X, size.Y, m.MinPoint.X, m.MinPoint.Y, m.MaxPoint.X, m.MaxPoint.Y, rot);
        }

        private static object SheetInfo(Layout lay)
        {
            var (pw, ph) = Printable(lay);
            bool quarter = lay.PlotRotation == PlotRotation.Degrees090 || lay.PlotRotation == PlotRotation.Degrees270;
            var size = lay.PlotPaperSize;
            return new
            {
                plotter = lay.PlotConfigurationName,
                paperSize = lay.CanonicalMediaName,
                plotStyle = lay.CurrentStyleSheet,
                rotation = lay.PlotRotation.ToString(),
                orientation = (quarter ? size.Y >= size.X : size.X >= size.Y) ? "landscape" : "portrait",
                sheet = new { width = quarter ? size.Y : size.X, height = quarter ? size.X : size.Y },
                printableArea = new { minX = 0.0, minY = 0.0, maxX = pw, maxY = ph, width = pw, height = ph },
            };
        }

        /// <summary>Paper name as canonical ("ISO_full_bleed_A3_(420.00_x_297.00_MM)") or as listed ("ISO full bleed A3 (420.00 x 297.00 MM)").</summary>
        private static string ResolveMedia(PlotSettingsValidator psv, PlotSettings ps, string requested, string plotter)
        {
            var canon = psv.GetCanonicalMediaNameList(ps);
            string Norm(string s) => s.Replace('_', ' ').Trim().ToLowerInvariant();
            string want = Norm(requested);
            var names = new List<string>();
            for (int i = 0; i < canon.Count; i++)
            {
                string c = canon[i] ?? "";
                string local = "";
                try { local = psv.GetLocaleMediaName(ps, i); } catch { /* some devices */ }
                if (string.Equals(c, requested, StringComparison.OrdinalIgnoreCase) || Norm(c) == want ||
                    (local != "" && Norm(local) == want))
                    return c;
                names.Add(local != "" ? local : c);
            }
            var tokens = want.Split(' ', StringSplitOptions.RemoveEmptyEntries).Where(t => t.Length >= 2 && !t.Contains('.')).ToArray();
            var close = names.Where(n => tokens.Any(t => n.ToLowerInvariant().Contains(t))).Take(15).ToList();
            throw new ToolArgumentException(
                $"Paper '{requested}' not available for '{plotter}'. " +
                (close.Count > 0 ? $"Similar: {string.Join(" | ", close)}" : $"Some available: {string.Join(" | ", names.Take(15))}"));
        }

        private object CreateLayout(Dictionary<string, object>? args)
        {
            string name = ReqString(args, "name").Trim();
            if (name.Length == 0 || name.Length > 255 || name.IndexOfAny(InvalidLayoutChars) >= 0)
                throw new ToolArgumentException($"Invalid layout name '{name}' (no < > / \\ \" : ; ? * | , = `).");
            if (string.Equals(name, "Model", StringComparison.OrdinalIgnoreCase))
                throw new ToolArgumentException("'Model' is reserved for model space.");

            string plotter = GetString(args, "plotter", "DWG To PDF.pc3").Trim();
            string paper = GetString(args, "paperSize", "ISO full bleed A3 (420.00 x 297.00 MM)").Trim();
            string orientation = GetString(args, "orientation", "landscape").Trim().ToLowerInvariant();
            if (orientation != "landscape" && orientation != "portrait")
                throw new ToolArgumentException("orientation must be 'landscape' or 'portrait'.");
            string plotStyle = GetString(args, "plotStyle", "monochrome.ctb").Trim();
            bool keepDefaultViewport = GetBool(args, "keepDefaultViewport", false);
            bool border = GetBool(args, "border", false);
            double borderMargin = GetDouble(args, "borderMargin", 10);
            string borderLayer = GetString(args, "borderLayer").Trim();
            bool activate = GetBool(args, "activate", false);

            var db = ActiveDb;
            var lm = LayoutManager.Current;
            bool existed;
            ObjectId layId;
            using (Transaction tr = db.TransactionManager.StartTransaction())
            {
                layId = FindLayoutId(tr, db, name);
                existed = !layId.IsNull;
                if (!string.IsNullOrEmpty(borderLayer)) EnsureLayerExists(tr, db, borderLayer);
                tr.Commit();
            }
            // Validate plotter and paper before creating anything, so a bad argument leaves no empty layout.
            var psv = PlotSettingsValidator.Current;
            string media;
            using (var probe = new PlotSettings(false))
            {
                try { psv.SetPlotConfigurationName(probe, plotter, null); }
                catch (Exception ex) { throw new ToolArgumentException($"Plotter '{plotter}' not available ({ex.Message}). Use e.g. 'DWG To PDF.pc3'."); }
                psv.RefreshLists(probe);
                media = ResolveMedia(psv, probe, paper, plotter);
            }

            if (!existed) layId = lm.CreateLayout(name);
            try
            {
                return ConfigureLayout(db, lm, layId, name, existed, plotter, media, orientation, plotStyle,
                                       keepDefaultViewport, border, borderMargin, borderLayer, activate);
            }
            catch when (!existed)
            {
                // Do not leave a half-configured layout behind.
                try { lm.DeleteLayout(name); } catch { /* best effort */ }
                throw;
            }
        }

        private object ConfigureLayout(Database db, LayoutManager lm, ObjectId layId, string name, bool existed,
            string plotter, string media, string orientation, string plotStyle,
            bool keepDefaultViewport, bool border, double borderMargin, string borderLayer, bool activate)
        {
            var notes = new List<string>();
            using (Transaction tr = db.TransactionManager.StartTransaction())
            {
                var lay = (Layout)tr.GetObject(layId, OpenMode.ForWrite);
                if (!existed)
                {
                    // Creates the overall paper-space viewport (and a default one) without switching tabs.
                    try { lay.Initialize(); }
                    catch (Exception ex) { notes.Add($"Layout.Initialize failed ({ex.Message}); open the layout tab once if viewports do not show."); }
                }

                // Each step is named so an AutoCAD error says where it happened.
                void Step(string what, Action action)
                {
                    try { action(); }
                    catch (Autodesk.AutoCAD.Runtime.Exception ex)
                    {
                        throw new InvalidOperationException($"create_layout failed at {what}: {ex.ErrorStatus}", ex);
                    }
                }

                var psv = PlotSettingsValidator.Current;
                using (var ps = new PlotSettings(false))
                {
                    Step("CopyFrom(layout)", () => ps.CopyFrom(lay));
                    Step("SetPlotConfigurationName", () => psv.SetPlotConfigurationName(ps, plotter, null));
                    Step("RefreshLists", () => psv.RefreshLists(ps));
                    Step("SetCanonicalMediaName", () => psv.SetCanonicalMediaName(ps, media));
                    Step("SetPlotPaperUnits", () => psv.SetPlotPaperUnits(ps, PlotPaperUnit.Millimeters));
                    Step("SetPlotType", () => psv.SetPlotType(ps, Autodesk.AutoCAD.DatabaseServices.PlotType.Layout));
                    Step("SetUseStandardScale", () => psv.SetUseStandardScale(ps, true));
                    Step("SetStdScaleType", () => psv.SetStdScaleType(ps, StdScaleType.StdScale1To1));
                    // No SetPlotCentered: centring is invalid with plot type Layout (eInvalidInput, verified).
                    Step("SetPlotOrigin", () => psv.SetPlotOrigin(ps, new Point2d(0, 0)));
                    var size = ps.PlotPaperSize;
                    Step("SetPlotRotation", () => psv.SetPlotRotation(ps, SheetMath.RotationFor(size.X, size.Y, orientation == "landscape") == 0
                        ? PlotRotation.Degrees000 : PlotRotation.Degrees090));
                    if (plotStyle != "" && plotStyle != ".")
                    {
                        try { psv.SetCurrentStyleSheet(ps, plotStyle); }
                        catch (Exception ex) { throw new ToolArgumentException($"Plot style '{plotStyle}' not available ({ex.Message}). Drawings with named plot styles need an .stb file."); }
                    }
                    Step("Layout.CopyFrom(settings)", () => lay.CopyFrom(ps));
                }

                int removed = 0;
                if (!existed && !keepDefaultViewport)
                {
                    foreach (var id in LayoutViewports(tr, lay).user)
                    {
                        tr.GetObject(id, OpenMode.ForWrite).Erase();
                        removed++;
                    }
                }

                string? borderHandle = null;
                if (border)
                {
                    var (pw, ph) = Printable(lay);
                    if (borderMargin < 0 || 2 * borderMargin >= Math.Min(pw, ph))
                        throw new ToolArgumentException($"borderMargin {borderMargin} does not fit a printable area of {pw:0.##} x {ph:0.##} mm.");
                    var pl = new Polyline();
                    pl.AddVertexAt(0, new Point2d(borderMargin, borderMargin), 0, 0, 0);
                    pl.AddVertexAt(1, new Point2d(pw - borderMargin, borderMargin), 0, 0, 0);
                    pl.AddVertexAt(2, new Point2d(pw - borderMargin, ph - borderMargin), 0, 0, 0);
                    pl.AddVertexAt(3, new Point2d(borderMargin, ph - borderMargin), 0, 0, 0);
                    pl.Closed = true;
                    if (!string.IsNullOrEmpty(borderLayer)) pl.Layer = borderLayer;
                    var btr = (BlockTableRecord)tr.GetObject(lay.BlockTableRecordId, OpenMode.ForWrite);
                    btr.AppendEntity(pl);
                    tr.AddNewlyCreatedDBObject(pl, true);
                    borderHandle = pl.Handle.ToString();
                }

                var info = SheetInfo(lay);
                tr.Commit();

                if (activate) lm.CurrentLayout = name;
                if (removed > 0) notes.Add($"Removed {removed} default viewport(s); add your own with add_viewport.");
                return new
                {
                    status = "success",
                    message = existed ? $"Layout '{name}' updated" : $"Layout '{name}' created",
                    layout = name,
                    created = !existed,
                    sheetSetup = info,
                    borderHandle,
                    current = lm.CurrentLayout,
                    notes,
                };
            }
        }

        private object AddViewport(Dictionary<string, object>? args)
        {
            string layoutName = ReqString(args, "layout").Trim();
            string scaleText = ReqString(args, "scale").Trim();
            var db = ActiveDb;

            string? units = ArgReader.Has(args, "drawingUnits")
                ? GetString(args, "drawingUnits").Trim().ToLowerInvariant()
                : ScaleMath.UnitsFromInsunits((int)db.Insunits);
            if (units == null)
                throw new ToolArgumentException($"The drawing has no units (INSUNITS = {(int)db.Insunits}); pass drawingUnits: m, cm, mm, in or ft.");
            double mmPerUnit = ScaleMath.MmPerUnit(units);

            // Model area to show: a window, a centre, or the model extents.
            string[] winKeys = { "modelMinX", "modelMinY", "modelMaxX", "modelMaxY" };
            int winCount = winKeys.Count(k => ArgReader.Has(args, k));
            if (winCount != 0 && winCount != 4) throw new ToolArgumentException("modelMinX, modelMinY, modelMaxX and modelMaxY must be given together.");
            bool hasCenter = ArgReader.Has(args, "modelCenterX") || ArgReader.Has(args, "modelCenterY");
            if (winCount == 4 && hasCenter) throw new ToolArgumentException("Give either the model window (modelMinX…) or modelCenterX/Y, not both.");

            double? modelW = null, modelH = null;
            double cx, cy;
            string modelSource;
            if (winCount == 4)
            {
                double x1 = Req(args, "modelMinX"), y1 = Req(args, "modelMinY"), x2 = Req(args, "modelMaxX"), y2 = Req(args, "modelMaxY");
                if (x2 <= x1 || y2 <= y1) throw new ToolArgumentException("modelMax must be greater than modelMin.");
                modelW = x2 - x1; modelH = y2 - y1; cx = (x1 + x2) / 2; cy = (y1 + y2) / 2;
                modelSource = "window";
            }
            else if (hasCenter)
            {
                cx = Req(args, "modelCenterX"); cy = Req(args, "modelCenterY");
                modelSource = "center";
            }
            else
            {
                var acc = ComputeModelSpaceExtents(db);
                if (!acc.HasValue) throw new ToolArgumentException("Model space is empty: give modelCenterX/Y or a model window.");
                modelW = acc.MaxX - acc.MinX; modelH = acc.MaxY - acc.MinY;
                cx = (acc.MinX + acc.MaxX) / 2; cy = (acc.MinY + acc.MaxY) / 2;
                modelSource = "extents";
            }

            double? paperX = ArgReader.OptNullableDouble(args, "paperX"), paperY = ArgReader.OptNullableDouble(args, "paperY");
            double? width = ArgReader.OptNullableDouble(args, "width"), height = ArgReader.OptNullableDouble(args, "height");
            if (width.HasValue != height.HasValue) throw new ToolArgumentException("width and height must be given together.");
            double fitMargin = GetDouble(args, "fitMargin", 10);
            string layer = GetString(args, "layer").Trim();
            bool lockView = GetBool(args, "locked", true);

            using (Transaction tr = db.TransactionManager.StartTransaction())
            {
                var lay = OpenPaperLayout(tr, db, layoutName, OpenMode.ForRead);
                if (!string.IsNullOrEmpty(layer)) EnsureLayerExists(tr, db, layer);
                var (pw, ph) = Printable(lay);

                double cs;
                if (scaleText.Equals("auto", StringComparison.OrdinalIgnoreCase))
                {
                    if (!modelW.HasValue) throw new ToolArgumentException("scale 'auto' needs a model area (model window or extents), not only a centre.");
                    double availW = width ?? pw - 2 * fitMargin, availH = height ?? ph - 2 * fitMargin;
                    cs = ScaleMath.CustomScale(1, ScaleMath.ChooseStandard(modelW.Value, modelH!.Value, availW, availH, mmPerUnit), mmPerUnit);
                }
                else
                {
                    var (num, den) = ScaleMath.Parse(scaleText);
                    cs = ScaleMath.CustomScale(num, den, mmPerUnit);
                }

                var (x, y, w, h) = SheetMath.PlaceViewport(paperX, paperY, width, height, modelW, modelH, cs, pw, ph);

                var btr = (BlockTableRecord)tr.GetObject(lay.BlockTableRecordId, OpenMode.ForWrite);
                var vp = new Viewport
                {
                    CenterPoint = new Point3d(x + w / 2, y + h / 2, 0),
                    Width = w,
                    Height = h,
                };
                if (!string.IsNullOrEmpty(layer)) vp.Layer = layer;
                btr.AppendEntity(vp);
                tr.AddNewlyCreatedDBObject(vp, true);
                vp.ViewDirection = Vector3d.ZAxis;
                vp.ViewTarget = Point3d.Origin;
                vp.TwistAngle = 0;
                vp.ViewCenter = new Point2d(cx, cy);   // plan view, target at the origin: DCS = WCS
                vp.CustomScale = cs;
                var notes = new List<string>();
                bool needsActivation = false;
                try { vp.On = true; }
                catch (Autodesk.AutoCAD.Runtime.Exception ex) when (ex.ErrorStatus == Autodesk.AutoCAD.Runtime.ErrorStatus.NotInPaperspace)
                {
                    needsActivation = true;   // the layout was never opened: turned on below
                }
                vp.Locked = lockView;

                if (SheetMath.OutsidePrintable(x, y, w, h, pw, ph))
                    notes.Add($"The viewport ({w:0.##} x {h:0.##} mm at {x:0.##},{y:0.##}) leaves the printable area ({pw:0.##} x {ph:0.##} mm): it will be clipped when plotted. Use a smaller scale or scale 'auto'.");

                string handle = vp.Handle.ToString();
                ObjectId vpId = vp.ObjectId;
                string layName = lay.LayoutName;
                tr.Commit();

                if (needsActivation)
                {
                    // A viewport can only be turned on in a layout that has been opened once. Open it,
                    // turn the viewport on and go back to the tab that was active.
                    var lm = LayoutManager.Current;
                    string previous = lm.CurrentLayout;
                    lm.CurrentLayout = layName;
                    try
                    {
                        using var tr2 = db.TransactionManager.StartTransaction();
                        ((Viewport)tr2.GetObject(vpId, OpenMode.ForWrite)).On = true;
                        tr2.Commit();
                    }
                    catch (Exception ex) { notes.Add($"Could not turn the viewport on ({ex.Message}); open the layout tab once."); }
                    finally { if (!string.Equals(previous, layName, StringComparison.OrdinalIgnoreCase)) lm.CurrentLayout = previous; }
                }

                return new
                {
                    status = "success",
                    message = $"Viewport added to '{layName}' at {ScaleMath.Format(cs, mmPerUnit)}",
                    handle,
                    layout = layName,
                    scale = ScaleMath.Format(cs, mmPerUnit),
                    customScale = cs,
                    drawingUnits = units,
                    paper = new { minX = x, minY = y, maxX = x + w, maxY = y + h, width = w, height = h },
                    modelSource,
                    modelVisible = new
                    {
                        minX = cx - w / cs / 2, minY = cy - h / cs / 2,
                        maxX = cx + w / cs / 2, maxY = cy + h / cs / 2,
                    },
                    printableArea = new { width = pw, height = ph },
                    locked = lockView,
                    notes,
                };
            }
        }

        private object ListLayouts()
        {
            var db = ActiveDb;
            string? units = ScaleMath.UnitsFromInsunits((int)db.Insunits);
            double? mmPerUnit = units != null ? ScaleMath.MmPerUnit(units) : (double?)null;
            var result = new List<object>();
            using (Transaction tr = db.TransactionManager.StartTransaction())
            {
                foreach (var name in LayoutNames(tr, db))
                {
                    var lay = (Layout)tr.GetObject(FindLayoutId(tr, db, name), OpenMode.ForRead);
                    if (lay.ModelType) { result.Add(new { name, model = true }); continue; }
                    var vps = LayoutViewports(tr, lay).user.Select(id =>
                    {
                        var vp = (Viewport)tr.GetObject(id, OpenMode.ForRead);
                        return (object)new
                        {
                            handle = vp.Handle.ToString(),
                            paper = new
                            {
                                minX = vp.CenterPoint.X - vp.Width / 2, minY = vp.CenterPoint.Y - vp.Height / 2,
                                width = vp.Width, height = vp.Height,
                            },
                            customScale = vp.CustomScale,
                            scale = mmPerUnit.HasValue ? ScaleMath.Format(vp.CustomScale, mmPerUnit.Value) : null,
                            modelCenter = new { x = vp.ViewTarget.X + vp.ViewCenter.X, y = vp.ViewTarget.Y + vp.ViewCenter.Y },
                            locked = vp.Locked,
                            on = vp.On,
                            layer = vp.Layer,
                        };
                    }).ToList();
                    result.Add(new { name, model = false, tabOrder = lay.TabOrder, sheetSetup = SheetInfo(lay), viewports = vps });
                }
                tr.Commit();
            }
            return new
            {
                status = "success",
                current = LayoutManager.Current.CurrentLayout,
                drawingUnits = units,
                layouts = result,
            };
        }

        private object SetCurrentLayout(Dictionary<string, object>? args)
        {
            string name = ReqString(args, "name").Trim();
            var db = ActiveDb;
            string actual;
            using (Transaction tr = db.TransactionManager.StartTransaction())
            {
                var id = FindLayoutId(tr, db, name);
                if (id.IsNull) throw new ToolArgumentException($"Layout '{name}' not found. Layouts: {string.Join(", ", LayoutNames(tr, db))}.");
                actual = ((Layout)tr.GetObject(id, OpenMode.ForRead)).LayoutName;
                tr.Commit();
            }
            var lm = LayoutManager.Current;
            string previous = lm.CurrentLayout;
            lm.CurrentLayout = actual;
            return new { status = "success", message = $"Current layout: {lm.CurrentLayout}", previous, current = lm.CurrentLayout };
        }

        private object DeleteLayout(Dictionary<string, object>? args)
        {
            string name = ReqString(args, "name").Trim();
            var db = ActiveDb;
            string actual;
            int paperLayouts;
            using (Transaction tr = db.TransactionManager.StartTransaction())
            {
                actual = OpenPaperLayout(tr, db, name, OpenMode.ForRead).LayoutName;
                paperLayouts = LayoutNames(tr, db).Count(n => !string.Equals(n, "Model", StringComparison.OrdinalIgnoreCase));
                tr.Commit();
            }
            if (paperLayouts <= 1) throw new ToolArgumentException("A drawing must keep at least one paper layout; create another one first.");
            var lm = LayoutManager.Current;
            lm.DeleteLayout(actual);
            return new { status = "success", message = $"Layout '{actual}' deleted", current = lm.CurrentLayout };
        }

        // ═══════════════════════════════════════════════════════════════════
        //  DOCUMENT OPERATIONS
        // ═══════════════════════════════════════════════════════════════════

        private object SaveDrawing(Dictionary<string, object>? args)
        {
            string path = GetString(args, "path").Trim();
            var doc = ActiveDoc;
            var db = doc.Database;

            if (string.IsNullOrEmpty(path))
            {
                // Database.Save() is not valid for a document open in the editor (that caused the
                // HTTP 500). Save in place with SaveAs on the document's own file instead.
                bool titled = Convert.ToInt32(Application.GetSystemVariable("DWGTITLED")) != 0;
                string current = db.Filename;
                if (!titled || string.IsNullOrEmpty(current) ||
                    current.EndsWith(".dwt", StringComparison.OrdinalIgnoreCase))
                {
                    return new { status = "error", message = "The drawing has never been saved and has no file name; call save_drawing with 'path'." };
                }
                path = current;
            }
            else
            {
                if (!Path.IsPathRooted(path)) throw new ToolArgumentException("path must be an absolute file path.");
                if (!path.EndsWith(".dwg", StringComparison.OrdinalIgnoreCase)) path += ".dwg";
                var dir = Path.GetDirectoryName(path);
                if (!string.IsNullOrEmpty(dir) && !Directory.Exists(dir))
                    throw new ToolArgumentException($"Folder does not exist: {dir}");
            }

            using (doc.LockDocument())
            {
                // Refresh EXTMIN/EXTMAX before saving: headless "-PLOT Extents" (export_to_pdf/image)
                // uses the stored values, which are only updated on regen, and clipped dimension text.
                db.UpdateExt(true);
                db.SaveAs(path, true, DwgVersion.Current, db.SecurityParameters);
            }
            var info = new FileInfo(path);
            return new { status = "success", message = "Drawing saved", path = info.FullName, bytes = info.Exists ? info.Length : 0 };
        }

        /// <summary>
        /// Zoom to the real extents (computed per entity, see GetDrawingExtents) by setting the view
        /// directly, so it is done when the response returns (no queued ZOOM command).
        /// </summary>
        private object ZoomExtents()
        {
            var doc = ActiveDoc;
            var db = doc.Database;
            var ed = doc.Editor;

            if (Convert.ToInt32(Application.GetSystemVariable("TILEMODE")) == 0)
            {
                // Paper-space layout: fall back to the command (queued).
                doc.SendStringToExecute("._ZOOM _E ", true, false, false);
                return new { status = "queued", message = "Layout active: ZOOM Extents queued (verify afterwards)." };
            }

            var acc = ComputeModelSpaceExtents(db);
            if (!acc.HasValue)
                return new { status = "success", message = "Nothing to zoom to: model space is empty." };

            using (ViewTableRecord view = ed.GetCurrentView())
            {
                // WCS → DCS of the current view
                Matrix3d wcs2dcs = (Matrix3d.Rotation(-view.ViewTwist, view.ViewDirection, view.Target) *
                                    Matrix3d.Displacement(view.Target - Point3d.Origin) *
                                    Matrix3d.PlaneToWorld(view.ViewDirection)).Inverse();
                var ext = new Extents3d(new Point3d(acc.MinX, acc.MinY, 0), new Point3d(acc.MaxX, acc.MaxY, 0));
                ext.TransformBy(wcs2dcs);

                double w = Math.Max(ext.MaxPoint.X - ext.MinPoint.X, 1e-6);
                double h = Math.Max(ext.MaxPoint.Y - ext.MinPoint.Y, 1e-6);
                double ratio = view.Width / Math.Max(view.Height, 1e-9);
                const double margin = 1.05;
                if (w / h > ratio) h = w / ratio; else w = h * ratio;

                view.CenterPoint = new Point2d((ext.MinPoint.X + ext.MaxPoint.X) / 2, (ext.MinPoint.Y + ext.MaxPoint.Y) / 2);
                view.Width = w * margin;
                view.Height = h * margin;
                ed.SetCurrentView(view);
            }
            ed.Regen();
            return new { status = "success", message = "Zoomed to extents", minX = acc.MinX, minY = acc.MinY, maxX = acc.MaxX, maxY = acc.MaxY };
        }

        private object Undo(Dictionary<string, object>? args)
        {
            int count = GetInt(args, "count", 1);
            if (count < 1) throw new ToolArgumentException("count must be >= 1.");
            var doc = ActiveDoc;
            doc.SendStringToExecute($"._UNDO {count} ", true, false, false);
            return new { status = "queued", message = $"Undo {count} queued; it runs after this response. Verify the drawing afterwards." };
        }

        // ═══════════════════════════════════════════════════════════════════
        //  ADVANCED OPERATIONS
        // ═══════════════════════════════════════════════════════════════════

        private object CreateRegion(Dictionary<string, object>? args)
        {
            if (args == null) throw new ArgumentNullException(nameof(args));
            var handlesArr = GetArray(args, "handles");
            if (handlesArr == null || handlesArr.Count == 0)
                return new { status = "error", message = "handles array is required" };

            var db = ActiveDb;
            using (Transaction tr = db.TransactionManager.StartTransaction())
            {
                var curves = new DBObjectCollection();
                foreach (var h in handlesArr)
                {
                    var oid = HandleToObjectId(db, h.ToString()!);
                    var ent = tr.GetObject(oid, OpenMode.ForRead) as Curve;
                    if (ent != null) curves.Add(ent);
                }

                if (curves.Count == 0)
                    return new { status = "error", message = "No valid curves found" };

                var regions = Region.CreateFromCurves(curves);
                if (regions.Count == 0)
                    return new { status = "error", message = "Could not create region from provided curves (ensure they form a closed boundary)" };

                var btr = (BlockTableRecord)tr.GetObject(
                    ((BlockTable)tr.GetObject(db.BlockTableId, OpenMode.ForRead))[BlockTableRecord.ModelSpace],
                    OpenMode.ForWrite);

                string? layer = GetString(args, "layer");
                var handles = new List<string>();
                foreach (Region reg in regions)
                {
                    if (!string.IsNullOrEmpty(layer)) reg.Layer = layer;
                    btr.AppendEntity(reg);
                    tr.AddNewlyCreatedDBObject(reg, true);
                    handles.Add(reg.Handle.Value.ToString("X"));
                }

                tr.Commit();
                return new { status = "success", handles, count = handles.Count };
            }
        }

        private static JArray? GetArrayAny(Dictionary<string, object>? args, params string[] keys)
        {
            foreach (var k in keys)
            {
                var a = GetArray(args, k);
                if (a != null && a.Count > 0) return a;
            }
            return null;
        }

        /// <summary>
        /// Trims a curve at its intersections with the cutting entities, done on the geometry
        /// (no interactive TRIM command). mode "keep" (default) keeps the piece nearest the pick point;
        /// mode "remove" deletes that piece and keeps the rest, like AutoCAD's TRIM.
        /// </summary>
        private object TrimEntity(Dictionary<string, object>? args)
        {
            if (args == null) throw new ArgumentNullException(nameof(args));
            string entityHandle = ReqString(args, "handle");
            var cuttingArr = GetArrayAny(args, "cuttingHandles", "cuttingEdges")
                ?? throw new ToolArgumentException("Missing required argument 'cuttingHandles'.");
            var pick = new Point3d(Req(args, "pickPointX"), Req(args, "pickPointY"), 0);
            string mode = GetString(args, "mode", "keep").Trim().ToLowerInvariant();
            if (mode != "keep" && mode != "remove") throw new ToolArgumentException("mode must be 'keep' or 'remove'.");

            var db = ActiveDb;
            using (Transaction tr = db.TransactionManager.StartTransaction())
            {
                var curve = tr.GetObject(HandleToObjectId(db, entityHandle), OpenMode.ForWrite) as Curve
                    ?? throw new ToolArgumentException("The entity to trim must be a curve (line, arc, circle, polyline, spline, ellipse).");

                var pts = new Point3dCollection();
                foreach (var h in cuttingArr)
                {
                    var cutId = HandleToObjectId(db, h.ToString());
                    if (cutId == curve.ObjectId) continue;
                    if (tr.GetObject(cutId, OpenMode.ForRead) is Entity cut)
                        curve.IntersectWith(cut, Intersect.OnBothOperands, pts, IntPtr.Zero, IntPtr.Zero);
                }

                const double tol = 1e-8;
                var parms = new List<double>();
                foreach (Point3d p in pts)
                {
                    double prm = curve.GetParameterAtPoint(curve.GetClosestPointTo(p, false));
                    if (!curve.Closed && (Math.Abs(prm - curve.StartParam) < tol || Math.Abs(prm - curve.EndParam) < tol)) continue;
                    if (parms.All(q => Math.Abs(q - prm) > tol)) parms.Add(prm);
                }
                parms.Sort();
                if (parms.Count == 0)
                    return new { status = "error", message = "The cutting entities do not intersect the entity (nothing to trim)." };
                if (curve.Closed && parms.Count < 2)
                    return new { status = "error", message = "A closed curve needs at least two intersection points to be trimmed." };

                var pieces = curve.GetSplitCurves(new DoubleCollection(parms.ToArray()));
                int nearest = -1; double best = double.MaxValue;
                for (int i = 0; i < pieces.Count; i++)
                {
                    double d = ((Curve)pieces[i]).GetClosestPointTo(pick, false).DistanceTo(pick);
                    if (d < best) { best = d; nearest = i; }
                }

                var owner = (BlockTableRecord)tr.GetObject(curve.OwnerId, OpenMode.ForWrite);
                var handles = new List<string>();
                for (int i = 0; i < pieces.Count; i++)
                {
                    var piece = (Entity)pieces[i];
                    bool keepIt = mode == "keep" ? i == nearest : i != nearest;
                    if (!keepIt) { piece.Dispose(); continue; }
                    owner.AppendEntity(piece);
                    tr.AddNewlyCreatedDBObject(piece, true);
                    handles.Add(piece.Handle.Value.ToString("X"));
                }
                curve.Erase();
                tr.Commit();
                return new { status = "success", message = $"Trimmed at {parms.Count} intersection(s); original erased.", mode, newHandles = handles };
            }
        }

        /// <summary>
        /// Extends the end of a line, arc or open polyline (straight end segment) nearest the pick point
        /// to the closest boundary intersection beyond that end.
        /// </summary>
        private object ExtendEntity(Dictionary<string, object>? args)
        {
            if (args == null) throw new ArgumentNullException(nameof(args));
            string entityHandle = ReqString(args, "handle");
            var boundaryArr = GetArrayAny(args, "boundaryHandles", "boundaries")
                ?? throw new ToolArgumentException("Missing required argument 'boundaryHandles'.");
            var pick = new Point3d(Req(args, "pickPointX"), Req(args, "pickPointY"), 0);

            var db = ActiveDb;
            using (Transaction tr = db.TransactionManager.StartTransaction())
            {
                var curve = tr.GetObject(HandleToObjectId(db, entityHandle), OpenMode.ForWrite) as Curve
                    ?? throw new ToolArgumentException("The entity to extend must be a line, arc or open polyline.");
                if (curve.Closed) throw new ToolArgumentException("Closed curves cannot be extended.");

                bool atStart = curve.StartPoint.DistanceTo(pick) < curve.EndPoint.DistanceTo(pick);

                var boundaries = new List<Entity>();
                foreach (var h in boundaryArr)
                {
                    var bId = HandleToObjectId(db, h.ToString());
                    if (bId == curve.ObjectId) continue;
                    if (tr.GetObject(bId, OpenMode.ForRead) is Entity b) boundaries.Add(b);
                }
                Point3dCollection Hits(Entity src)
                {
                    var res = new Point3dCollection();
                    foreach (var b in boundaries) src.IntersectWith(b, Intersect.ExtendThis, res, IntPtr.Zero, IntPtr.Zero);
                    return res;
                }
                const double eps = 1e-9;

                switch (curve)
                {
                    case Line ln:
                    {
                        var pts = Hits(ln);
                        var s = ln.StartPoint; var d = ln.EndPoint - s; double len2 = d.DotProduct(d);
                        double? bestT = null;
                        foreach (Point3d p in pts)
                        {
                            double t = (p - s).DotProduct(d) / len2;
                            if (atStart ? t < -eps : t > 1 + eps)
                                if (bestT == null || (atStart ? t > bestT : t < bestT)) bestT = t;
                        }
                        if (bestT == null) return NoBoundaryHit();
                        var np = s + d * bestT.Value;
                        if (atStart) ln.StartPoint = np; else ln.EndPoint = np;
                        break;
                    }
                    case Arc arc:
                    {
                        var pts = Hits(arc);
                        double gap = AngleMath.Normalize(arc.StartAngle - arc.EndAngle); // free angular span
                        double? bestDelta = null; double bestAngle = 0;
                        foreach (Point3d p in pts)
                        {
                            double th = Math.Atan2(p.Y - arc.Center.Y, p.X - arc.Center.X);
                            double delta = atStart ? AngleMath.Normalize(arc.StartAngle - th) : AngleMath.Normalize(th - arc.EndAngle);
                            if (delta > eps && delta < gap - eps && (bestDelta == null || delta < bestDelta))
                            { bestDelta = delta; bestAngle = th; }
                        }
                        if (bestDelta == null) return NoBoundaryHit();
                        if (atStart) arc.StartAngle = bestAngle; else arc.EndAngle = bestAngle;
                        break;
                    }
                    case Polyline pl:
                    {
                        int n = pl.NumberOfVertices;
                        int endIdx = atStart ? 0 : n - 1, prevIdx = atStart ? 1 : n - 2;
                        int segIdx = atStart ? 0 : n - 2;
                        if (Math.Abs(pl.GetBulgeAt(segIdx)) > 1e-12)
                            throw new ToolArgumentException("Only polylines whose end segment is straight can be extended.");
                        var a = pl.GetPoint2dAt(prevIdx); var e = pl.GetPoint2dAt(endIdx);
                        var d = e - a; double len2 = d.DotProduct(d);
                        // Intersect a temporary line along the end segment (extended) with the boundaries.
                        Point3dCollection pts;
                        using (var seg = new Line(new Point3d(a.X, a.Y, pl.Elevation), new Point3d(e.X, e.Y, pl.Elevation)))
                            pts = Hits(seg);
                        double? bestT = null;
                        foreach (Point3d p in pts)
                        {
                            double t = (new Point2d(p.X, p.Y) - a).DotProduct(d) / len2;
                            if (t > 1 + eps && (bestT == null || t < bestT)) bestT = t;
                        }
                        if (bestT == null) return NoBoundaryHit();
                        pl.SetPointAt(endIdx, a + d * bestT.Value);
                        break;
                    }
                    default:
                        throw new ToolArgumentException($"Extending a {curve.GetType().Name} is not supported (line, arc or open polyline).");
                }

                tr.Commit();
                return new
                {
                    status = "success",
                    message = $"Extended the {(atStart ? "start" : "end")} of the entity.",
                    handle = curve.Handle.Value.ToString("X"),
                    startPoint = Pt(curve.StartPoint), endPoint = Pt(curve.EndPoint)
                };
            }
        }

        private static object NoBoundaryHit() =>
            new { status = "error", message = "No boundary intersection found beyond the end nearest the pick point." };

        /// <summary>
        /// 3-point angular dimension. Reads centerX/centerY, pt1X/pt1Y, pt2X/pt2Y and arcX/arcY exactly
        /// as the tool schema defines them (before, it read x1/y1/x2/y2, so the points arrived as 0
        /// and the dimension was anchored at (0,0)). Legacy x1/y1/x2/y2/offset are still accepted.
        /// The arc point decides WHICH angle is measured (the sector that contains it).
        /// </summary>
        private object AddAngularDimension(Dictionary<string, object>? args)
        {
            if (args == null) throw new ArgumentNullException(nameof(args));
            var a = AngleMath.ResolveAngularArgs(args);
            string layer = GetString(args, "layer");

            var center = new Point3d(a.CenterX, a.CenterY, 0);
            var pt1 = new Point3d(a.X1, a.Y1, 0);
            var pt2 = new Point3d(a.X2, a.Y2, 0);
            var arcPt = new Point3d(a.ArcX, a.ArcY, 0);

            var db = ActiveDb;
            using (Transaction tr = db.TransactionManager.StartTransaction())
            {
                var btr = OpenModelSpace(tr, db);
                var styleId = ResolveDimStyle(tr, db, args);

                var dim = new Point3AngularDimension(center, pt1, pt2, arcPt, "", styleId);
                if (!string.IsNullOrEmpty(layer)) dim.Layer = layer;
                ApplyDimOverrides(dim, args, angular: true);

                btr.AppendEntity(dim);
                tr.AddNewlyCreatedDBObject(dim, true);
                var result = (Dictionary<string, object>)DimResult(dim, tr);
                result["arcPointSource"] = a.ArcFromOffset ? "bisector(offset)" : "arcX/arcY";
                tr.Commit();
                return result;
            }
        }

        private object AutoDimensionRoom(Dictionary<string, object>? args)
        {
            if (args == null) throw new ArgumentNullException(nameof(args));
            // Schema uses minX/minY/maxX/maxY; x1/y1/x2/y2 accepted for older clients.
            double ax = Req(args, "minX", "x1");
            double ay = Req(args, "minY", "y1");
            double bx = Req(args, "maxX", "x2");
            double by = Req(args, "maxY", "y2");
            double x1 = Math.Min(ax, bx), x2 = Math.Max(ax, bx);
            double y1 = Math.Min(ay, by), y2 = Math.Max(ay, by);
            if (x2 - x1 < 1e-9 || y2 - y1 < 1e-9) throw new ToolArgumentException("The room box must have non-zero width and height.");
            double offset = GetDouble(args, "offset", 1.0);
            string layer = GetString(args, "layer");

            var db = ActiveDb;
            using (Transaction tr = db.TransactionManager.StartTransaction())
            {
                var btr = OpenModelSpace(tr, db);
                var styleId = ResolveDimStyle(tr, db, args);
                var handles = new List<string>();

                void Add(Point3d p1, Point3d p2, Point3d dimLine)
                {
                    var dim = new AlignedDimension(p1, p2, dimLine, "", styleId);
                    if (!string.IsNullOrEmpty(layer)) dim.Layer = layer;
                    ApplyDimOverrides(dim, args, angular: false);
                    btr.AppendEntity(dim);
                    tr.AddNewlyCreatedDBObject(dim, true);
                    handles.Add(dim.Handle.Value.ToString("X"));
                }

                Add(new Point3d(x1, y1, 0), new Point3d(x2, y1, 0), new Point3d((x1 + x2) / 2, y1 - offset, 0)); // bottom
                Add(new Point3d(x1, y2, 0), new Point3d(x2, y2, 0), new Point3d((x1 + x2) / 2, y2 + offset, 0)); // top
                Add(new Point3d(x1, y1, 0), new Point3d(x1, y2, 0), new Point3d(x1 - offset, (y1 + y2) / 2, 0)); // left
                Add(new Point3d(x2, y1, 0), new Point3d(x2, y2, 0), new Point3d(x2 + offset, (y1 + y2) / 2, 0)); // right

                tr.Commit();

                double width = x2 - x1;
                double height = y2 - y1;
                return new
                {
                    status = "success",
                    handles,
                    dimensions = new { width = Math.Round(width, 3), height = Math.Round(height, 3), area = Math.Round(width * height, 2) }
                };
            }
        }

        private object CreateBlockDefinition(Dictionary<string, object>? args)
        {
            if (args == null) throw new ArgumentNullException(nameof(args));
            string blockName = ReqString(args, "name");
            // Schema uses entityHandles; 'handles' accepted for older clients.
            var handlesArr = GetArrayAny(args, "entityHandles", "handles")
                ?? throw new ToolArgumentException("Missing required argument 'entityHandles'.");
            double baseX = Req(args, "baseX");
            double baseY = Req(args, "baseY");

            var db = ActiveDb;
            using (Transaction tr = db.TransactionManager.StartTransaction())
            {
                var bt = (BlockTable)tr.GetObject(db.BlockTableId, OpenMode.ForRead);
                if (bt.Has(blockName))
                    return new { status = "error", message = $"Block '{blockName}' already exists" };

                var ids = new ObjectIdCollection();
                foreach (var h in handlesArr) ids.Add(HandleToObjectId(db, h.ToString()));

                bt.UpgradeOpen();
                // Origin stays at (0,0); entities are moved by -base so that the base point maps to the
                // insertion point. (Before, it ALSO set Origin = base, shifting inserts by -base twice.)
                var newBtr = new BlockTableRecord { Name = blockName, Origin = Point3d.Origin };
                bt.Add(newBtr);
                tr.AddNewlyCreatedDBObject(newBtr, true);

                // Deep clone keeps attributes, nested references and extension data.
                var mapping = new IdMapping();
                db.DeepCloneObjects(ids, newBtr.ObjectId, mapping, false);
                var toBase = Matrix3d.Displacement(new Vector3d(-baseX, -baseY, 0));
                int cloned = 0;
                foreach (IdPair pair in mapping)
                {
                    if (!pair.IsPrimary || !pair.IsCloned) continue;
                    if (tr.GetObject(pair.Value, OpenMode.ForWrite) is Entity clone)
                    {
                        clone.TransformBy(toBase);
                        cloned++;
                    }
                }

                tr.Commit();
                return new { status = "success", blockName, entitiesCloned = cloned, basePoint = new { x = baseX, y = baseY } };
            }
        }

        private object PurgeDrawing(Dictionary<string, object>? args)
        {
            var db = ActiveDb;
            int passes = Math.Max(1, Math.Min(10, GetInt(args, "passes", 3)));
            int totalPurged = 0;
            var failed = new List<string>();

            using (Transaction tr = db.TransactionManager.StartTransaction())
            {
                for (int pass = 0; pass < passes; pass++)
                {
                    var ids = new ObjectIdCollection();
                    void Collect(ObjectId tableId)
                    {
                        foreach (ObjectId id in (SymbolTable)tr.GetObject(tableId, OpenMode.ForRead))
                            if (!id.IsErased) ids.Add(id);
                    }
                    Collect(db.BlockTableId);
                    Collect(db.LayerTableId);
                    Collect(db.LinetypeTableId);
                    Collect(db.TextStyleTableId);
                    Collect(db.DimStyleTableId);

                    db.Purge(ids);
                    if (ids.Count == 0) break;

                    int purgedThisPass = 0;
                    foreach (ObjectId id in ids)
                    {
                        try
                        {
                            tr.GetObject(id, OpenMode.ForWrite).Erase();
                            totalPurged++; purgedThisPass++;
                        }
                        catch (Autodesk.AutoCAD.Runtime.Exception ex)
                        {
                            failed.Add($"{id.ObjectClass.DxfName}: {ex.ErrorStatus}");
                        }
                    }
                    if (purgedThisPass == 0) break;
                }
                tr.Commit();
            }

            return new { status = "success", purgedItems = totalPurged, failed };
        }
    }
}

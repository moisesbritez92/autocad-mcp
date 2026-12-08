using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;

// Pure helpers with NO AutoCAD dependencies, so they can be unit-tested without
// AutoCAD (see tests/plugin-math). Keep AutoCAD types out of this file.
namespace AutoCAD.MCP.Plugin
{
    /// <summary>
    /// Raised when a tool argument is missing or malformed. HttpServer maps it to HTTP 400
    /// so the MCP client gets a clear message instead of geometry silently built at (0,0).
    /// </summary>
    public class ToolArgumentException : ArgumentException
    {
        public ToolArgumentException(string message) : base(message) { }
    }

    public static class ArgReader
    {
        public static bool Has(IDictionary<string, object>? args, string key)
        {
            if (args == null || !args.TryGetValue(key, out var val) || val == null) return false;
            if (val is string s && s.Trim().Length == 0) return false;
            return true;
        }

        /// <summary>First key (in order) that is present, or null.</summary>
        public static string? FirstPresent(IDictionary<string, object>? args, params string[] keys)
        {
            foreach (var k in keys) if (Has(args, k)) return k;
            return null;
        }

        public static double ToDouble(object val, string key)
        {
            double d;
            try
            {
                d = val switch
                {
                    string s => double.Parse(s.Trim(), NumberStyles.Float, CultureInfo.InvariantCulture),
                    IConvertible c => c.ToDouble(CultureInfo.InvariantCulture),
                    _ => throw new FormatException()
                };
            }
            catch (Exception ex) when (ex is FormatException || ex is InvalidCastException || ex is OverflowException)
            {
                throw new ToolArgumentException($"Argument '{key}' must be a number (got '{val}').");
            }
            if (double.IsNaN(d) || double.IsInfinity(d))
                throw new ToolArgumentException($"Argument '{key}' must be a finite number.");
            return d;
        }

        /// <summary>Required number. Aliases are accepted for backwards compatibility.</summary>
        public static double RequireDouble(IDictionary<string, object>? args, string key, params string[] aliases)
        {
            var keys = new string[aliases.Length + 1];
            keys[0] = key; Array.Copy(aliases, 0, keys, 1, aliases.Length);
            var found = FirstPresent(args, keys);
            if (found == null)
                throw new ToolArgumentException(aliases.Length == 0
                    ? $"Missing required argument '{key}'."
                    : $"Missing required argument '{key}' (aliases: {string.Join(", ", aliases)}).");
            return ToDouble(args![found], found);
        }

        public static double OptDouble(IDictionary<string, object>? args, string key, double fallback)
            => Has(args, key) ? ToDouble(args![key], key) : fallback;

        public static double? OptNullableDouble(IDictionary<string, object>? args, string key)
            => Has(args, key) ? ToDouble(args![key], key) : (double?)null;

        public static string RequireString(IDictionary<string, object>? args, string key, params string[] aliases)
        {
            var keys = new string[aliases.Length + 1];
            keys[0] = key; Array.Copy(aliases, 0, keys, 1, aliases.Length);
            var found = FirstPresent(args, keys);
            if (found == null) throw new ToolArgumentException($"Missing required argument '{key}'.");
            return Convert.ToString(args![found], CultureInfo.InvariantCulture) ?? "";
        }
    }

    /// <summary>Resolved inputs for a 3-point angular dimension.</summary>
    public sealed class AngularDimInput
    {
        public double CenterX, CenterY, X1, Y1, X2, Y2, ArcX, ArcY;
        /// <summary>True when the arc point was computed from the legacy 'offset' (bisector) instead of arcX/arcY.</summary>
        public bool ArcFromOffset;
        public bool UsedLegacyKeys;
    }

    public static class AngleMath
    {
        public const double TwoPi = 2 * Math.PI;

        /// <summary>Normalises an angle to [0, 2π).</summary>
        public static double Normalize(double a)
        {
            a %= TwoPi;
            if (a < 0) a += TwoPi;
            return a;
        }

        /// <summary>
        /// Point at distance <paramref name="radius"/> from the centre along the bisector of the
        /// SMALLER angle between the rays centre→p1 and centre→p2. Works when the rays straddle ±180°
        /// (the old "(a1+a2)/2" formula pointed the opposite way in that case).
        /// </summary>
        public static (double x, double y) SmallerAngleBisectorPoint(
            double cx, double cy, double x1, double y1, double x2, double y2, double radius)
        {
            double a1 = Math.Atan2(y1 - cy, x1 - cx);
            double a2 = Math.Atan2(y2 - cy, x2 - cx);
            double sweep = Normalize(a2 - a1);                 // CCW from ray1 to ray2
            double mid = sweep <= Math.PI ? a1 + sweep / 2     // ray2 is CCW of ray1 within 180°
                                          : a1 - (TwoPi - sweep) / 2;
            return (cx + radius * Math.Cos(mid), cy + radius * Math.Sin(mid));
        }

        /// <summary>
        /// The angle (radians) that a 3-point angular dimension measures: the sector between ray1 and
        /// ray2 that contains the arc point.
        /// </summary>
        public static double MeasuredAngle(double cx, double cy, double x1, double y1, double x2, double y2, double arcX, double arcY)
        {
            double a1 = Math.Atan2(y1 - cy, x1 - cx);
            double sweep = Normalize(Math.Atan2(y2 - cy, x2 - cx) - a1);
            double arcOffset = Normalize(Math.Atan2(arcY - cy, arcX - cx) - a1);
            return arcOffset <= sweep ? sweep : TwoPi - sweep;
        }

        /// <summary>Formats radians as D°M'S" (rounded to whole seconds).</summary>
        public static string ToDms(double radians)
        {
            double totalSeconds = Math.Round(radians * 180.0 / Math.PI * 3600.0);
            long d = (long)(totalSeconds / 3600);
            long m = (long)((totalSeconds - d * 3600) / 60);
            long s = (long)(totalSeconds - d * 3600 - m * 60);
            return $"{d}°{m:00}'{s:00}\"";
        }

        /// <summary>
        /// Maps tool arguments to angular-dimension inputs.
        /// Current schema: centerX, centerY, pt1X, pt1Y, pt2X, pt2Y, arcX, arcY.
        /// Legacy (still accepted): x1, y1, x2, y2, offset → arc point on the bisector of the smaller angle.
        /// Missing required values raise ToolArgumentException instead of defaulting to 0.
        /// </summary>
        public static AngularDimInput ResolveAngularArgs(IDictionary<string, object>? args)
        {
            var r = new AngularDimInput
            {
                CenterX = ArgReader.RequireDouble(args, "centerX"),
                CenterY = ArgReader.RequireDouble(args, "centerY"),
                X1 = ArgReader.RequireDouble(args, "pt1X", "x1"),
                Y1 = ArgReader.RequireDouble(args, "pt1Y", "y1"),
                X2 = ArgReader.RequireDouble(args, "pt2X", "x2"),
                Y2 = ArgReader.RequireDouble(args, "pt2Y", "y2"),
            };
            r.UsedLegacyKeys = !ArgReader.Has(args, "pt1X") || !ArgReader.Has(args, "pt2X");

            bool hasArcX = ArgReader.Has(args, "arcX"), hasArcY = ArgReader.Has(args, "arcY");
            if (hasArcX && hasArcY)
            {
                r.ArcX = ArgReader.ToDouble(args!["arcX"], "arcX");
                r.ArcY = ArgReader.ToDouble(args!["arcY"], "arcY");
            }
            else if (hasArcX || hasArcY)
            {
                throw new ToolArgumentException("arcX and arcY must be given together.");
            }
            else if (ArgReader.Has(args, "offset") || r.UsedLegacyKeys)
            {
                double offset = ArgReader.OptDouble(args, "offset", 1.5);
                if (offset <= 0) throw new ToolArgumentException("offset must be > 0.");
                (r.ArcX, r.ArcY) = SmallerAngleBisectorPoint(r.CenterX, r.CenterY, r.X1, r.Y1, r.X2, r.Y2, offset);
                r.ArcFromOffset = true;
            }
            else
            {
                throw new ToolArgumentException("Missing required arguments 'arcX'/'arcY' (point where the dimension arc is drawn; it selects which of the two angles is measured).");
            }

            const double eps = 1e-9;
            if (Dist(r.CenterX, r.CenterY, r.X1, r.Y1) < eps || Dist(r.CenterX, r.CenterY, r.X2, r.Y2) < eps)
                throw new ToolArgumentException("pt1 and pt2 must be different from the center point.");
            if (Dist(r.CenterX, r.CenterY, r.ArcX, r.ArcY) < eps)
                throw new ToolArgumentException("The arc point must be different from the center point.");
            return r;
        }

        private static double Dist(double ax, double ay, double bx, double by)
            => Math.Sqrt((bx - ax) * (bx - ax) + (by - ay) * (by - ay));
    }

    /// <summary>Accumulates a 2D bounding box from per-entity extents, skipping entities that fail.</summary>
    public sealed class ExtentsAccumulator
    {
        public bool HasValue { get; private set; }
        public double MinX { get; private set; } = double.PositiveInfinity;
        public double MinY { get; private set; } = double.PositiveInfinity;
        public double MaxX { get; private set; } = double.NegativeInfinity;
        public double MaxY { get; private set; } = double.NegativeInfinity;
        public int Included { get; private set; }
        public int Skipped { get; private set; }

        public void Add(double minX, double minY, double maxX, double maxY)
        {
            if (!IsFinite(minX) || !IsFinite(minY) || !IsFinite(maxX) || !IsFinite(maxY) || minX > maxX || minY > maxY)
            {
                Skipped++;
                return;
            }
            MinX = Math.Min(MinX, minX); MinY = Math.Min(MinY, minY);
            MaxX = Math.Max(MaxX, maxX); MaxY = Math.Max(MaxY, maxY);
            HasValue = true;
            Included++;
        }

        /// <summary>Calls the getter; if it throws (e.g. eNullExtents), the entity is counted as skipped.</summary>
        public bool TryAdd(Func<(double minX, double minY, double maxX, double maxY)> getter)
        {
            (double, double, double, double) box;
            try { box = getter(); }
            catch { Skipped++; return false; }
            int before = Included;
            Add(box.Item1, box.Item2, box.Item3, box.Item4);
            return Included > before;
        }

        private static bool IsFinite(double v) => !double.IsNaN(v) && !double.IsInfinity(v);
    }

    /// <summary>
    /// Drawing scales for viewports. A viewport's CustomScale is paper units (mm) per drawing unit,
    /// so 1:500 in a drawing in metres is 1000/500 = 2 (1 m of model = 2 mm of paper).
    /// </summary>
    public static class ScaleMath
    {
        /// <summary>Standard denominators tried by scale "auto" (largest scale that fits wins).</summary>
        public static readonly double[] StandardDenominators =
        {
            1, 2, 5, 10, 20, 25, 50, 75, 100, 125, 150, 200, 250, 300, 400, 500, 750,
            1000, 1250, 1500, 2000, 2500, 3000, 4000, 5000, 7500, 10000, 15000, 20000, 25000, 50000, 100000
        };

        /// <summary>"1:500", "1/500" or "2:1" → (numerator, denominator). Both must be &gt; 0.</summary>
        public static (double num, double den) Parse(string? text)
        {
            var s = (text ?? "").Trim().Replace(" ", "");
            var parts = s.Split(':', '/');
            if (parts.Length != 2)
                throw new ToolArgumentException($"scale must look like \"1:500\" (got '{text}').");
            double num, den;
            try
            {
                num = double.Parse(parts[0].Replace(',', '.'), NumberStyles.Float, CultureInfo.InvariantCulture);
                den = double.Parse(parts[1].Replace(',', '.'), NumberStyles.Float, CultureInfo.InvariantCulture);
            }
            catch (FormatException) { throw new ToolArgumentException($"scale must look like \"1:500\" (got '{text}')."); }
            if (!(num > 0) || !(den > 0) || double.IsInfinity(num) || double.IsInfinity(den))
                throw new ToolArgumentException($"scale values must be positive (got '{text}').");
            return (num, den);
        }

        /// <summary>Millimetres per drawing unit for "mm", "cm", "m", "in", "ft".</summary>
        public static double MmPerUnit(string? units)
        {
            switch ((units ?? "").Trim().ToLowerInvariant())
            {
                case "mm": case "millimeters": case "millimetres": return 1;
                case "cm": case "centimeters": case "centimetres": return 10;
                case "m": case "meters": case "metres": return 1000;
                case "in": case "inches": return 25.4;
                case "ft": case "feet": return 304.8;
                default: throw new ToolArgumentException($"drawingUnits must be one of mm, cm, m, in, ft (got '{units}').");
            }
        }

        /// <summary>Units name for an INSUNITS value, or null when it is unitless/unsupported.</summary>
        public static string? UnitsFromInsunits(int insunits) => insunits switch
        {
            1 => "in", 2 => "ft", 4 => "mm", 5 => "cm", 6 => "m", _ => null
        };

        /// <summary>Viewport CustomScale (paper mm per drawing unit).</summary>
        public static double CustomScale(double num, double den, double mmPerUnit) => num / den * mmPerUnit;

        /// <summary>CustomScale → "1:500" / "2:1" (rounded to 4 significant digits).</summary>
        public static string Format(double customScale, double mmPerUnit)
        {
            if (!(customScale > 0)) return "?";
            double ratio = mmPerUnit / customScale;             // real mm per paper mm
            string R(double v) => double.Parse(v.ToString("G4", CultureInfo.InvariantCulture), CultureInfo.InvariantCulture)
                                        .ToString("0.####", CultureInfo.InvariantCulture);
            return ratio >= 1 ? $"1:{R(ratio)}" : $"{R(1 / ratio)}:1";
        }

        /// <summary>
        /// Largest standard scale (smallest denominator, 1:N) at which a model area of modelW x modelH
        /// drawing units fits in paperW x paperH mm. Returns the denominator.
        /// </summary>
        public static double ChooseStandard(double modelW, double modelH, double paperW, double paperH, double mmPerUnit)
        {
            if (!(paperW > 0) || !(paperH > 0)) throw new ToolArgumentException("The viewport size on paper must be positive.");
            modelW = Math.Max(modelW, 1e-9); modelH = Math.Max(modelH, 1e-9);
            foreach (var den in StandardDenominators)
            {
                double cs = CustomScale(1, den, mmPerUnit);
                if (modelW * cs <= paperW * (1 + 1e-9) && modelH * cs <= paperH * (1 + 1e-9)) return den;
            }
            throw new ToolArgumentException($"The model area ({modelW:G6} x {modelH:G6}) does not fit even at 1:{StandardDenominators[^1]}; give an explicit scale.");
        }
    }

    /// <summary>Paper geometry of a layout (sizes in mm, paper-space coordinates).</summary>
    public static class SheetMath
    {
        public static bool IsQuarterTurn(int rotationDegrees) => ((rotationDegrees % 180) + 180) % 180 == 90;

        /// <summary>
        /// Plot rotation (0 or 90) that gives the requested orientation. The layout's paper size is
        /// stored unrotated, so a rotation of 90/270 swaps width and height on the sheet.
        /// </summary>
        public static int RotationFor(double paperSizeX, double paperSizeY, bool landscape)
        {
            bool naturalLandscape = paperSizeX >= paperSizeY;
            return naturalLandscape == landscape ? 0 : 90;
        }

        /// <summary>
        /// Printable area in paper-space coordinates. With the default plot offset (relative to the
        /// printable area, 0,0) the paper-space origin is the lower-left corner of the printable area.
        /// Margins are (left, bottom, right, top) of the unrotated media.
        /// </summary>
        public static (double width, double height) PrintableSize(
            double sizeX, double sizeY, double mLeft, double mBottom, double mRight, double mTop, int rotationDegrees)
        {
            double w = sizeX - mLeft - mRight, h = sizeY - mBottom - mTop;
            return IsQuarterTurn(rotationDegrees) ? (h, w) : (w, h);
        }

        /// <summary>
        /// Resolves a viewport rectangle on paper. Missing size comes from the model area at the scale;
        /// missing position centres it in the printable area. Returns lower-left corner and size.
        /// </summary>
        public static (double x, double y, double w, double h) PlaceViewport(
            double? paperX, double? paperY, double? width, double? height,
            double? modelW, double? modelH, double customScale,
            double printableW, double printableH)
        {
            double w = width ?? (modelW.HasValue ? modelW.Value * customScale : double.NaN);
            double h = height ?? (modelH.HasValue ? modelH.Value * customScale : double.NaN);
            if (double.IsNaN(w) || double.IsNaN(h))
                throw new ToolArgumentException("Give the viewport size on paper (width/height, mm) or a model area to show (modelMinX…modelMaxY).");
            if (!(w > 0) || !(h > 0)) throw new ToolArgumentException("The viewport size on paper must be positive.");
            if (paperX.HasValue != paperY.HasValue) throw new ToolArgumentException("paperX and paperY must be given together.");
            double x = paperX ?? (printableW - w) / 2;
            double y = paperY ?? (printableH - h) / 2;
            return (x, y, w, h);
        }

        /// <summary>True when the rectangle leaves the printable area (with a small tolerance).</summary>
        public static bool OutsidePrintable(double x, double y, double w, double h, double printableW, double printableH, double tol = 0.01)
            => x < -tol || y < -tol || x + w > printableW + tol || y + h > printableH + tol;
    }

    /// <summary>
    /// Survey computations for bearing/distance and coordinate tables (plan coordinates: X = East,
    /// Y = North). Azimuths are measured clockwise from North.
    /// </summary>
    public static class SurveyMath
    {
        /// <summary>Azimuth in degrees [0, 360) of the direction p1 → p2.</summary>
        public static double Azimuth(double x1, double y1, double x2, double y2)
        {
            double a = Math.Atan2(x2 - x1, y2 - y1) * 180.0 / Math.PI;
            if (a < 0) a += 360;
            if (a >= 360) a -= 360;
            return a;
        }

        /// <summary>Quadrant bearing of an azimuth: ("N"|"S", angle 0–90°, "E"|west letter).</summary>
        public static (string ns, double angle, string ew) Bearing(double azimuth, string west = "O")
        {
            double az = ((azimuth % 360) + 360) % 360;
            if (az <= 90) return ("N", az, "E");
            if (az <= 180) return ("S", 180 - az, "E");
            if (az <= 270) return ("S", az - 180, west);
            return ("N", 360 - az, west);
        }

        /// <summary>Degrees → D°MM'SS" with the seconds rounded to secondsDecimals (carries into minutes/degrees).</summary>
        public static string FormatDms(double degrees, int secondsDecimals = 0, string decimalSeparator = ",")
        {
            if (secondsDecimals < 0 || secondsDecimals > 4) throw new ToolArgumentException("secondsDecimals must be between 0 and 4.");
            double factor = Math.Pow(10, secondsDecimals);
            double totalSec = Math.Round(Math.Abs(degrees) * 3600 * factor, MidpointRounding.AwayFromZero) / factor;
            long d = (long)Math.Floor(totalSec / 3600 + 1e-9);
            double rem = Math.Max(0, totalSec - d * 3600);
            long m = (long)Math.Floor(rem / 60 + 1e-9);
            double s = Math.Max(0, rem - m * 60);
            string fmt = secondsDecimals > 0 ? "00." + new string('0', secondsDecimals) : "00";
            string ss = s.ToString(fmt, CultureInfo.InvariantCulture).Replace(".", decimalSeparator);
            return $"{(degrees < 0 ? "-" : "")}{d}°{m:00}'{ss}\"";
        }

        /// <summary>Azimuth → bearing text, e.g. N 45°12'30" E.</summary>
        public static string FormatBearing(double azimuth, int secondsDecimals = 0, string decimalSeparator = ",", string west = "O")
        {
            var (ns, angle, ew) = Bearing(azimuth, west);
            return $"{ns} {FormatDms(angle, secondsDecimals, decimalSeparator)} {ew}";
        }

        public static string FormatNumber(double v, int precision, string decimalSeparator)
        {
            if (precision < 0 || precision > 8) throw new ToolArgumentException("precision must be between 0 and 8.");
            return v.ToString("F" + precision, CultureInfo.InvariantCulture).Replace(".", decimalSeparator);
        }

        /// <summary>Signed area (shoelace, relative to the first vertex for precision with UTM values): &gt; 0 = counter-clockwise.</summary>
        public static double SignedArea(IList<(double x, double y)> pts)
        {
            if (pts.Count < 3) return 0;
            double ox = pts[0].x, oy = pts[0].y, a = 0;
            for (int i = 0; i < pts.Count; i++)
            {
                var p = pts[i]; var q = pts[(i + 1) % pts.Count];
                a += (p.x - ox) * (q.y - oy) - (q.x - ox) * (p.y - oy);
            }
            return a / 2;
        }

        /// <summary>Interior angle (degrees) at v of a polygon, given its orientation. Works for reflex vertices.</summary>
        public static double InteriorAngle((double x, double y) prev, (double x, double y) v, (double x, double y) next, bool counterClockwise)
        {
            double an = Math.Atan2(next.y - v.y, next.x - v.x);
            double ap = Math.Atan2(prev.y - v.y, prev.x - v.x);
            double sweep = counterClockwise ? AngleMath.Normalize(ap - an) : AngleMath.Normalize(an - ap);
            return sweep * 180.0 / Math.PI;
        }

        /// <summary>
        /// Label positions for a side p1 → p2: midpoint pushed to the outside and to the inside of the
        /// polygon by offset, and a text rotation (degrees) kept readable (-90, 90]. For an open line
        /// "outside" is the left side.
        /// </summary>
        public static ((double x, double y) outside, (double x, double y) inside, double rotation) SideLabel(
            double x1, double y1, double x2, double y2, bool? counterClockwise, double offset)
        {
            double dx = x2 - x1, dy = y2 - y1, len = Math.Sqrt(dx * dx + dy * dy);
            if (len < 1e-12) throw new ToolArgumentException("Zero-length side.");
            double ux = dx / len, uy = dy / len;
            // Left normal (-uy, ux). In a CCW polygon the interior is on the left → outside is the right.
            double sx = -uy, sy = ux;
            if (counterClockwise == true) { sx = uy; sy = -ux; }
            double mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
            double rot = Math.Atan2(dy, dx) * 180.0 / Math.PI;
            if (rot > 90) rot -= 180;
            else if (rot <= -90) rot += 180;
            return ((mx + sx * offset, my + sy * offset), (mx - sx * offset, my - sy * offset), rot);
        }

        /// <summary>Unit direction pointing away from the polygon at vertex v (bisector of the exterior side).</summary>
        public static (double x, double y) VertexOutward((double x, double y) prev, (double x, double y) v, (double x, double y) next, bool counterClockwise)
        {
            double ax = prev.x - v.x, ay = prev.y - v.y, al = Math.Sqrt(ax * ax + ay * ay);
            double bx = next.x - v.x, by = next.y - v.y, bl = Math.Sqrt(bx * bx + by * by);
            if (al < 1e-12 || bl < 1e-12) return (0, 1);
            double sx = ax / al + bx / bl, sy = ay / al + by / bl, sl = Math.Sqrt(sx * sx + sy * sy);
            if (sl < 1e-9)
            {
                // straight vertex: outside normal of the side v → next
                var (o, _, _) = SideLabel(v.x, v.y, next.x, next.y, counterClockwise, 1);
                double mx = (v.x + next.x) / 2, my = (v.y + next.y) / 2;
                return (o.x - mx, o.y - my);
            }
            // u1+u2 bisects the angle smaller than 180°: inside for a convex vertex, outside for a reflex one.
            bool reflex = InteriorAngle(prev, v, next, counterClockwise) > 180;
            return reflex ? (sx / sl, sy / sl) : (-sx / sl, -sy / sl);
        }

        /// <summary>
        /// Approximate width of a single-line text (for table column widths). AutoCAD scales TrueType
        /// fonts so the cap height is the text height, so Arial digits advance ~0.78 h and capitals up to ~0.93 h.
        /// </summary>
        public static double TextWidth(string s, double height) => (s ?? "").Length * height * 0.85;

        /// <summary>Vertex names: the given list (must match the count) or prefix + number.</summary>
        public static List<string> VertexNames(int count, IList<string>? names, string prefix = "P", int start = 1)
        {
            if (names != null && names.Count > 0)
            {
                if (names.Count != count) throw new ToolArgumentException($"vertexNames has {names.Count} names but there are {count} vertices.");
                return new List<string>(names);
            }
            var list = new List<string>(count);
            for (int i = 0; i < count; i++) list.Add(prefix + (start + i).ToString(CultureInfo.InvariantCulture));
            return list;
        }
    }

    public static class CommandTokenizer
    {
        /// <summary>
        /// Splits a command line into inputs for Editor.CommandAsync. Whitespace separates inputs;
        /// "double quoted" text is one input (quotes removed); "" is an empty input (= Enter).
        /// </summary>
        public static List<string> Tokenize(string line)
        {
            var tokens = new List<string>();
            var sb = new StringBuilder();
            bool inQuotes = false, tokenStarted = false;
            foreach (char ch in line)
            {
                if (inQuotes)
                {
                    if (ch == '"') inQuotes = false; else sb.Append(ch);
                    continue;
                }
                if (ch == '"') { inQuotes = true; tokenStarted = true; continue; }
                if (char.IsWhiteSpace(ch))
                {
                    if (tokenStarted) { tokens.Add(sb.ToString()); sb.Clear(); tokenStarted = false; }
                    continue;
                }
                sb.Append(ch); tokenStarted = true;
            }
            if (inQuotes) throw new ToolArgumentException("Unbalanced double quote in command.");
            if (tokenStarted) tokens.Add(sb.ToString());
            return tokens;
        }
    }
}

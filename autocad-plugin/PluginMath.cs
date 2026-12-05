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

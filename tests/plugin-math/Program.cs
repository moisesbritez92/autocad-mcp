using AutoCAD.MCP.Plugin;

// Minimal dependency-free test runner for autocad-plugin/PluginMath.cs.
int failures = 0, passed = 0;

void Check(bool condition, string name)
{
    if (condition) { passed++; }
    else { failures++; Console.WriteLine($"FAIL: {name}"); }
}

void Throws<T>(Action action, string name, string? messageContains = null) where T : Exception
{
    try { action(); failures++; Console.WriteLine($"FAIL (no exception): {name}"); }
    catch (T ex)
    {
        if (messageContains != null && !ex.Message.Contains(messageContains))
        { failures++; Console.WriteLine($"FAIL (message '{ex.Message}'): {name}"); }
        else passed++;
    }
    catch (Exception ex) { failures++; Console.WriteLine($"FAIL (got {ex.GetType().Name}: {ex.Message}): {name}"); }
}

bool Near(double a, double b, double tol = 1e-9) => Math.Abs(a - b) <= tol;

Dictionary<string, object> Args(params (string k, object v)[] kv) => kv.ToDictionary(p => p.k, p => p.v);

// ── Real UTM terrain that exposed the bug (21S, metres) ───────────────────────
var P = new (double x, double y)[]
{
    (557367.858, 7186887.924), // P1
    (557421.769, 7186941.493), // P2
    (557413.993, 7186950.632), // P3
    (557352.460, 7186899.392), // P4
};
var expectedDms = new[] { "98°30'17\"", "94°25'29\"", "90°36'29\"", "76°27'46\"" };
double cx = P.Average(p => p.x), cy = P.Average(p => p.y); // centroid: inside this convex polygon

// ── 1. Angular dimension argument mapping ──────────────────────────────────────
for (int i = 0; i < 4; i++)
{
    var c = P[i]; var prev = P[(i + 3) % 4]; var next = P[(i + 1) % 4];
    // Arc point 3 m from the vertex towards the centroid → interior angle.
    double dx = cx - c.x, dy = cy - c.y, len = Math.Sqrt(dx * dx + dy * dy);
    var arc = (x: c.x + 3 * dx / len, y: c.y + 3 * dy / len);

    var a = AngleMath.ResolveAngularArgs(Args(
        ("centerX", c.x), ("centerY", c.y), ("pt1X", prev.x), ("pt1Y", prev.y),
        ("pt2X", next.x), ("pt2Y", next.y), ("arcX", arc.x), ("arcY", arc.y)));

    Check(Near(a.CenterX, c.x) && Near(a.CenterY, c.y), $"P{i + 1}: center mapped");
    Check(Near(a.X1, prev.x) && Near(a.Y1, prev.y) && Near(a.X2, next.x) && Near(a.Y2, next.y), $"P{i + 1}: pt1/pt2 mapped (not 0)");
    Check(Near(a.ArcX, arc.x) && Near(a.ArcY, arc.y) && !a.ArcFromOffset, $"P{i + 1}: arcX/arcY used as given");

    double measured = AngleMath.MeasuredAngle(a.CenterX, a.CenterY, a.X1, a.Y1, a.X2, a.Y2, a.ArcX, a.ArcY);
    Check(AngleMath.ToDms(measured) == expectedDms[i], $"P{i + 1}: interior angle {AngleMath.ToDms(measured)} == {expectedDms[i]}");
}
// Interior angles of a quadrilateral add up to 360°
{
    double sum = 0;
    for (int i = 0; i < 4; i++)
    {
        var c = P[i]; var prev = P[(i + 3) % 4]; var next = P[(i + 1) % 4];
        sum += AngleMath.MeasuredAngle(c.x, c.y, prev.x, prev.y, next.x, next.y, cx, cy);
    }
    Check(Near(sum, 2 * Math.PI, 1e-9), "interior angles sum to 360°");
}

// Arc point on the other side measures the reflex angle
{
    var c = P[0];
    double reflex = AngleMath.MeasuredAngle(c.x, c.y, P[3].x, P[3].y, P[1].x, P[1].y, 2 * c.x - cx, 2 * c.y - cy);
    Check(Near(reflex, 2 * Math.PI - AngleMath.MeasuredAngle(c.x, c.y, P[3].x, P[3].y, P[1].x, P[1].y, cx, cy)), "outside arc point → reflex angle");
}

// String numbers parse with invariant culture regardless of the OS locale
{
    var a = AngleMath.ResolveAngularArgs(Args(("centerX", "557367.858"), ("centerY", 7186887.924),
        ("pt1X", 557352.460), ("pt1Y", 7186899.392), ("pt2X", 557421.769), ("pt2Y", 7186941.493),
        ("arcX", 557370.0), ("arcY", 7186891.0)));
    Check(Near(a.CenterX, 557367.858), "string number parsed with invariant culture");
}

// Legacy keys (x1,y1,x2,y2,offset) still work; arc point on the bisector of the smaller angle
{
    var a = AngleMath.ResolveAngularArgs(Args(("centerX", 0.0), ("centerY", 0.0),
        ("x1", 1.0), ("y1", 0.0), ("x2", 0.0), ("y2", 1.0), ("offset", 2.0)));
    Check(a.UsedLegacyKeys && a.ArcFromOffset, "legacy keys flagged");
    Check(Near(a.ArcX, Math.Sqrt(2)) && Near(a.ArcY, Math.Sqrt(2)), "legacy offset → bisector point at 45°");
}

// Bisector across ±180°: rays at 170° and -170° → bisector must point to 180°, not 0°
{
    double r170 = 170 * Math.PI / 180;
    var (bx, by) = AngleMath.SmallerAngleBisectorPoint(0, 0, Math.Cos(r170), Math.Sin(r170), Math.Cos(-r170), Math.Sin(-r170), 1);
    Check(Near(bx, -1, 1e-12) && Near(by, 0, 1e-12), $"bisector across ±180° points to 180° (got {bx:F3},{by:F3})");
    // and the old formula would have given (1,0):
    double oldMid = (r170 + -r170) / 2;
    Check(Near(Math.Cos(oldMid), 1), "old midpoint formula was wrong across ±180° (regression guard)");
}

// Missing required parameters → clear error, never 0
Throws<ToolArgumentException>(() => AngleMath.ResolveAngularArgs(Args(("centerY", 1.0), ("pt1X", 1.0), ("pt1Y", 1.0), ("pt2X", 2.0), ("pt2Y", 2.0), ("arcX", 1.0), ("arcY", 2.0))),
    "missing centerX throws", "centerX");
Throws<ToolArgumentException>(() => AngleMath.ResolveAngularArgs(Args(("centerX", 0.0), ("centerY", 0.0), ("pt1X", 1.0), ("pt1Y", 0.0), ("pt2Y", 1.0), ("arcX", 1.0), ("arcY", 1.0))),
    "missing pt2X throws", "pt2X");
Throws<ToolArgumentException>(() => AngleMath.ResolveAngularArgs(Args(("centerX", 0.0), ("centerY", 0.0), ("pt1X", 1.0), ("pt1Y", 0.0), ("pt2X", 0.0), ("pt2Y", 1.0))),
    "missing arcX/arcY (new keys, no offset) throws", "arcX");
Throws<ToolArgumentException>(() => AngleMath.ResolveAngularArgs(Args(("centerX", 0.0), ("centerY", 0.0), ("pt1X", 1.0), ("pt1Y", 0.0), ("pt2X", 0.0), ("pt2Y", 1.0), ("arcX", 1.0))),
    "arcX without arcY throws", "together");
Throws<ToolArgumentException>(() => AngleMath.ResolveAngularArgs(Args(("centerX", "abc"), ("centerY", 0.0), ("pt1X", 1.0), ("pt1Y", 0.0), ("pt2X", 0.0), ("pt2Y", 1.0), ("arcX", 1.0), ("arcY", 1.0))),
    "non-numeric value throws", "number");
Throws<ToolArgumentException>(() => AngleMath.ResolveAngularArgs(Args(("centerX", 0.0), ("centerY", 0.0), ("pt1X", 0.0), ("pt1Y", 0.0), ("pt2X", 0.0), ("pt2Y", 1.0), ("arcX", 1.0), ("arcY", 1.0))),
    "pt1 equal to center throws");
Throws<ToolArgumentException>(() => ArgReader.RequireDouble(Args(("x", "")), "x"), "empty string counts as missing");

// ── 2. Extents accumulation ───────────────────────────────────────────────────
{
    var acc = new ExtentsAccumulator();
    Check(!acc.HasValue, "empty drawing → no extents");

    acc.Add(P.Min(p => p.x), P.Min(p => p.y), P.Max(p => p.x), P.Max(p => p.y)); // the terrain polyline
    acc.TryAdd(() => throw new InvalidOperationException("eNullExtents"));         // e.g. empty text
    acc.Add(double.NaN, 0, 1, 1);                                                   // invalid box ignored
    acc.TryAdd(() => (557360.0, 7186900.0, 557365.0, 7186905.0));                   // entity inside

    Check(acc.HasValue, "extents present");
    Check(acc.Included == 2 && acc.Skipped == 2, $"2 included / 2 skipped (got {acc.Included}/{acc.Skipped})");
    Check(Near(acc.MinX, 557352.460) && Near(acc.MinY, 7186887.924) &&
          Near(acc.MaxX, 557421.769) && Near(acc.MaxY, 7186950.632), "extents equal the terrain bbox (no stale (0,0) corner)");
    Check(acc.MaxX - acc.MinX < 100 && acc.MaxY - acc.MinY < 100, "extents stay within metres of the polygon");
}
{
    // A dimension that used to be anchored at (0,0) would blow the box up to millions of metres:
    var acc = new ExtentsAccumulator();
    acc.Add(557352.460, 7186887.924, 557421.769, 7186950.632);
    acc.Add(-1, -479, 10, 10);
    Check(acc.MaxY - acc.MinY > 7_000_000, "sanity: a (0,0) entity is detected as a huge box");
}

// ── 6. Command tokenizer for run_command wait=true ─────────────────────────────
{
    var t = CommandTokenizer.Tokenize("-PLOT Y Model \"DWG To PDF.pc3\" \"ISO full bleed A3 (420.00 x 297.00 MM)\" M L \"\" Y");
    Check(t.Count == 9, $"tokenizer count 9 (got {t.Count})");
    Check(t[3] == "DWG To PDF.pc3" && t[4] == "ISO full bleed A3 (420.00 x 297.00 MM)", "quoted inputs kept whole");
    Check(t[7] == "", "\"\" is an empty input (Enter)");
    Throws<ToolArgumentException>(() => CommandTokenizer.Tokenize("ZOOM \"E"), "unbalanced quote throws");
}

Console.WriteLine($"{passed} passed, {failures} failed");
return failures == 0 ? 0 : 1;

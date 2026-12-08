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

// ── 7. Viewport scales ─────────────────────────────────────────────────────────
{
    var (n, d) = ScaleMath.Parse("1:500");
    Check(n == 1 && d == 500, "parse 1:500");
    Check(ScaleMath.Parse(" 1/250 ").den == 250, "parse 1/250");
    Check(ScaleMath.Parse("2:1").num == 2, "parse 2:1");
    Throws<ToolArgumentException>(() => ScaleMath.Parse("500"), "bare number rejected");
    Throws<ToolArgumentException>(() => ScaleMath.Parse("1:0"), "zero denominator rejected");
    Throws<ToolArgumentException>(() => ScaleMath.Parse("a:b"), "text rejected");

    // 1:500 in metres → 2 mm of paper per metre; the UTM polygon (69.31 x 62.71 m) → 138.62 x 125.42 mm,
    // the "Effective plotting area" accoreconsole reported for the same plot.
    double cs = ScaleMath.CustomScale(1, 500, ScaleMath.MmPerUnit("m"));
    Check(Near(cs, 2), "1:500 in metres → CustomScale 2");
    Check(Near(ScaleMath.CustomScale(1, 50, ScaleMath.MmPerUnit("mm")), 0.02), "1:50 in mm → 0.02");
    Check(Near(ScaleMath.CustomScale(1, 100, ScaleMath.MmPerUnit("cm")), 0.1), "1:100 in cm → 0.1");
    Check(ScaleMath.Format(2, 1000) == "1:500", $"format 1:500 (got {ScaleMath.Format(2, 1000)})");
    Check(ScaleMath.Format(0.02, 1) == "1:50", "format 1:50 in mm");
    Check(ScaleMath.Format(2, 1) == "2:1", "format 2:1");
    Check(ScaleMath.Format(1000.0 / 333.3333333, 1000) == "1:333.3", $"format keeps 4 significant digits (got {ScaleMath.Format(1000.0 / 333.3333333, 1000)})");
    Check(ScaleMath.UnitsFromInsunits(6) == "m" && ScaleMath.UnitsFromInsunits(4) == "mm" && ScaleMath.UnitsFromInsunits(0) == null, "INSUNITS mapping");
    Throws<ToolArgumentException>(() => ScaleMath.MmPerUnit("yards"), "unknown units rejected");

    // auto: the polygon in a 400 x 277 mm viewport → 1:250 (277 mm / 62.71 m = 4.4 mm per m → 1:227 needed, next standard up)
    double den = ScaleMath.ChooseStandard(69.31, 62.71, 400, 277, 1000);
    Check(den == 250, $"auto scale picks 1:250 (got 1:{den})");
    Check(ScaleMath.ChooseStandard(69.31, 62.71, 138.62, 125.42, 1000) == 500, "exact fit at 1:500 is accepted");
    Throws<ToolArgumentException>(() => ScaleMath.ChooseStandard(1e9, 1e9, 10, 10, 1000), "too big for any scale");
}

// ── 8. Sheet geometry ──────────────────────────────────────────────────────────
{
    Check(SheetMath.RotationFor(420, 297, landscape: true) == 0, "A3 media landscape → 0°");
    Check(SheetMath.RotationFor(420, 297, landscape: false) == 90, "A3 media portrait → 90°");
    Check(SheetMath.RotationFor(210, 297, landscape: true) == 90, "A4 media (portrait) landscape → 90°");
    Check(SheetMath.RotationFor(210, 297, landscape: false) == 0, "A4 media portrait → 0°");

    // A4 with DWG To PDF margins: accoreconsole reported a 200 x 263 mm printable area in portrait.
    var (pw, ph) = SheetMath.PrintableSize(210, 297, 5, 17, 5, 17, 0);
    Check(Near(pw, 200) && Near(ph, 263), "A4 portrait printable 200 x 263");
    var (lw, lh) = SheetMath.PrintableSize(210, 297, 5, 17, 5, 17, 90);
    Check(Near(lw, 263) && Near(lh, 200), "A4 rotated 90° → 263 x 200");

    // size from the model area, centred in the printable area
    var (x, y, w, h) = SheetMath.PlaceViewport(null, null, null, null, 69.31, 62.71, 2, 420, 297);
    Check(Near(w, 138.62) && Near(h, 125.42), "viewport size = model area x scale");
    Check(Near(x, (420 - 138.62) / 2) && Near(y, (297 - 125.42) / 2), "viewport centred");
    var p2 = SheetMath.PlaceViewport(20, 30, 100, 80, null, null, 2, 420, 297);
    Check(p2 == (20, 30, 100, 80), "explicit placement kept");
    Throws<ToolArgumentException>(() => SheetMath.PlaceViewport(null, null, null, null, null, null, 2, 420, 297), "no size and no model area");
    Throws<ToolArgumentException>(() => SheetMath.PlaceViewport(10, null, 50, 50, null, null, 2, 420, 297), "paperX without paperY");
    Check(SheetMath.OutsidePrintable(300, 10, 200, 100, 420, 297), "viewport past the right edge is detected");
    Check(!SheetMath.OutsidePrintable(0, 0, 420, 297, 420, 297), "viewport filling the sheet is inside");
}

// ── 9. Survey: bearings, distances, interior angles, labels ───────────────────
{
    Check(Near(SurveyMath.Azimuth(0, 0, 0, 1), 0) && Near(SurveyMath.Azimuth(0, 0, 1, 0), 90)
          && Near(SurveyMath.Azimuth(0, 0, 0, -1), 180) && Near(SurveyMath.Azimuth(0, 0, -1, 0), 270), "azimuth cardinal directions");
    Check(Near(SurveyMath.Azimuth(0, 0, 1, 1), 45) && Near(SurveyMath.Azimuth(0, 0, -1, 1), 315), "azimuth diagonals");
    Check(SurveyMath.FormatBearing(45) == "N 45°00'00\" E", $"NE bearing ({SurveyMath.FormatBearing(45)})");
    Check(SurveyMath.FormatBearing(135) == "S 45°00'00\" E", "SE bearing");
    Check(SurveyMath.FormatBearing(225) == "S 45°00'00\" O", "SO bearing (Spanish west)");
    Check(SurveyMath.FormatBearing(315, west: "W") == "N 45°00'00\" W", "NW bearing with W");
    Check(SurveyMath.FormatDms(10.999999) == "11°00'00\"", $"seconds carry into degrees ({SurveyMath.FormatDms(10.999999)})");
    Check(SurveyMath.FormatDms(45.2083333, 1) == "45°12'30,0\"", $"decimal seconds with comma ({SurveyMath.FormatDms(45.2083333, 1)})");
    Check(SurveyMath.FormatNumber(76.004, 2, ",") == "76,00" && SurveyMath.FormatNumber(557367.858, 3, ".") == "557367.858", "number format");
    Throws<ToolArgumentException>(() => SurveyMath.FormatDms(1, 9), "secondsDecimals range");

    // The UTM terrain (P1..P4): sides and interior angles must match the angular dimensions
    // verified in AutoCAD (98°30'17", 94°25'29", 90°36'29", 76°27'46").
    var poly = P.Select(p => (p.x, p.y)).ToList();
    double sa = SurveyMath.SignedArea(poly);
    Check(sa > 0, "terrain vertices are counter-clockwise");
    double shoelace = 0;
    for (int i = 0; i < 4; i++) { var a = P[i]; var b = P[(i + 1) % 4]; shoelace += a.x * b.y - b.x * a.y; }
    Check(Near(sa, shoelace / 2, 1e-3), $"signed area matches the plain shoelace ({sa:F3})");
    for (int i = 0; i < 4; i++)
    {
        double ang = SurveyMath.InteriorAngle(poly[(i + 3) % 4], poly[i], poly[(i + 1) % 4], counterClockwise: true);
        string dms = SurveyMath.FormatDms(ang, 0, ",");
        Check(dms == expectedDms[i], $"P{i + 1} interior angle {dms} == {expectedDms[i]}");
    }
    // Same polygon traversed clockwise gives the same interior angles.
    var rev = Enumerable.Reverse(poly).ToList();
    Check(SurveyMath.SignedArea(rev) < 0, "reversed polygon is clockwise");
    double revSum = 0;
    for (int i = 0; i < 4; i++) revSum += SurveyMath.InteriorAngle(rev[(i + 3) % 4], rev[i], rev[(i + 1) % 4], counterClockwise: false);
    Check(Near(revSum, 360, 1e-9), "clockwise interior angles sum to 360°");
    // Reflex vertex: L-shaped polygon (CCW) has a 270° corner at (1,1).
    var L = new List<(double x, double y)> { (0, 0), (2, 0), (2, 1), (1, 1), (1, 2), (0, 2) };
    Check(Near(SurveyMath.InteriorAngle(L[2], L[3], L[4], true), 270), "reflex interior angle 270°");
    var outv = SurveyMath.VertexOutward(L[2], L[3], L[4], true);
    Check(outv.x > 0 && outv.y > 0, $"outward direction of the reflex corner points to (+,+) ({outv.x:F2},{outv.y:F2})");
    var outc = SurveyMath.VertexOutward(L[5], L[0], L[1], true);
    Check(outc.x < 0 && outc.y < 0, "outward direction of the convex corner (0,0) points to (-,-)");

    // Side labels of a CCW square: the bottom side's outside is below, text unrotated
    var (o, ins, rot) = SurveyMath.SideLabel(0, 0, 10, 0, true, 1);
    Check(Near(o.x, 5) && Near(o.y, -1) && Near(ins.y, 1) && Near(rot, 0), "bottom side: outside below");
    var (o2, _, rot2) = SurveyMath.SideLabel(10, 10, 0, 10, true, 1);
    Check(Near(o2.y, 11) && Near(rot2, 0), $"top side (drawn right→left): outside above, text kept readable (rot {rot2})");
    var (_, _, rot3) = SurveyMath.SideLabel(0, 10, 0, 0, true, 1);
    Check(Near(rot3, 90), $"vertical side text rotation 90 (got {rot3})");

    var names = SurveyMath.VertexNames(3, null, "V", 0);
    Check(names.SequenceEqual(new[] { "V0", "V1", "V2" }), "vertex names from prefix");
    Throws<ToolArgumentException>(() => SurveyMath.VertexNames(3, new[] { "A", "B" }), "vertexNames count mismatch");
}

Console.WriteLine($"{passed} passed, {failures} failed");
return failures == 0 ? 0 : 1;

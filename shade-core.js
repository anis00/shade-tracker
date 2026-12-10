/*
 * Shade core: sun position -> 2D shadow polygons cast by extruded buildings.
 * Pure functions, no map library dependency (works with Mapbox GL JS or MapLibre).
 * Requires SunCalc 1.9 (azimuth in radians from south, clockwise to west)
 * and polygon-clipping (union).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ShadeCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var R = 6378137;
  var DEG = Math.PI / 180;
  var MAX_SHADOW_M = 1500; // cap very long shadows at sunrise / sunset

  /** Sun azimuth (deg from north, clockwise) and altitude (deg). */
  function sunPosition(SunCalc, date, lat, lng) {
    var p = SunCalc.getPosition(date, lat, lng);
    var azNorth = (p.azimuth / DEG + 180 + 360) % 360; // where the sun is
    return { azimuth: azNorth, altitude: p.altitude / DEG };
  }

  /** Shadow vector in metres (dx east, dy north) for a 1 m tall object. */
  function shadowVector(sun) {
    if (sun.altitude <= 0.5) return null;
    var len = 1 / Math.tan(sun.altitude * DEG);
    var bearing = (sun.azimuth + 180) * DEG; // shadow points away from the sun
    return { dx: len * Math.sin(bearing), dy: len * Math.cos(bearing) };
  }

  function makeProjector(lat0, lng0) {
    var kx = R * Math.cos(lat0 * DEG) * DEG;
    var ky = R * DEG;
    return {
      fwd: function (c) { return [(c[0] - lng0) * kx, (c[1] - lat0) * ky]; },
      inv: function (p) { return [lng0 + p[0] / kx, lat0 + p[1] / ky]; }
    };
  }

  // Andrew's monotone chain convex hull
  function hull(pts) {
    pts = pts.slice().sort(function (a, b) { return a[0] - b[0] || a[1] - b[1]; });
    if (pts.length < 3) return pts;
    function cross(o, a, b) { return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]); }
    var lower = [], upper = [], i;
    for (i = 0; i < pts.length; i++) {
      while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], pts[i]) <= 0) lower.pop();
      lower.push(pts[i]);
    }
    for (i = pts.length - 1; i >= 0; i--) {
      while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], pts[i]) <= 0) upper.pop();
      upper.push(pts[i]);
    }
    upper.pop(); lower.pop();
    return lower.concat(upper);
  }

  /**
   * Exact-ish shadow of a vertical prism: union of the footprint, the shifted roof
   * outline and every swept wall. Uses per-edge quads when the footprint is concave,
   * a single convex hull when it is convex (much faster, identical result).
   */
  function prismShadow(ring, top, base, v) {
    var h = Math.max(0, top - base);
    if (h < 0.5) return [];
    var len = Math.hypot(v.dx, v.dy) * h;
    var scale = len > MAX_SHADOW_M ? MAX_SHADOW_M / len : 1;
    var ox = v.dx * h * scale, oy = v.dy * h * scale;
    // a raised part (min_height > 0) casts a shadow starting at base/tan(alt)
    var bx = v.dx * base * scale, by = v.dy * base * scale;
    var lowRing = ring.map(function (p) { return [p[0] + bx, p[1] + by]; });
    var highRing = ring.map(function (p) { return [p[0] + bx + ox, p[1] + by + oy]; });
    if (isConvex(ring)) {
      var hl = hull(lowRing.concat(highRing));
      return hl.length >= 3 ? [[close(hl)]] : [];
    }
    var polys = [[close(lowRing)], [close(highRing)]];
    for (var i = 0; i < ring.length - 1; i++) {
      var q = hull([lowRing[i], lowRing[i + 1], highRing[i + 1], highRing[i]]);
      if (q.length >= 3) polys.push([close(q)]);
    }
    return polys;
  }

  function isConvex(ring) {
    var n = ring.length - 1, sign = 0;
    if (n < 3) return true;
    for (var i = 0; i < n; i++) {
      var a = ring[i], b = ring[(i + 1) % n], c = ring[(i + 2) % n];
      var z = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
      if (Math.abs(z) < 1e-9) continue;
      var s = z > 0 ? 1 : -1;
      if (sign === 0) sign = s; else if (s !== sign) return false;
    }
    return true;
  }

  function close(r) {
    var a = r[0], b = r[r.length - 1];
    return (a[0] === b[0] && a[1] === b[1]) ? r : r.concat([a]);
  }

  /**
   * buildings: [{rings: [[ [lng,lat], ... ]], height, minHeight}]
   * Returns { shade: GeoJSON MultiPolygon feature collection, stats }.
   */
  function computeShade(buildings, sun, center, polygonClipping) {
    var v = shadowVector(sun);
    if (!v) return { night: true, features: [] };
    var proj = makeProjector(center[1], center[0]);
    var parts = [], footprints = [];
    for (var i = 0; i < buildings.length; i++) {
      var b = buildings[i];
      for (var j = 0; j < b.rings.length; j++) {
        var ring = b.rings[j].map(proj.fwd);
        if (!(b.minHeight > 0)) footprints.push([close(ring)]);
        var p = prismShadow(ring, b.height, b.minHeight || 0, v);
        for (var k = 0; k < p.length; k++) parts.push(p[k]);
      }
    }
    if (!parts.length) return { night: false, features: [] };
    var merged = unionInBatches(parts, polygonClipping);
    // keep only the shade that falls on open ground (not under building footprints)
    if (footprints.length) {
      try { merged = polygonClipping.difference(merged, unionInBatches(footprints, polygonClipping)); }
      catch (e) { /* invalid footprint geometry: keep the un-trimmed shade */ }
    }
    var features = merged.map(function (poly) {
      return {
        type: 'Feature', properties: {},
        geometry: { type: 'Polygon', coordinates: poly.map(function (r) { return r.map(proj.inv); }) }
      };
    });
    return { night: false, features: features, projector: proj, polysM: merged };
  }

  // divide and conquer union keeps polygon-clipping fast on hundreds of parts
  function unionInBatches(parts, pc) {
    var layer = parts.map(function (p) { return [p]; }); // each as MultiPolygon
    while (layer.length > 1) {
      var next = [];
      for (var i = 0; i < layer.length; i += 16) {
        var chunk = layer.slice(i, i + 16);
        next.push(chunk.length === 1 ? chunk[0] : pc.union.apply(null, chunk));
      }
      layer = next;
    }
    return layer[0] || [];
  }

  /** Nearest shaded point to p (metres, same projector). */
  function nearestShade(polysM, p) {
    var best = null;
    for (var i = 0; i < polysM.length; i++) {
      if (pointInPoly(p, polysM[i])) return { inside: true, point: p, dist: 0 };
      var outer = polysM[i][0];
      for (var j = 0; j < outer.length - 1; j++) {
        var q = closestOnSeg(p, outer[j], outer[j + 1]);
        var d = Math.hypot(q[0] - p[0], q[1] - p[1]);
        if (!best || d < best.dist) best = { inside: false, point: q, dist: d };
      }
    }
    return best;
  }

  function pointInPoly(p, poly) {
    var inside = false;
    for (var r = 0; r < poly.length; r++) {
      var ring = poly[r], c = false;
      for (var i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        var xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
        if (((yi > p[1]) !== (yj > p[1])) && (p[0] < (xj - xi) * (p[1] - yi) / (yj - yi) + xi)) c = !c;
      }
      if (r === 0) inside = c; else if (c) return false; // inside a hole
    }
    return inside;
  }

  function closestOnSeg(p, a, b) {
    var dx = b[0] - a[0], dy = b[1] - a[1];
    var t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1);
    t = Math.max(0, Math.min(1, t));
    return [a[0] + t * dx, a[1] + t * dy];
  }

  /** Convert a wall-clock time in an IANA zone to a UTC Date. */
  function zonedDate(y, m, d, hh, mm, tz) {
    var guess = Date.UTC(y, m - 1, d, hh, mm);
    for (var i = 0; i < 2; i++) {
      var parts = new Intl.DateTimeFormat('en-US', {
        timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit'
      }).formatToParts(new Date(guess));
      var o = {};
      parts.forEach(function (x) { o[x.type] = +x.value; });
      var asUtc = Date.UTC(o.year, o.month - 1, o.day, o.hour % 24, o.minute);
      guess += Date.UTC(y, m - 1, d, hh, mm) - asUtc;
    }
    return new Date(guess);
  }

  return {
    sunPosition: sunPosition, shadowVector: shadowVector, computeShade: computeShade,
    nearestShade: nearestShade, makeProjector: makeProjector, zonedDate: zonedDate,
    _prismShadow: prismShadow, _isConvex: isConvex
  };
});

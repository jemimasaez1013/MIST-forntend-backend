/**
 * js/enc/s57Reader.js
 * Reads an IHO S-57 ENC cell (the ".000" base file, e.g. a free official NOAA ENC) and turns it into
 * a MIST chart: a GeoJSON FeatureCollection using the S-57 object class names MIST already draws
 * and checks routes against (DEPARE, DEPCNT, SOUNDG, LNDARE, WRECKS, UWTROC, OBSTRN, TSSLPT,
 * TSEZNE, PRCARE, LIGHT, buoys and beacons).
 *
 * Runs in the browser and in Node (no dependencies). Only the base edition is read: update files
 * (.001, .002, …) are not applied, and the chart's name says which edition it is.
 *
 * Format notes (IHO S-57 3.1, ISO/IEC 8211):
 *  - A file is a DDR (data descriptive record) followed by data records. Every record has a
 *    24-byte leader, a directory (tag, length, position) and a field area.
 *  - The DDR says, per field tag, the subfield names ("RCNM!RCID…", "*" = repeating) and their
 *    binary formats ("(b11,b14,…)": b1n unsigned / b2n signed n-byte little-endian integers,
 *    A/I/R text, B(n) n-bit strings).
 *  - Vector records (VRID) hold nodes (110 isolated, 120 connected) and edges (130). Feature
 *    records (FRID) hold the object class (OBJL), attributes (ATTF) and pointers to their
 *    geometry (FSPT). Coordinates are integers divided by COMF (depths by SOMF) from DSPM.
 */

import { listZipEntries, readZipEntry } from "./zipReader.js";

const FT = 0x1e; // field terminator
const UT = 0x1f; // unit (subfield) terminator

// S-57 object class codes MIST uses (IHO S-57 Appendix A, Chapter 1)
const OBJECT_CLASSES = {
  5: "BCNCAR", 6: "BCNISD", 7: "BCNLAT", 8: "BCNSAW", 9: "BCNSPP",
  14: "BOYCAR", 15: "BOYINB", 16: "BOYISD", 17: "BOYLAT", 18: "BOYSAW", 19: "BOYSPP",
  42: "DEPARE", 43: "DEPCNT", 46: "DRGARE", 71: "LNDARE", 75: "LIGHTS", 86: "OBSTRN",
  91: "PILBOP", 96: "PRCARE", 129: "SOUNDG", 148: "TSSLPT", 150: "TSEZNE", 153: "UWTROC",
  159: "WRECKS",
};

// S-57 attribute codes MIST keeps (IHO S-57 Appendix A, Chapter 2)
const ATTRIBUTES = {
  42: "CATOBS", 71: "CATWRK", 75: "COLOUR", 87: "DRVAL1", 88: "DRVAL2", 102: "INFORM",
  107: "LITCHR", 116: "OBJNAM", 117: "ORIENT", 141: "SIGGRP", 142: "SIGPER", 172: "TRAFIC",
  174: "VALDCO", 179: "VALSOU", 187: "WATLEV",
};
const NUMERIC_ATTRIBUTES = new Set(["DRVAL1", "DRVAL2", "ORIENT", "SIGPER", "VALDCO", "VALSOU"]);

// How MIST names a few classes (its chart data uses LIGHT, not LIGHTS)
const MIST_CLASS = { LIGHTS: "LIGHT" };
// Dangers MIST checks as points (an area or line danger is reduced to a point on it)
const POINT_ONLY = new Set(["WRECKS", "UWTROC", "OBSTRN", "LIGHT", "BOYCAR", "BOYINB", "BOYISD", "BOYLAT",
  "BOYSAW", "BOYSPP", "BCNCAR", "BCNISD", "BCNLAT", "BCNSAW", "BCNSPP", "PILBOP"]);
// Classes that are only useful as areas
const AREA_ONLY = new Set(["DEPARE", "DRGARE", "LNDARE", "TSSLPT", "TSEZNE", "PRCARE"]);

// ---------------------------------------------------------------------------
// ISO 8211
// ---------------------------------------------------------------------------

const latin1 = (bytes, start, end) => {
  let s = "";
  for (let i = start; i < end; i++) s += String.fromCharCode(bytes[i]);
  return s;
};

function readLeader(bytes, pos) {
  const head = latin1(bytes, pos, pos + 24);
  const recLen = parseInt(head.slice(0, 5), 10);
  if (!Number.isFinite(recLen) || recLen < 24) throw new Error("Not an S-57 file (bad record leader).");
  return {
    recLen,
    leaderId: head[6],
    fieldControlLength: parseInt(head.slice(10, 12), 10) || 0,
    base: parseInt(head.slice(12, 17), 10),
    sizeLen: parseInt(head[20], 10),
    sizePos: parseInt(head[21], 10),
    sizeTag: parseInt(head[23], 10),
  };
}

/** [{ tag, start, end }] for each field of the record starting at `pos` (end excludes the terminator). */
function readDirectory(bytes, pos, leader) {
  const fields = [];
  const entry = leader.sizeTag + leader.sizeLen + leader.sizePos;
  let p = pos + 24;
  while (bytes[p] !== FT && p < pos + leader.base) {
    const e = latin1(bytes, p, p + entry);
    const tag = e.slice(0, leader.sizeTag);
    const len = parseInt(e.slice(leader.sizeTag, leader.sizeTag + leader.sizeLen), 10);
    const at = parseInt(e.slice(leader.sizeTag + leader.sizeLen), 10);
    const start = pos + leader.base + at;
    fields.push({ tag, start, end: start + len - 1 });
    p += entry;
  }
  return fields;
}

/** "(b11,2b24,A(3),B(40),A)" → [{type, width}], repeats expanded. */
function parseFormats(text) {
  let s = text.trim();
  if (s.startsWith("(") && s.endsWith(")")) s = s.slice(1, -1);
  const parts = [];
  let depth = 0;
  let cur = "";
  for (const ch of s) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) {
      parts.push(cur);
      cur = "";
    } else cur += ch;
  }
  if (cur) parts.push(cur);
  const out = [];
  for (const raw of parts) {
    const m = /^(\d*)(.*)$/.exec(raw.trim());
    const count = m[1] ? parseInt(m[1], 10) : 1;
    const body = m[2];
    const items = body.startsWith("(") ? parseFormats(body) : [parseFormat(body)];
    for (let i = 0; i < count; i++) out.push(...items);
  }
  return out;
}

function parseFormat(f) {
  if (/^b[12]\d$/.test(f)) return { type: f[1] === "1" ? "u" : "s", width: parseInt(f[2], 10) };
  const m = /^([AIRB])(?:\((\d+)\))?$/.exec(f);
  if (!m) throw new Error(`Unsupported S-57 subfield format "${f}".`);
  if (m[1] === "B") return { type: "B", width: parseInt(m[2], 10) / 8 };
  return { type: m[1], width: m[2] ? parseInt(m[2], 10) : 0 };
}

function readDDR(bytes) {
  const leader = readLeader(bytes, 0);
  if (leader.leaderId !== "L") throw new Error("Not an S-57 file (no data descriptive record).");
  const defs = {};
  for (const f of readDirectory(bytes, 0, leader)) {
    if (f.tag === "0000" || f.tag === "0001") continue;
    const text = latin1(bytes, f.start + leader.fieldControlLength, f.end);
    const [, descriptor = "", formats = ""] = text.split(String.fromCharCode(UT));
    const repeating = descriptor.startsWith("*");
    const names = descriptor.replace(/^\*/, "").split("!").filter(Boolean);
    defs[f.tag] = { names, repeating, formats: formats ? parseFormats(formats) : [] };
  }
  return { defs, next: leader.recLen };
}

function readSubfield(bytes, p, fmt) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  switch (fmt.type) {
    case "u":
      return [fmt.width === 1 ? dv.getUint8(p) : fmt.width === 2 ? dv.getUint16(p, true) : dv.getUint32(p, true), p + fmt.width];
    case "s":
      return [fmt.width === 1 ? dv.getInt8(p) : fmt.width === 2 ? dv.getInt16(p, true) : dv.getInt32(p, true), p + fmt.width];
    case "B":
      return [bytes.subarray(p, p + fmt.width), p + fmt.width];
    default: {
      if (fmt.width) return [latin1(bytes, p, p + fmt.width), p + fmt.width];
      let e = p;
      while (e < bytes.length && bytes[e] !== UT && bytes[e] !== FT) e++;
      return [latin1(bytes, p, e), bytes[e] === UT ? e + 1 : e];
    }
  }
}

/** One field's data: an object (or, for repeating fields, an array of objects). */
function readField(bytes, field, def) {
  if (!def || !def.formats.length) return null;
  let p = field.start;
  const readGroup = () => {
    const o = {};
    for (let i = 0; i < def.names.length; i++) {
      const [v, np] = readSubfield(bytes, p, def.formats[i % def.formats.length]);
      o[def.names[i]] = v;
      p = np;
    }
    return o;
  };
  if (!def.repeating) return readGroup();
  const rows = [];
  while (p < field.end) {
    const before = p;
    rows.push(readGroup());
    if (p === before) break;
  }
  return rows;
}

const nameKey = (name) => {
  // B(40): RCNM (1 byte) + RCID (4 bytes, little-endian)
  const rcnm = name[0];
  const rcid = name[1] | (name[2] << 8) | (name[3] << 16) | (name[4] << 24);
  return `${rcnm}:${rcid >>> 0}`;
};

// ---------------------------------------------------------------------------
// S-57 records → geometry
// ---------------------------------------------------------------------------

/** Parses the whole cell into { dsid, dspm, vectors: Map, features: [] }. */
export function readS57(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const { defs, next } = readDDR(bytes);
  const out = { dsid: null, dspm: null, vectors: new Map(), features: [] };
  let pos = next;
  while (pos + 24 <= bytes.length) {
    const leader = readLeader(bytes, pos);
    const rec = {};
    for (const f of readDirectory(bytes, pos, leader)) {
      if (!defs[f.tag]) continue;
      const v = readField(bytes, f, defs[f.tag]);
      if (v === null) continue;
      if (defs[f.tag].repeating) (rec[f.tag] ||= []).push(...v);
      else rec[f.tag] = v;
    }
    if (rec.DSID) out.dsid = rec.DSID;
    if (rec.DSPM) out.dspm = rec.DSPM;
    if (rec.VRID) out.vectors.set(`${rec.VRID.RCNM}:${rec.VRID.RCID >>> 0}`, rec);
    if (rec.FRID) out.features.push(rec);
    pos += leader.recLen;
  }
  if (!out.dsid) throw new Error("Not an S-57 ENC cell (no dataset identification).");
  return out;
}

function makeGeometryReader(cell) {
  const comf = Number(cell.dspm?.COMF) || 10000000;
  const somf = Number(cell.dspm?.SOMF) || 10;
  const round = (v) => Math.round(v * 1e6) / 1e6;
  const xy = (row) => [round(row.XCOO / comf), round(row.YCOO / comf)];
  const nodeCoord = (key) => {
    const v = cell.vectors.get(key);
    const row = v?.SG2D?.[0] || v?.SG3D?.[0];
    return row ? xy(row) : null;
  };
  const edgeCache = new Map();
  const edgeCoords = (key) => {
    if (edgeCache.has(key)) return edgeCache.get(key);
    const v = cell.vectors.get(key);
    let coords = null;
    if (v) {
      const ptrs = v.VRPT || [];
      const begin = ptrs.find((r) => r.TOPI === 1) || ptrs[0];
      const end = ptrs.find((r) => r.TOPI === 2) || ptrs[1];
      const a = begin ? nodeCoord(nameKey(begin.NAME)) : null;
      const b = end ? nodeCoord(nameKey(end.NAME)) : null;
      coords = [...(a ? [a] : []), ...(v.SG2D || []).map(xy), ...(b ? [b] : [])];
      if (coords.length < 2) coords = null;
    }
    edgeCache.set(key, coords);
    return coords;
  };
  const soundings = (key) =>
    (cell.vectors.get(key)?.SG3D || []).map((r) => ({ coord: xy(r), depth: Math.round((r.VE3D / somf) * 10) / 10 }));
  return { nodeCoord, edgeCoords, soundings };
}

const same = (a, b) => a && b && Math.abs(a[0] - b[0]) < 1e-9 && Math.abs(a[1] - b[1]) < 1e-9;

/** Chains oriented edge pieces into lines (open) or rings (closed). */
function chainPieces(pieces, closeRings) {
  const unused = pieces.filter((p) => p && p.length > 1);
  const out = [];
  while (unused.length) {
    let line = unused.shift().slice();
    let grew = true;
    while (grew && !(closeRings && line.length > 3 && same(line[0], line[line.length - 1]))) {
      grew = false;
      const end = line[line.length - 1];
      let i = unused.findIndex((p) => same(p[0], end));
      if (i >= 0) {
        line = line.concat(unused.splice(i, 1)[0].slice(1));
        grew = true;
        continue;
      }
      i = unused.findIndex((p) => same(p[p.length - 1], end));
      if (i >= 0) {
        line = line.concat(unused.splice(i, 1)[0].slice().reverse().slice(1));
        grew = true;
      }
    }
    if (closeRings && !same(line[0], line[line.length - 1])) line.push(line[0]);
    if (!closeRings || line.length >= 4) out.push(line);
  }
  return out;
}

function ringArea(ring) {
  let a = 0;
  for (let i = 1; i < ring.length; i++) a += (ring[i - 1][0] * ring[i][1]) - (ring[i][0] * ring[i - 1][1]);
  return a / 2;
}

function pointInRing(pt, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function areaGeometry(fspt, geo) {
  const ext = [];
  const int = [];
  for (const row of fspt) {
    const coords = geo.edgeCoords(nameKey(row.NAME));
    if (!coords) continue;
    const piece = row.ORNT === 2 ? coords.slice().reverse() : coords;
    (row.USAG === 2 ? int : ext).push(piece);
  }
  // GeoJSON: exterior rings counter-clockwise, holes clockwise
  const exteriors = chainPieces(ext, true).map((r) => (ringArea(r) < 0 ? r.reverse() : r));
  const holes = chainPieces(int, true).map((r) => (ringArea(r) > 0 ? r.reverse() : r));
  if (!exteriors.length) return null;
  const polys = exteriors.map((r) => [r]);
  for (const h of holes) {
    const owner = polys.find((p) => pointInRing(h[0], p[0])) || polys[0];
    owner.push(h);
  }
  return polys.length === 1 ? { type: "Polygon", coordinates: polys[0] } : { type: "MultiPolygon", coordinates: polys };
}

function lineGeometry(fspt, geo) {
  const pieces = fspt.map((row) => {
    const c = geo.edgeCoords(nameKey(row.NAME));
    return c ? (row.ORNT === 2 ? c.slice().reverse() : c) : null;
  });
  const lines = chainPieces(pieces, false);
  if (!lines.length) return null;
  return lines.length === 1 ? { type: "LineString", coordinates: lines[0] } : { type: "MultiLineString", coordinates: lines };
}

/** A point on an area or line (for dangers MIST checks as points). */
function representativePoint(geometry) {
  if (geometry.type === "Point") return geometry.coordinates;
  const ring = geometry.type === "Polygon" ? geometry.coordinates[0]
    : geometry.type === "MultiPolygon" ? geometry.coordinates[0][0]
      : geometry.type === "LineString" ? geometry.coordinates
        : geometry.coordinates[0];
  if (geometry.type.endsWith("Polygon")) {
    // centroid of the outer ring if it lies inside, else its first vertex
    let x = 0;
    let y = 0;
    for (const c of ring) {
      x += c[0];
      y += c[1];
    }
    const c = [x / ring.length, y / ring.length];
    return pointInRing(c, ring) ? c : ring[0];
  }
  return ring[Math.floor(ring.length / 2)];
}

function attributesOf(rec) {
  const props = {};
  for (const row of rec.ATTF || []) {
    const name = ATTRIBUTES[row.ATTL];
    if (!name || row.ATVL === "" || row.ATVL === undefined) continue;
    const v = String(row.ATVL).trim();
    if (!v) continue;
    props[name] = NUMERIC_ATTRIBUTES.has(name) && Number.isFinite(Number(v)) ? Number(v) : v;
  }
  return props;
}

/**
 * Converts an S-57 cell to a MIST chart.
 * Returns { chart, summary } where chart is a GeoJSON FeatureCollection with `name` and
 * `properties.source`, and summary counts the features by class.
 */
export function s57ToMistChart(input, { fileName = "" } = {}) {
  const cell = readS57(input);
  const geo = makeGeometryReader(cell);
  const features = [];
  const counts = {};
  const add = (cls, geometry, props) => {
    features.push({ type: "Feature", properties: { S57_CLASS: cls, ...props }, geometry });
    counts[cls] = (counts[cls] || 0) + 1;
  };

  for (const rec of cell.features) {
    const frid = rec.FRID;
    if (frid.RUIN === 2) continue; // deleted record
    const s57 = OBJECT_CLASSES[frid.OBJL];
    if (!s57) continue;
    const cls = MIST_CLASS[s57] || s57;
    const props = attributesOf(rec);
    const fspt = rec.FSPT || [];
    if (!fspt.length) continue;

    if (cls === "SOUNDG") {
      for (const row of fspt) {
        for (const s of geo.soundings(nameKey(row.NAME))) add("SOUNDG", { type: "Point", coordinates: s.coord }, { DEPTH: s.depth });
      }
      continue;
    }

    let geometry = null;
    if (frid.PRIM === 1) {
      const c = geo.nodeCoord(nameKey(fspt[0].NAME));
      geometry = c ? { type: "Point", coordinates: c } : null;
    } else if (frid.PRIM === 2) {
      geometry = lineGeometry(fspt, geo);
    } else if (frid.PRIM === 3) {
      geometry = areaGeometry(fspt, geo);
    }
    if (!geometry) continue;
    if (AREA_ONLY.has(cls) && !geometry.type.endsWith("Polygon")) continue;
    if (cls === "DRGARE") {
      // a dredged area is charted water of at least DRVAL1: MIST treats it as a depth area
      add("DEPARE", geometry, { ...props, DREDGED: true });
      continue;
    }
    if (cls === "TSSLPT" && Number.isFinite(props.ORIENT)) {
      // MIST's lane direction field (arrows, Route check, rubric) alongside the S-57 ORIENT
      props.FLOW_DIR = props.ORIENT;
    }
    if (POINT_ONLY.has(cls) && geometry.type !== "Point") {
      geometry = { type: "Point", coordinates: representativePoint(geometry) };
      props.FROM_AREA = true;
    }
    add(cls, geometry, props);
  }

  const dsid = cell.dsid;
  const dsnm = String(dsid.DSNM || fileName || "ENC").replace(/\.000$/i, "");
  const edition = [dsid.EDTN ? `edition ${dsid.EDTN}` : "", dsid.UPDN ? `update ${dsid.UPDN}` : "", dsid.ISDT ? `issued ${dsid.ISDT}` : ""]
    .filter(Boolean)
    .join(", ");
  return {
    chart: {
      type: "FeatureCollection",
      name: `ENC ${dsnm}`,
      properties: {
        name: `ENC ${dsnm}`,
        source: "S-57 ENC",
        cell: dsnm,
        edition: dsid.EDTN || null,
        update: dsid.UPDN || null,
        issueDate: dsid.ISDT || null,
        compilationScale: cell.dspm?.CSCL || null,
        note: `Imported from the S-57 base cell (${edition || "edition unknown"}). Update files (.001 …) are not applied. For training only.`,
      },
      features,
    },
    summary: counts,
  };
}

/** True for a file MIST can import as an ENC: an S-57 base cell (.000) or a zip containing one. */
export function isEncFileName(name = "") {
  return /\.(000|zip)$/i.test(String(name));
}

/**
 * Converts an uploaded ENC file (a .000 cell, or a NOAA .zip with one or more cells) to MIST charts.
 * Returns [{ chart, summary, fileName }], one per cell.
 */
export async function encFileToMistCharts(input, fileName = "") {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (/\.zip$/i.test(fileName)) {
    const cells = listZipEntries(bytes).filter((e) => /\.000$/i.test(e.name));
    if (!cells.length) throw new Error(`"${fileName}" has no S-57 chart cell (.000) inside.`);
    const out = [];
    for (const entry of cells) {
      const cellName = entry.name.split("/").pop();
      const res = s57ToMistChart(await readZipEntry(bytes, entry), { fileName: cellName });
      out.push({ ...res, fileName: cellName });
    }
    return out;
  }
  return [{ ...s57ToMistChart(bytes, { fileName }), fileName }];
}

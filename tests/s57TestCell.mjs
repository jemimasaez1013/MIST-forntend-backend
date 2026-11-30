/**
 * tests/s57TestCell.mjs
 * Builds a tiny S-57 (ISO 8211) ENC cell and a ZIP around it, so the ENC import can be tested
 * without shipping a real chart. The cell has: a 0–10 m depth area (a square of 4 edges, one of
 * them stored the other way round), 2 soundings, a named underwater rock and a traffic lane.
 */

const FT = 0x1e;
const UT = 0x1f;

const ascii = (s) => Array.from(Buffer.from(s, "latin1"));
const pad = (n, w) => String(n).padStart(w, "0");

const u8 = (v) => [v & 0xff];
const u16 = (v) => [v & 0xff, (v >> 8) & 0xff];
const u32 = (v) => [v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >>> 24) & 0xff];
const s32 = (v) => u32(v >>> 0);
const name40 = (rcnm, rcid) => [...u8(rcnm), ...u32(rcid)];

function record(leaderId, fields, fieldControlLength = "  ") {
  // fields: [[tag, bytes[] (without terminator)]]
  const sizeLen = 5;
  const sizePos = 5;
  let dir = [];
  let area = [];
  for (const [tag, data] of fields) {
    const body = [...data, FT];
    dir = dir.concat(ascii(tag + pad(body.length, sizeLen) + pad(area.length, sizePos)));
    area = area.concat(body);
  }
  dir.push(FT);
  const base = 24 + dir.length;
  const total = base + area.length;
  const leader = ascii(`${pad(total, 5)}${leaderId === "L" ? "3" : " "}${leaderId}   ${fieldControlLength}${pad(base, 5)} ! ${sizeLen}${sizePos}04`);
  return [...leader, ...dir, ...area];
}

const FIELD_DEFS = {
  DSID: ["DSNM!EDTN!UPDN!ISDT", "(4A)"],
  DSPM: ["COMF!SOMF!CSCL", "(3b14)"],
  VRID: ["RCNM!RCID!RVER!RUIN", "(b11,b14,b12,b11)"],
  VRPT: ["*NAME!ORNT!USAG!TOPI!MASK", "(B(40),4b11)"],
  SG2D: ["*YCOO!XCOO", "(2b24)"],
  SG3D: ["*YCOO!XCOO!VE3D", "(3b24)"],
  FRID: ["RCNM!RCID!PRIM!GRUP!OBJL!RVER!RUIN", "(b11,b14,2b11,2b12,b11)"],
  ATTF: ["*ATTL!ATVL", "(b12,A)"],
  FSPT: ["*NAME!ORNT!USAG!MASK", "(B(40),3b11)"],
};

function ddr() {
  const fields = [["0000", ascii("0000;&   ")]];
  for (const [tag, [desc, fmt]] of Object.entries(FIELD_DEFS)) {
    fields.push([tag, [...ascii(`1600;&   ${tag}`), UT, ...ascii(desc), UT, ...ascii(fmt)]]);
  }
  return record("L", fields, "09");
}

const COMF = 10000000;
const SOMF = 10;
const coord = (lon, lat) => [...s32(Math.round(lat * COMF)), ...s32(Math.round(lon * COMF))];
const attf = (pairs) => pairs.flatMap(([code, val]) => [...u16(code), ...ascii(String(val)), UT]);

/** The cell's bytes. Square corners: (-5.50, 36.00) (-5.40, 36.00) (-5.40, 36.10) (-5.50, 36.10). */
export function buildTestCell() {
  const recs = [ddr()];
  recs.push(record("D", [["DSID", [...ascii("TEST0001.000"), UT, ...ascii("7"), UT, ...ascii("0"), UT, ...ascii("20260101"), UT]]]));
  recs.push(record("D", [["DSPM", [...u32(COMF), ...u32(SOMF), ...u32(50000)]]]));
  const corners = [[-5.5, 36.0], [-5.4, 36.0], [-5.4, 36.1], [-5.5, 36.1]];
  corners.forEach(([lon, lat], i) =>
    recs.push(record("D", [["VRID", [...u8(120), ...u32(i + 1), ...u16(1), ...u8(1)]], ["SG2D", coord(lon, lat)]])));
  // edges 1..4 run 1→2, 2→3, 3→4, 4→1; edge 3 is stored reversed (4→3) and used with ORNT 2
  const edges = [[1, 2], [2, 3], [4, 3], [4, 1]];
  edges.forEach(([a, b], i) =>
    recs.push(record("D", [
      ["VRID", [...u8(130), ...u32(i + 1), ...u16(1), ...u8(1)]],
      ["VRPT", [...name40(120, a), 1, 255, 1, 255, ...name40(120, b), 1, 255, 2, 255]],
    ])));
  // soundings (isolated node with 3-D points) and a rock (isolated node)
  recs.push(record("D", [["VRID", [...u8(110), ...u32(50), ...u16(1), ...u8(1)]],
    ["SG3D", [...coord(-5.45, 36.05), ...s32(123), ...coord(-5.42, 36.08), ...s32(87)]]]));
  recs.push(record("D", [["VRID", [...u8(110), ...u32(51), ...u16(1), ...u8(1)]], ["SG2D", coord(-5.47, 36.02)]]));

  const fspt = (rows) => rows.flatMap(([rcnm, rcid, ornt, usag]) => [...name40(rcnm, rcid), ornt, usag, 255]);
  const area = fspt([[130, 1, 1, 1], [130, 2, 1, 1], [130, 3, 2, 1], [130, 4, 1, 1]]);
  const feature = (rcid, prim, objl, attrs, ptrs) =>
    record("D", [["FRID", [...u8(100), ...u32(rcid), ...u8(prim), ...u8(2), ...u16(objl), ...u16(1), ...u8(1)]],
      ...(attrs.length ? [["ATTF", attf(attrs)]] : []), ["FSPT", ptrs]]);
  recs.push(feature(1, 3, 42, [[87, "0"], [88, "10"]], area)); // DEPARE 0–10 m
  recs.push(feature(2, 1, 129, [], fspt([[110, 50, 255, 255]]))); // SOUNDG
  recs.push(feature(3, 1, 153, [[179, "2.5"], [116, "Test Rock"], [187, "3"]], fspt([[110, 51, 255, 255]]))); // UWTROC
  recs.push(feature(4, 3, 148, [[117, "90"], [102, "Inbound"]], area)); // TSSLPT
  return Uint8Array.from(recs.flat());
}

const crc32 = (bytes) => {
  let c = ~0;
  for (const b of bytes) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
};

/** A ZIP holding `path` → bytes; `deflate` compresses it (Node's CompressionStream). */
export async function buildTestZip(path, bytes, { deflate = false } = {}) {
  let data = bytes;
  if (deflate) {
    const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate-raw"));
    data = new Uint8Array(await new Response(stream).arrayBuffer());
  }
  const nameBytes = ascii(path);
  const method = deflate ? 8 : 0;
  const crc = crc32(bytes);
  const local = [...u32(0x04034b50), ...u16(20), ...u16(0), ...u16(method), ...u16(0), ...u16(0), ...u32(crc),
    ...u32(data.length), ...u32(bytes.length), ...u16(nameBytes.length), ...u16(0), ...nameBytes];
  const central = [...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(0), ...u16(method), ...u16(0), ...u16(0), ...u32(crc),
    ...u32(data.length), ...u32(bytes.length), ...u16(nameBytes.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0),
    ...u32(0), ...u32(0), ...nameBytes];
  const cdOffset = local.length + data.length;
  const end = [...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(1), ...u16(1), ...u32(central.length), ...u32(cdOffset), ...u16(0)];
  return Uint8Array.from([...local, ...data, ...central, ...end]);
}

import { expect, test } from "bun:test";
import { slowdown } from "../../test-timing.ts";
import { isOpenType, isWoff, isWoff2 } from "./font.ts";

const TRUETYPE = "\0\u0001\0\0";
const HEADER = 12;
const RECORD = 16;

// A table directory at `at`, whose tables all lie in the 4 bytes after `tablesAt`.
const directory = (version: string, tables: number, tablesAt = HEADER + tables * RECORD) => {
  const bytes = Buffer.alloc(HEADER + tables * RECORD);
  bytes.write(version, 0, "latin1");
  bytes.writeUInt16BE(tables, 4);
  for (let i = 0; i < tables; i++) {
    bytes.writeUInt32BE(tablesAt, HEADER + i * RECORD + 8);
    bytes.writeUInt32BE(4, HEADER + i * RECORD + 12);
  }
  return bytes;
};

const font = (version = TRUETYPE, tables = 2): Buffer =>
  Buffer.concat([directory(version, tables), Buffer.alloc(4)]);

const cuts = (whole: Buffer): Buffer[] =>
  Array.from({ length: whole.length }, (_, length) => whole.subarray(0, length));

const patched = (whole: Buffer, at: number, value: number): Buffer => {
  const copy = Buffer.from(whole);
  copy.writeUInt32BE(value, at);
  return copy;
};

test("a font with each version tag is whole, also with 256 tables", () => {
  for (const version of [TRUETYPE, "true", "OTTO"]) expect(isOpenType(font(version))).toBe(true);
  expect(isOpenType(font(TRUETYPE, 256))).toBe(true);
});

test("a font cut at any byte is not whole", () => {
  expect(cuts(font()).filter(isOpenType)).toEqual([]);
});

test("a font needs a known version, a table, and tables inside the file", () => {
  expect(isOpenType(font("abcd"))).toBe(false);
  expect(isOpenType(Buffer.concat([directory(TRUETYPE, 0), Buffer.alloc(4)]))).toBe(false);
  expect(isOpenType(patched(font(), HEADER + 8, 0xffffffff))).toBe(false);
  expect(isOpenType(patched(font(), HEADER + 8, 0))).toBe(false);
  expect(isOpenType(patched(font(), HEADER + 12, 5))).toBe(false);
  expect(isOpenType(Buffer.from("something else"))).toBe(false);
});

const collection = (fonts: number): Buffer => {
  const start = HEADER + fonts * 4;
  const size = HEADER + RECORD;
  const header = Buffer.alloc(start);
  header.write("ttcf\0\u0001\0\0", 0, "latin1");
  header.writeUInt32BE(fonts, 8);
  for (let i = 0; i < fonts; i++) header.writeUInt32BE(start + i * size, HEADER + i * 4);
  const directories = Array.from({ length: fonts }, () =>
    directory(TRUETYPE, 1, start + fonts * size),
  );
  return Buffer.concat([header, ...directories, Buffer.alloc(4)]);
};

test("a collection is whole when each of its fonts is", () => {
  const whole = collection(2);
  expect(isOpenType(whole)).toBe(true);
  expect(cuts(whole).filter(isOpenType)).toEqual([]);
  expect(isOpenType(patched(whole, 8, 0))).toBe(false);
  expect(isOpenType(patched(whole, 16, 0xffffffff))).toBe(false);
});

test("a collection that names one large font many times takes linear time", () => {
  const hostile = (count: number): Buffer => {
    const start = HEADER + count * 4;
    const header = Buffer.alloc(start);
    header.write("ttcf", 0, "latin1");
    header.writeUInt32BE(count, 8);
    for (let i = 0; i < count; i++) header.writeUInt32BE(start, HEADER + i * 4);
    const tables = 60_000;
    return Buffer.concat([
      header,
      directory(TRUETYPE, tables, start + HEADER + tables * RECORD),
      Buffer.alloc(4),
    ]);
  };
  const [many, whole] = [hostile(60_000), font(TRUETYPE, 65_000)];
  expect(isOpenType(many)).toBe(false);
  const { ratio, rounds } = slowdown(
    () => isOpenType(many),
    () => isOpenType(whole),
  );
  expect(ratio, rounds).toBeLessThan(6);
});

const woff = (tag: string, header: number, record: number): Buffer => {
  const bytes = Buffer.alloc(header + record + 4);
  bytes.write(tag, 0, "latin1");
  bytes.writeUInt32BE(bytes.length, 8);
  bytes.writeUInt16BE(1, 12);
  if (tag === "wOFF") {
    bytes.writeUInt32BE(header + record, header + 4);
    bytes.writeUInt32BE(4, header + 8);
  }
  return bytes;
};

test("a WOFF or WOFF2 needs its whole header, its directory, and its stated length", () => {
  const [one, two] = [woff("wOFF", 44, 20), woff("wOF2", 48, 2)];
  expect([isWoff(one), isWoff2(two)]).toEqual([true, true]);
  expect([isWoff(two), isWoff2(one)]).toEqual([false, false]);
  expect([...cuts(one).filter(isWoff), ...cuts(two).filter(isWoff2)]).toEqual([]);
  expect(isWoff(patched(one, 48, 0xffffffff))).toBe(false);
});

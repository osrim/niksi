import type { Case } from "../test-fixture.ts";

// One empty table in a whole table directory.
const TABLES = [
  0, 1, 0, 0, 0, 0, 0, 0, 0x67, 0x6c, 0x79, 0x66, 0, 0, 0, 0, 0, 0, 0, 28, 0, 0, 0, 0,
];
const font = (...version: number[]): Uint8Array => new Uint8Array([...version, ...TABLES]);
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d];

export default [
  {
    name: "bytes with NUL",
    path: "bin.dat",
    content: new Uint8Array([0x00, 0x01, 0x02]),
    fire: [{ severity: "warn", detail: "binary file" }],
  },
  {
    name: "a program without the executable bit",
    path: "data.bin",
    content: new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00]),
    fire: [{ severity: "warn", detail: "binary file" }],
  },
  {
    name: "a Mach-O program without an extension",
    path: "bin/tool",
    content: new Uint8Array([0xcf, 0xfa, 0xed, 0xfe, 0x07, 0x00]),
    fire: [{ severity: "warn", detail: "binary file" }],
  },
  {
    name: "a media extension on other bytes",
    path: "assets/logo.png",
    content: new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x00]),
    fire: [{ severity: "warn", detail: "binary file" }],
  },
  {
    name: "a JPEG named as a PNG",
    path: "assets/logo.png",
    content: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
    fire: [{ severity: "warn", detail: "binary file" }],
  },
  {
    name: "F13 a PNG image",
    path: "assets/logo.png",
    content: new Uint8Array(PNG),
    fire: [{ severity: "info", detail: "media file (.png)" }],
  },
  {
    name: "a JPEG photo",
    path: "assets/photo.JPEG",
    content: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
    fire: [{ severity: "info", detail: "media file (.jpeg)" }],
  },
  {
    name: "a WebP image",
    path: "assets/hero.webp",
    content: new Uint8Array([
      0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
    ]),
    fire: [{ severity: "info" }],
  },
  {
    name: "a WOFF2 font",
    path: "fonts/inter.woff2",
    content: new Uint8Array([0x77, 0x4f, 0x46, 0x32, 0x00, 0x01, 0x00, 0x00]),
    fire: [{ severity: "info" }],
  },
  {
    name: "a TrueType font",
    path: "fonts/inter.ttf",
    content: font(0, 1, 0, 0),
    fire: [{ severity: "info", detail: "media file (.ttf)" }],
  },
  {
    name: "a TrueType font from an Apple tool",
    path: "fonts/geneva.ttf",
    content: font(0x74, 0x72, 0x75, 0x65),
    fire: [{ severity: "info" }],
  },
  {
    name: "an OpenType font with CFF outlines",
    path: "fonts/inter.OTF",
    content: font(0x4f, 0x54, 0x54, 0x4f),
    fire: [{ severity: "info", detail: "media file (.otf)" }],
  },
  {
    name: "an OpenType font with TrueType outlines",
    path: "fonts/inter.otf",
    content: font(0, 1, 0, 0),
    fire: [{ severity: "info" }],
  },
  {
    name: "a TrueType font cut after its version",
    path: "fonts/cut.ttf",
    content: new Uint8Array([0x00, 0x01, 0x00, 0x00, 0x00]),
    fire: [{ severity: "warn", detail: "binary file" }],
  },
  { name: "text named as a font", path: "a.ttf", content: "something else\n", silent: "none" },
  { name: "an empty font", path: "a.otf", content: "", silent: "none" },
  {
    name: "a TTF name on other bytes",
    path: "fonts/inter.ttf",
    content: new Uint8Array([0x00, 0x01, 0x02, 0x03, 0x04, 0x05]),
    fire: [{ severity: "warn" }],
  },
  {
    name: "an OTF name on other bytes",
    path: "fonts/inter.otf",
    content: new Uint8Array([0x4f, 0x54, 0x54, 0x00, 0x00, 0x0c]),
    fire: [{ severity: "warn" }],
  },
  {
    name: "an icon",
    path: "favicon.ico",
    content: new Uint8Array([0x00, 0x00, 0x01, 0x00, 0x01, 0x00]),
    fire: [{ severity: "info" }],
  },
  { name: "a text file", path: "notes.txt", content: "plain text\n", silent: "none" },
  {
    name: "a PDF without NUL bytes is scanned as text",
    path: "docs/guide.pdf",
    content: "%PDF-1.7\nplain\n",
    silent: "none",
  },
  {
    name: "an archive is not also a binary",
    path: "payload.zip",
    content: new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00]),
    silent: "none",
  },
] satisfies Case[];

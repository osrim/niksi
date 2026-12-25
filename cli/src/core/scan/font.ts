const SFNT_VERSIONS = new Set(["\0\x01\0\0", "true", "OTTO"]);
const SFNT_HEADER = 12;
const SFNT_RECORD = 16;

const tagAt = (font: Buffer, at: number): string => font.toString("latin1", at, at + 4);

const fits = (font: Buffer, offset: number, length: number): boolean =>
  offset + length <= font.length;

// The end of the table directory at `at`, when it is whole and each of its tables is in the file.
const directoryEnd = (font: Buffer, at: number): number | undefined => {
  if (!fits(font, at, SFNT_HEADER) || !SFNT_VERSIONS.has(tagAt(font, at))) return undefined;
  const tables = font.readUInt16BE(at + 4);
  const end = at + SFNT_HEADER + tables * SFNT_RECORD;
  if (tables === 0 || end > font.length) return undefined;
  for (let record = at + SFNT_HEADER; record < end; record += SFNT_RECORD) {
    const offset = font.readUInt32BE(record + 8);
    if (offset < SFNT_HEADER || !fits(font, offset, font.readUInt32BE(record + 12))) {
      return undefined;
    }
  }
  return end;
};

const isCollection = (font: Buffer): boolean => {
  if (!fits(font, 0, 12) || tagAt(font, 0) !== "ttcf") return false;
  const fonts = font.readUInt32BE(8);
  const start = 12 + fonts * 4;
  if (fonts === 0 || start > font.length) return false;
  // Directories that together outgrow the file overlap, and would cost quadratic time to read.
  let directories = 0;
  for (let at = 12; at < start; at += 4) {
    const offset = font.readUInt32BE(at);
    const end = offset < start ? undefined : directoryEnd(font, offset);
    if (end === undefined) return false;
    directories += end - offset;
    if (directories > font.length) return false;
  }
  return true;
};

export const isOpenType = (font: Buffer): boolean =>
  directoryEnd(font, 0) !== undefined || isCollection(font);

// Both WOFF headers hold the length of the file at 8 and the number of tables at 12.
const isWoffFile = (font: Buffer, tag: string, header: number, record: number): boolean => {
  if (!fits(font, 0, header) || tagAt(font, 0) !== tag) return false;
  const tables = font.readUInt16BE(12);
  return tables > 0 && font.readUInt32BE(8) === font.length && fits(font, header, tables * record);
};

export const isWoff = (font: Buffer): boolean => {
  if (!isWoffFile(font, "wOFF", 44, 20)) return false;
  const end = 44 + font.readUInt16BE(12) * 20;
  for (let record = 44; record < end; record += 20) {
    if (!fits(font, font.readUInt32BE(record + 4), font.readUInt32BE(record + 8))) return false;
  }
  return true;
};

// The directory of a WOFF2 has no offsets, and an entry takes at least 2 bytes.
export const isWoff2 = (font: Buffer): boolean => isWoffFile(font, "wOF2", 48, 2);

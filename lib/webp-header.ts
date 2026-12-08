/**
 * WebP 파일 헤더에서 실제 포맷과 해상도를 읽는다.
 * 클라이언트가 보낸 MIME 타입(file.type)은 믿을 수 없으므로 서버 검증에 사용한다.
 * 지원: VP8 (lossy), VP8L (lossless), VP8X (extended).
 */
export type WebpInfo = { width: number; height: number };

function readAscii(bytes: Uint8Array, offset: number, length: number): string {
  return String.fromCharCode(...bytes.subarray(offset, offset + length));
}

function readUint24LE(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16);
}

export function readWebpInfo(bytes: Uint8Array): WebpInfo | null {
  if (bytes.length < 30) return null;
  if (readAscii(bytes, 0, 4) !== "RIFF" || readAscii(bytes, 8, 4) !== "WEBP") return null;

  const chunk = readAscii(bytes, 12, 4);

  if (chunk === "VP8 ") {
    // 프레임 시작 코드 0x9d 0x01 0x2a 뒤에 14bit 너비/높이
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return null;
    const width = (bytes[26] | (bytes[27] << 8)) & 0x3fff;
    const height = (bytes[28] | (bytes[29] << 8)) & 0x3fff;
    return { width, height };
  }

  if (chunk === "VP8L") {
    if (bytes[20] !== 0x2f) return null;
    const b0 = bytes[21];
    const b1 = bytes[22];
    const b2 = bytes[23];
    const b3 = bytes[24];
    const width = 1 + (((b1 & 0x3f) << 8) | b0);
    const height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
    return { width, height };
  }

  if (chunk === "VP8X") {
    const width = 1 + readUint24LE(bytes, 24);
    const height = 1 + readUint24LE(bytes, 27);
    return { width, height };
  }

  return null;
}

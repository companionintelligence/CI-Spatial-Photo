import { readPlyCamera } from "./plyCamera";

// A real binary vertex precedes the optional camera records, as in an exported PLY.
function fixture(camera, newline = "\n") {
  const lines = [
    "ply", "format binary_little_endian 1.0", "comment end_header is not the terminator",
    "element vertex 1", "property float x", "property float y", "property float z",
    ...(camera ? [
      "element intrinsic 4", "property float value",
      "element image_size 2", "property uint value",
      "element color_space 1", "property uchar value",
    ] : []),
    "end_header", "",
  ];
  const header = Uint8Array.from(lines.join(newline), c => c.charCodeAt(0));
  const bytes = new Uint8Array(header.length + 12 + (camera ? 25 : 0));
  bytes.set(header);
  if (camera) {
    const view = new DataView(bytes.buffer, header.length + 12);
    [512, 510, 640, 480].forEach((v, i) => view.setFloat32(4 * i, v, true));
    view.setUint32(16, 800, true);
    view.setUint32(20, 600, true);
    view.setUint8(24, 1);
  }
  return bytes;
}

it.each(["\n", "\r\n"])("reads camera fields from a bounded PLY view with %j lines", async newline => {
  const bytes = fixture(true, newline);
  const packed = new Uint8Array(bytes.length + 9);
  packed.set(bytes, 5);
  const result = await readPlyCamera(packed.subarray(5, 5 + bytes.length));
  expect(result.intrinsics).toEqual({
    fx: 512, fy: 510, cx: 399.5, cy: 299.5, imageWidth: 800, imageHeight: 600,
  });
  expect(result.colorSpaceIndex).toBe(1);
});

it("leaves a depth export without camera elements on the normal viewer path", async () => {
  expect(await readPlyCamera(fixture(false).buffer)).toBeNull();
});

it("rejects missing header termination", async () => {
  await expect(readPlyCamera(new Uint8Array(10))).rejects.toThrow("Invalid PLY header");
});

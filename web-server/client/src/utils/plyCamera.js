import { buildCameraMetadata } from "./cameraMetadata.js";

// Only read the binary camera fields. Spark loads the splats in formats/ply.js.
class CameraPlyReader {
    constructor(buffer) {
        this.buffer = buffer;
        this.header = this.parseHeader();
    }
    
    parseHeader() {
        // PLY headers are ASCII. Keep byte offsets stable even for non-ASCII comments.
        const headerText = String.fromCharCode(...new Uint8Array(this.buffer, 0, Math.min(10000, this.buffer.byteLength)));
        const end = /^end_header\r?\n/m.exec(headerText);
        if (!end) throw new Error('Invalid PLY header');
        const headerEnd = end.index;
        
        const lines = headerText.slice(0, headerEnd).split('\n');
        const elements = [];
        let currentElement = null;
        
        for (const line of lines) {
            const parts = line.trim().split(/\s+/);
            if (parts[0] === 'element') {
                currentElement = { name: parts[1], count: parseInt(parts[2]), properties: [] };
                elements.push(currentElement);
            } else if (parts[0] === 'property') {
                if (currentElement) {
                    if (parts[1] === 'list') {
                         currentElement.properties.push({ name: parts[4], type: parts[3], isList: true, countType: parts[2] });
                    } else {
                         currentElement.properties.push({ name: parts[2], type: parts[1], isList: false });
                    }
                }
            }
        }
        return { elements, headerLength: headerEnd + end[0].length };
    }
    
    readElementData(elementName) {
        
        const element = this.header.elements.find(e => e.name === elementName);
        if (!element) return null;
        
        // We need to skip previous elements
        let offset = this.header.headerLength;
        const dataView = new DataView(this.buffer);
        
        for (const el of this.header.elements) {
            if (el.name === elementName) {
                // Read this element
                const items = [];
                for (let i = 0; i < el.count; i++) {
                    const item = {};
                    for (const prop of el.properties) {
                        if (prop.isList) {
                            // Read list count
                            const count = readScalar(dataView, offset, prop.countType, true);
                            offset += FIELD_BYTES[prop.countType];
                            const list = [];
                            for (let j = 0; j < count; j++) {
                                list.push(readScalar(dataView, offset, prop.type, true));
                                offset += FIELD_BYTES[prop.type];
                            }
                            item[prop.name] = list;
                        } else {
                            item[prop.name] = readScalar(dataView, offset, prop.type, true);
                            offset += FIELD_BYTES[prop.type];
                        }
                    }
                    items.push(item);
                }
                return items;
            } else {
                // Skip this element
                for (let i = 0; i < el.count; i++) {
                    for (const prop of el.properties) {
                        if (prop.isList) {
                             const count = readScalar(dataView, offset, prop.countType, true);
                             offset += FIELD_BYTES[prop.countType];
                             offset += count * FIELD_BYTES[prop.type];
                        } else {
                             offset += FIELD_BYTES[prop.type];
                        }
                    }
                }
            }
        }
        return null;
    }
}

const FIELD_BYTES = {
  char: 1,
  uchar: 1,
  short: 2,
  ushort: 2,
  int: 4,
  uint: 4,
  float: 4,
  double: 8,
};

const readScalar = (dataView, offset, type, littleEndian) => {
  switch (type) {
    case "char":
      return dataView.getInt8(offset);
    case "uchar":
      return dataView.getUint8(offset);
    case "short":
      return dataView.getInt16(offset, littleEndian);
    case "ushort":
      return dataView.getUint16(offset, littleEndian);
    case "int":
      return dataView.getInt32(offset, littleEndian);
    case "uint":
      return dataView.getUint32(offset, littleEndian);
    case "float":
      return dataView.getFloat32(offset, littleEndian);
    case "double":
      return dataView.getFloat64(offset, littleEndian);
    default:
      throw new Error(`Unsupported PLY field type: ${type}`);
  }
};

export const readPlyCamera = async (fileBytes) => {
  // Respect a view's byte range when an export shares a backing buffer.
  const buffer = ArrayBuffer.isView(fileBytes) ? fileBytes.buffer : fileBytes;
  const view = fileBytes.byteLength === buffer.byteLength
    ? buffer
    : buffer.slice(fileBytes.byteOffset, fileBytes.byteOffset + fileBytes.byteLength);
  const reader = new CameraPlyReader(view);
  
  const readFlat = (name) => {
      const items = reader.readElementData(name);
      if (!items) return undefined;
      const result = [];
      for (const item of items) {
          const values = Object.values(item);
          if (values.length > 0) {
              result.push(values[0]);
          }
      }
      return result;
  };

  const raw = {};
  raw.intrinsic = readFlat("intrinsic");
  raw.extrinsic = readFlat("extrinsic");
  raw.image_size = readFlat("image_size");
  raw.color_space = readFlat("color_space");

  return buildCameraMetadata({
    ...raw,
    headerComments: [],
  });
};

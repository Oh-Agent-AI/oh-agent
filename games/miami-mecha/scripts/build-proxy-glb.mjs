/**
 * RUN-04 W4-B/D4-02=A′/D4-13:切片单位的代理 GLB 生成器。
 *
 * `spawn()` 只接受 manifest `model/glb` 资产(F4-40),仓库没有怪兽模型(F4-41),
 * 所以切片为机甲与怪兽各生成一个**最小代理网格**(纯色盒体),进 manifest
 * `assets[]`。正式模型迁移(W4-E)后由真实资产替换,生成器退役。
 *
 * 用法:node scripts/build-proxy-glb.mjs
 * 输出:../assets/mecha.glb、../assets/kaiju.glb(幂等,可重复生成)。
 */
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const outDir = join(dirname(fileURLToPath(import.meta.url)), "..", "assets");

/** 轴对齐盒体的 24 顶点(每面 4 个,含法线)+ 36 索引。单位:米。 */
function box(sizeX, sizeY, sizeZ) {
  const hx = sizeX / 2, hy = sizeY / 2, hz = sizeZ / 2;
  const faces = [
    { normal: [0, 0, 1], corners: [[-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz]] },
    { normal: [0, 0, -1], corners: [[hx, -hy, -hz], [-hx, -hy, -hz], [-hx, hy, -hz], [hx, hy, -hz]] },
    { normal: [1, 0, 0], corners: [[hx, -hy, hz], [hx, -hy, -hz], [hx, hy, -hz], [hx, hy, hz]] },
    { normal: [-1, 0, 0], corners: [[-hx, -hy, -hz], [-hx, -hy, hz], [-hx, hy, hz], [-hx, hy, hz]] },
    { normal: [0, 1, 0], corners: [[-hx, hy, hz], [hx, hy, hz], [hx, hy, -hz], [-hx, hy, -hz]] },
    { normal: [0, -1, 0], corners: [[-hx, -hy, -hz], [hx, -hy, -hz], [hx, -hy, hz], [-hx, -hy, hz]] },
  ];
  const positions = [];
  const normals = [];
  const indices = [];
  for (const face of faces) {
    const base = positions.length / 3;
    for (const [x, y, z] of face.corners) positions.push(x, y, z);
    for (const [x, y, z] of face.corners) normals.push(...face.normal);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  return { positions, normals, indices };
}

function buildGlb(name, size, baseColor) {
  const { positions, normals, indices } = box(size[0], size[1], size[2]);
  const positionBytes = positions.length * 4;
  const normalBytes = normals.length * 4;
  const indexBytes = indices.length * 2;
  // 布局:[0..positionBytes) 位置,[positionBytes..+normalBytes) 法线,[..+indexBytes) 索引。
  const binLength = positionBytes + normalBytes + indexBytes;
  const bufferViews = [
    { buffer: 0, byteOffset: 0, byteLength: positionBytes, target: 34962 },
    { buffer: 0, byteOffset: positionBytes, byteLength: normalBytes, target: 34962 },
    { buffer: 0, byteOffset: positionBytes + normalBytes, byteLength: indexBytes, target: 34963 },
  ];
  const accessors = [
    { bufferView: 0, componentType: 5126, count: positions.length / 3, type: "VEC3",
      min: [-size[0] / 2, -size[1] / 2, -size[2] / 2], max: [size[0] / 2, size[1] / 2, size[2] / 2] },
    { bufferView: 1, componentType: 5126, count: normals.length / 3, type: "VEC3" },
    { bufferView: 2, componentType: 5123, count: indices.length, type: "SCALAR" },
  ];
  const json = {
    asset: { version: "2.0", generator: "miami-mecha proxy GLB generator (RUN-04 W4-B/D4-13)" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name }],
    meshes: [{ name, primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 0 }] }],
    materials: [{ name: `${name}-material`, pbrMetallicRoughness: { baseColorFactor: baseColor, metallicFactor: 0.1, roughnessFactor: 0.7 } }],
    accessors,
    bufferViews,
    buffers: [{ byteLength: binLength }],
  };
  const jsonBytes = Buffer.from(JSON.stringify(json), "utf8");
  const jsonPadding = (4 - (jsonBytes.length % 4)) % 4;
  const binPadding = (4 - (binLength % 4)) % 4;
  const total = 12 + 8 + jsonBytes.length + jsonPadding + 8 + binLength + binPadding;
  const out = Buffer.alloc(total);
  out.writeUInt32LE(0x46546C67, 0);
  out.writeUInt32LE(2, 4);
  out.writeUInt32LE(total, 8);
  out.writeUInt32LE(jsonBytes.length + jsonPadding, 12);
  out.writeUInt32LE(0x4E4F534A, 16);
  jsonBytes.copy(out, 20);
  for (let i = 0; i < jsonPadding; i += 1) out[20 + jsonBytes.length + i] = 0x20;
  const binHeaderAt = 20 + jsonBytes.length + jsonPadding;
  out.writeUInt32LE(binLength + binPadding, binHeaderAt);
  out.writeUInt32LE(0x004E4942, binHeaderAt + 4);
  for (let i = 0; i < positions.length; i += 1) out.writeFloatLE(positions[i], binHeaderAt + 8 + i * 4);
  let at = binHeaderAt + 8 + positionBytes;
  for (let i = 0; i < normals.length; i += 1) out.writeFloatLE(normals[i], at + i * 4);
  at += normalBytes;
  for (let i = 0; i < indices.length; i += 1) out.writeUInt16LE(indices[i], at + i * 2);
  return out;
}

// 机甲:窄高盒(橙);怪兽:宽扁大盒(紫红)。尺寸单位:米。
writeFileSync(join(outDir, "mecha.glb"), buildGlb("mecha-proxy", [2.4, 3.2, 2.4], [0.93, 0.42, 0.12]));
writeFileSync(join(outDir, "kaiju.glb"), buildGlb("kaiju-proxy", [4.0, 3.0, 4.0], [0.62, 0.24, 0.71]));
console.log("proxy GLBs written to", outDir);

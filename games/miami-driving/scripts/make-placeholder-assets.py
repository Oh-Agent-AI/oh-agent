#!/usr/bin/env python3
"""Generate the placeholder car GLB used by the formal driving entry.

The rules kernel has no art. A formal V2 entry still needs a declared
`model/glb` prefab for the car, because the Host only spawns entities backed
by manifest assets. This low-poly placeholder keeps the vertical slice honest:
a body box plus a cabin box, both authored in City layout units (1 unit = 2 m)
so the visual matches the gameplay collider exactly (2.8 x 1.4 x 1.15 units,
nose towards +X — the kernel's heading 0 axis). Deterministic bytes, so the
sealed build digest is reproducible.
"""
import json
import struct
from pathlib import Path

OUT = Path(__file__).resolve().parents[1] / "assets"

# Gameplay collider (layout units): CAR_DIMENSIONS minus the forgiving inset.
BODY_HALF_LENGTH = 1.4
BODY_HALF_WIDTH = 0.7
BODY_HEIGHT = 0.62
CABIN_HALF_LENGTH = 0.62
CABIN_HALF_WIDTH = 0.58
CABIN_HEIGHT = 1.15


def pack_glb(doc: dict, binary: bytes) -> bytes:
    payload = json.dumps(doc, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    payload += b" " * ((4 - len(payload) % 4) % 4)
    binary += b"\x00" * ((4 - len(binary) % 4) % 4)
    total = 12 + 8 + len(payload) + 8 + len(binary)
    return b"".join([
        struct.pack("<III", 0x46546C67, 2, total),
        struct.pack("<II", len(payload), 0x4E4F534A), payload,
        struct.pack("<II", len(binary), 0x004E4942), binary,
    ])


def box(cx: float, cz: float, half_length: float, half_width: float, y0: float, y1: float):
    """Axis-aligned box as 12 triangles; the normal of every face is exact."""
    x0, x1 = cx - half_length, cx + half_length
    z0, z1 = cz - half_width, cz + half_width
    v = [
        (x0, y0, z0), (x1, y0, z0), (x1, y0, z1), (x0, y0, z1),
        (x0, y1, z0), (x1, y1, z0), (x1, y1, z1), (x0, y1, z1),
    ]
    faces = [
        ((0, 3, 2), (0, 0, -1)), ((0, 2, 1), (0, 0, -1)),   # bottom
        ((4, 5, 6), (0, 1, 0)), ((4, 6, 7), (0, 1, 0)),     # top
        ((0, 1, 5), (0, 0, -1)), ((0, 5, 4), (0, 0, -1)),   # -Z
        ((3, 7, 6), (0, 0, 1)), ((3, 6, 2), (0, 0, 1)),     # +Z
        ((1, 2, 6), (1, 0, 0)), ((1, 6, 5), (1, 0, 0)),     # +X (nose)
        ((0, 4, 7), (-1, 0, 0)), ((0, 7, 3), (-1, 0, 0)),   # -X (tail)
    ]
    positions, normals, indices = [], [], []
    for (a, b, c), normal in faces:
        base = len(positions)
        positions.extend([v[a], v[b], v[c]])
        normals.extend([normal, normal, normal])
        indices.extend([base, base + 1, base + 2])
    return positions, normals, indices


def merge(*parts):
    positions, normals, indices = [], [], []
    for part_positions, part_normals, part_indices in parts:
        offset = len(positions)
        positions.extend(part_positions)
        normals.extend(part_normals)
        indices.extend([index + offset for index in part_indices])
    return positions, normals, indices


def mesh_doc(name: str, positions, normals, indices, color):
    pos = b"".join(struct.pack("<3f", *p) for p in positions)
    nor = b"".join(struct.pack("<3f", *n) for n in normals)
    idx = b"".join(struct.pack("<H", i) for i in indices)
    pos_off = 0
    nor_off = len(pos)
    idx_off = nor_off + len(nor)
    binary = pos + nor + idx
    xs = [p[0] for p in positions]; ys = [p[1] for p in positions]; zs = [p[2] for p in positions]
    doc = {
        "asset": {"version": "2.0", "generator": "miami-driving-placeholder-assets"},
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": [{"mesh": 0, "name": name}],
        "meshes": [{"name": name, "primitives": [{
            "attributes": {"POSITION": 0, "NORMAL": 1},
            "indices": 2,
            "material": 0,
            "mode": 4,
        }]}],
        "materials": [{"name": f"{name}-material", "pbrMetallicRoughness": {
            "baseColorFactor": color, "metallicFactor": 0.0, "roughnessFactor": 0.6,
        }, "doubleSided": True}],
        "accessors": [
            {"bufferView": 0, "componentType": 5126, "count": len(positions), "type": "VEC3",
             "min": [min(xs), min(ys), min(zs)], "max": [max(xs), max(ys), max(zs)]},
            {"bufferView": 1, "componentType": 5126, "count": len(normals), "type": "VEC3"},
            {"bufferView": 2, "componentType": 5123, "count": len(indices), "type": "SCALAR"},
        ],
        "bufferViews": [
            {"buffer": 0, "byteOffset": pos_off, "byteLength": len(pos), "target": 34962},
            {"buffer": 0, "byteOffset": nor_off, "byteLength": len(nor), "target": 34962},
            {"buffer": 0, "byteOffset": idx_off, "byteLength": len(idx), "target": 34963},
        ],
        "buffers": [{"byteLength": len(binary)}],
    }
    return pack_glb(doc, binary)


def car():
    body = box(0.0, 0.0, BODY_HALF_LENGTH, BODY_HALF_WIDTH, 0.0, BODY_HEIGHT)
    cabin = box(-0.18, 0.0, CABIN_HALF_LENGTH, CABIN_HALF_WIDTH, BODY_HEIGHT, CABIN_HEIGHT)
    return mesh_doc("car", *merge(body, cabin), color=[0.86, 0.29, 0.24, 1.0])


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    path = OUT / "car.glb"
    data = car()
    path.write_bytes(data)
    print(f"{path} {len(data)} bytes")


if __name__ == "__main__":
    main()

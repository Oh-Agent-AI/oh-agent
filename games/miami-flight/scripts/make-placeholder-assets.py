#!/usr/bin/env python3
"""Generate the two placeholder GLBs used by the flight-run entry.

The rules kernel has no art. A formal V2 entry still needs a declared
`model/glb` prefab for the plane and the gates, because the Host only spawns
entities backed by manifest assets. These low-poly placeholders keep the
vertical slice honest: a paper-plane silhouette and a torus gate, both a few
KB, with deterministic bytes so the sealed build digest is reproducible.
"""
import json
import math
import struct
from pathlib import Path

OUT = Path(__file__).resolve().parents[1] / "assets"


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


def mesh_doc(name: str, positions, normals, indices, color):
    # One buffer: positions, normals, indices (uint16).
    pos = b"".join(struct.pack("<3f", *p) for p in positions)
    nor = b"".join(struct.pack("<3f", *n) for n in normals)
    idx = b"".join(struct.pack("<H", i) for i in indices)
    pos_off = 0
    nor_off = len(pos)
    idx_off = nor_off + len(nor)
    binary = pos + nor + idx
    xs = [p[0] for p in positions]; ys = [p[1] for p in positions]; zs = [p[2] for p in positions]
    doc = {
        "asset": {"version": "2.0", "generator": "miami-flight-placeholder-assets"},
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
            "baseColorFactor": color, "metallicFactor": 0.0, "roughnessFactor": 0.75,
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


def plane():
    # Paper-plane silhouette pointing +X, wings in the XZ plane.
    nose = (2.6, 0.0, 0.0)
    tail = (-1.6, 0.0, 0.0)
    left = (-1.2, 0.0, 2.6)
    right = (-1.2, 0.0, -2.6)
    fin_top = (-1.6, 0.9, 0.0)
    fus_bottom = (-1.6, -0.28, 0.0)
    tris = [
        (nose, left, tail), (nose, tail, right),
        (nose, fin_top, left), (nose, right, fin_top),
        (nose, fus_bottom, right), (nose, left, fus_bottom),
        (tail, fin_top, fus_bottom),
    ]
    positions, normals, indices = [], [], []
    for tri in tris:
        ax, ay, az = tri[1][0] - tri[0][0], tri[1][1] - tri[0][1], tri[1][2] - tri[0][2]
        bx, by, bz = tri[2][0] - tri[0][0], tri[2][1] - tri[0][1], tri[2][2] - tri[0][2]
        nx, ny, nz = ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx
        length = math.sqrt(nx * nx + ny * ny + nz * nz) or 1.0
        n = (nx / length, ny / length, nz / length)
        base = len(positions)
        positions.extend(tri)
        normals.extend([n, n, n])
        indices.extend([base, base + 1, base + 2])
    return mesh_doc("plane", positions, normals, indices, [0.93, 0.42, 0.12, 1.0])


def ring(major=1.0, tube=0.09, segments=32, sides=8):
    # Torus around +Z so a yaw rotation aims its hole along a horizontal normal.
    positions, normals, indices = [], [], []
    for u in range(segments):
        a = 2 * math.pi * u / segments
        for v in range(sides):
            b = 2 * math.pi * v / sides
            cx, cy = math.cos(a), math.sin(a)
            nx, ny, nz = cx * math.cos(b), cy * math.cos(b), math.sin(b)
            positions.append(((major + tube * math.cos(b)) * cx, (major + tube * math.cos(b)) * cy, tube * math.sin(b)))
            normals.append((nx, ny, nz))
    for u in range(segments):
        for v in range(sides):
            a0 = u * sides + v
            a1 = ((u + 1) % segments) * sides + v
            b0 = u * sides + (v + 1) % sides
            b1 = ((u + 1) % segments) * sides + (v + 1) % sides
            indices.extend([a0, a1, b0, a1, b1, b0])
    return mesh_doc("gate", positions, normals, indices, [0.16, 0.62, 0.95, 1.0])


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    for name, data in (("plane.glb", plane()), ("ring.glb", ring())):
        path = OUT / name
        path.write_bytes(data)
        print(f"{path} {len(data)} bytes")


if __name__ == "__main__":
    main()

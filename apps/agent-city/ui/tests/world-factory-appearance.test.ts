import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";

/**
 * W02 的双翼机涂装使用 2D canvas 生成纹理；Node 没有 OffscreenCanvas，这里只提供
 * 一个无绘制的 2D 上下文，让工厂真实跑构造/换色路径。像素本身不参与断言——
 * 这里验证的是「换色创建新纹理、复用同一 Mesh/Geometry，半径变化拒绝原位更新」。
 */
class FakeGradient {
  addColorStop(): void {}
}

type Fake2D = Record<string, unknown> & { createLinearGradient: () => FakeGradient };

class FakeCanvas {
  width: number;
  height: number;
  private readonly context: Fake2D;
  constructor(width = 1, height = 1) {
    this.width = width;
    this.height = height;
    const target = { fillStyle: "", strokeStyle: "", lineWidth: 1, globalAlpha: 1,
      createLinearGradient: () => new FakeGradient() } as Fake2D;
    // The factory calls a wide slice of CanvasRenderingContext2D; only gradient
    // creation needs a value, every other method can be a no-op in Node.
    this.context = new Proxy(target, {
      get: (current, property) => property in current ? current[property as string] : () => {},
      set: (current, property, value) => { current[property as string] = value; return true; },
    });
  }
  getContext(): Fake2D { return this.context; }
}

(globalThis as unknown as { OffscreenCanvas: typeof FakeCanvas }).OffscreenCanvas = FakeCanvas;

const { createBiplaneSceneModel } = await import("../src/engine/assets/biplaneSceneFactory");
const { createSceneFactoryModel } = await import("../src/engine/assets/sceneAssetFactories");

const factoryRef = {
  kind: "factory" as const,
  id: "official.aircraft.biplane", version: "1.0.0",
  digest: "sha256:8ea07e4ab470da8cc5be6527e8b2737fe96f5b7490f8572ea2fe1d39b8715404",
  params: { color: "#c8452c", radiusMeters: 2 },
};

type MaterialWithMap = THREE.MeshStandardMaterial & { map: THREE.Texture | null };

function bodyMaterial(root: THREE.Object3D): MaterialWithMap {
  let found: MaterialWithMap | null = null;
  root.traverse(object => {
    const mesh = object as THREE.Mesh;
    const material = mesh.material as MaterialWithMap | undefined;
    if (!found && material?.map) found = material;
  });
  assert.ok(found, "the factory must produce a textured body material");
  return found;
}

test("the biplane factory recolours its existing texture without rebuilding geometry", () => {
  const created = createSceneFactoryModel(factoryRef);
  assert.equal(created.ok, true);
  const model = created.ok ? created.value : null;
  assert.ok(model);

  const meshes = new Set<THREE.Object3D>();
  model.root.traverse(object => { if ((object as THREE.Mesh).isMesh) meshes.add(object); });
  const geometry = (model.root.children[0] as THREE.Mesh).geometry;
  const material = bodyMaterial(model.root);
  const originalTexture = material.map;
  assert.ok(originalTexture);

  assert.equal(model.canApplyParameters?.({ ...factoryRef.params, color: "#ffffff" }), true);
  assert.equal(model.applyParameters?.({ ...factoryRef.params, color: "#ffffff" }), true);
  assert.notEqual(material.map, originalTexture);
  const whiteTexture = material.map;
  assert.ok(whiteTexture);
  assert.equal(model.applyParameters?.({ ...factoryRef.params, color: "#ffffff" }), true);
  assert.equal(material.map, whiteTexture); // same-colour update is a no-op
  assert.equal(model.canApplyParameters?.({ ...factoryRef.params, radiusMeters: 3 }), false);
  assert.equal(model.applyParameters?.({ ...factoryRef.params, radiusMeters: 3 }), false);

  const meshesAfter = new Set<THREE.Object3D>();
  model.root.traverse(object => { if ((object as THREE.Mesh).isMesh) meshesAfter.add(object); });
  assert.deepEqual([...meshesAfter], [...meshes], "colour changes must not recreate meshes");
  assert.equal((model.root.children[0] as THREE.Mesh).geometry, geometry);
  model.dispose();
});

test("createBiplaneSceneModel rejects parameters outside the catalog contract at construction", () => {
  assert.equal(createBiplaneSceneModel({ color: "#c8452c" }), undefined);
  assert.equal(createBiplaneSceneModel({ radiusMeters: 1 }), undefined);
});

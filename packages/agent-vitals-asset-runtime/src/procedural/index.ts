/** PROC-02 程序化建模内核 barrel：确定性构建入口、原语、受限 sweep/loft、邮轮样例
 * 生成器与 three 渲染桥接。落点依据见 mesh.ts 文件头。 */
export {
  PROCEDURAL_KERNEL_V1_LIMITS, geometryDigestV1, latticeToMetersV1,
  linearArrayV1, mergeMeshesV1, meshBoundsMetersV1, meshDefectV1, quantizeToLatticeV1,
  transformMeshV1, translateMeshV1,
  type ProceduralMeshV1, type ProceduralTransformV1,
} from "./mesh";
export {
  boxMeshV1, cylinderMeshV1, loftMeshV1, planeMeshV1, sweepMeshV1,
  type ProceduralLoftSpecV1, type ProceduralProfileV1, type ProceduralSweepSpecV1,
} from "./primitives";
export {
  PROCEDURAL_BUILDER_VERSION_V1, buildProceduralAssetV1, derivePartKeyV1,
  type ProceduralAssetBuildV1, type ProceduralBuildContextV1, type ProceduralBuiltPartV1,
  type ProceduralBuildFunctionV1, type ProceduralPartSpecV1,
} from "./kernel";
export {
  CRUISE_SHIP_GENERATOR_ID_V2, CRUISE_SHIP_GENERATOR_SOURCE_DIGEST_V2,
  CRUISE_SHIP_GENERATOR_V2, CRUISE_SHIP_GENERATOR_VERSION_V2, CRUISE_SHIP_RECIPE_ASSET_ID_V2,
  CRUISE_SHIP_RECIPE_SEED_V2, buildCruiseShipV2, cruiseShipRecipeV2,
} from "./generators/cruiseShip";
export { meshToBufferGeometryV1 } from "./threeAdapter";

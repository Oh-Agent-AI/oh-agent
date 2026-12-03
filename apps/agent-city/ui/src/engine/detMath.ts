/** Re-export shim: DetMath 单源下沉到 @oh-agent/city-sdk/det-math（SPEC PR-06 飞行包迁移：
 *  游戏包与引擎必须共享同一份跨引擎确定性数学，SDK 是双方逐字节一致的唯一合法落点；
 *  本文件保持 `import { DetMath as Math } from "../engine/detMath"` 的既有调用点不变，
 *  数值实现逐字节未动（迁移 PR 以 cmp/git show 证明）。 */
export { DetMath } from "@oh-agent/city-sdk/det-math";

/**
 * W05.2 — 实例 lease 账本。
 *
 * 世界实体只借资产实例，不拥有 GPU 资源本身：Stage 失败、候选被 A/B/C 覆盖、
 * 删除实体、关闭 Scope 都必须走同一条 release；release 幂等，否则一次 replace
 * 失败后回滚就会 double-dispose。计数留在这一层，W05 的验收（100 次替换回基线）
 * 才能用数字证明，而不是只看 JS heap。
 */
import type * as THREE from "three";
import type { SceneAssetRefV2 } from "@oh-agent/city-sdk";

export type SceneAssetParameters = Readonly<Record<string, string | number | boolean>>;

export interface AssetInstance {
  readonly root: THREE.Object3D;
  readonly materials?: readonly THREE.Material[];
  readonly animations?: ReadonlyMap<string, (deltaSeconds: number, params?: SceneAssetParameters) => void>;
  /** 参数能否原位应用；缺省时调用方必须走 REPLACE_ASSET。 */
  canApplyParameters?(params: SceneAssetParameters): boolean;
  /** 参数可以在不重建几何的前提下应用时返回 true；false 表示调用方需要 REPLACE_ASSET。 */
  applyParameters?(params: SceneAssetParameters): boolean;
  release(): void;
}

export interface AssetInstanceLease {
  readonly key: string;
  readonly instance: AssetInstance;
  readonly released: boolean;
  release(): void;
}

export type AssetResolver = (ref: SceneAssetRefV2, params: SceneAssetParameters) => Promise<AssetInstance>;

export type AssetManagerStats = Readonly<{
  created: number;
  released: number;
  failed: number;
  pending: number;
  live: number;
  disposed: boolean;
}>;

class Lease implements AssetInstanceLease {
  readonly key: string;
  readonly instance: AssetInstance;
  private wasReleased = false;
  private readonly onRelease: () => void;

  constructor(key: string, instance: AssetInstance, onRelease: () => void) {
    this.key = key;
    this.instance = instance;
    this.onRelease = onRelease;
  }

  get released(): boolean {
    return this.wasReleased;
  }

  release(): void {
    if (this.wasReleased) return;
    this.wasReleased = true;
    try {
      this.instance.release();
    } finally {
      this.onRelease();
    }
  }
}

export class AssetInstanceManager {
  private readonly resolve: AssetResolver;
  private readonly leases = new Set<Lease>();
  private created = 0;
  private released = 0;
  private failed = 0;
  private pending = 0;
  private isDisposed = false;

  constructor(resolve: AssetResolver) {
    this.resolve = resolve;
  }

  async acquire(ref: SceneAssetRefV2, params: SceneAssetParameters, key: string): Promise<AssetInstanceLease> {
    if (this.isDisposed) throw new Error("scene_asset_manager_disposed");
    this.pending += 1;
    let instance: AssetInstance;
    try {
      instance = await this.resolve(ref, params);
    } catch (error) {
      this.failed += 1;
      this.pending -= 1;
      throw error;
    }
    this.pending -= 1;
    if (this.isDisposed) {
      instance.release();
      throw new Error("scene_asset_manager_disposed");
    }
    this.created += 1;
    const lease = new Lease(key, instance, () => {
      this.leases.delete(lease);
      this.released += 1;
    });
    this.leases.add(lease);
    return lease;
  }

  stats(): AssetManagerStats {
    return Object.freeze({
      created: this.created,
      released: this.released,
      failed: this.failed,
      pending: this.pending,
      live: this.leases.size,
      disposed: this.isDisposed,
    });
  }

  /** Scope 销毁：先失效新 acquire，再把所有仍存活的实例按 lease 归还。 */
  dispose(): void {
    if (this.isDisposed) return;
    this.isDisposed = true;
    for (const lease of [...this.leases]) lease.release();
  }
}

/**
 * RUN-05 W5-C（C5-05）：占位 → 替换的编排，失败策略在这里注入。
 *
 * **D5-C（失败回退）尚未裁定**，所以本文件里没有任何一种回退被写成唯一行为：
 * - `keep-placeholder`（本期默认）：入口保留空插槽（引擎构建时那个组还在、位姿还在），
 *   只是没有模型；是否补程序化造型是接线方（W5-D）的事。
 * - `hide`：同帧把插槽从场景里摘掉，入口消失（P5-06 的「回退可见」由调用方的提示面负责）。
 * 追认后只需改 `DEFAULT_ENTRY_MODEL_FAILURE_POLICY`（或调用方传入），不用改这里的流程。
 *
 * 时序纪律（C5-05 第 2 条）：插槽由引擎**同步**建好，本类只在 Promise 回来之后才碰场景；
 * 所以 `mount()` 永远不会参与首帧构建路径。测试里用「不 await 就断言插槽还在 pending」
 * 钉住这一点。
 */
import type * as THREE from "three";
import {
  DEFAULT_ENTRY_MODEL_FAILURE_POLICY, type EntryModelFailurePolicy, type EntryModelLoadInput, type EntryModelPort,
} from "./entryModelPort";

/** 引擎侧需要的最小表面（`CityEngine` 就是实现；测试用假 target 走同一条路径）。 */
export type EntryModelEngineTarget = Readonly<{
  replacePlayableEntry(name: string, group: THREE.Object3D): boolean;
  removePlayableEntry(name: string): boolean;
}>;

export type EntryModelMountStatus = "replaced" | "kept-placeholder" | "hidden" | "slot-missing";

export type EntryModelMountResult = Readonly<{ status: EntryModelMountStatus; error?: unknown }>;

export type EntryModelMountOptions = Readonly<{
  port: EntryModelPort;
  target: EntryModelEngineTarget;
  /** F5-07 的插槽名字（`entryModelSlotName`）。 */
  name: string;
  input: EntryModelLoadInput;
  /** 失败回退策略；缺省 keep-placeholder（D5-C 追认前）。 */
  onFailure?: EntryModelFailurePolicy;
}>;

export class EntryModelMount {
  private leased: THREE.Group | null = null;
  private readonly options: EntryModelMountOptions;

  constructor(options: EntryModelMountOptions) {
    this.options = options;
  }

  /** 已经拿到并挂上了模型。 */
  get mounted(): boolean {
    return this.leased !== null;
  }

  /**
   * 取模型并替换占位。幂等：已经替换过就直接报 replaced，不会二次挂载。
   * 任何失败都按注入策略处置并返回状态，**不抛出**——调用方不该为一条景观入口
   * 写 try/catch，也不该让模型失败升级成安装失败（C5-07）。
   */
  async mount(): Promise<EntryModelMountResult> {
    if (this.leased) return { status: "replaced" };
    let root: THREE.Group | null;
    try {
      root = await this.options.port.load(this.options.input);
    } catch (error) {
      return this.fallback(error);
    }
    if (!root) return this.fallback(new Error("entry_model_unavailable"));
    // 插槽不在（接线方没建/名字漂移）不是模型失败：把租约还回去，不静默留下一个没人释放的模型。
    if (!this.options.target.replacePlayableEntry(this.options.name, root)) {
      this.options.port.release(root);
      return { status: "slot-missing" };
    }
    this.leased = root;
    return { status: "replaced" };
  }

  /** 卸载：同帧摘掉入口并释放实例（共享池只在最后一个实例释放时回收模板）。 */
  unmount(): boolean {
    const root = this.leased;
    this.leased = null;
    // 先摘除再释放：反过来会让一帧里出现「已 dispose 的材质还挂在场景树上」。
    const removed = this.options.target.removePlayableEntry(this.options.name);
    if (root) this.options.port.release(root);
    return removed;
  }

  private fallback(error: unknown): EntryModelMountResult {
    const policy = this.options.onFailure ?? DEFAULT_ENTRY_MODEL_FAILURE_POLICY;
    if (policy === "hide") {
      this.options.target.removePlayableEntry(this.options.name);
      return { status: "hidden", error };
    }
    return { status: "kept-placeholder", error };
  }
}

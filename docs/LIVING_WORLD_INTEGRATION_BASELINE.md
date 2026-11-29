# Living World 集成基线

此分支从 `dev@6e3e55c8` 合并 W00 验收记录、V1 真实城市快照修复、Scene V2、官方资产工厂、Asset Stage、Motion 和 Scene Reconciler 的独立分支，用于后续集成验证。各原始分支及其未提交工作不受影响。

Reconciler 修改了官方双翼飞机工厂的实现，集成后按目录生成规则重算了 factory digest，并同步 SDK、Host 能力目录和锁步向量。该版本的 digest 为 `sha256:8ea07e4ab470da8cc5be6527e8b2737fe96f5b7490f8572ea2fe1d39b8715404`；旧 digest 的精确引用不会自动升级，必须重新解析或显式迁移。此集成分支不是发布或数据迁移。

W00 的真实桌面共享链路、Golden 视觉复核及资源基线仍未全部通过。本分支聚合准备好的能力，不代表 W03–W06 生产 City 写入链路已接通，也不解除 W00 集成门禁。

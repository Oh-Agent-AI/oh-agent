# City scene baseline: coastal zoning regression

The four 380/1600 × day/night scene-graph checks were compared against the unchanged baseline from before the world-geography migration. The previous audit found the differences appeared between `77107fde` and `e37ffe3b`; it did not establish that all of them were intended.

## Cause and correction

The migration changed coastal-islands sector zoning from distance to the outer coastline (`coastDistance`) to minimum distance to coast or river (`landClearance`). This changes waterfront zoning close to the river and, through subsequent deterministic planning, changes roads, blocks, civic sites and buildings. Restoring the original outer-coast zoning input for `coastal-islands-v1` makes all four scenes exactly match the existing baseline, including the 380-session context-building sections. This is a legacy coastal-world compatibility correction; other world generators continue using their declared water bodies and `waterClearance`.

No golden file is changed. Scene graph equality is deterministic structural evidence, not a replacement for real-device visual, collision or drive-through acceptance. A deliberate future change to coastal zoning should be proposed and visually reviewed as a separate behavior change.

The planner disk cache version is bumped so snapshots produced with the incorrect zoning are not reused. The generator code digest now includes `cityPlan.ts`, which contains this planning behavior, as well as the previous inputs. This changes the reported generator identity and invalidates prior planner cache keys; it does not migrate or overwrite saved City documents.

## Verification

- `node scripts/verify-city-scene-baseline.mjs`: 380 and 1600 sessions, day and night all match the unchanged baseline.
- `node scripts/verify-city-plan-disk-cache.mjs`: verifies old-version cache entries are missed as well as existing hydration and invalidation checks.
- `node scripts/verify-city-road-passability.mjs`: continuous passability contract checks.
- `node --experimental-transform-types --import ../../../scripts/mecha-ts-register.mjs --test tests/world-landforms.test.ts` from `apps/agent-city/ui`: six landform tests, including full worker planning.
- `npm run typecheck --prefix apps/agent-city/ui`.

The additional full multi-seed rendered-road-obstruction and layout checks were started but stopped before completion due to the test machine's load. A later full City production build was also interrupted before completion. None of these interrupted runs is a pass; the existing baseline and focused checks above remain the evidence for this correction.

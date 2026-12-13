// ../../packages/city-game-sdk/src/api/v2.ts
var MAX_BATTLE_SITE_BYTES = 32 * 1024;
function defineGameV2(definition) {
  if (typeof definition !== "object" || definition === null) throw new TypeError("defineGameV2() expects an object.");
  if (!/^[a-z0-9][a-z0-9._-]{2,127}$/.test(definition.id)) throw new TypeError("Game id must be a lower-case stable identifier.");
  if (typeof definition.setup !== "function") throw new TypeError("Game definition must provide a synchronous setup(context).");
  return Object.freeze({ id: definition.id, setup: definition.setup });
}

// src/types.ts
var EMPTY_INPUT = {
  throttleUp: false,
  throttleDown: false,
  turnLeft: false,
  turnRight: false,
  pitchUp: false,
  pitchDown: false
};

// src/profilePort.ts
var PROFILE_KEY = "flight-profile:v1";
var MAX_RECORDS = 20;
var EMPTY_PROFILE = {
  schemaVersion: 1,
  tutorialSeen: false,
  preferences: { muted: false, reducedCameraMotion: false },
  records: []
};
var finite = (value) => typeof value === "number" && Number.isFinite(value);
function parseProfile(value) {
  if (typeof value !== "object" || value === null) return null;
  const raw = value;
  if (raw.schemaVersion !== 1) {
    if (typeof raw.schemaVersion === "number" && Number.isFinite(raw.schemaVersion) && raw.schemaVersion > 1) {
      return { profile: { ...EMPTY_PROFILE }, readOnly: true };
    }
    return null;
  }
  const records = [];
  if (Array.isArray(raw.records)) {
    for (const entry of raw.records.slice(0, MAX_RECORDS)) {
      if (typeof entry !== "object" || entry === null) continue;
      const record = entry;
      if (typeof record.courseId === "string" && record.courseId.length > 0 && record.courseId.length <= 128 && finite(record.bestTimeMs) && record.bestTimeMs >= 0 && finite(record.collisions) && record.collisions >= 0) {
        records.push({ courseId: record.courseId, bestTimeMs: record.bestTimeMs, collisions: record.collisions });
      }
    }
  }
  const preferences = typeof raw.preferences === "object" && raw.preferences !== null ? raw.preferences : {};
  return {
    profile: {
      schemaVersion: 1,
      tutorialSeen: raw.tutorialSeen === true,
      preferences: { muted: preferences.muted === true, reducedCameraMotion: preferences.reducedCameraMotion === true },
      records
    },
    readOnly: false
  };
}
function mergeRecord(profile, record) {
  const kept = profile.records.filter((existing) => existing.courseId !== record.courseId);
  const previous = profile.records.find((existing) => existing.courseId === record.courseId);
  const better = !previous || record.bestTimeMs < previous.bestTimeMs || record.bestTimeMs === previous.bestTimeMs && record.collisions < previous.collisions;
  const next = better ? record : previous;
  const records = [...kept, next].slice(-MAX_RECORDS);
  return { ...profile, records };
}

// ../../packages/agent-vitals-city-sdk/src/hash.ts
function hashSeed(text) {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) / 4294967296;
}

// ../../packages/agent-vitals-city-sdk/src/detMath.ts
var PIO2_HI = 1.5707963267341256;
var PIO2_LO = 6077100506506192e-26;
var INV_PIO2 = 0.6366197723675814;
function kernelSin(x) {
  const z = x * x;
  return x + x * z * (-0.16666666666666632 + z * (0.00833333333332249 + z * (-1984126982985795e-19 + z * (27557313707070068e-22 + z * (-25050760253406863e-24 + z * 158969099521155e-24)))));
}
function kernelCos(x) {
  const z = x * x;
  return 1 - 0.5 * z + z * z * (0.0416666666666666 + z * (-0.001388888888887411 + z * (2480158728947673e-20 + z * (-27557314351390663e-23 + z * (2087572321298175e-24 + z * -11359647557788195e-27)))));
}
var reducedRemainder = 0;
function reduce(x) {
  const k = Math.round(x * INV_PIO2);
  reducedRemainder = x - k * PIO2_HI - k * PIO2_LO;
  return k >= -2147483648 && k <= 2147483647 ? k & 3 : (k % 4 + 4) % 4;
}
function sin(x) {
  if (!Number.isFinite(x)) return NaN;
  const q = reduce(x);
  const r = reducedRemainder;
  return q === 0 ? kernelSin(r) : q === 1 ? kernelCos(r) : q === 2 ? -kernelSin(r) : -kernelCos(r);
}
function cos(x) {
  if (!Number.isFinite(x)) return NaN;
  const q = reduce(x);
  const r = reducedRemainder;
  return q === 0 ? kernelCos(r) : q === 1 ? -kernelSin(r) : q === 2 ? -kernelCos(r) : kernelSin(r);
}
var AT = [
  0.3333333333333293,
  -0.19999999999876483,
  0.14285714272503466,
  -0.11111110405462356,
  0.09090887133436507,
  -0.0769187620504483,
  0.06661073137387531,
  -0.058335701337905735,
  0.049768779946159324,
  -0.036531572744216916,
  0.016285820115365782
];
var [AT0, AT1, AT2, AT3, AT4, AT5, AT6, AT7, AT8, AT9, AT10] = AT;
function atanSmall(x) {
  const z = x * x;
  const p = AT0 + z * (AT1 + z * (AT2 + z * (AT3 + z * (AT4 + z * (AT5 + z * (AT6 + z * (AT7 + z * (AT8 + z * (AT9 + z * AT10)))))))));
  return x - x * z * p;
}
var PI = 3.141592653589793;
function atan(x) {
  if (Number.isNaN(x)) return NaN;
  const sign = x < 0 ? -1 : 1;
  let a = Math.abs(x);
  let base2 = 0;
  if (a > 1) {
    a = 1 / a;
    base2 = PI / 2;
  }
  let r;
  if (a > 0.41421356237309503) r = PI / 4 + atanSmall((a - 1) / (a + 1));
  else r = atanSmall(a);
  return sign * (base2 ? base2 - r : r);
}
function atan2(y, x) {
  if (Number.isNaN(x) || Number.isNaN(y)) return NaN;
  if (x > 0) return atan(y / x);
  if (x < 0) return y >= 0 ? atan(y / x) + PI : atan(y / x) - PI;
  return y > 0 ? PI / 2 : y < 0 ? -PI / 2 : 0;
}
var LN2_HI = 0.6931471803691238;
var LN2_LO = 19082149292705877e-26;
function scale2(value, k) {
  let v = value;
  if (k > 0) for (let i = 0; i < k; i += 1) v *= 2;
  else for (let i = 0; i < -k; i += 1) v /= 2;
  return v;
}
function exp(x) {
  if (Number.isNaN(x)) return NaN;
  if (x > 709) return Infinity;
  if (x < -745) return 0;
  const k = Math.round(x / 0.6931471805599453);
  const r = x - k * LN2_HI - k * LN2_LO;
  let term = 1;
  let sum = 1;
  for (let n = 1; n <= 16; n += 1) {
    term = term * r / n;
    sum += term;
  }
  return scale2(sum, k);
}
function log(x) {
  if (Number.isNaN(x) || x < 0) return NaN;
  if (x === 0) return -Infinity;
  if (!Number.isFinite(x)) return Infinity;
  let m2 = x;
  let e = 0;
  while (m2 >= 2) {
    m2 /= 2;
    e += 1;
  }
  while (m2 < 1) {
    m2 *= 2;
    e -= 1;
  }
  if (m2 > 1.4142135623730951) {
    m2 /= 2;
    e += 1;
  }
  const s = (m2 - 1) / (m2 + 1);
  const s2 = s * s;
  let term = s;
  let sum = 0;
  for (let n = 1; n <= 25; n += 2) {
    sum += term / n;
    term *= s2;
  }
  return 2 * sum + e * LN2_HI + e * LN2_LO;
}
var LN10 = 2.302585092994046;
function log10(x) {
  return log(x) / LN10;
}
function pow(base2, exponent) {
  if (exponent === 0) return 1;
  if (base2 === 0) return exponent > 0 ? 0 : Infinity;
  if (base2 < 0) return Number.isInteger(exponent) ? (exponent % 2 ? -1 : 1) * exp(exponent * log(-base2)) : NaN;
  return exp(exponent * log(base2));
}
function hypot(..._values) {
  const n = arguments.length;
  if (n === 2) return Math.sqrt(arguments[0] * arguments[0] + arguments[1] * arguments[1]);
  let sum = 0;
  for (let i = 0; i < n; i += 1) sum += arguments[i] * arguments[i];
  return Math.sqrt(sum);
}
var base = {};
for (const name of Object.getOwnPropertyNames(Math)) base[name] = Math[name];
var DetMath = { ...base, sin, cos, atan, atan2, exp, log, log10, pow, hypot };

// ../../packages/agent-vitals-city-sdk/src/vehicleProfile.ts
var VEHICLE_PROFILE_LIMITS_V1 = Object.freeze({
  maxIdLength: 128,
  maxLabelLength: 128
});
var VEHICLE_PHYSICS_BOUNDS_V1 = Object.freeze({
  massKg: [40, 2e4],
  wingAreaM2: [0.5, 400],
  thrustN: [80, 4e5],
  maxSpeedMps: [5, 160],
  dragCoefficient: [0.01, 1.5],
  turnRateRps: [0.15, 2.5],
  climbRateMps: [1, 40],
  sinkRateMps: [0.5, 40],
  flapFrequencyHz: [0.3, 8],
  flapAmplitudeRad: [0.15, 1.6],
  hoverClimbRateMps: [0.5, 30]
});
var VEHICLE_CAMERA_BOUNDS_V1 = Object.freeze({
  followDistanceM: [8, 80],
  heightOffsetM: [2, 40],
  fovDeg: [40, 100]
});
var VEHICLE_BOUNDS_LIMITS_V1 = Object.freeze({
  halfExtentM: [0.5, 20]
});
var VEHICLE_PHYSICS_RATIOS_V1 = Object.freeze({
  minWingLoadingKgPerM2: 1,
  maxWingLoadingKgPerM2: 120,
  minThrustAccelMs2: 1,
  maxThrustAccelMs2: 30
});
var VEHICLE_PHYSICS_KEYS_V1 = Object.freeze({
  "fixed-wing": Object.freeze(["massKg", "wingAreaM2", "thrustN", "maxSpeedMps", "dragCoefficient", "turnRateRps", "climbRateMps", "sinkRateMps"]),
  "flapping": Object.freeze(["massKg", "wingAreaM2", "thrustN", "maxSpeedMps", "dragCoefficient", "turnRateRps", "climbRateMps", "sinkRateMps", "flapFrequencyHz", "flapAmplitudeRad"]),
  "vtol": Object.freeze(["massKg", "wingAreaM2", "thrustN", "maxSpeedMps", "dragCoefficient", "turnRateRps", "climbRateMps", "sinkRateMps", "hoverClimbRateMps"])
});
var VEHICLE_CAMERA_KEYS_V1 = Object.freeze(["followDistanceM", "heightOffsetM", "fovDeg"]);
var BOUND_KEYS_V1 = Object.freeze(["halfLengthM", "halfWidthM", "halfHeightM"]);
var VEHICLE_CAMERA_DEFAULTS_V1 = Object.freeze({
  followDistanceFactor: 6.5,
  followDistanceMinM: 8,
  followDistanceMaxM: 80,
  heightOffsetFactor: 2.6,
  heightOffsetMinM: 2,
  heightOffsetMaxM: 40,
  fovDeg: 55
});
var ORNITHOPTER_VEHICLE_PRESET_V1 = Object.freeze({
  schemaVersion: 1,
  id: "vehicle.ornithopter",
  label: "\u6251\u7FFC\u673A",
  modelAssetId: null,
  flightModel: "flapping",
  physics: Object.freeze({
    massKg: 340,
    wingAreaM2: 18,
    thrustN: 1e4,
    maxSpeedMps: 120,
    dragCoefficient: 0.1,
    turnRateRps: 0.9,
    climbRateMps: 34,
    sinkRateMps: 26,
    flapFrequencyHz: 2.4,
    flapAmplitudeRad: 1.1
  }),
  bounds: Object.freeze({ halfLengthM: 3.6, halfWidthM: 4.8, halfHeightM: 1.4 }),
  camera: Object.freeze({ followDistanceM: 26, heightOffsetM: 12, fovDeg: 52 })
});
var FIXED_WING_VEHICLE_PRESET_V1 = Object.freeze({
  schemaVersion: 1,
  id: "vehicle.fixed-wing-light",
  label: "\u56FA\u5B9A\u7FFC\u8F7B\u578B\u673A",
  modelAssetId: null,
  flightModel: "fixed-wing",
  physics: Object.freeze({
    massKg: 620,
    wingAreaM2: 16,
    thrustN: 9e3,
    maxSpeedMps: 130,
    dragCoefficient: 0.06,
    turnRateRps: 1.05,
    climbRateMps: 26,
    sinkRateMps: 20
  }),
  bounds: Object.freeze({ halfLengthM: 4.5, halfWidthM: 5.5, halfHeightM: 1.5 }),
  camera: Object.freeze({ followDistanceM: 30, heightOffsetM: 13, fovDeg: 55 })
});
var VEHICLE_PERFORMANCE_DERIVATION_V1 = Object.freeze({ cruiseSpeedDivisor: 1.8 });
function estimateVehiclePerformanceV1(profile) {
  const physics = profile.physics;
  return Object.freeze({
    cruiseSpeedMps: physics.maxSpeedMps / VEHICLE_PERFORMANCE_DERIVATION_V1.cruiseSpeedDivisor,
    maxSpeedMps: physics.maxSpeedMps,
    thrustAccelMs2: physics.thrustN / physics.massKg,
    wingLoadingKgPerM2: physics.massKg / physics.wingAreaM2,
    turnRateRps: physics.turnRateRps,
    climbRateMps: physics.climbRateMps,
    flapFrequencyHz: profile.flightModel === "flapping" ? physics.flapFrequencyHz ?? 0 : null
  });
}
var CREATOR_VEHICLE_CATALOG_V1 = Object.freeze({
  schemaVersion: 1,
  presets: Object.freeze([ORNITHOPTER_VEHICLE_PRESET_V1, FIXED_WING_VEHICLE_PRESET_V1]),
  flightModels: Object.freeze(["fixed-wing", "flapping", "vtol"]),
  physicsKeys: VEHICLE_PHYSICS_KEYS_V1,
  physicsBounds: VEHICLE_PHYSICS_BOUNDS_V1,
  cameraBounds: VEHICLE_CAMERA_BOUNDS_V1,
  boundsLimits: VEHICLE_BOUNDS_LIMITS_V1,
  physicsRatios: VEHICLE_PHYSICS_RATIOS_V1,
  cameraDefaults: VEHICLE_CAMERA_DEFAULTS_V1,
  performanceDerivation: VEHICLE_PERFORMANCE_DERIVATION_V1,
  performanceVectors: Object.freeze([ORNITHOPTER_VEHICLE_PRESET_V1, FIXED_WING_VEHICLE_PRESET_V1].map((preset) => Object.freeze({
    id: preset.id,
    estimate: estimateVehiclePerformanceV1(preset)
  })))
});

// ../../packages/agent-vitals-city-sdk/src/scale.ts
var METERS_PER_UNIT = 2;
var m = (meters) => meters / METERS_PER_UNIT;
var toMeters = (units) => units * METERS_PER_UNIT;
var METER_MODEL_SCALE = 1 / METERS_PER_UNIT;

// src/FlightSimulation.ts
var PHYSICS_VERSION = 1;
var VEHICLE_PHYSICS_VERSION = 2;
function flightParamsFor(diagonal) {
  const cruise = DetMath.max(6, diagonal / 35);
  return {
    cruiseSpeed: cruise,
    minSpeed: cruise * 0.4,
    maxSpeed: cruise * 1.8,
    accel: (cruise * 1.8 - cruise) / 1.5,
    brake: cruise * 1.4,
    turnRate: 0.9,
    turnSmoothing: 8,
    climbRate: cruise * 0.55,
    sinkRate: cruise * 0.45,
    climbSmoothing: 6,
    bankMax: 25 * DetMath.PI / 180,
    planeRadius: DetMath.max(2.2, DetMath.min(5, diagonal * 4e-3))
  };
}
function vehicleFlightParams(profile) {
  const physics = profile.physics;
  const unit = (meters) => meters / METERS_PER_UNIT;
  const maxSpeed = unit(physics.maxSpeedMps);
  const thrustAccel = unit(physics.thrustN / physics.massKg);
  const flapping = profile.flightModel === "flapping";
  return {
    // 巡航分频单源于 SDK 的 VEHICLE_PERFORMANCE_DERIVATION_V1（=1.8）：Creator
    // 预览的 estimatedPerformance 与本引擎共用同一推导，禁止两侧各自调参。
    cruiseSpeed: DetMath.max(6, maxSpeed / VEHICLE_PERFORMANCE_DERIVATION_V1.cruiseSpeedDivisor),
    minSpeed: maxSpeed * 0.22,
    maxSpeed,
    accel: thrustAccel * 0.72,
    brake: thrustAccel * 1.9,
    turnRate: physics.turnRateRps,
    turnSmoothing: 8,
    climbRate: unit(physics.climbRateMps),
    sinkRate: unit(physics.sinkRateMps),
    climbSmoothing: 6,
    bankMax: 25 * DetMath.PI / 180,
    planeRadius: DetMath.max(1.2, unit(DetMath.max(profile.bounds.halfLengthM, profile.bounds.halfWidthM, profile.bounds.halfHeightM))),
    flightModel: profile.flightModel,
    flapFrequency: flapping ? physics.flapFrequencyHz : 0,
    flapAmplitude: flapping ? physics.flapAmplitudeRad : 0,
    followDistance: unit(profile.camera.followDistanceM),
    heightOffset: unit(profile.camera.heightOffsetM),
    fovDeg: profile.camera.fovDeg
  };
}
function initialSimState(spawn, params) {
  return { x: spawn.x, y: spawn.y, z: spawn.z, heading: spawn.heading, speed: params.cruiseSpeed, turnRate: 0, verticalSpeed: 0, bank: 0, simTime: 0 };
}
var approach = (current, target, ratePerSecond, dt) => {
  const delta = target - current;
  const step = ratePerSecond * dt;
  return current + DetMath.max(-step, DetMath.min(step, delta));
};
var smooth = (current, target, smoothing, dt) => current + (target - current) * (1 - DetMath.exp(-smoothing * dt));
function stepFlight(state, input, dt, params) {
  const flapThrustFactor = params.flightModel === "flapping" ? 1 + (params.flapAmplitude ?? 0) * 0.6 * DetMath.sin(state.simTime * (params.flapFrequency ?? 0) * 6.283185307179586) : 1;
  const targetSpeed = input.throttleUp ? params.maxSpeed : input.throttleDown ? params.minSpeed : params.cruiseSpeed;
  const rate = targetSpeed < state.speed ? params.brake : params.accel * flapThrustFactor;
  const speed = approach(state.speed, targetSpeed, rate, dt);
  const turnInput = (input.turnRight ? 1 : 0) - (input.turnLeft ? 1 : 0);
  const turnTarget = turnInput * params.turnRate;
  const turnRate = smooth(state.turnRate, turnTarget, params.turnSmoothing, dt);
  const heading = state.heading + turnRate * dt;
  const bank = smooth(state.bank, turnRate / params.turnRate * params.bankMax, 6, dt);
  const climbInput = (input.pitchUp ? 1 : 0) - (input.pitchDown ? 1 : 0);
  const climbEfficiency = params.flightModel === "flapping" ? 0.55 + 0.45 * flapThrustFactor : 1;
  const climbTarget = climbInput > 0 ? params.climbRate * climbEfficiency : climbInput < 0 ? -params.sinkRate : 0;
  const verticalSpeed = smooth(state.verticalSpeed, climbTarget, params.climbSmoothing, dt);
  const next = {
    x: state.x + DetMath.cos(heading) * speed * dt,
    y: state.y + verticalSpeed * dt,
    z: state.z + DetMath.sin(heading) * speed * dt,
    heading,
    speed,
    turnRate,
    verticalSpeed,
    bank,
    simTime: state.simTime + dt
  };
  if (![next.x, next.y, next.z, next.heading, next.speed, next.turnRate, next.verticalSpeed, next.bank, next.simTime].every(Number.isFinite)) {
    const safe = (value, fallback) => Number.isFinite(value) ? value : fallback;
    return {
      x: safe(state.x, 0),
      y: safe(state.y, 50),
      z: safe(state.z, 0),
      heading: safe(state.heading, 0),
      speed: safe(state.speed, params.cruiseSpeed),
      turnRate: 0,
      verticalSpeed: 0,
      bank: 0,
      simTime: safe(state.simTime, 0)
    };
  }
  return next;
}
function lerpSim(from, to, alpha) {
  const t = DetMath.max(0, DetMath.min(1, alpha));
  let headingDelta = to.heading - from.heading;
  if (headingDelta > DetMath.PI) headingDelta -= DetMath.PI * 2;
  if (headingDelta < -DetMath.PI) headingDelta += DetMath.PI * 2;
  return {
    x: from.x + (to.x - from.x) * t,
    y: from.y + (to.y - from.y) * t,
    z: from.z + (to.z - from.z) * t,
    heading: from.heading + headingDelta * t,
    speed: from.speed + (to.speed - from.speed) * t,
    turnRate: from.turnRate + (to.turnRate - from.turnRate) * t,
    verticalSpeed: from.verticalSpeed + (to.verticalSpeed - from.verticalSpeed) * t,
    bank: from.bank + (to.bank - from.bank) * t,
    simTime: from.simTime + (to.simTime - from.simTime) * t
  };
}

// src/FlightCollision.ts
function segmentBox(from, to, box, radius) {
  const minX = box.minX - radius, maxX = box.maxX + radius;
  const minY = box.minY - radius, maxY = box.maxY + radius;
  const minZ = box.minZ - radius, maxZ = box.maxZ + radius;
  const dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z;
  let enter = 0;
  let exit = 1;
  for (const [origin, delta, low, high] of [
    [from.x, dx, minX, maxX],
    [from.y, dy, minY, maxY],
    [from.z, dz, minZ, maxZ]
  ]) {
    if (delta === 0) {
      if (origin < low || origin > high) return 1e9;
      continue;
    }
    let t0 = (low - origin) / delta;
    let t1 = (high - origin) / delta;
    if (t0 > t1) {
      const swap = t0;
      t0 = t1;
      t1 = swap;
    }
    if (t0 > enter) enter = t0;
    if (t1 < exit) exit = t1;
    if (enter > exit) return 1e9;
  }
  return enter;
}
function sweepFlight(world, from, to, radius) {
  const bounds = world.bounds;
  let best = null;
  const consider = (hit) => {
    if (!best || hit.t < best.t) best = hit;
  };
  const dx = to.x - bounds.centerX;
  const dz = to.z - bounds.centerZ;
  const mx = from.x - bounds.centerX;
  const mz = from.z - bounds.centerZ;
  const r2 = bounds.hardRadius * bounds.hardRadius;
  if (dx * dx + dz * dz > r2 || mx * mx + mz * mz > r2) {
    const vx = to.x - from.x, vz = to.z - from.z;
    const a = vx * vx + vz * vz;
    if (a > 1e-9) {
      const b = 2 * (mx * vx + mz * vz);
      const c = mx * mx + mz * mz - r2;
      const disc = b * b - 4 * a * c;
      if (disc >= 0) {
        const t = (-b - Math.sqrt(disc)) / (2 * a);
        if (t >= 0 && t <= 1) consider({ kind: "bounds", t });
      }
    }
    if (Math.hypot(dx, dz) > bounds.hardRadius) consider({ kind: "bounds", t: 1 });
  }
  if (to.y < bounds.minY || to.y > bounds.maxY) consider({ kind: "bounds", t: 1 });
  const distance = Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z);
  const steps = Math.max(1, Math.ceil(distance / Math.max(0.5, radius * 0.5)));
  for (let index = 1; index <= steps; index += 1) {
    const t = index / steps;
    const x = from.x + (to.x - from.x) * t;
    const y = from.y + (to.y - from.y) * t;
    const z = from.z + (to.z - from.z) * t;
    if (y < Math.max(0, world.terrainHeight(x, z)) + radius * 0.5) {
      consider({ kind: "terrain", t });
      break;
    }
  }
  const minX = Math.min(from.x, to.x) - radius;
  const maxX = Math.max(from.x, to.x) + radius;
  const minZ = Math.min(from.z, to.z) - radius;
  const maxZ = Math.max(from.z, to.z) + radius;
  for (const box of world.boxesInWindow(minX, minZ, maxX, maxZ)) {
    if (Math.max(box.minY, from.y, to.y) + radius < Math.min(box.maxY, from.y, to.y) - radius) continue;
    const t = segmentBox(from, to, box, radius);
    if (t <= 1) consider({ kind: "box", t });
  }
  return best;
}

// src/RaceCourse.ts
var COURSE_VERSION = 4;
var RING_COUNT = 12;
var MAX_ATTEMPTS = 8;
var REACTION_SECONDS_AT_MAX = 1.2;
var LIMIT_FACTOR = 1.6;
var MAX_TURN_RAD = 135 * DetMath.PI / 180;
var CLIMB_BUDGET = 0.6;
function generateRaceCourse(request) {
  const { world, params, citySeed, physicsVersion, variant } = request;
  const staticCollisionIdentity = request.staticCollisionIdentity ?? "legacy-no-static-snapshot";
  const bounds = world.bounds;
  const ringRadius = DetMath.max(8, DetMath.min(16, params.planeRadius * 3.4));
  const clearance = ringRadius + params.planeRadius * 1.5;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const waypoints = pickCityWaypoints(world, citySeed, physicsVersion, variant, attempt, ringRadius, clearance);
    if (!waypoints || waypoints.length < 5) continue;
    const path = smoothOpen(waypoints);
    const rings = placeRings(path, ringRadius, params);
    if (!rings) continue;
    orientRingNormals(rings);
    if (!validateCorridor(world, rings, params, clearance)) continue;
    return finalize(citySeed, physicsVersion, variant, rings, params, "generated", staticCollisionIdentity);
  }
  const arcRings = generateSeaArc(world, params, ringRadius, clearance);
  if (arcRings) return finalize(citySeed, physicsVersion, variant, arcRings.rings, params, "fallback", staticCollisionIdentity);
  return null;
}
function createCreatorGateCourse(request) {
  const { gates, params } = request;
  if (!gates.length || gates.length > 64) return null;
  if (gates.some((gate) => ![gate.x, gate.y, gate.z, gate.radius].every((value) => Number.isFinite(value)) || gate.radius <= 0)) return null;
  if (gates.some((gate) => {
    const normal = [gate.nx, gate.ny, gate.nz];
    return normal.some((value) => value !== void 0) && (!normal.every((value) => typeof value === "number" && Number.isFinite(value)) || DetMath.hypot(gate.nx ?? 0, gate.ny ?? 0, gate.nz ?? 0) < 1e-6);
  })) return null;
  const count = gates.length;
  const rings = gates.map((gate, index) => {
    const previous = gates[(index - 1 + count) % count];
    const next = gates[(index + 1) % count];
    let nx = gate.nx ?? next.x - previous.x, ny = gate.ny ?? next.y - previous.y, nz = gate.nz ?? next.z - previous.z;
    if (DetMath.hypot(nx, ny, nz) < 1e-6) {
      nx = 0;
      ny = 0;
      nz = 1;
    }
    const length = DetMath.hypot(nx, ny, nz);
    return { x: gate.x, y: gate.y, z: gate.z, nx: nx / length, ny: ny / length, nz: nz / length, radius: gate.radius };
  });
  const staticCollisionIdentity = request.staticCollisionIdentity ?? "legacy-no-static-snapshot";
  return finalize(request.citySeed, request.physicsVersion, request.variant, rings, params, "generated", staticCollisionIdentity);
}
function pickCityWaypoints(world, citySeed, physicsVersion, variant, attempt, ringRadius, clearance) {
  const { bounds } = world;
  const cityBoxes = world.boxes.filter(
    (box) => box.minX > bounds.centerX - bounds.softRadius * 0.7 && box.maxX < bounds.centerX + bounds.softRadius * 0.7 && box.minZ > bounds.centerZ - bounds.softRadius * 0.7 && box.maxZ < bounds.centerZ + bounds.softRadius * 0.7 && box.maxY > 5
    // 排除贴地薄板和海面带
  );
  if (cityBoxes.length < 10) return null;
  const sectorCount = 7;
  const sectors = new Array(sectorCount).fill(null);
  for (const box of cityBoxes) {
    const cx = (box.minX + box.maxX) / 2;
    const cz = (box.minZ + box.maxZ) / 2;
    const angle = DetMath.atan2(cz - bounds.centerZ, cx - bounds.centerX);
    const sector = DetMath.floor((angle + DetMath.PI) / (DetMath.PI * 2) * sectorCount) % sectorCount;
    if (!sectors[sector] || box.maxY > sectors[sector].maxY) sectors[sector] = box;
  }
  const waypoints = [];
  const startAngle = hashSeed(`${citySeed}:${physicsVersion}:${variant}:start:${attempt}`) * DetMath.PI * 2;
  waypoints.push({
    x: bounds.centerX + DetMath.cos(startAngle) * world.islandRadius * 1.3,
    y: DetMath.max(35, bounds.maxY * 0.4),
    z: bounds.centerZ + DetMath.sin(startAngle) * world.islandRadius * 1.3
  });
  const ringOrder = buildSnakeOrder(sectorCount, citySeed, physicsVersion, variant, attempt);
  for (const sectorIndex of ringOrder) {
    const box = sectors[sectorIndex];
    if (!box) continue;
    const cx = (box.minX + box.maxX) / 2;
    const cz = (box.minZ + box.maxZ) / 2;
    const awayX = cx - bounds.centerX;
    const awayZ = cz - bounds.centerZ;
    const dist = DetMath.hypot(awayX, awayZ) || 1;
    const halfW = (box.maxX - box.minX) / 2;
    const halfD = (box.maxZ - box.minZ) / 2;
    const offset = DetMath.max(halfW, halfD) + ringRadius + clearance * 0.5;
    const px = cx + awayX / dist * offset;
    const pz = cz + awayZ / dist * offset;
    const py = box.maxY + ringRadius;
    waypoints.push({ x: px, y: py, z: pz });
  }
  waypoints.push({
    x: bounds.centerX + DetMath.cos(startAngle + DetMath.PI) * world.islandRadius * 1.3,
    y: DetMath.max(35, bounds.maxY * 0.4),
    z: bounds.centerZ + DetMath.sin(startAngle + DetMath.PI) * world.islandRadius * 1.3
  });
  if (waypoints.length < 5) return null;
  return waypoints;
}
function buildSnakeOrder(sectorCount, citySeed, physicsVersion, variant, attempt) {
  const start = DetMath.floor(hashSeed(`${citySeed}:${physicsVersion}:${variant}:order:${attempt}`) * sectorCount);
  const order = [];
  let left = (start + 1) % sectorCount;
  let right = (start - 1 + sectorCount) % sectorCount;
  order.push(start);
  while (order.length < sectorCount) {
    if (order.length % 2 === 0) {
      order.push(right);
      right = (right - 1 + sectorCount) % sectorCount;
    } else {
      order.push(left);
      left = (left + 1) % sectorCount;
    }
  }
  return order;
}
function generateSeaArc(world, params, ringRadius, clearance) {
  const { bounds } = world;
  const radius = DetMath.min(bounds.softRadius * 0.9, DetMath.max(world.islandRadius * 1.25, bounds.softRadius * 0.72));
  const phase = hashSeed(`${world.islandRadius}:fallback`) * DetMath.PI * 2;
  const altitude = DetMath.max(35, (bounds.maxY - 40) * 0.5 + 30);
  const path = [];
  for (let index = 0; index < 7; index += 1) {
    const angle = phase + index / 7 * DetMath.PI * 2;
    const x = bounds.centerX + DetMath.cos(angle) * radius;
    const z = bounds.centerZ + DetMath.sin(angle) * radius;
    const terrain = DetMath.max(0, world.terrainHeight(x, z));
    path.push({ x, y: DetMath.max(altitude, terrain + clearance), z });
  }
  const closed = smoothClosed(path);
  const rings = placeRings(closed, ringRadius, params);
  if (rings) orientRingNormals(rings);
  if (!rings || !validateCorridor(world, rings, params, clearance)) return null;
  return { rings };
}
function courseIdentity(citySeed, physicsVersion, variant, rings, radius, staticCollisionIdentity) {
  const digest = rings.map((ring) => `${DetMath.round(ring.x)},${DetMath.round(ring.y)},${DetMath.round(ring.z)}`).join(";");
  return `course:v${COURSE_VERSION}:p${physicsVersion}:${citySeed}:${variant}:${DetMath.round(hashSeed(`${staticCollisionIdentity}:${digest}`) * 1e9)}:r${DetMath.round(radius)}`;
}
function finalize(citySeed, physicsVersion, variant, rings, params, kind, staticCollisionIdentity) {
  let length = 0;
  for (let index = 0; index < rings.length; index += 1) {
    const from = rings[index];
    const to = rings[(index + 1) % rings.length];
    length += DetMath.hypot(to.x - from.x, to.y - from.y, to.z - from.z);
  }
  const referenceMs = length / params.cruiseSpeed * 1e3;
  const timeLimitMs = DetMath.round(referenceMs * LIMIT_FACTOR);
  const courseId = courseIdentity(citySeed, physicsVersion, variant, rings, rings[0].radius, staticCollisionIdentity);
  return { kind, rings, timeLimitMs, referenceMs: DetMath.round(referenceMs), ringRadius: rings[0].radius, courseId, variant };
}
function smoothOpen(points) {
  let current = points;
  for (let round = 0; round < 2; round += 1) {
    const next = [current[0]];
    for (let index = 0; index < current.length - 1; index += 1) {
      const a = current[index];
      const b = current[index + 1];
      next.push({ x: a.x * 0.75 + b.x * 0.25, y: a.y * 0.75 + b.y * 0.25, z: a.z * 0.75 + b.z * 0.25 });
      next.push({ x: a.x * 0.25 + b.x * 0.75, y: a.y * 0.25 + b.y * 0.75, z: a.z * 0.25 + b.z * 0.75 });
    }
    next.push(current[current.length - 1]);
    current = next;
  }
  return current;
}
function smoothClosed(points) {
  let current = points;
  for (let round = 0; round < 2; round += 1) {
    const next = [];
    for (let index = 0; index < current.length; index += 1) {
      const a = current[index];
      const b = current[(index + 1) % current.length];
      next.push({ x: a.x * 0.75 + b.x * 0.25, y: a.y * 0.75 + b.y * 0.25, z: a.z * 0.75 + b.z * 0.25 });
      next.push({ x: a.x * 0.25 + b.x * 0.75, y: a.y * 0.25 + b.y * 0.75, z: a.z * 0.25 + b.z * 0.75 });
    }
    current = next;
  }
  return current;
}
function placeRings(path, ringRadius, params) {
  if (path.length < 4) return null;
  const cumulative = [0];
  for (let index = 1; index < path.length; index += 1) {
    const a = path[index - 1];
    const b = path[index];
    cumulative.push(cumulative[index - 1] + DetMath.hypot(b.x - a.x, b.y - a.y, b.z - a.z));
  }
  const total = cumulative[cumulative.length - 1];
  if (!(total > 0)) return null;
  const sampleAt = (distance) => {
    const target = DetMath.max(0, DetMath.min(total, distance));
    let index = 1;
    while (index < cumulative.length - 1 && cumulative[index] < target) index += 1;
    const span = cumulative[index] - cumulative[index - 1] || 1;
    const t = (target - cumulative[index - 1]) / span;
    const a = path[index - 1];
    const b = path[index];
    return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t };
  };
  const rings = [];
  const spacing = total / (RING_COUNT - 1);
  const minSpacing = params.maxSpeed * REACTION_SECONDS_AT_MAX;
  if (spacing < minSpacing) return null;
  for (let index = 0; index < RING_COUNT; index += 1) {
    const distance = index * spacing;
    const point = sampleAt(distance);
    const ahead = sampleAt(DetMath.min(total, distance + 1));
    const behind = sampleAt(DetMath.max(0, distance - 1));
    let nx = ahead.x - behind.x, ny = ahead.y - behind.y, nz = ahead.z - behind.z;
    const norm = DetMath.hypot(nx, ny, nz) || 1;
    if (!Number.isFinite(norm) || norm <= 0) return null;
    nx /= norm;
    ny /= norm;
    nz /= norm;
    if (![point.x, point.y, point.z, nx, ny, nz].every(Number.isFinite)) return null;
    rings.push({ x: point.x, y: point.y, z: point.z, nx, ny, nz, radius: ringRadius });
  }
  return rings;
}
function validateCorridor(world, rings, params, clearance) {
  const bounds = world.bounds;
  if (!courseTurnFeasible(rings, params)) return false;
  for (let index = 0; index < rings.length; index += 1) {
    const ring = rings[index];
    const next = rings[(index + 1) % rings.length];
    if (!world.isPointClear(ring.x, ring.y, ring.z, ring.radius)) return false;
    if (ring.y < bounds.minY + ring.radius || ring.y > bounds.maxY - ring.radius) return false;
    const spacing = DetMath.hypot(next.x - ring.x, next.y - ring.y, next.z - ring.z);
    if (spacing < params.maxSpeed * REACTION_SECONDS_AT_MAX) return false;
    const steps = DetMath.max(2, DetMath.ceil(spacing / DetMath.max(4, ring.radius)));
    for (let step = 1; step < steps; step += 1) {
      const t = step / steps;
      const x = ring.x + (next.x - ring.x) * t;
      const y = ring.y + (next.y - ring.y) * t;
      const z = ring.z + (next.z - ring.z) * t;
      if (!world.isPointClear(x, y, z, clearance * 0.8)) return false;
    }
  }
  return true;
}
function orientRingNormals(rings) {
  const dirs = [];
  for (let index = 0; index < rings.length - 1; index += 1) {
    const a = rings[index];
    const b = rings[index + 1];
    const length = DetMath.hypot(b.x - a.x, b.y - a.y, b.z - a.z) || 1;
    dirs.push({ x: (b.x - a.x) / length, y: (b.y - a.y) / length, z: (b.z - a.z) / length });
  }
  for (let index = 0; index < rings.length; index += 1) {
    const incoming = dirs[index - 1];
    const outgoing = dirs[index];
    let nx = (incoming?.x ?? 0) + (outgoing?.x ?? 0);
    let ny = (incoming?.y ?? 0) + (outgoing?.y ?? 0);
    let nz = (incoming?.z ?? 0) + (outgoing?.z ?? 0);
    let norm = DetMath.hypot(nx, ny, nz);
    if (!(norm > 1e-6) && outgoing) {
      nx = outgoing.x;
      ny = outgoing.y;
      nz = outgoing.z;
      norm = 1;
    }
    if (!(norm > 1e-6)) continue;
    rings[index] = { ...rings[index], nx: nx / norm, ny: ny / norm, nz: nz / norm };
  }
}
function courseTurnFeasible(rings, params) {
  const turnRadius = params.cruiseSpeed / params.turnRate;
  for (let index = 0; index + 1 < rings.length; index += 1) {
    const ring = rings[index];
    const next = rings[index + 1];
    const outX = next.x - ring.x, outZ = next.z - ring.z;
    const outLength = DetMath.hypot(outX, outZ);
    const legLength = DetMath.hypot(outX, next.y - ring.y, outZ);
    const climb = next.y - ring.y;
    const verticalRate = (climb > 0 ? params.climbRate : params.sinkRate) * CLIMB_BUDGET;
    if (DetMath.abs(climb) > legLength / params.cruiseSpeed * verticalRate) return false;
    if (index === 0) continue;
    const prev = rings[index - 1];
    const inX = ring.x - prev.x, inZ = ring.z - prev.z;
    const inLength = DetMath.hypot(inX, inZ);
    if (!(inLength > 0) || !(outLength > 0)) return false;
    const cos2 = (inX * outX + inZ * outZ) / (inLength * outLength);
    const turn = DetMath.acos(DetMath.max(-1, DetMath.min(1, cos2)));
    if (turn > MAX_TURN_RAD) return false;
    if (outLength < 2 * turnRadius * DetMath.sin(DetMath.min(turn, DetMath.PI / 2)) + ring.radius) return false;
  }
  return true;
}

// src/RaceMission.ts
var COUNTDOWN_MS = 3e3;
var COLLISION_PENALTY_MS = 3e3;
var COLLISION_PROTECTION_MS = 1e3;
function stepFixedCountdown(remainingMs, dtMs) {
  if (!Number.isFinite(remainingMs)) return { remainingMs, done: false };
  if (remainingMs <= 0) return { remainingMs: 0, done: true };
  if (!Number.isFinite(dtMs) || dtMs <= 0) return { remainingMs, done: false };
  const next = remainingMs - dtMs;
  if (next <= 0) return { remainingMs: 0, done: true };
  return { remainingMs: next, done: false };
}
var RaceMission = class {
  constructor(course, params) {
    this.course = course;
    this.params = params;
  }
  status = "countdown";
  countdownRemainingMs = COUNTDOWN_MS;
  elapsedMs = 0;
  penaltyMs = 0;
  collisions = 0;
  targetIndex = 0;
  progress = 0;
  protectionRemainingMs = 0;
  result = null;
  snapshot() {
    return {
      status: this.status,
      targetIndex: this.targetIndex,
      progress: this.progress,
      total: this.course.rings.length,
      elapsedMs: this.elapsedMs,
      remainingMs: Math.max(0, this.course.timeLimitMs - (this.elapsedMs + this.penaltyMs)),
      penaltyMs: this.penaltyMs,
      collisions: this.collisions,
      countdownRemainingMs: Math.max(0, this.countdownRemainingMs),
      result: this.result
    };
  }
  /** 倒计时推进（模拟时钟；调用方保证倒计时期间飞机位置冻结）。 */
  tickCountdown(dtMs) {
    if (this.status !== "countdown") return [];
    this.countdownRemainingMs -= dtMs;
    if (this.countdownRemainingMs > 0) return [{ type: "countdown-tick", remainingMs: this.countdownRemainingMs }];
    this.status = "racing";
    return [{ type: "countdown-done" }];
  }
  /**
   * 一个物理步：推进任务时钟并做穿环/超时判定。
   * teleport=true 不参与穿环检测。发生碰撞时，impactTime 是原始飞行段
   * 中的碰撞比例，只计入撞击前实际穿过的环，任务时钟仍只推进一次。
   */
  step(prev, next, dtMs, teleport = false, impactTime) {
    if (this.status !== "racing") return [];
    this.protectionRemainingMs = Math.max(0, this.protectionRemainingMs - dtMs);
    const events = [];
    if (!teleport) {
      let previousCrossingTime = 0;
      for (let guard = 0; guard < this.course.rings.length; guard += 1) {
        const crossing = ringCrossing(this.course.rings[this.targetIndex], prev, next, this.params.planeRadius * 0.5);
        if (!crossing || crossing.t < previousCrossingTime || impactTime !== void 0 && crossing.t >= impactTime) break;
        previousCrossingTime = crossing.t;
        this.progress += 1;
        events.push({ type: "ring-passed", index: this.targetIndex, progress: this.progress });
        if (this.targetIndex === this.course.rings.length - 1) {
          const elapsedAtCross = this.elapsedMs + crossing.t * dtMs;
          const finalMs = elapsedAtCross + this.penaltyMs;
          if (finalMs <= this.course.timeLimitMs) {
            this.settle(true, elapsedAtCross);
            events.push({ type: "finished", result: this.result });
            return events;
          }
          this.settle(false, this.elapsedMs + dtMs);
          events.push({ type: "failed", result: this.result });
          return events;
        }
        this.targetIndex += 1;
      }
    }
    this.elapsedMs += dtMs;
    if (this.elapsedMs + this.penaltyMs >= this.course.timeLimitMs) {
      this.settle(false, this.elapsedMs);
      events.push({ type: "failed", result: this.result });
    }
    return events;
  }
  /** 碰撞罚时：保护窗内不重复扣罚（§6.3）；保护期不跳环、不穿模由模拟层保证。 */
  onCollision() {
    if (this.status !== "racing" || this.protectionRemainingMs > 0) return [];
    this.protectionRemainingMs = COLLISION_PROTECTION_MS;
    this.penaltyMs += COLLISION_PENALTY_MS;
    this.collisions += 1;
    const events = [{ type: "penalty", totalPenaltyMs: this.penaltyMs }];
    if (this.elapsedMs + this.penaltyMs >= this.course.timeLimitMs) {
      this.settle(false, this.elapsedMs);
      events.push({ type: "failed", result: this.result });
    }
    return events;
  }
  /** 坠地/撞地失败：与超时同一结算路径，只结算一次。 */
  failCrash() {
    if (this.status !== "racing") return [];
    this.settle(false, this.elapsedMs);
    return [{ type: "failed", result: this.result }];
  }
  /** 提前放弃（退出/错误面板）：不结算成功成绩。 */
  abort() {
    if (this.status === "countdown" || this.status === "racing") this.status = "failed";
  }
  settle(finished, elapsedMs) {
    if (this.result) return;
    this.status = finished ? "finished" : "failed";
    this.result = { finished, elapsedMs: Math.round(elapsedMs), collisions: this.collisions, penaltyMs: this.penaltyMs, finalMs: Math.round(elapsedMs + this.penaltyMs) };
  }
};
function ringCrossing(ring, prev, next, planeSafeRadius) {
  const s0 = (prev.x - ring.x) * ring.nx + (prev.y - ring.y) * ring.ny + (prev.z - ring.z) * ring.nz;
  const s1 = (next.x - ring.x) * ring.nx + (next.y - ring.y) * ring.ny + (next.z - ring.z) * ring.nz;
  if (!(s0 < 0) || !(s1 >= 0)) return null;
  const t = s0 / (s0 - s1);
  if (!Number.isFinite(t) || t <= 0 || t > 1) return null;
  const x = prev.x + (next.x - prev.x) * t;
  const y = prev.y + (next.y - prev.y) * t;
  const z = prev.z + (next.z - prev.z) * t;
  const radial = Math.hypot(x - ring.x, y - ring.y, z - ring.z);
  if (radial > ring.radius - planeSafeRadius) return null;
  return { t };
}

// src/attitude.ts
var clamp = (value, min, max) => Math.max(min, Math.min(max, value));
var rotX = (angle) => {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return [1, 0, 0, 0, c, -s, 0, s, c];
};
var rotY = (angle) => {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return [c, 0, s, 0, 1, 0, -s, 0, c];
};
var rotZ = (angle) => {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return [c, -s, 0, s, c, 0, 0, 0, 1];
};
var multiply = (a, b) => [
  a[0] * b[0] + a[1] * b[3] + a[2] * b[6],
  a[0] * b[1] + a[1] * b[4] + a[2] * b[7],
  a[0] * b[2] + a[1] * b[5] + a[2] * b[8],
  a[3] * b[0] + a[4] * b[3] + a[5] * b[6],
  a[3] * b[1] + a[4] * b[4] + a[5] * b[7],
  a[3] * b[2] + a[4] * b[5] + a[5] * b[8],
  a[6] * b[0] + a[7] * b[3] + a[8] * b[6],
  a[6] * b[1] + a[7] * b[4] + a[8] * b[7],
  a[6] * b[2] + a[7] * b[5] + a[8] * b[8]
];
function flightAttitudeMatrix(attitude) {
  return multiply(multiply(rotY(attitude.yaw), rotZ(attitude.pitch)), rotX(attitude.roll));
}
function decomposeEulerXyz(matrix) {
  const m11 = matrix[0];
  const m12 = matrix[1];
  const m13 = matrix[2];
  const m22 = matrix[4];
  const m23 = matrix[5];
  const m32 = matrix[7];
  const m33 = matrix[8];
  const yaw = Math.asin(clamp(m13, -1, 1));
  if (Math.abs(m13) < 0.9999999) {
    return [Math.atan2(-m23, m33), yaw, Math.atan2(-m12, m11)];
  }
  return [Math.atan2(m32, m22), yaw, 0];
}
function flightPitchAngle(state) {
  return Math.atan2(state.verticalSpeed, Math.max(1e-3, state.speed));
}
function flightAttitude(state) {
  return { pitch: flightPitchAngle(state), yaw: -state.heading, roll: state.bank };
}
function flightEntityRotation(state) {
  return decomposeEulerXyz(flightAttitudeMatrix(flightAttitude(state)));
}

// src/trial.ts
var clamp2 = (value, min, max) => Math.max(min, Math.min(max, value));
var stopAt = (from, to, safeFraction) => {
  const t = clamp2(safeFraction, 0, 1);
  return {
    ...to,
    x: from.x + (to.x - from.x) * t,
    y: from.y + (to.y - from.y) * t,
    z: from.z + (to.z - from.z) * t
  };
};
function centreOf(anchors) {
  if (anchors.length === 0) return [0, 0, 0];
  let x = 0, y = 0, z = 0;
  for (const anchor of anchors) {
    x += anchor.position[0];
    y += anchor.position[1];
    z += anchor.position[2];
  }
  return [x / anchors.length, y / anchors.length, z / anchors.length];
}
function extentOf(anchors, centre) {
  let extent = 0;
  for (const anchor of anchors) {
    extent = Math.max(extent, Math.hypot(anchor.position[0] - centre[0], anchor.position[2] - centre[2]));
  }
  return extent;
}
function buildTrialCourse(options) {
  const centre = centreOf(options.anchors);
  const anchorsExtent = extentOf(options.anchors, centre);
  const radius = clamp2(options.radius ?? Math.max(70, anchorsExtent * 1.1), 24, 320);
  const gateCount = clamp2(Math.round(options.gateCount ?? 8), 2, 24);
  const diagonal = Math.max(200, radius * 2.4);
  const params = options.params ?? flightParamsFor(diagonal);
  const altitude = centre[1] + Math.max(24, radius * 0.35);
  const clearance = params.planeRadius * 2 + 8;
  const terrainAt = (x, z) => {
    if (!options.terrainHeight) return null;
    const sampled = options.terrainHeight(x, z);
    return sampled !== null && Number.isFinite(sampled) ? Math.max(0, sampled) : null;
  };
  const rings = [];
  for (let index = 0; index < gateCount; index += 1) {
    const angle = Math.PI * 2 * index / gateCount;
    const x = centre[0] + Math.cos(angle) * radius;
    const z = centre[2] + Math.sin(angle) * radius;
    const baseY = altitude + Math.sin(angle * 2) * Math.min(12, radius * 0.18);
    const terrainY = terrainAt(x, z);
    const y = terrainY === null ? baseY : Math.max(baseY, terrainY + clearance);
    rings.push({ x, y, z, nx: -Math.sin(angle), ny: 0, nz: Math.cos(angle), radius: 12 });
  }
  const circumference = Math.PI * 2 * radius;
  const referenceMs = Math.round(circumference / Math.max(1, params.cruiseSpeed) * 1e3);
  const timeLimitMs = Math.max(Math.round(options.timeLimitMs ?? 0), referenceMs * 3, 9e4);
  const course = {
    kind: "generated",
    rings,
    timeLimitMs,
    referenceMs,
    ringRadius: 12,
    courseId: `flight-trial-v1:${options.cityId}:${options.seed}:${gateCount}:${Math.round(radius)}`,
    variant: 1
  };
  const first = rings[0];
  const startDistance = radius >= 60 ? 28 : 14;
  const start = initialSimState({
    x: first.x - first.nx * startDistance,
    y: first.y,
    z: first.z - first.nz * startDistance,
    // Model/kernel forward is (cos heading, 0, sin heading): the tangent is +Z at gate 0.
    heading: Math.atan2(first.nz, first.nx)
  }, params);
  let unsafe = null;
  let safeRings = rings;
  let safeStart = start;
  if (options.courseSafety) {
    const verdict = options.courseSafety({ rings, start, params });
    if ("unsafe" in verdict) {
      unsafe = verdict.unsafe;
    } else {
      safeRings = [...verdict.rings];
      safeStart = verdict.start;
    }
  }
  const safeCourse = { ...course, rings: safeRings };
  return { course: safeCourse, params, start: safeStart, unsafe };
}
function createFlightTrial(options) {
  const { course, params, start, unsafe } = buildTrialCourse(options);
  const mission = new RaceMission(course, params);
  let state = start;
  let outcome = null;
  let reason = "";
  let settled = false;
  const snapshot = () => {
    const missionState = mission.snapshot();
    return {
      status: settled ? missionState.status : missionState.status === "countdown" ? "countdown" : "racing",
      outcome,
      reason,
      speed: state.speed,
      altitude: state.y,
      gatesPassed: missionState.progress,
      gateCount: course.rings.length,
      targetGate: missionState.targetIndex,
      elapsedMs: Math.round(missionState.elapsedMs),
      remainingMs: Math.round(missionState.remainingMs),
      countdownMs: Math.round(missionState.countdownRemainingMs),
      position: [state.x, state.y, state.z],
      heading: state.heading,
      collisionSurface,
      groundSurface: groundState
    };
  };
  const settle = (nextOutcome, nextReason) => {
    if (settled) return;
    settled = true;
    outcome = nextOutcome;
    reason = nextReason;
  };
  if (unsafe) settle("failure", unsafe);
  let groundState = options.terrainHeight ? "terrain" : "flat";
  const groundHeightAt = (x, z) => {
    if (!options.terrainHeight) return 0;
    const sampled = options.terrainHeight(x, z);
    if (sampled === null || !Number.isFinite(sampled)) {
      groundState = "unknown";
      return null;
    }
    return Math.max(0, sampled);
  };
  let collisionSurface = "unavailable";
  const step = (input, dtSeconds, wallDtSeconds) => {
    if (settled) return { outcome, reason, events: [] };
    const dt = Number.isFinite(dtSeconds) && dtSeconds > 0 ? dtSeconds : 1 / 60;
    const wallDt = wallDtSeconds === void 0 ? dt : Number.isFinite(wallDtSeconds) && wallDtSeconds >= 0 ? wallDtSeconds : dt;
    const missionState = mission.snapshot();
    if (missionState.status === "countdown") {
      const events2 = mission.tickCountdown(wallDt * 1e3);
      if (events2.some((event) => event.type === "countdown-done")) {
      }
      return { outcome: null, reason: "", events: events2 };
    }
    if (missionState.status !== "racing") {
      if (missionState.status === "finished") {
        settle("success", collisionSurface === "unavailable" ? "flight_trial_complete_unverified" : "flight_trial_complete");
      } else if (missionState.status === "failed") settle("failure", "flight_trial_failed");
      return { outcome, reason, events: [] };
    }
    const previous = state;
    state = stepFlight(state, input, dt, params);
    const ground = groundHeightAt(state.x, state.z);
    if (ground === null) {
      settle("failure", "flight_trial_terrain_unresolved");
      return { outcome, reason, events: mission.failCrash() };
    }
    if (state.y <= ground + params.planeRadius * 0.5) {
      const events2 = mission.failCrash();
      settle("failure", "flight_trial_ground_crash");
      return { outcome, reason, events: events2 };
    }
    if (options.collision) {
      const hit = options.collision({
        from: [previous.x, previous.y, previous.z],
        to: [state.x, state.y, state.z],
        heading: previous.heading,
        pitch: flightPitchAngle(previous),
        roll: previous.bank,
        halfLength: params.planeRadius,
        halfWidth: params.planeRadius,
        halfHeight: params.planeRadius
      });
      if (hit.kind === "contact" || hit.kind === "unresolved") {
        state = stopAt(previous, state, hit.safeFraction);
        settle("failure", hit.kind === "contact" ? "flight_trial_building_crash" : "flight_trial_collision_unresolved");
        return { outcome, reason, events: mission.failCrash() };
      }
      if (hit.kind === "unavailable") {
        collisionSurface = "unavailable";
        if (options.requireCollisionSurface) {
          settle("failure", "flight_trial_collision_surface_unavailable");
          return { outcome, reason, events: mission.failCrash() };
        }
      } else {
        collisionSurface = "available";
      }
    }
    const events = mission.step(
      { x: previous.x, y: previous.y, z: previous.z },
      { x: state.x, y: state.y, z: state.z },
      wallDt * 1e3
    );
    if (events.some((event) => event.type === "finished")) {
      settle("success", collisionSurface === "unavailable" ? "flight_trial_complete_unverified" : "flight_trial_complete");
    } else if (events.some((event) => event.type === "failed")) {
      const timedOut = mission.snapshot().remainingMs <= 0;
      settle("failure", timedOut ? "flight_trial_timeout" : "flight_trial_failed");
    }
    return { outcome, reason, events };
  };
  return Object.freeze({
    course,
    params,
    get state() {
      return state;
    },
    snapshot,
    target: () => course.rings[mission.snapshot().targetIndex] ?? null,
    step
  });
}
function flightHud(trial) {
  const snapshot = trial.snapshot();
  return {
    game: "miami.flight",
    mode: "race",
    status: snapshot.status,
    speed: Math.round(snapshot.speed * 10) / 10,
    altitude: Math.round(snapshot.altitude * 10) / 10,
    gatesPassed: snapshot.gatesPassed,
    gateCount: snapshot.gateCount,
    targetGate: snapshot.targetGate + 1,
    remainingSeconds: Math.ceil(snapshot.remainingMs / 1e3),
    countdownSeconds: Math.ceil(snapshot.countdownMs / 1e3),
    collisionSurface: snapshot.collisionSurface,
    groundSurface: snapshot.groundSurface,
    hint: snapshot.status === "countdown" ? "countdown" : snapshot.status === "finished" ? "flight complete" : snapshot.status === "failed" ? "flight failed" : "W/S throttle, A/D turn, Up/Down climb"
  };
}

// src/missionClock.ts
function createMissionClock(nowMs) {
  let startMs = null;
  let gameSeconds = 0;
  let creditedSeconds = 0;
  return {
    advance(dtSeconds) {
      const step = Number.isFinite(dtSeconds) && dtSeconds > 0 ? dtSeconds : 0;
      const now = nowMs();
      if (startMs === null) startMs = now - step * 1e3;
      gameSeconds += step;
      const wallSeconds = Number.isFinite(now) ? Math.max(0, (now - startMs) / 1e3) : 0;
      const target = Math.max(gameSeconds, wallSeconds);
      const delta = Math.max(0, target - creditedSeconds);
      creditedSeconds = Math.max(creditedSeconds, target);
      return delta;
    }
  };
}

// src/collision.ts
var clampFraction = (value) => typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
var toMetreVec = (value) => [toMeters(value[0]), toMeters(value[1]), toMeters(value[2])];
function readPhysicsSurface(context) {
  const surface = context?.physics;
  if (!surface || typeof surface.sweep !== "function") return void 0;
  return surface;
}
function createPhysicsProbe(surface) {
  if (!surface) return () => ({ kind: "unavailable" });
  return (query) => {
    let result;
    try {
      const request = {
        from: toMetreVec(query.from),
        to: toMetreVec(query.to),
        heading: query.heading,
        pitch: query.pitch,
        roll: query.roll,
        halfLength: toMeters(query.halfLength),
        halfWidth: toMeters(query.halfWidth),
        halfHeight: toMeters(query.halfHeight)
      };
      result = surface.sweep(request);
    } catch {
      return { kind: "unresolved", safeFraction: 0, reason: "physics_sweep_failed" };
    }
    if (!result || typeof result.status !== "string") {
      return { kind: "unresolved", safeFraction: 0, reason: "physics_result_invalid" };
    }
    const safeFraction = clampFraction(result.lastSafeFraction);
    if (result.status === "clear") return { kind: "clear" };
    if (result.status === "contact") {
      return { kind: "contact", safeFraction, obstacleId: result.contact?.obstacleId ?? null };
    }
    if (result.status === "unresolved") {
      return { kind: "unresolved", safeFraction, reason: result.reason };
    }
    return { kind: "unresolved", safeFraction: 0, reason: `physics_status_unknown:${result.status}` };
  };
}
function createPhysicsOverlapProbe(surface) {
  if (!surface) return () => ({ kind: "unavailable" });
  return (point, halfExtents) => {
    let result;
    try {
      result = surface.overlap({
        from: toMetreVec(point),
        to: toMetreVec(point),
        heading: 0,
        pitch: 0,
        roll: 0,
        halfLength: toMeters(halfExtents[0]),
        halfWidth: toMeters(halfExtents[1]),
        halfHeight: toMeters(halfExtents[2])
      });
    } catch {
      return { kind: "unresolved", safeFraction: 0, reason: "physics_overlap_failed" };
    }
    if (!result || typeof result.status !== "string") {
      return { kind: "unresolved", safeFraction: 0, reason: "physics_result_invalid" };
    }
    if (result.status === "clear") return { kind: "clear" };
    if (result.status === "contact") {
      return { kind: "contact", safeFraction: clampFraction(result.lastSafeFraction), obstacleId: result.contact?.obstacleId ?? null };
    }
    if (result.status === "unresolved") {
      return { kind: "unresolved", safeFraction: clampFraction(result.lastSafeFraction), reason: result.reason };
    }
    return { kind: "unresolved", safeFraction: 0, reason: `physics_status_unknown:${result.status}` };
  };
}

// src/units.ts
function flightAnchorsInKernelUnits(anchors) {
  return anchors.map((anchor) => ({
    position: [m(anchor.position[0]), m(anchor.position[1]), m(anchor.position[2])]
  }));
}
function createTerrainProbe(world) {
  return (x, z) => {
    try {
      const sample = world.terrainSample(toMeters(x), toMeters(z));
      const height = sample?.height;
      if (typeof height !== "number" || !Number.isFinite(height)) return null;
      return m(height);
    } catch {
      return null;
    }
  };
}

// src/courseSafety.ts
var DEFAULT_LIFT_STEP = 12;
var DEFAULT_MAX_LIFT = 400;
var DEFAULT_TERRAIN_STEP = 8;
var MAX_TERRAIN_SAMPLES = 512;
var SAFETY_EPSILON = 1e-9;
var U_TURN_RAD = Math.PI - 1e-6;
var isFree = (outcome) => outcome.kind === "clear";
var terrainClearance = (halfExtents) => halfExtents[1] * 2 + 8;
function readTerrain(terrainHeight, x, z) {
  if (!terrainHeight) return { kind: "absent" };
  const sample = terrainHeight(x, z);
  if (sample === null || sample === void 0 || !Number.isFinite(sample)) return { kind: "unknown" };
  return { kind: "known", height: sample };
}
function resolveHeight(input) {
  if (input.terrain.kind === "unknown") return { kind: "unresolved" };
  const floor = input.terrain.kind === "known" ? Math.max(input.baseY, input.terrain.height + input.clearance) : input.baseY;
  for (let lift = 0; lift <= input.maxLift; lift += input.liftStep) {
    const y = floor + lift;
    const outcome = input.overlap([input.x, y, input.z], input.halfExtents);
    if (outcome.kind === "contact") continue;
    if (!isFree(outcome)) return { kind: "unresolved" };
    return { kind: "resolved", height: y };
  }
  return { kind: "blocked" };
}
function sweepLeg(sweep, from, to, halfExtents) {
  if (!sweep) return { kind: "unavailable" };
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const dz = to[2] - from[2];
  return sweep({
    from,
    to,
    // Heading 0 points +X (the collision index's own convention), so the
    // body's long axis follows the leg; the pitch is the leg's climb angle.
    heading: Math.atan2(dz, dx),
    pitch: Math.atan2(dy, Math.max(1e-3, Math.hypot(dx, dz))),
    roll: 0,
    halfLength: halfExtents[0],
    halfWidth: halfExtents[1],
    halfHeight: halfExtents[2]
  });
}
function terrainAlongLeg(input) {
  if (!input.terrainHeight) return { blocked: false, unknown: false };
  const dx = input.to[0] - input.from[0];
  const dy = input.to[1] - input.from[1];
  const dz = input.to[2] - input.from[2];
  const length = Math.hypot(dx, dy, dz);
  const count = Math.min(MAX_TERRAIN_SAMPLES, Math.ceil(length / input.step) + 1);
  let blocked = false;
  let unknown = false;
  for (let index = 0; index < count; index += 1) {
    const t = count === 1 ? 0 : index / (count - 1);
    const x = input.from[0] + dx * t;
    const z = input.from[2] + dz * t;
    const y = input.from[1] + dy * t;
    const verdict = readTerrain(input.terrainHeight, x, z);
    if (verdict.kind === "unknown") {
      unknown = true;
      continue;
    }
    if (verdict.kind === "absent") continue;
    if (y - verdict.height < input.clearance - SAFETY_EPSILON) blocked = true;
  }
  return { blocked, unknown };
}
function flightEnvelope(flight) {
  if (!flight) return null;
  const { climbRate, sinkRate, minSpeed, turnRate } = flight;
  if (![climbRate, sinkRate, minSpeed, turnRate].every(Number.isFinite)) return null;
  if (!(minSpeed > 0) || !(turnRate > 0)) return null;
  return {
    maxClimb: Math.atan2(climbRate, minSpeed),
    maxDescent: Math.atan2(sinkRate, minSpeed),
    minTurnRadius: minSpeed / turnRate
  };
}
function groundTrack(from, to) {
  const dx = to[0] - from[0];
  const dz = to[2] - from[2];
  const length = Math.hypot(dx, dz);
  if (!(length > 1e-9)) return null;
  return { x: dx / length, z: dz / length, length };
}
function checkCourseSafety(options) {
  const liftStep = Math.max(1, options.liftStep ?? DEFAULT_LIFT_STEP);
  const maxLift = options.maxLift ?? DEFAULT_MAX_LIFT;
  const terrainStep = Math.max(1, options.terrainStep ?? DEFAULT_TERRAIN_STEP);
  const { overlap, halfExtents } = options;
  const clearance = terrainClearance(halfExtents);
  let unresolvedChecks = 0;
  const blockedRings = [];
  const blockedSegments = [];
  const terrainBlockedSegments = [];
  const unreachableLegs = [];
  const unreachableTurns = [];
  const spawnTerrain = readTerrain(options.terrainHeight, options.start[0], options.start[2]);
  const spawnVerdict = resolveHeight({
    overlap,
    terrain: spawnTerrain,
    x: options.start[0],
    z: options.start[2],
    baseY: options.start[1],
    halfExtents,
    clearance,
    liftStep,
    maxLift
  });
  let spawn = options.start;
  if (spawnVerdict.kind === "resolved") {
    spawn = [options.start[0], spawnVerdict.height, options.start[2]];
  } else if (spawnVerdict.kind === "blocked") {
    blockedRings.push(-1);
  } else {
    unresolvedChecks += 1;
  }
  const ringHeights = [];
  options.rings.forEach((ring, index) => {
    const terrain = readTerrain(options.terrainHeight, ring.x, ring.z);
    const verdict = resolveHeight({
      overlap,
      terrain,
      x: ring.x,
      z: ring.z,
      baseY: ring.y,
      halfExtents,
      clearance,
      liftStep,
      maxLift
    });
    if (verdict.kind === "resolved") {
      ringHeights.push(verdict.height);
      return;
    }
    if (verdict.kind === "blocked") blockedRings.push(index);
    else unresolvedChecks += 1;
    ringHeights.push(ring.y);
  });
  const ringPoints = options.rings.map(
    (ring, index) => [ring.x, ringHeights[index], ring.z]
  );
  const legs = [];
  if (ringPoints.length > 0) legs.push({ from: spawn, to: ringPoints[0] });
  for (let index = 0; index + 1 < ringPoints.length; index += 1) {
    legs.push({ from: ringPoints[index], to: ringPoints[index + 1] });
  }
  legs.forEach((leg, index) => {
    const outcome = sweepLeg(options.sweep, leg.from, leg.to, halfExtents);
    if (outcome.kind === "contact") blockedSegments.push(index);
    else if (!isFree(outcome)) unresolvedChecks += 1;
  });
  legs.forEach((leg, index) => {
    const verdict = terrainAlongLeg({
      terrainHeight: options.terrainHeight,
      from: leg.from,
      to: leg.to,
      clearance,
      step: terrainStep
    });
    if (verdict.blocked) terrainBlockedSegments.push(index);
    if (verdict.unknown) unresolvedChecks += 1;
  });
  const envelope = flightEnvelope(options.flight);
  if (!envelope) {
    unresolvedChecks += 1;
  } else {
    legs.forEach((leg, index) => {
      const dy = leg.to[1] - leg.from[1];
      const run = Math.hypot(leg.to[0] - leg.from[0], leg.to[2] - leg.from[2]);
      const angle = Math.atan2(dy, run);
      if (dy > 0 && angle > envelope.maxClimb + SAFETY_EPSILON) unreachableLegs.push(index);
      else if (dy < 0 && -angle > envelope.maxDescent + SAFETY_EPSILON) unreachableLegs.push(index);
    });
    for (let index = 0; index + 1 < legs.length; index += 1) {
      const incoming = groundTrack(legs[index].from, legs[index].to);
      const outgoing = groundTrack(legs[index + 1].from, legs[index + 1].to);
      if (!incoming || !outgoing) {
        unresolvedChecks += 1;
        continue;
      }
      const cosine = Math.max(-1, Math.min(1, incoming.x * outgoing.x + incoming.z * outgoing.z));
      const theta = Math.acos(cosine);
      if (theta >= U_TURN_RAD) {
        unreachableTurns.push(index);
        continue;
      }
      const required = envelope.minTurnRadius * Math.tan(theta / 2);
      if (incoming.length < required - SAFETY_EPSILON || outgoing.length < required - SAFETY_EPSILON) {
        unreachableTurns.push(index);
      }
    }
  }
  const safe = blockedRings.length === 0 && blockedSegments.length === 0 && terrainBlockedSegments.length === 0 && unreachableLegs.length === 0 && unreachableTurns.length === 0 && unresolvedChecks === 0;
  return {
    safe,
    spawn,
    ringHeights,
    blockedRings,
    blockedSegments,
    terrainBlockedSegments,
    unreachableLegs,
    unreachableTurns,
    unresolvedChecks
  };
}

// src/run.ts
var down = (actions, key) => actions[key] === true;
function flightInputFrom(actions) {
  return {
    throttleUp: down(actions, "KeyW") || down(actions, "thrust") && !down(actions, "ArrowUp"),
    throttleDown: down(actions, "KeyS"),
    turnLeft: down(actions, "KeyA") || down(actions, "ArrowLeft"),
    turnRight: down(actions, "KeyD") || down(actions, "ArrowRight"),
    pitchUp: down(actions, "ArrowUp"),
    pitchDown: down(actions, "ArrowDown")
  };
}
var semanticValue = (value) => typeof value === "number" ? value : value ? 1 : 0;
function flightInputFromActions(input) {
  const legacy = flightInputFrom(input.actions());
  const semantic = (name) => {
    const read = input.action;
    if (typeof read !== "function") return 0;
    return semanticValue(read.call(input, name));
  };
  const mapped = (name) => {
    const probe = input.actionMapped;
    const read = input.action;
    if (typeof probe !== "function" || typeof read !== "function") return false;
    try {
      return probe.call(input, name) === true;
    } catch {
      return false;
    }
  };
  const throttle = semantic("throttle");
  const steer = semantic("steer");
  const pitch = semantic("pitch");
  const throttleMapped = mapped("throttle");
  const steerMapped = mapped("steer");
  const pitchMapped = mapped("pitch");
  return {
    throttleUp: throttle > 0 || !throttleMapped && throttle === 0 && legacy.throttleUp,
    throttleDown: throttle < 0 || !throttleMapped && throttle === 0 && legacy.throttleDown,
    turnLeft: steer < 0 || !steerMapped && steer === 0 && legacy.turnLeft,
    turnRight: steer > 0 || !steerMapped && steer === 0 && legacy.turnRight,
    pitchUp: pitch > 0 || !pitchMapped && pitch === 0 && legacy.pitchUp,
    pitchDown: pitch < 0 || !pitchMapped && pitch === 0 && legacy.pitchDown
  };
}
var flightRun = defineGameV2({
  id: "miami.flight",
  setup(context) {
    const header = context.world.header();
    const anchors = context.world.anchors({ limit: 64 }).items;
    const terrainProbe = createTerrainProbe(context.world);
    const surface = readPhysicsSurface(context);
    const overlap = createPhysicsOverlapProbe(surface);
    const collision = createPhysicsProbe(surface);
    const trial = createFlightTrial({
      cityId: header.cityId,
      seed: header.seed,
      // The world API speaks metres, the kernel speaks City layout units: the
      // conversion happens once, at this boundary.
      anchors: flightAnchorsInKernelUnits(anchors.map((anchor) => ({ position: anchor.position }))),
      // Real terrain: the ground floor follows the sampled height. The probe
      // answers null when the host cannot sample the terrain.
      terrainHeight: terrainProbe,
      // Real buildings: the host's frozen solid set, swept every fixed step.
      // A missing surface stays visible instead of reading as "no obstacles".
      collision,
      // The host injects the frozen collision surface on the formal Run path
      // (compileRunPhysics), so a flight that could not be checked for
      // buildings is a failure, not a quietly unverified success.
      requireCollisionSurface: true,
      // Course safety: the spawn point, every checkpoint and the corridor
      // between them are checked against the same frozen collision index the
      // flight itself is swept against. A blocked checkpoint is lifted into
      // free air; a course that cannot be made safe fails the run before the
      // first tick.
      courseSafety: ({ rings, start, params }) => {
        if (!surface) return { rings, start };
        const report = checkCourseSafety({
          start: [start.x, start.y, start.z],
          rings,
          halfExtents: [params.planeRadius, params.planeRadius, params.planeRadius],
          overlap,
          // The corridor is swept, not sampled: a midpoint check cannot see
          // the wall standing between two checkpoints.
          sweep: collision,
          terrainHeight: terrainProbe,
          // The flight envelope: the climb / descent angles and the turn
          // radii of the corridor are decided against the aircraft the
          // kernel actually flies. Without it the safety pass cannot decide
          // the corridor at all.
          flight: {
            climbRate: params.climbRate,
            sinkRate: params.sinkRate,
            minSpeed: params.minSpeed,
            cruiseSpeed: params.cruiseSpeed,
            turnRate: params.turnRate
          }
        });
        if (!report.safe) {
          return { unsafe: report.unresolvedChecks > 0 ? "flight_trial_course_unresolved" : "flight_trial_course_unsafe" };
        }
        return {
          rings: rings.map((ring, index) => ({ ...ring, y: report.ringHeights[index] })),
          // The spawn keeps its own verified height: the safety pass may have
          // lifted it away from the first checkpoint's height.
          start: { ...start, x: report.spawn[0], y: report.spawn[1], z: report.spawn[2] }
        };
      }
    });
    const plane = context.entities.spawn("plane", {
      position: [trial.state.x, trial.state.y, trial.state.z],
      rotation: flightEntityRotation(trial.state),
      scale: [1.4, 1.4, 1.4]
    });
    const entities = [plane];
    for (const gate of trial.course.rings) {
      entities.push(context.entities.spawn("gate", {
        position: [gate.x, gate.y, gate.z],
        rotation: [0, Math.atan2(gate.nx, gate.nz), 0],
        scale: [gate.radius, gate.radius, gate.radius]
      }));
    }
    context.ui.setHud(flightHud(trial));
    context.camera?.follow(plane, { mode: "chase" });
    let finished = false;
    const missionClock = createMissionClock(() => {
      const clock = context.clock;
      return typeof clock?.activeRunMs === "function" ? clock.activeRunMs() : performance.now();
    });
    context.onFixedUpdate((dtSeconds) => {
      if (finished) return;
      const wallDt = missionClock.advance(dtSeconds);
      const result = trial.step(flightInputFromActions(context.input), dtSeconds, wallDt);
      const state = trial.state;
      context.entities.update(plane, {
        position: [state.x, state.y, state.z],
        rotation: flightEntityRotation(state)
      });
      context.ui.setHud(flightHud(trial));
      if (result.outcome) {
        finished = true;
        context.finish(result.outcome, result.reason);
      }
    });
    context.onDispose(() => {
      context.camera?.release();
      for (const entity of entities) context.entities.destroy(entity);
    });
  }
});

// src/index.ts
var index_default = defineGameV2({
  id: "miami.flight",
  setup(context) {
    context.onStart(async () => {
      context.finish("success", "flight_preview_shell: flight kernel shipped; interactive shell is PR-08 wiring");
    });
  }
});
export {
  COLLISION_PENALTY_MS,
  COLLISION_PROTECTION_MS,
  COUNTDOWN_MS,
  COURSE_VERSION,
  EMPTY_INPUT,
  EMPTY_PROFILE,
  MAX_RECORDS,
  MAX_TURN_RAD,
  PHYSICS_VERSION,
  PROFILE_KEY,
  RaceMission,
  VEHICLE_PHYSICS_VERSION,
  buildTrialCourse,
  courseTurnFeasible,
  createCreatorGateCourse,
  createFlightTrial,
  createPhysicsOverlapProbe,
  createPhysicsProbe,
  createTerrainProbe,
  decomposeEulerXyz,
  index_default as default,
  flightAnchorsInKernelUnits,
  flightAttitude,
  flightAttitudeMatrix,
  flightEntityRotation,
  flightHud,
  flightInputFrom,
  flightInputFromActions,
  flightParamsFor,
  flightPitchAngle,
  flightRun,
  generateRaceCourse,
  initialSimState,
  lerpSim,
  mergeRecord,
  parseProfile,
  readPhysicsSurface,
  ringCrossing,
  stepFixedCountdown,
  stepFlight,
  sweepFlight,
  vehicleFlightParams
};
//# sourceMappingURL=game.js.map

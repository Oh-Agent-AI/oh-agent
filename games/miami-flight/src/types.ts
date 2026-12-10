/** 飞行输入词表（自 game/types.ts 外置，逐字段一致）：固定步内核的唯一输入面。 */
export type FlightInputState = {
  throttleUp: boolean; // W：加速
  throttleDown: boolean; // S：减速
  turnLeft: boolean; // A：左转
  turnRight: boolean; // D：右转
  pitchUp: boolean; // ArrowUp：爬升
  pitchDown: boolean; // ArrowDown：下降
};

export const EMPTY_INPUT: FlightInputState = {
  throttleUp: false, throttleDown: false, turnLeft: false, turnRight: false, pitchUp: false, pitchDown: false,
};

/** 三维向量（内核、世界面与实体变换共用的不可变三元组）。 */
export type FlightVec3 = readonly [number, number, number];

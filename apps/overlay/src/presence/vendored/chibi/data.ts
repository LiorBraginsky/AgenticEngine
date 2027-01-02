import type { Line, Pt } from "./num.js";

export const STATES = ["idle", "listening", "thinking", "working", "speaking"] as const;
export type State = (typeof STATES)[number];

export const BODIES = [
  "pockets", "stand", "work", "listen", "speak", "think", "mute", "edge", "doze",
  "down", "speak1", "speak2", "think1", "listen1", "listen2",
] as const;
export type BodyName = (typeof BODIES)[number];

export interface BodyParts {
  readonly body: string;
  readonly tail?: string;
  readonly front?: string;
  readonly tailRoot: Pt;
  readonly eyes?: Pt;
  readonly roll?: number;
  readonly hairBehind?: boolean;
  readonly elbow?: Pt;
  readonly cut?: Pt;
}

const LISTEN = { tail: "lisT", tailRoot: [1285, 1390], hairBehind: true } as const;
const SPEAK = { tail: "speT", tailRoot: [1210, 1530] } as const;
const THINK = { tail: "thiT", tailRoot: [1150, 1530] } as const;
export const PARTS: Readonly<Record<BodyName, BodyParts>> = {
  stand: { body: "body", tail: "tail", tailRoot: [1140, 1560] },
  work: { body: "wrk", tail: "tailS", tailRoot: [1300, 1790] },
  listen: { ...LISTEN, body: "lisB", front: "lisF", eyes: [951, 788], roll: 0.03, elbow: [1400, 1120], cut: [1060, 930] },
  mute: { ...SPEAK, body: "dowB" },
  speak: { ...SPEAK, body: "speB", front: "speF", eyes: [1036, 676], roll: 0.2, elbow: [720, 1170], cut: [1090, 970] },
  think: { ...THINK, body: "thiB", front: "thiF", eyes: [1043, 666], roll: 0.02, elbow: [770, 1190], cut: [1090, 960] },
  pockets: { ...SPEAK, body: "pocB", eyes: [1018, 680], roll: 0.06 },
  down: { ...SPEAK, body: "dowB" },
  speak1: { ...SPEAK, body: "speB1" },
  speak2: { ...SPEAK, body: "speB2" },
  think1: { ...THINK, body: "thiB1" },
  listen1: { ...LISTEN, body: "lisB1" },
  listen2: { ...LISTEN, body: "lisB2" },
  edge: { body: "edgB", tail: "edgT", tailRoot: [1295, 1480], eyes: [1562, 690], roll: -0.03 },
  doze: { body: "slbR", tailRoot: [1295, 1480], eyes: [1292, 918], roll: -0.12, hairBehind: true },
};
export const EDGE_CUT = 1676;

const TRUNKS = {
  pockets: [[850, 1010], [1230, 1010], [770, 1440], [1205, 1440], [850, 1650], [1165, 1650], [806, 1990], [1187, 1990], [1045, 930]],
  think: [[905, 1000], [1240, 1010], [735, 1470], [1140, 1470], [845, 1670], [1068, 1670], [800, 1990], [1140, 1990], [1040, 930]],
  listen: [[745, 1090], [1290, 1080], [905, 1420], [1295, 1320], [810, 1650], [1185, 1650], [760, 1990], [1228, 1990], [1030, 1040]],
  stand: [[800, 1140], [1180, 1090], [690, 1530], [1140, 1560], [812, 1710], [1068, 1710], [755, 1990], [1150, 1990], [1010, 950]],
} satisfies Record<string, Line>;
type Arms = readonly [elbowL: Pt, handL: Pt, elbowR: Pt, handR: Pt];
const POCKET_ARM = [[1325, 1190], [1225, 1300]] as const;
const RESTING_ARM = [[690, 1300], [770, 1555]] as const;
const DOWN_ARMS = [[735, 1220], [700, 1450], [1290, 1220], [1290, 1450]] as const;
export const ARMS: Readonly<Partial<Record<BodyName, Arms>>> = {
  pockets: [[695, 1190], [790, 1300], ...POCKET_ARM],
  down: DOWN_ARMS,
  speak1: [[790, 1200], [590, 1240], ...POCKET_ARM],
  speak2: [[790, 1240], [720, 990], ...POCKET_ARM],
  speak: [[720, 1170], [715, 890], ...POCKET_ARM],
  think1: [[740, 1210], [560, 1030], [1190, 1200], [840, 1270]],
  think: [[770, 1200], [860, 950], [1190, 1200], [930, 1215]],
  listen1: [...RESTING_ARM, [1260, 1230], [1380, 1290]],
  listen2: [...RESTING_ARM, [1300, 1170], [1450, 970]],
  listen: [...RESTING_ARM, [1400, 1120], [1420, 860]],
  mute: DOWN_ARMS,
  stand: [[710, 1200], [530, 1220], [1230, 1250], [1418, 1320]],
};
const trunkOf = (body: BodyName): Line => {
  if (body.startsWith("listen")) return TRUNKS.listen;
  if (body.startsWith("think")) return TRUNKS.think;
  return body === "stand" ? TRUNKS.stand : TRUNKS.pockets;
};
export const KEYS: ReadonlyMap<BodyName, Line> = new Map(BODIES.map((b) => [b, [...trunkOf(b), ...(ARMS[b] ?? [])]]));

const VIA: Readonly<Partial<Record<BodyName, readonly BodyName[]>>> = {
  stand: ["down"],
  speak: ["speak1", "speak2"],
  think: ["speak1", "think1"],
  listen: ["down", "listen1", "listen2"],
};
export function pathOf(from: BodyName, to: BodyName): readonly BodyName[] {
  const back = [...(VIA[from] ?? [])], on = [...(VIA[to] ?? [])];
  let common: BodyName | undefined;
  while (back.length > 0 && back[0] === on[0]) {
    common = back.shift();
    on.shift();
  }
  const path = [from, ...back.reverse(), ...(common === undefined ? [] : [common]), ...on, to];
  return from === "mute" || to === "mute" ? path.filter((b) => b !== "down") : path;
}

export interface Sleeper {
  readonly body: string;
  readonly whole: string;
  readonly neck: Pt;
  readonly way: 1 | -1;
  readonly ears: readonly [Pt, Pt];
  readonly middle: Pt;
  readonly head: Line;
  readonly still: Line;
}

export const HEAD: Line = [
  [398, 250], [1262, 36], [615, 165], [902, 245], [779, 25], [923, 150], [1023, 172], [694, 287], [1077, 213], [1321, 351], [523, 510], [821, 255],
  [800, 800], [1100, 700], [1016, 835], [1010, 936], [730, 890], [516, 644], [360, 644], [520, 1030], [1590, 370], [1580, 720], [950, 740],
];
export const ASLEEP: Readonly<Record<"left" | "right", Sleeper>> = {
  right: {
    body: "slbR", whole: "slpR", neck: [1430, 1130], way: 1, ears: [[1050, 440], [1800, 590]], middle: [1390, 800],
    head: [
      [1050, 430], [1828, 570], [1146, 352], [1440, 530], [1330, 240], [1477, 357], [1540, 368], [1191, 518], [1584, 625], [1718, 830], [1039, 687],
      [1361, 548], [1190, 1010], [1408, 1080], [1266, 1130], [1294, 1176], [1170, 1106], [1014, 854], [840, 910], [1164, 1254], [1940, 800],
      [1900, 1000], [1354, 1070],
    ],
    still: [[1440, 1120], [1600, 1200], [1240, 1205], [1300, 1320], [1000, 1440]],
  },
  left: {
    body: "slbL", whole: "slpL", neck: [575, 1130], way: -1, ears: [[190, 580], [960, 420]], middle: [620, 800],
    head: [
      [180, 554], [936, 400], [654, 370], [502, 562], [545, 262], [368, 410], [600, 386], [386, 571], [743, 500], [912, 657], [270, 786], [457, 607],
      [530, 1074], [770, 994], [694, 1126], [680, 1166], [500, 1114], [270, 974], [140, 980], [330, 1230], [1070, 714], [1094, 860], [670, 1000],
    ],
    still: [[440, 1112], [360, 1200], [790, 1190], [720, 1320], [950, 1420]],
  },
};

export const MUTE_HEAD_FROM: Line = [
  [372, 253], [1217, 41], [495, 516], [1276, 357], [1200, 182], [465, 361], [597, 168], [749, 32], [896, 233], [826, 253], [499, 650], [708, 892],
  [709, 619], [1030, 745], [939, 740], [1005, 420], [778, 517], [805, 768], [657, 794], [1110, 679], [1231, 605], [1030, 840], [1034, 917],
  [1568, 376], [1565, 679], [521, 1029], [1426, 811], [598, 450], [1120, 246],
];
export const MUTE_HEAD: Line = [
  [568, 181], [1365, 150], [672, 454], [1353, 428], [1346, 271], [652, 290], [792, 121], [954, 19], [1075, 242], [1039, 261], [715, 585], [966, 781],
  [887, 556], [1179, 703], [1140, 696], [1189, 464], [959, 483], [991, 689], [863, 660], [1244, 652], [1312, 604], [1155, 785], [1095, 865],
  [1481, 471], [1457, 633], [616, 846], [1269, 894], [785, 387], [1256, 302],
];
export const MUTE_BODY_FROM: Line = [
  [734, 1220], [701, 1450], [1290, 1450], [1290, 1220], [676, 1353], [766, 1365], [713, 1503], [773, 1136], [684, 1281], [1305, 1365], [1215, 1353],
  [1269, 1503], [1281, 1136], [1317, 1281], [858, 1160], [1167, 1160], [969, 1184], [1095, 1184], [906, 1220], [1119, 1220], [766, 1462],
  [1211, 1462], [991, 1462], [766, 1566], [1203, 1566], [829, 938], [1256, 955], [792, 1812], [1167, 1812], [664, 1982], [1317, 1982], [1041, 991],
  [612, 1985], [700, 1830], [800, 1790], [930, 1960], [1040, 1960], [1180, 1800], [1260, 1830], [1325, 1985], [800, 1700], [1160, 1700],
];
export const MUTE_BODY: Line = [
  [737, 1172], [646, 1164], [1377, 1136], [1305, 1172], [646, 1192], [701, 1196], [693, 1071], [794, 1034], [701, 1245], [1418, 1202], [1322, 1184],
  [1334, 1071], [1257, 1031], [1293, 1252], [858, 1184], [1172, 1184], [970, 1169], [1097, 1166], [899, 1213], [1122, 1206], [760, 1433],
  [1219, 1433], [995, 1462], [751, 1568], [1204, 1573], [835, 927], [1246, 931], [791, 1812], [1170, 1813], [663, 1982], [1320, 1982], [1036, 989],
  [610, 1984], [699, 1831], [799, 1790], [930, 1960], [1041, 1959], [1183, 1801], [1263, 1832], [1328, 1985], [797, 1701], [1163, 1701],
];
export const MUTE_TAIL_FROM: Line = [[1474, 1238], [1575, 1378], [1305, 1624], [1440, 1480]];
export const MUTE_TAIL: Line = [[1474, 1240], [1592, 1390], [1305, 1624], [1440, 1480]];
export const MUTE_TAIL_ROOT: Pt = [1203, 1549];

export const TYPING = ["seaU", "wrkL", "wrkR", "wrk"] as const;
export const TYPING_HANDS: readonly (readonly [Pt, Pt])[] = [
  [[815, 1400], [1085, 1470]], [[815, 1400], [1060, 1525]], [[845, 1490], [1085, 1470]], [[850, 1525], [1065, 1535]],
];
export const KNUCKLES: readonly [Line, Line] = [
  [[796, 1526], [828, 1514], [858, 1502], [890, 1499]],
  [[1046, 1512], [1070, 1527], [1094, 1542], [1106, 1556]],
];
export const FINGERTIPS: readonly [Line, Line] = [
  [[812, 1568], [846, 1582], [882, 1580], [916, 1566]],
  [[974, 1560], [1012, 1574], [1048, 1582], [1086, 1580]],
];

// 모의 도면 PDF. 실제 현장 도면은 저장소에 넣지 않는다.
import { readFile } from 'node:fs/promises';

import fontkit from '@pdf-lib/fontkit';
import { PDFDocument, rgb } from 'pdf-lib';

const ttf = await readFile(
  new URL('../public/fonts/NanumGothic-Regular.ttf', import.meta.url),
);
const black = rgb(0, 0, 0);

// texts: [글자, x, y, 크기?], boxes: [x, y, 너비, 높이]
async function drawing({
  texts,
  boxes = [],
  size = [1191, 842],
  frame = true,
}) {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const font = await doc.embedFont(ttf, { subset: false });
  const page = doc.addPage(size);
  const all = frame ? [[20, 20, size[0] - 40, size[1] - 40], ...boxes] : boxes;

  for (const [x, y, width, height] of all) {
    // CAD 출력처럼 네 변을 각각 선분으로 그린다
    const corners = [
      [x, y],
      [x + width, y],
      [x + width, y + height],
      [x, y + height],
      [x, y],
    ];

    for (let i = 0; i < 4; i++) {
      const [a, b] = [corners[i], corners[i + 1]];
      page.drawLine({
        start: { x: a[0], y: a[1] },
        end: { x: b[0], y: b[1] },
        thickness: 1,
        color: black,
      });
    }
  }

  for (const [text, x, y, fontSize = 8] of texts) {
    page.drawText(text, { x, y, size: fontSize, font });
  }

  return Buffer.from(await doc.save());
}

const plan = (texts, boxes) => drawing({ texts, boxes });

function wallSchedule(rows) {
  const texts = [
    ['WALL NO.', 60, 760],
    ['층수', 120, 760],
    ['수직근', 220, 760],
    ['수평근', 320, 760],
  ];

  for (const [i, [tag, floor, vert, horiz]] of rows.entries()) {
    const y = 740 - i * 20;
    texts.push(
      [tag, 60, y],
      [floor, 120, y],
      ['200', 170, y],
      [vert, 220, y],
      [horiz, 320, y],
    );
  }

  return drawing({ texts });
}

// 보·기둥: 부호가 열 제목, 항목이 행
function columnarSchedule(labels, columns) {
  const texts = labels.map((label, i) => [label, 60, 760 - i * 20]);

  for (const [c, values] of columns.entries()) {
    for (const [i, value] of values.entries()) {
      texts.push([value, 200 + c * 170, 760 - i * 20]);
    }
  }

  return drawing({ texts });
}

const beamSchedule = (columns) =>
  columnarSchedule(['부호', '상부근', '하부근', '늑근'], columns);
const columnSchedule = (columns) =>
  columnarSchedule(['부호', '주근', '상,하단부', '중앙부'], columns);

// 기초: 칸 제목(부호와 크기) 아래에 상세 그림
function footingSchedule(tags) {
  const texts = [];
  const boxes = [];

  for (const [i, tag] of tags.entries()) {
    const x = 100 + i * 220;
    boxes.push([x, 400, 200, 324], [x, 700, 200, 24], [x + 50, 520, 100, 100]);
    texts.push(
      [`${tag} (2,000X2,000X600)`, x + 40, 708],
      ['HD16@200', x + 70, 490],
      ['HD16@150', x + 70, 640],
    );
  }

  return drawing({ texts, boxes });
}

// 큰 용지 한 장에 도곽 2개를 출력한 평면도
const multiSheetPlan = () =>
  drawing({
    size: [1300, 520],
    frame: false,
    boxes: [
      [40, 40, 594, 420],
      [664, 40, 594, 420],
    ],
    texts: [
      ['W1', 200, 250],
      ['HW41 HW42', 300, 300],
      ['S-101', 560, 60],
      ['지상1층 구조평면도', 420, 60, 10],
      ['W1', 850, 250],
      ['S-102', 1180, 60],
      ['지상2층 구조평면도', 1040, 60, 10],
    ],
  });

const walls = await wallSchedule([
  ['W1', '1~10', 'HD13@200', 'HD10@250'],
  ['W2(목보)', '1~10', 'HD16@100', 'HD13@100'],
  ['HW41', '1~10', 'HD13@150', 'HD10@200'],
  ['HW42', '1~10', 'HD16@150', 'HD10@150'],
]);
const wallsRevised = await wallSchedule([
  ['W1', '1~10', 'HD13@150', 'HD10@200'],
  ['W9', '1~3', 'HD99@7', 'HD10@200'],
]);
const beams = await beamSchedule([
  ['1G1', '4-HD22', '3-HD22', 'HD10@200'],
  ['1G2(목보)', '5-HD22', '3-HD22', 'HD10@150'],
]);
const columns = await columnSchedule([
  ['1~5 C1', '8-HD22', 'HD10@150', 'HD10@300'],
]);
const mixed = await plan(
  [
    ['W1', 300, 400],
    ['W2(목보)', 330, 405],
    ['HW41 HW42', 500, 300],
    ['W77', 600, 600],
    ['C1', 420, 420],
    ['C9', 700, 420],
    ['X1', 100, 100],
    ['SD400', 900, 60],
  ],
  [[980, 660, 180, 150]],
);

export const cases = [
  { name: '벽체', mode: 'wall', schedules: [walls], plan: mixed, floor: '5' },
  {
    name: '벽체 개정본 병합·검증 경고',
    mode: 'wall',
    schedules: [walls, wallsRevised],
    plan: mixed,
    floor: '3',
    edit: true,
  },
  {
    name: '보 (목보) 추천 적용',
    mode: 'beam',
    schedules: [beams],
    plan: await plan([
      ['1G1(목보)', 300, 400],
      ['1G2', 500, 400],
    ]),
    floor: '1',
    suggest: true,
  },
  {
    name: '설명이 다른 부호는 추천 안 함',
    mode: 'beam',
    schedules: [
      await beamSchedule([
        ['1G1(철골)', '4-HD22', '3-HD22', 'HD10@200'],
        ['1G2(A)', '5-HD22', '3-HD22', 'HD10@150'],
        ['1G3', '5-HD22', '3-HD22', 'HD10@150'],
      ]),
    ],
    plan: await plan([
      ['1G1(목보)', 300, 400],
      ['1G2(B)', 500, 400],
      ['1G3', 700, 400],
    ]),
    floor: '1',
  },
  {
    name: '기둥 (벽체 결과에 이어서)',
    mode: 'column',
    schedules: [columns],
    plan: 'previous-wall',
    floor: '3',
  },
  {
    name: '도곽 분할·여러 층·ZIP',
    mode: 'wall',
    schedules: [walls],
    plan: await multiSheetPlan(),
    floor: '1, 2',
    zip: true,
  },
  {
    name: '기초 (벽체 모드에서 전환)',
    mode: 'wall',
    switchToFooting: true,
    schedules: [await footingSchedule(['F1', 'F2'])],
    plan: await plan([
      ['F1', 300, 400],
      ['F2', 600, 400],
      ['F9', 700, 300],
    ]),
  },
];

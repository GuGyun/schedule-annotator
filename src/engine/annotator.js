/* 도면·일람표 변환 엔진 (AI 없음, 모든 처리는 브라우저 안에서만).
   legacy/Wall_text_v2.17.html의 인식·배치 알고리즘을 그대로 옮긴 모듈.
   화면 골격은 src/app/annotator.tsx가 그리고, 이 모듈은 그 안의 결과 영역을 id로 찾아 채운다. */
import fontkit from '@pdf-lib/fontkit';
import JSZip from 'jszip';
import * as PDFLib from 'pdf-lib';
import pdfjsLib from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.js?url';

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

// 오류 메시지를 사용자용으로 변환
function friendlyErr(e) {
  const m = String((e && e.message) || e);
  if (/encrypt|password/i.test(m))
    return '보안(암호)이 설정된 PDF입니다. CAD에서 보안 설정 없이 다시 출력하거나, PDF 뷰어에서 "PDF로 인쇄"로 저장한 파일을 사용하세요.';
  if (/Invalid PDF|InvalidPDF|PDF header|structure/i.test(m))
    return (
      'PDF 파일을 읽을 수 없습니다. 파일이 손상되었거나 PDF가 아닐 수 있습니다. (' +
      m +
      ')'
    );
  return m;
}

// ver.2.17: 괄호 안 한글도 허용 — W2(목보)가 부호로 인식되지 않아 그 배근이 바로 위 부호의 항목으로 섞이던 문제
const WALL_TAG_RE = /^(C{0,1}W|HW|TW|THW)\d+[A-Z]?(\([A-Z0-9가-힣]+\))?$/i;
const BEAM_TAG_RE = /^-?\d+[A-Z]+\d+[A-Z]?(\([^)]+\))?$/i;
const COLUMN_TAG_RE = /^[A-Z]+\d+[A-Z]?(\([^)]+\))?$/i;
const DBAR_RE = /((HD?S?\d+|D\d+)\s*[@＠]\s*\d+)/gi;
const FLOOR_RE =
  /^\d+[F층]$|^B\d*$|^\d+[F층]?\s*[~～]\s*\d+[F층]?$|^B\d*\s*[~～]\s*B?\d*[F층]?$/i;

let scheduleMode = 'wall';
let rawSchedule = {},
  resolvedSchedule = {};
let planFile = null,
  tagInstances = [],
  outputBytes = null,
  planTagTexts = []; // planTagTexts: 평면도의 모든 부호 모양 글자(주석이 가리면 안 됨, ver.2.16)
let floorApplied = null; // 마지막으로 적용한 층 (일람표 수정 시 자동 재적용)
let lastSourceNames = []; // 일람표 원본 파일명 (JSON 저장용)
const DZ1_HTML =
  '클릭 또는 파일 드래그 — 일람표 PDF (텍스트 레이어 포함본)<div style="font-size:11px;color:#888;margin-top:4px">Ctrl(또는 Cmd) 클릭으로 다중 선택</div>';
const DZ2_HTML = '클릭 또는 파일 드래그 — 구조 평면도 PDF (CAD 출력본)';

// ── Mode ──────────────────────────────────────────────
function setModeUI(m) {
  scheduleMode = m;
  document.getElementById('modeWallBtn').className =
    'mode-btn' + (m === 'wall' ? ' active' : '');
  document.getElementById('modeBeamBtn').className =
    'mode-btn' + (m === 'beam' ? ' active' : '');
  document.getElementById('modeColBtn').className =
    'mode-btn' + (m === 'column' ? ' active' : '');
  document.getElementById('modeFdBtn').className =
    'mode-btn' + (m === 'foundation' ? ' active' : '');
  document.body.classList.toggle('fd', m === 'foundation');
  const L =
    m === 'foundation'
      ? ['삽입한 상세', '일람표 없는 부호', '평면도 기초 종류']
      : ['삽입 완료', '미매칭 위치', '대상 태그 위치'];
  ['rOkL', 'rMissL', 'rTotalL'].forEach((id, i) => {
    const e = document.getElementById(id);
    if (e) e.textContent = L[i];
  });
}
function setMode(m) {
  setModeUI(m);
  resetStep1();
  resetStep2(); // 부재 종류가 바뀌면 평면도 태그 패턴도 바뀌므로 STEP 2·3 초기화
}

// ── Drop zones ────────────────────────────────────────
// 파일 input은 드롭존 바깥에 두어, 드롭존 문구를 바꿔도 input과 리스너가 사라지지 않도록 함
function setupDrop(dzId, fiId, fn, multi, signal) {
  const dz = document.getElementById(dzId);
  dz.addEventListener(
    'dragover',
    (e) => {
      e.preventDefault();
      dz.classList.add('over');
    },
    { signal },
  );
  dz.addEventListener('dragleave', () => dz.classList.remove('over'), {
    signal,
  });
  dz.addEventListener(
    'drop',
    (e) => {
      e.preventDefault();
      dz.classList.remove('over');
      const files = [...e.dataTransfer.files].filter(
        (f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name),
      );
      if (files.length) fn(multi ? files : [files[0]]);
    },
    { signal },
  );
  document.getElementById(fiId).addEventListener(
    'change',
    (e) => {
      const files = [...e.target.files];
      e.target.value = ''; // 같은 파일을 다시 선택해도 change 이벤트가 발생하도록
      if (files.length) fn(multi ? files : [files[0]]);
    },
    { signal },
  );
}

function setStat(id, cls, txt) {
  const el = document.getElementById('st' + id);
  el.className = 'stat' + (cls ? ' ' + cls : '');
  el.textContent = txt;
  el.classList.remove('hidden');
}
function setPg(pct, txt) {
  document.getElementById('pgwrap').style.display = 'block';
  document.getElementById('pgfill').style.width = pct + '%';
  document.getElementById('pgtxt').textContent = txt;
}
function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// ── 문자 정규화 (ver.2.1) ─────────────────────────────
// 전각 문자(＠～ＨＤ１３) → 반각, 각종 물결·대시 → ~ -, 특수 공백 → 일반 공백
function normText(s) {
  return String(s ?? '')
    .replace(/[\uFF01-\uFF5E]/g, (c) =>
      String.fromCharCode(c.charCodeAt(0) - 0xfee0),
    )
    .replace(/[\u3000\u00A0\u2002-\u200B]/g, ' ')
    .replace(/[\u301C\u223C\u2053]/g, '~')
    .replace(/[\u2010-\u2015\u2212]/g, '-');
}
// 셀 값 정리: 정규화 + 연속 공백 1칸
function cleanVal(s) {
  return normText(s).replace(/\s+/g, ' ').trim();
}
// ── PDF text extraction (viewport 변환으로 회전 정규화) ──
async function readPDFText(buf) {
  const pdf = await pdfjsLib.getDocument({ isEvalSupported: false, data: buf })
    .promise;
  const all = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const vp = page.getViewport({ scale: 1 }); // 페이지 회전(/Rotate) 자동 반영
    const tc = await page.getTextContent();
    for (const item of tc.items) {
      const s = normText(item.str).trim();
      if (!s) continue;
      const t = pdfjsLib.Util.transform(vp.transform, item.transform);
      const x = t[4];
      const y = vp.height - t[5]; // 하단 기준 y (pdfminer 방식)
      const fs = item.height > 0.5 ? item.height : Math.abs(item.transform[0]);
      all.push({ str: s, x, y, fs: fs || 8, pg: p - 1, w: item.width || 0 });
    }
    page.cleanup();
  }
  try {
    await pdf.destroy();
  } catch (e) {}
  return all;
}

// ── Row grouping ──────────────────────────────────────
function groupRows(items, tol) {
  const sorted = [...items].sort((a, b) => b.y - a.y);
  const rows = [];
  for (const item of sorted) {
    let placed = false;
    for (const row of rows) {
      const avgY = row.reduce((s, i) => s + i.y, 0) / row.length;
      if (Math.abs(item.y - avgY) <= tol) {
        row.push(item);
        placed = true;
        break;
      }
    }
    if (!placed) rows.push([item]);
  }
  return rows.map((r) => r.sort((a, b) => a.x - b.x));
}

// ── 벽체 text parsing (섹션 좌표 기반, 실제 도면 검증 알고리즘) ──
// ── 한/영 라벨 정규식 (공백 제거 텍스트 기준) ──
const HDR_WALLNO_RE = /^(WALLNO\.?|WALLMARK|MARK)$/i;
const HDR_VERT_RE = /^(수직근|V\.?BAR|VERT?\.?(ICAL)?(BAR)?\.?)$/i;
const HDR_HORIZ_RE = /^(수평근|H\.?BAR|HOR\.?(IZ(ONTAL)?)?(BAR)?\.?)$/i;
const LBL_MARK_RE = /^(부호|MARK|SYMBOL|SIGN)$/i;
const LBL_TOPBAR_RE = /^(상부근|TOP\.?(BAR)?|UPPERBAR)$/i;
const LBL_BOTBAR_RE = /^(하부근|BOT(TOM)?\.?(BAR)?|BTM\.?(BAR)?)$/i;
const LBL_STIRRUP_RE = /^(늑근|스터럽|STIRRUPS?|STR\.?)$/i;
const LBL_MAIN_RE = /^(주근|MAIN\.?(BAR|REBAR)?)$/i;
const LBL_TIETOP_RE = /^(상,?하단부|TOP[&,/]?BOT(TOM)?|ENDS?)$/i;
const LBL_TIEMID_RE = /^(중앙부|CENTER|MID(DLE)?)$/i;
const ROW_TOL = 5; // 행 그룹핑 허용치 (행 간격 13.4pt의 35%)
const THICK_RE = /^\d{3}$/; // 벽체두께 (200/220/250 등)

async function parseWallFromText(buf) {
  const items = await readPDFText(buf);
  const ST = (s) => (s || '').replace(/\s/g, '');
  const dbg = document.getElementById('dbg1');
  const isHdrText = (s) => {
    const t = ST(s);
    return (
      HDR_WALLNO_RE.test(t) ||
      HDR_VERT_RE.test(t) ||
      HDR_HORIZ_RE.test(t) ||
      /층수/.test(t) ||
      /벽체두께/.test(t) ||
      /^(FLOOR|STOR(Y|EY)|LEVEL|THK\.?|THICKNESS)$/i.test(t)
    );
  };

  const pages = [...new Set(items.map((i) => i.pg))].sort((a, b) => a - b);
  const result = {}; // {tag: [{floor,thick,vert,horiz}]}
  const diagLines = [];

  for (const pg of pages) {
    const pItems = items.filter((i) => i.pg === pg);

    // ① 동적 섹션 경계: "WALL NO." 헤더 x좌표 (없으면 단일 섹션 폴백)
    const wallNoHdrs = pItems
      .filter((i) => HDR_WALLNO_RE.test(ST(i.str)))
      .sort((a, b) => a.x - b.x);
    const vertHdrs = pItems
      .filter((i) => HDR_VERT_RE.test(ST(i.str)))
      .sort((a, b) => a.x - b.x);
    const horizHdrs = pItems
      .filter((i) => HDR_HORIZ_RE.test(ST(i.str)))
      .sort((a, b) => a.x - b.x);

    let sections;
    if (wallNoHdrs.length) {
      sections = wallNoHdrs.map((wnh, si) => {
        const x0 = wnh.x - 5;
        const x1 =
          si + 1 < wallNoHdrs.length ? wallNoHdrs[si + 1].x - 5 : Infinity;
        return {
          x0,
          x1,
          vertX: (vertHdrs.find((v) => v.x >= x0 && v.x < x1) || {}).x ?? null,
          horizX:
            (horizHdrs.find((h) => h.x >= x0 && h.x < x1) || {}).x ?? null,
        };
      });
      // 헤더 누락 섹션: 첫 정상 섹션의 상대 오프셋 재사용
      const ref = sections.find((s) => s.vertX !== null && s.horizX !== null);
      if (ref)
        for (const s of sections) {
          if (s.vertX === null) s.vertX = s.x0 + (ref.vertX - ref.x0);
          if (s.horizX === null) s.horizX = s.x0 + (ref.horizX - ref.x0);
        }
      // ver.2.15: 마지막 섹션의 오른쪽 끝을 표 폭으로 제한 (표 옆 표제란의 주소·프로젝트명이 수평근 칸에 붙던 문제)
      const last = sections[sections.length - 1];
      if (sections.length > 1) {
        const sp = sections
          .slice(1)
          .map((s, i) => s.x0 - sections[i].x0)
          .sort((a, b) => a - b);
        last.x1 = last.x0 + sp[sp.length >> 1];
      } else if (last.vertX !== null && last.horizX !== null)
        last.x1 = last.horizX + Math.max(40, (last.horizX - last.vertX) * 1.1);
    } else {
      sections = [
        {
          x0: -Infinity,
          x1: Infinity,
          vertX: vertHdrs[0] ? vertHdrs[0].x : null,
          horizX: horizHdrs[0] ? horizHdrs[0].x : null,
        },
      ];
      const s0 = sections[0];
      if (s0.vertX !== null && s0.horizX !== null)
        s0.x1 = s0.horizX + Math.max(40, (s0.horizX - s0.vertX) * 1.1);
    }

    // ② 태그 수집 → 섹션 배정
    const tags = pItems.filter(
      (i) => WALL_TAG_RE.test(ST(i.str)) && !isHdrText(i.str),
    );
    const secOf = (x) => {
      for (let i = 0; i < sections.length; i++)
        if (x >= sections[i].x0 && x < sections[i].x1) return i;
      return null;
    };
    const tagsBySec = {};
    for (const t of tags) {
      const si = secOf(t.x);
      if (si !== null) (tagsBySec[si] ??= []).push(t);
    }
    for (const si in tagsBySec) tagsBySec[si].sort((a, b) => b.y - a.y);

    diagLines.push(
      `p${pg + 1}: 섹션 ${sections.length}개 [${sections.map((s) => Math.round(s.x0)).join(', ')}] | 태그 ${tags.length}개`,
    );

    // ③ 섹션별 태그 블록 파싱
    for (const si of Object.keys(tagsBySec)
      .map(Number)
      .sort((a, b) => a - b)) {
      const sec = sections[si];
      const secItems = pItems.filter(
        (i) =>
          i.x >= sec.x0 &&
          i.x < sec.x1 &&
          !WALL_TAG_RE.test(ST(i.str)) &&
          !isHdrText(i.str),
      );
      const secTags = tagsBySec[si];

      for (let ti = 0; ti < secTags.length; ti++) {
        const tag = secTags[ti];
        const yTop = tag.y + 8;
        const yBot =
          ti + 1 < secTags.length ? secTags[ti + 1].y + 8 : -Infinity;
        const block = secItems.filter((i) => i.y > yBot && i.y <= yTop);
        const rows = groupRows(block, ROW_TOL);

        const entries = [];
        for (const row of rows) {
          let floorFrags = [],
            thick = null,
            vert = [],
            horiz = [];
          for (const it of row) {
            const s = ST(it.str);
            const leftZone = sec.vertX === null || it.x < sec.vertX - 30;
            if (
              leftZone &&
              THICK_RE.test(s) &&
              +s >= 100 &&
              +s <= 500 &&
              thick === null
            ) {
              thick = s;
            } else if (leftZone) {
              floorFrags.push(s);
            } else {
              // 배근 조각: 가까운 헤더 기준 수직/수평 분류
              const dv = sec.vertX !== null ? Math.abs(it.x - sec.vertX) : 0;
              const dh =
                sec.horizX !== null ? Math.abs(it.x - sec.horizX) : Infinity;
              (dv < dh ? vert : horiz).push(s);
            }
          }
          const floor = floorFrags.join('');
          const v = vert.join(''),
            h = horiz.join('');
          if (floor || v || h || thick)
            entries.push({ floor, thick: thick || '', vert: v, horiz: h });
        }
        const key = ST(tag.str).toUpperCase();
        result[key] = (result[key] || []).concat(entries);
      }
    }
  }

  // 진단 패널
  const tagList = Object.keys(result);
  dbg.innerHTML =
    diagLines.join('<br>') +
    `<br><b>인식 태그 ${tagList.length}개:</b> ` +
    tagList
      .map(
        (t) =>
          `<span style="color:#003c8f;font-weight:600">${t}</span>(${result[t].length})`,
      )
      .join(' ') +
    '<br><b>샘플:</b><br>' +
    tagList
      .slice(0, 6)
      .map(
        (t) =>
          `${t}: ` +
          result[t]
            .slice(0, 3)
            .map(
              (e) =>
                `[${e.floor || '?'}|t${e.thick || '-'}|V:${e.vert || '-'}|H:${e.horiz || '-'}]`,
            )
            .join(' '),
      )
      .join('<br>');
  dbg.style.display = 'block';

  return {
    walls: Object.entries(result).map(([wallNo, entries]) => ({
      wallNo,
      entries: entries.map((e) => ({
        floor: e.floor,
        vertical: e.vert,
        horizontal: e.horiz,
        thickness: e.thick,
      })),
    })),
  };
}
// ── 전치형 일람표 공통 (기둥·보: 부호=열 헤더, 항목=행) ──
function mergeAdjacentCells(rowItems, gapTol) {
  // x순 정렬 후 인접 조각 병합 (PDF.js가 셀 텍스트를 쪼개는 경우 대응)
  const sorted = [...rowItems].sort((a, b) => a.x - b.x);
  const cells = [];
  for (const it of sorted) {
    const w = it.w || it.str.length * (it.fs || 8) * 0.62;
    const last = cells[cells.length - 1];
    if (last && it.x - (last.x + last.w) < gapTol) {
      last.str += it.str;
      last.w = it.x + w - last.x;
    } else {
      cells.push({ str: it.str, x: it.x, w, y: it.y });
    }
  }
  return cells.map((c) => ({ ...c, cx: c.x + c.w / 2 }));
}
function nearestIdx(x, centers, maxDist) {
  let best = -1,
    bd = maxDist;
  for (let i = 0; i < centers.length; i++) {
    const d = Math.abs(x - centers[i]);
    if (d < bd) {
      bd = d;
      best = i;
    }
  }
  return best;
}
function findLabelRows(pItems, re, xMax) {
  // PDF.js는 라벨을 글자 단위로 쪼갤 수 있음("부"+"호") → 행 단위로 조인 후 매칭
  const ST = (s) => (s || '').replace(/\s/g, '');
  const rows = [];
  for (const it of pItems.filter((i) => i.x < xMax).sort((a, b) => b.y - a.y)) {
    const r = rows.find((r) => Math.abs(r.y - it.y) <= 3);
    if (r) r.items.push(it);
    else rows.push({ y: it.y, items: [it] });
  }
  return rows
    .map((r) => ({
      y: r.y,
      txt: r.items
        .sort((a, b) => a.x - b.x)
        .map((i) => ST(i.str))
        .join(''),
    }))
    .filter((r) => re.test(r.txt));
}
function blockLabelY(blockItems, re, xMax) {
  const rows = findLabelRows(blockItems, re, xMax);
  return rows.length ? rows[0].y : null;
}
function rowValuesAt(blockItems, y, tol, minX, maxX) {
  if (y === null) return [];
  return blockItems.filter(
    (i) => Math.abs(i.y - y) <= tol && i.x >= minX && i.x <= maxX,
  );
}

// ── 보 text parsing (블록·좌표 기반) ──────────────────
async function parseBeamFromText(buf) {
  const items = await readPDFText(buf);
  const ST = (s) => (s || '').replace(/\s/g, '');
  const dbg = document.getElementById('dbg1');
  const beams = [];
  const diag = [];
  const LBL_X_MAX = 145; // 행 라벨(부호/상부근…)의 x 상한
  const DATA_X_MAX = 1e9; // 컷오프 없음 (패턴 검증·거리 제한이 표제란 잡음 차단)

  const pages = [...new Set(items.map((i) => i.pg))].sort((a, b) => a - b);
  for (const pg of pages) {
    const pItems = items.filter((i) => i.pg === pg && i.x < DATA_X_MAX);
    // 블록 분할: "부호" 라벨 행
    const buhoRows = findLabelRows(pItems, LBL_MARK_RE, LBL_X_MAX);
    diag.push(`p${pg + 1}: 보 블록 ${buhoRows.length}개`);

    for (let bi = 0; bi < buhoRows.length; bi++) {
      const yTop = buhoRows[bi].y + 6;
      const yBot =
        bi + 1 < buhoRows.length ? buhoRows[bi + 1].y + 6 : -Infinity;
      const block = pItems.filter((i) => i.y > yBot && i.y <= yTop);

      // 태그 셀: 부호 행과 같은 y (±5), 라벨 오른쪽
      const tagItems = block.filter(
        (i) => Math.abs(i.y - buhoRows[bi].y) <= 5 && i.x > LBL_X_MAX,
      );
      const tagCells = mergeAdjacentCells(tagItems, 12)
        .map((c) => ({
          ...c,
          tags: c.str
            .split(/[,，]/)
            .map((t) => t.trim().toUpperCase().replace(/\s/g, ''))
            .filter((t) => BEAM_TAG_RE.test(t)),
        }))
        .filter((c) => c.tags.length);
      if (!tagCells.length) continue;
      const centers = tagCells.map((c) => c.cx);

      // 행 라벨 y
      const yTopBar = blockLabelY(block, LBL_TOPBAR_RE, LBL_X_MAX);
      const yBotBar = blockLabelY(block, LBL_BOTBAR_RE, LBL_X_MAX);
      const yStir = blockLabelY(block, LBL_STIRRUP_RE, LBL_X_MAX);

      const vals = tagCells.map(() => ({
        top: [],
        bot: [],
        stir: [],
        web: [],
      }));
      const assign = (rowItems, field) => {
        for (const it of rowItems) {
          const idx = nearestIdx(it.x + (it.w || 0) / 2, centers, 75);
          if (idx >= 0) vals[idx][field].push(it.str.trim());
        }
      };
      assign(rowValuesAt(block, yTopBar, 5, LBL_X_MAX, DATA_X_MAX), 'top');
      assign(rowValuesAt(block, yBotBar, 5, LBL_X_MAX, DATA_X_MAX), 'bot');
      assign(rowValuesAt(block, yStir, 5, LBL_X_MAX, DATA_X_MAX), 'stir');
      // 복부근(X : n - HD10): 블록 내 어디든
      assign(
        block.filter((i) => /^X\s*[:：]/.test(i.str.trim())),
        'web',
      );

      tagCells.forEach((c, i) => {
        const top = vals[i].top.join(' '),
          bot = vals[i].bot.join(' ');
        const web = vals[i].web.join(' ').replace(/\s+/g, '');
        let stir = vals[i].stir.join(' ');
        if (web) stir += (stir ? ' / ' : '') + web; // 복부근을 스터럽 필드에 병기
        if (top || bot || stir)
          beams.push({
            tags: c.tags,
            topRebar: top,
            bottomRebar: bot,
            stirrup: stir,
          });
      });
    }
  }
  dbg.innerHTML =
    diag.join('<br>') +
    `<br><b>보 부재 ${beams.length}개:</b> ` +
    beams
      .map(
        (b) =>
          `<span style="color:#003c8f;font-weight:600">${b.tags.join(',')}</span>`,
      )
      .join(' ');
  dbg.style.display = 'block';
  return { beams };
}

// ── 기둥 text parsing (블록·좌표 기반) ─────────────────
async function parseColumnFromText(buf) {
  const items = await readPDFText(buf);
  const ST = (s) => (s || '').replace(/\s/g, '');
  const dbg = document.getElementById('dbg1');
  const columns = [];
  const diag = [];
  const LBL_X_MAX = 145;
  const DATA_X_MAX = 1e9;
  // 셀 텍스트 → 층범위 + 부호: "-1~2 AC1" / "-2 AC6A" / "AC1"
  const CELL_RE =
    /^(-?\d+(?:\s*[~～]\s*-?\d+)?)?\s*([A-Z]+\d+[A-Z]?(?:\([^)]*\))?)$/i;

  const pages = [...new Set(items.map((i) => i.pg))].sort((a, b) => a - b);
  for (const pg of pages) {
    const pItems = items.filter((i) => i.pg === pg && i.x < DATA_X_MAX);
    const buhoRows = findLabelRows(pItems, LBL_MARK_RE, LBL_X_MAX);
    diag.push(`p${pg + 1}: 기둥 블록 ${buhoRows.length}개`);

    for (let bi = 0; bi < buhoRows.length; bi++) {
      const yTop = buhoRows[bi].y + 6;
      const yBot =
        bi + 1 < buhoRows.length ? buhoRows[bi + 1].y + 6 : -Infinity;
      const block = pItems.filter((i) => i.y > yBot && i.y <= yTop);

      const tagItems = block.filter(
        (i) => Math.abs(i.y - buhoRows[bi].y) <= 5 && i.x > LBL_X_MAX,
      );
      const tagCells = mergeAdjacentCells(tagItems, 12)
        .map((c) => {
          const m = c.str.trim().match(CELL_RE);
          return m
            ? {
                ...c,
                floorRange: (m[1] || '').replace(/\s/g, ''),
                tag: m[2].toUpperCase().replace(/\s/g, ''),
              }
            : null;
        })
        .filter(Boolean);
      if (!tagCells.length) continue;
      const centers = tagCells.map((c) => c.cx);

      const yMain = blockLabelY(block, LBL_MAIN_RE, LBL_X_MAX);
      const yTieTop = blockLabelY(block, LBL_TIETOP_RE, LBL_X_MAX);
      const yTieMid = blockLabelY(block, LBL_TIEMID_RE, LBL_X_MAX);

      const vals = tagCells.map(() => ({ main: [], tieTop: [], tieMid: [] }));
      const assign = (rowItems, field) => {
        for (const it of rowItems) {
          const idx = nearestIdx(it.x + (it.w || 0) / 2, centers, 75);
          if (idx >= 0) vals[idx][field].push(it.str.trim());
        }
      };
      assign(rowValuesAt(block, yMain, 5, LBL_X_MAX, DATA_X_MAX), 'main');
      assign(rowValuesAt(block, yTieTop, 5, LBL_X_MAX, DATA_X_MAX), 'tieTop');
      assign(rowValuesAt(block, yTieMid, 5, LBL_X_MAX, DATA_X_MAX), 'tieMid');

      tagCells.forEach((c, i) => {
        const main = vals[i].main.join(' '),
          tieTop = vals[i].tieTop.join(' '),
          tieMid = vals[i].tieMid.join(' ');
        if (main || tieTop || tieMid)
          columns.push({
            tag: c.tag,
            floorRange: c.floorRange,
            mainRebar: main,
            tieTopBottom: tieTop,
            tieMiddle: tieMid,
          });
      });
    }
  }
  dbg.innerHTML =
    diag.join('<br>') +
    `<br><b>기둥 부재 ${columns.length}개:</b> ` +
    columns
      .map(
        (c) =>
          `<span style="color:#003c8f;font-weight:600">${c.floorRange ? c.floorRange + ' ' : ''}${c.tag}</span>`,
      )
      .join(' ');
  dbg.style.display = 'block';
  return { columns };
}

// ── Schedule builder wrappers (same as Vision version) ─
function buildWallSchedule(parsed) {
  const s = {};
  for (const wall of parsed.walls || []) {
    const tag = (wall.wallNo || '').trim().toUpperCase().replace(/\s/g, '');
    if (!tag) continue;
    s[tag] = (wall.entries || [])
      .map((e) => ({
        floor: cleanVal(e.floor),
        vert: cleanVal(e.vertical),
        horiz: cleanVal(e.horizontal),
      }))
      .filter((e) => e.vert || e.horiz);
  }
  return s;
}
function parseFloorRangeStr(r) {
  r = (r || '').replace(/\s/g, '');
  const rm = r.match(/^(-?\d+)[~～](-?\d+)$/);
  if (rm) {
    const a = parseInt(rm[1]),
      b = parseInt(rm[2]);
    return { min: Math.min(a, b), max: Math.max(a, b) };
  }
  const sm = r.match(/^(-?\d+)$/);
  if (sm) {
    const n = parseInt(sm[1]);
    return { min: n, max: n };
  }
  return { min: null, max: null };
}
function buildBeamSchedule(parsed) {
  const s = {};
  for (const beam of parsed.beams || []) {
    const top = cleanVal(beam.topRebar),
      bot = cleanVal(beam.bottomRebar),
      stir = cleanVal(beam.stirrup);
    if (!top && !bot && !stir) continue;
    for (const tag of beam.tags || []) {
      const ft = tag.trim().toUpperCase().replace(/\s/g, '');
      if (!ft) continue;
      s[ft] = [{ top, bot, stir }];
    }
  }
  return s;
}
function buildColumnSchedule(parsed) {
  const s = {};
  for (const col of parsed.columns || []) {
    const tag = (col.tag || '').trim().toUpperCase().replace(/\s/g, '');
    if (!tag) continue;
    const range = parseFloorRangeStr(col.floorRange || '');
    if (!s[tag]) s[tag] = [];
    s[tag].push({
      floorRange: cleanVal(col.floorRange),
      min: range.min,
      max: range.max,
      main: cleanVal(col.mainRebar),
      tieTop: cleanVal(col.tieTopBottom),
      tieMid: cleanVal(col.tieMiddle),
    });
  }
  return s;
}

// ── Step 1: upload + parse ────────────────────────────
let busy1 = false;
// 여러 일람표 병합: 같은 부호가 여러 파일에 있으면 층 구간 단위로 합치고,
// 같은 부호·같은 층인데 값이 다르면 나중 파일 값을 쓰되 충돌로 기록
function mergeSchedule(target, partial, fileName, conflicts) {
  const fk =
    scheduleMode === 'wall'
      ? 'floor'
      : scheduleMode === 'column'
        ? 'floorRange'
        : null;
  const vals = (e) =>
    FIELDS[scheduleMode]
      .filter((x) => !x[2])
      .map((x) => e[x[0]] || '')
      .join(' | ');
  for (const [tag, entries] of Object.entries(partial)) {
    if (!target[tag]) {
      target[tag] = entries.map((e) => ({ ...e, _src: fileName }));
      continue;
    }
    for (const e of entries) {
      const ex = fk
        ? target[tag].findIndex((o) => (o[fk] || '') === (e[fk] || ''))
        : 0;
      if (ex < 0) {
        target[tag].push({ ...e, _src: fileName });
        continue;
      }
      const old = target[tag][ex];
      if (vals(old) !== vals(e))
        conflicts.push({
          tag,
          floor: fk ? e[fk] || '전층' : '',
          a: vals(old),
          aSrc: old._src || '',
          b: vals(e),
          bSrc: fileName,
        });
      target[tag][ex] = { ...e, _src: fileName };
    }
  }
}
function renderMergeConflicts(conflicts) {
  const box = document.getElementById('mergeWarn');
  if (!conflicts.length) {
    box.style.display = 'none';
    box.innerHTML = '';
    return;
  }
  box.style.display = 'block';
  box.innerHTML =
    `<div class="rep-h">⚠ 여러 일람표에 같은 부호·층이 서로 다른 값으로 있음 (${conflicts.length}건) — 나중에 올린 파일 값을 적용했습니다</div><div class="rep-b" style="max-height:150px;overflow-y:auto">` +
    conflicts
      .map(
        (c) =>
          `<div><b>${esc(c.tag)}</b>${c.floor ? ` (${esc(c.floor)})` : ''}: <s>${esc(c.a)}</s> <small>[${esc(c.aSrc)}]</small> → <b>${esc(c.b)}</b> <small>[${esc(c.bSrc)}]</small></div>`,
      )
      .join('') +
    '</div><div class="rep-n">설계변경 전후 일람표를 함께 올린 경우일 수 있습니다. 최신본 기준인지 확인하세요.</div>';
}
async function handleSchedule(files) {
  if (busy1) {
    alert('이전 파일을 처리하는 중입니다. 잠시 후 다시 시도하세요.');
    return;
  }
  busy1 = true;
  const dz = document.getElementById('dz1');
  dz.textContent = '파싱 중…';
  setStat(1, '', '텍스트 추출 중…');
  const dbg = document.getElementById('dbg1');
  dbg.style.display = 'none';
  dbg.innerHTML = '';
  clearResolved();
  try {
    // ver.2.12.2: 일람표 여러 장을 한 페이지에 출력한 PDF면 도곽별로 나눈 뒤 각각 읽음
    setStat(1, '', '도곽 확인 중…');
    const ex = await shExpandFiles(Array.from(files));
    files = ex.files;
    shSchNotes = ex.notes;
    const shb = document.getElementById('shSch1');
    if (shb) shb.innerHTML = shSchReport();
    setStat(
      1,
      '',
      shSchNotes.length
        ? `일람표 ${shSchNotes.reduce((a, n) => a + n.sheets.length, 0)}장으로 나눔 — 텍스트 추출 중…`
        : '텍스트 추출 중…',
    );
    if (fdIsMode()) {
      await fdHandleSchedule(files);
      return;
    }
    const parseFunc =
      scheduleMode === 'wall'
        ? parseWallFromText
        : scheduleMode === 'beam'
          ? parseBeamFromText
          : parseColumnFromText;
    const buildFunc =
      scheduleMode === 'wall'
        ? buildWallSchedule
        : scheduleMode === 'beam'
          ? buildBeamSchedule
          : buildColumnSchedule;
    let schedule = {};
    const conflicts = [];
    for (let i = 0; i < files.length; i++) {
      setStat(1, '', `${i + 1}/${files.length}번째 파일 파싱 중…`);
      const buf = await files[i].arrayBuffer();
      const parsed = await parseFunc(buf.slice(0));
      const partial = buildFunc(parsed);
      // 진단 정보
      const totalItems = Object.values(partial).flat().length;
      dbg.style.display = 'block';
      dbg.innerHTML +=
        (i > 0 ? '<br>' : '') +
        '[' +
        esc(files[i].name) +
        '] 태그 ' +
        Object.keys(partial).length +
        '개, 항목 ' +
        totalItems +
        '개 감지';
      mergeSchedule(schedule, partial, files[i].name, conflicts);
    }
    renderMergeConflicts(conflicts);
    rawSchedule = schedule;
    lastSourceNames = files.map((f) => f.name);
    const tags = Object.keys(schedule);
    const total = Object.values(schedule).reduce((s, a) => s + a.length, 0);
    if (!tags.length) {
      const sn = await fdSniff(files);
      if (sn.fd >= 2) {
        setStat(
          1,
          'er',
          `인식 실패 — 기초 ${sn.plan ? '평면도' : '일람표'}로 보입니다(기초 부호 ${sn.fd}개). 지금은 '${{ wall: '벽체', beam: '보', column: '기둥' }[scheduleMode]}' 모드입니다.`,
        );
        dz.className = 'dz err';
        dz.innerHTML = `기초 도면으로 보입니다 — <button data-act="fdSwitchRetry">기초 모드로 전환해 다시 처리</button>`;
        fdRetryFiles = sn.plan ? null : files;
        document.getElementById('res1').classList.add('hidden');
        return;
      }
      setStat(1, 'er', '태그 0개 — 텍스트 레이어가 없거나 형식이 다릅니다.');
      dz.className = 'dz err';
      dz.textContent = '인식 실패 — 진단 패널을 확인하세요';
      dbg.innerHTML +=
        '<br>⚠ 감지된 태그 없음. CAD 출력 시 "텍스트를 선으로 변환" OFF 확인 필요.';
      document.getElementById('res1').classList.add('hidden');
      return;
    }
    dz.className = 'dz done';
    dz.innerHTML =
      '✓ ' +
      esc(files.map((f) => f.name).join(', ')) +
      '<div style="font-size:11px;margin-top:4px">' +
      tags.length +
      '개 태그 · ' +
      total +
      '개 항목 파싱 완료</div>';
    setStat(1, 'ok', `파싱 완료: ${tags.length}개 태그, ${total}개 항목`);
    updateFloorHint(schedule);
    renderRawTable(schedule);
    document.getElementById('res1').classList.remove('hidden');
  } catch (e) {
    rawSchedule = {};
    document.getElementById('res1').classList.add('hidden');
    dz.className = 'dz err';
    dz.textContent = '오류 — 다시 시도하세요';
    setStat(1, 'er', '오류: ' + friendlyErr(e));
    dbg.style.display = 'block';
    dbg.innerHTML = '오류 상세: ' + esc(e.message);
    console.error(e);
  } finally {
    busy1 = false;
  }
}

// ── Raw table: 표 안에서 직접 수정 (ver.2) ─────────────
const FIELDS = {
  wall: [
    ['floor', '층수', true, '전층'],
    ['vert', '수직근'],
    ['horiz', '수평근'],
  ],
  beam: [
    ['top', '상부근'],
    ['bot', '하부근'],
    ['stir', '스터럽'],
  ],
  column: [
    ['floorRange', '층수 범위', true, '예: 1~5'],
    ['main', '주근'],
    ['tieTop', '대근 상하단부'],
    ['tieMid', '대근 중앙부'],
  ],
};
const TAG_HDR = { wall: 'WALL NO.', beam: '부호', column: '부호' };
function esc(s) {
  return String(s ?? '').replace(
    /[&<>"']/g,
    (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        c
      ],
  );
}

function renderRawTable(data) {
  const thead = document.getElementById('rawThead'),
    tbody = document.getElementById('rawtbody');
  const f = FIELDS[scheduleMode];
  thead.innerHTML =
    '<tr><th>' +
    TAG_HDR[scheduleMode] +
    '</th>' +
    f.map((x) => `<th>${x[1]}</th>`).join('') +
    '<th style="width:56px"></th></tr>';
  tbody.innerHTML = '';
  for (const [tag, entries] of Object.entries(data).sort((a, b) =>
    a[0].localeCompare(b[0], undefined, { numeric: true }),
  )) {
    entries.forEach((e, i) => {
      const tr = document.createElement('tr');
      const cells = f
        .map(([k, , isFl, ph]) => {
          const v = e[k] || '';
          const w = cellWarnings(k, v);
          const cls =
            'cell-in' +
            (isFl ? ' fl' : '') +
            (e._edited && e._edited[k] ? ' edited' : '') +
            (!v && !isFl ? ' empty' : '') +
            (w.length ? ' warn' : '');
          return `<td><input class="${cls}" data-tag="${esc(tag)}" data-i="${i}" data-k="${k}" value="${esc(v)}" placeholder="${isFl ? ph || '—' : '미인식'}" title="${esc(w.join(' / '))}"></td>`;
        })
        .join('');
      const rn =
        i === 0 && e._renamedFrom
          ? `<div style="font-size:10px;color:#e65100" title="오인식 추천으로 부호 변경">← ${esc(e._renamedFrom)}</div>`
          : '';
      tr.innerHTML = `<td>${i === 0 ? `<span class="tag">${esc(tag)}</span>${rn}` : ''}</td>${cells}<td><button class="ghost del-btn" data-tag="${esc(tag)}" data-i="${i}" style="font-size:11px;padding:2px 7px;color:#b91c1c;border-color:#fca5a5">삭제</button></td>`;
      tbody.appendChild(tr);
    });
  }
  updateRawSummary();
}
// ── 배근 값 검증 (ver.2.1) ────────────────────────────
// 오인식 의심 값을 경고만 하고 막지는 않음 (최종 판단은 사용자)
const STD_DIA = new Set([6, 10, 13, 16, 19, 22, 25, 29, 32, 35, 38, 41, 51]);
function checkSpec(v) {
  const w = [];
  v = v || '';
  if (!v) return w;
  if (/[^\x20-\x7E\u00A0-\u00FF]/.test(v))
    w.push('PDF에 출력할 수 없는 문자 포함(한글 등)');
  const dias = [...v.matchAll(/D[A-Z]?(\d{1,2})(?!\d)/g)].map((m) => +m[1]);
  if (!dias.length) w.push('철근 표기(D··, HD··) 없음');
  for (const d of dias) if (!STD_DIA.has(d)) w.push(`비표준 직경 D${d}`);
  for (const m of v.matchAll(/@\s*(\d+)/g)) {
    const n = +m[1];
    if (n < 50 || n > 450) w.push(`간격 @${n} — 통상 범위(50~450) 밖`);
  }
  if (/@\s*(?!\d)/.test(v)) w.push('@ 뒤에 간격 숫자 없음');
  for (const m of v.matchAll(/(?:^|[^\d])(\d+)\s*-\s*[A-Z]{0,2}D/g)) {
    const n = +m[1];
    if (n < 1 || n > 60) w.push(`개수 ${n}개 — 확인 필요`);
  }
  return [...new Set(w)];
}
function checkFloor(k, v) {
  if (!v) return [];
  if (k === 'floor') {
    const c = normFloorStr(v);
    return /^(B?\d+)([~～\-](B?\d+))?$/.test(c)
      ? []
      : ['층수 형식 인식 불가 — 층 적용 시 매칭되지 않음'];
  }
  if (k === 'floorRange')
    return parseFloorRangeStr(v).min === null
      ? ['층수 범위 형식 인식 불가 — 층 적용 시 매칭되지 않음']
      : [];
  return [];
}
function cellWarnings(k, v) {
  return FIELDS[scheduleMode].find((x) => x[0] === k)?.[2]
    ? checkFloor(k, v)
    : checkSpec(v);
}
function renderWarnings() {
  const list = [];
  for (const [tag, entries] of Object.entries(rawSchedule).sort((a, b) =>
    a[0].localeCompare(b[0], undefined, { numeric: true }),
  ))
    entries.forEach((e) => {
      for (const [k, label] of FIELDS[scheduleMode]) {
        const w = cellWarnings(k, e[k]);
        if (w.length)
          list.push({
            tag,
            sub: e.floor || e.floorRange || '',
            label,
            v: e[k],
            w,
          });
      }
    });
  const box = document.getElementById('rawWarn');
  if (!list.length) {
    box.innerHTML = '';
    box.style.display = 'none';
    return 0;
  }
  box.style.display = 'block';
  box.innerHTML =
    `<div class="rep-h">⚠ 검증 경고 ${list.length}칸 — 원본 일람표와 대조해 확인하세요</div><div class="rep-b" style="max-height:150px;overflow-y:auto">` +
    list
      .slice(0, 60)
      .map(
        (r) =>
          `<div><b>${esc(r.tag)}</b>${r.sub ? ` (${esc(r.sub)})` : ''} ${esc(r.label)} <code>${esc(r.v)}</code> — ${esc(r.w.join(', '))}</div>`,
      )
      .join('') +
    (list.length > 60 ? `<div>… 외 ${list.length - 60}칸</div>` : '') +
    '</div>';
  return list.length;
}
function updateRawSummary() {
  try {
    rbOnScheduleChange();
  } catch (e) {}
  const f = FIELDS[scheduleMode].filter((x) => !x[2]).map((x) => x[0]);
  let rows = 0,
    empty = 0,
    edited = 0;
  for (const entries of Object.values(rawSchedule))
    for (const e of entries) {
      rows++;
      for (const k of f) if (!e[k]) empty++;
      if (e._edited) edited += Object.values(e._edited).filter(Boolean).length;
    }
  document.getElementById('rawSum').innerHTML =
    `${Object.keys(rawSchedule).length}개 부호 · ${rows}행 · ` +
    `<span style="color:${empty ? '#b00' : '#1a7a3c'}">미인식 칸 ${empty}개</span> · 수정한 칸 ${edited}개`;
  const nw = renderWarnings();
  if (nw)
    document.getElementById('rawSum').innerHTML +=
      ` · <span style="color:#e65100">검증 경고 ${nw}칸</span>`;
}
// 셀 수정 반영 (이벤트 위임 — 한 번만 등록)
function updateRaw(tag, i, k, value, input) {
  const e = rawSchedule[tag] && rawSchedule[tag][i];
  if (!e) return;
  const v = cleanVal(value);
  if ((e[k] || '') === v) {
    if (input) input.value = v;
    return;
  }
  e._orig ??= {};
  if (!(k in e._orig)) e._orig[k] = e[k] || '';
  e[k] = v;
  (e._edited ??= {})[k] = v !== e._orig[k];
  if (k === 'floorRange') {
    const r = parseFloorRangeStr(v);
    e.min = r.min;
    e.max = r.max;
  }
  if (input) {
    input.value = v;
    input.classList.toggle('edited', e._edited[k]);
    input.classList.toggle('empty', !v && !input.classList.contains('fl'));
    const w = cellWarnings(k, v);
    input.classList.toggle('warn', w.length > 0);
    input.title = w.join(' / ');
  }
  updateRawSummary();
  afterRawChange();
}
// 일람표가 바뀌면: 적용된 층을 자동 재적용, 이미 만든 PDF는 무효화
function afterRawChange() {
  if (floorApplied) applyFloor(floorApplied);
  if (
    outputBytes ||
    !document.getElementById('genres').classList.contains('hidden')
  ) {
    resetStep3();
    const st = document.getElementById('msn');
    st.innerHTML = '';
  }
}
function mountRawTable(signal) {
  const rb = document.getElementById('rawtbody');
  rb.addEventListener(
    'change',
    (ev) => {
      const t = ev.target;
      if (!t.classList || !t.classList.contains('cell-in')) return;
      updateRaw(t.dataset.tag, +t.dataset.i, t.dataset.k, t.value, t);
    },
    { signal },
  );
  rb.addEventListener(
    'keydown',
    (ev) => {
      if (
        ev.key === 'Enter' &&
        ev.target.classList &&
        ev.target.classList.contains('cell-in')
      )
        ev.target.blur();
    },
    { signal },
  );
  rb.addEventListener(
    'click',
    (ev) => {
      const b = ev.target.closest && ev.target.closest('.del-btn');
      if (b) deleteRawRow(b.dataset.tag, +b.dataset.i);
    },
    { signal },
  );
}

function deleteRawRow(t, i) {
  const entries = rawSchedule[t];
  if (!entries) return;
  const multi = entries.length > 1;
  const e = entries[multi ? i : 0];
  const sub =
    e && (e.floor || e.floorRange) ? ` (${e.floor || e.floorRange})` : '';
  if (
    !confirm(
      `[${t}${multi ? sub : ''}] 항목을 삭제할까요?${multi ? '' : ' 부호 전체가 제거됩니다.'}`,
    )
  )
    return;
  if (multi) entries.splice(i, 1);
  else delete rawSchedule[t];
  renderRawTable(rawSchedule);
  afterRawChange();
}
function addRawRow() {
  const label =
    scheduleMode === 'wall'
      ? '벽체 부호 (예: CW1)'
      : scheduleMode === 'beam'
        ? '보 부호 (예: 3G1)'
        : '기둥 부호 (예: AC1)';
  const t = (prompt(label) || '').trim().toUpperCase().replace(/\s/g, '');
  if (!t) return;
  if (scheduleMode === 'beam') {
    if (rawSchedule[t]) {
      alert('이미 있는 부호입니다. 표에서 직접 수정하세요.');
      return;
    }
    rawSchedule[t] = [{ top: '', bot: '', stir: '' }];
  } else if (scheduleMode === 'wall') {
    (rawSchedule[t] ??= []).push({ floor: '', vert: '', horiz: '' });
  } else {
    (rawSchedule[t] ??= []).push({
      floorRange: '',
      min: null,
      max: null,
      main: '',
      tieTop: '',
      tieMid: '',
    });
  }
  renderRawTable(rawSchedule);
  afterRawChange();
  // 새로 추가한 행의 첫 칸으로 이동
  const idx = rawSchedule[t].length - 1;
  const inp = document.querySelector(
    `#rawtbody input[data-tag="${CSS.escape(t)}"][data-i="${idx}"]`,
  );
  if (inp) {
    inp.scrollIntoView({ block: 'center' });
    inp.focus();
  }
}

function updateFloorHint(schedule) {
  const el = document.getElementById('floorHint');
  if (scheduleMode === 'wall') {
    const floors = [
      ...new Set(
        Object.values(schedule)
          .flat()
          .map((e) => e.floor)
          .filter(Boolean),
      ),
    ];
    el.textContent =
      '인식된 층 구분: ' +
      floors.slice(0, 12).join(' · ') +
      (floors.length > 12 ? '…' : '');
  } else if (scheduleMode === 'beam') {
    const prefixes = [
      ...new Set(
        Object.keys(schedule)
          .map((tag) => {
            const m = tag.match(/^(-?\d+)/);
            return m ? parseInt(m[1]) : null;
          })
          .filter((n) => n !== null),
      ),
    ].sort((a, b) => a - b);
    el.textContent =
      '인식된 층: ' +
      prefixes.map((p) => (p < 0 ? `B${Math.abs(p)}F` : `${p}F`)).join(' · ');
  } else {
    const ranges = [
      ...new Set(
        Object.values(schedule)
          .flat()
          .map((e) => e.floorRange)
          .filter(Boolean),
      ),
    ];
    el.textContent = '인식된 층수 범위: ' + ranges.join(' · ');
  }
}

// ── JSON 저장 (백업용) ───────────────────────────────
const JSON_APP = 'WallScheduleAnnotator';
function saveJSON() {
  if (!Object.keys(rawSchedule).length) {
    alert('저장할 일람표가 없습니다.');
    return;
  }
  const data = {
    app: JSON_APP,
    v: 2,
    mode: scheduleMode,
    savedAt: new Date().toISOString(),
    sources: lastSourceNames,
    floor: floorApplied,
    schedule: rawSchedule,
  };
  const a = document.createElement('a');
  a.href = URL.createObjectURL(
    new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' }),
  );
  const base = (lastSourceNames[0] || 'schedule')
    .replace(/\.(pdf|json)$/i, '')
    .replace(/[\\/:*?"<>|]/g, '_');
  a.download = `${base}_${scheduleMode}_${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function clearResolved() {
  resolvedSchedule = {};
  floorApplied = null;
  document.getElementById('resolvedSection').classList.add('hidden');
  document.getElementById('resBox').style.display = 'none';
}
function resetStep1() {
  shSchNotes = [];
  {
    const b = document.getElementById('shSch1');
    if (b) b.innerHTML = '';
  }
  fdSched = [];
  fdTypes = {};
  fdPlan = null;
  const fr = document.getElementById('fdRes1');
  if (fr) {
    fr.classList.add('hidden');
    fr.innerHTML = '';
  }
  rawSchedule = {};
  lastSourceNames = [];
  clearResolved();
  renderMergeConflicts([]);
  document.getElementById('res1').classList.add('hidden');
  document.getElementById('st1').classList.add('hidden');
  document.getElementById('dbg1').style.display = 'none';
  const dz = document.getElementById('dz1');
  dz.className = 'dz';
  dz.innerHTML = DZ1_HTML;
  resetStep3();
}
function resetStep2() {
  planFile = null;
  tagInstances = [];
  const dz = document.getElementById('dz2');
  dz.className = 'dz';
  dz.innerHTML = DZ2_HTML;
  document.getElementById('st2').classList.add('hidden');
  document.getElementById('dbg2').classList.add('hidden');
  document.getElementById('res2').classList.add('hidden');
  document.getElementById('sec2').classList.add('disabled');
  document.getElementById('sec3').classList.add('disabled');
  resetStep3();
}

// ── Floor matching (Vision 버전과 동일) ───────────────
// 층 표기 정규화: "7" "7F" "7층" "B1" "B1F" "B1층" "지하1층" "-1" 모두 숫자로 (지하는 음수)
function normFloorStr(s) {
  return (s || '')
    .replace(/\s/g, '')
    .toUpperCase()
    .replace(/지하/g, 'B')
    .replace(/(\d)(F|층)(?=$|[~～\-])/g, '$1');
}
function floorToNum(s) {
  const c = normFloorStr(s);
  if (/^B\d+$/.test(c)) return -parseInt(c.slice(1));
  if (/^B$/.test(c)) return -1;
  if (/^-?\d+$/.test(c)) return parseInt(c);
  const m = c.match(/^(\d+)/);
  return m ? parseInt(m[1]) : null;
}
function floorLabel(n) {
  return n < 0 ? `B${Math.abs(n)}F` : `${n}F`;
}
function matchWallFloor(u, r) {
  if (!r) return true;
  const n = floorToNum(u);
  if (n === null) return false;
  const c = normFloorStr(r);
  const rm = c.match(/^(B?\d+)[~～\-](B?\d+)$/);
  if (rm) {
    const lo = floorToNum(rm[1]),
      hi = floorToNum(rm[2]);
    return n >= Math.min(lo, hi) && n <= Math.max(lo, hi);
  }
  const sm = c.match(/^(B?\d+)$/);
  if (sm) return n === floorToNum(sm[1]);
  return false;
}
function getBeamTagFloorNum(tag) {
  const m = tag.match(/^(-?\d+)[A-Z]/i);
  return m ? parseInt(m[1]) : null;
}

// ver.2.14: 여러 층 입력 — "1, 2, B1" 또는 "1~5", "B2~3" (0층은 건너뜀)
function parseFloorList(raw) {
  const out = [];
  for (const tok of String(raw)
    .split(/[,\s/]+/)
    .filter(Boolean)) {
    const m = tok.match(/^(B?\d+F?)[~～](B?\d+F?)$/i);
    if (m) {
      const a = floorToNum(m[1]),
        b = floorToNum(m[2]);
      if (a === null || b === null) return null;
      for (let n = Math.min(a, b); n <= Math.max(a, b); n++)
        if (n !== 0) out.push(floorLabel(n));
    } else {
      const n = floorToNum(tok);
      if (n === null) return null;
      out.push(floorLabel(n));
    }
  }
  return [...new Set(out)];
}
let floorList = [],
  resolvedByFloor = {};
function applyFloor(rawArg) {
  const raw = (
    typeof rawArg === 'string'
      ? rawArg
      : document.getElementById('floorInput').value
  ).trim();
  if (!raw) {
    alert('층수를 입력하세요');
    return;
  }
  const list = parseFloorList(raw);
  if (!list || !list.length) {
    alert('층수 형식을 확인하세요. 예: 7, 7F, B1  /  1, 2, B1  /  1~5');
    return;
  }
  if (
    floorApplied !== raw &&
    (outputBytes ||
      !document.getElementById('genres').classList.contains('hidden'))
  )
    resetStep3();
  floorApplied = raw;
  floorList = list;
  resolvedByFloor = {};
  const sum = [];
  for (const f of list) {
    resolvedSchedule = {};
    if (scheduleMode === 'wall') applyWallFloor(f);
    else if (scheduleMode === 'beam') applyBeamFloor(f);
    else applyColumnFloor(f);
    resolvedByFloor[f] = resolvedSchedule;
    sum.push(`${f} ${Object.keys(resolvedSchedule).length}종`);
  }
  // 전체(검증 경고·보고서용): 층별 결과를 합침
  const all = {};
  for (const f of list)
    for (const [t, v] of Object.entries(resolvedByFloor[f]))
      if (!all[t]) all[t] = v;
  resolvedSchedule = all;
  if (list.length > 1)
    showResBox(
      `${list.length}개 층 적용 → ${sum.join(' · ')}  (아래 표는 ${list[list.length - 1]} 기준)`,
      false,
    );
  try {
    refreshPageFloors();
  } catch (e) {}
}
// ── 평면도 페이지별 작업 층 (ver.2.14) ──
let planPages = [],
  pageFloors = []; // planPages: [{title,det}], pageFloors: 페이지별 층 라벨 또는 'skip'
function detectFloor(t) {
  if (!t) return null;
  t = String(t).replace(/\s+/g, '');
  let m;
  if ((m = t.match(/지하(\d+)층/))) return floorLabel(-parseInt(m[1]));
  if ((m = t.match(/(?:^|[^A-Z])B(\d+)(?:F|층)/i)))
    return floorLabel(-parseInt(m[1]));
  if ((m = t.match(/(\d+)(?:[~～]\d+)?층/))) return floorLabel(parseInt(m[1]));
  if ((m = t.match(/(\d+)F(?![A-Z0-9])/))) return floorLabel(parseInt(m[1]));
  return null;
}
function refreshPageFloors() {
  const box = document.getElementById('pageFloors');
  if (!box) return;
  if (fdIsMode() || !planPages.length) {
    box.innerHTML = '';
    return;
  }
  pageFloors = planPages.map((p) =>
    p.det && floorList.includes(p.det)
      ? p.det
      : floorList.length === 1
        ? floorList[0]
        : p.det && !floorList.length
          ? p.det
          : floorList[0] || p.det || '',
  );
  if (planPages.length < 2 && floorList.length < 2) {
    box.innerHTML = '';
    return;
  }
  const opts = (f) =>
    floorList
      .concat(f && !floorList.includes(f) && f !== 'skip' ? [f] : [])
      .map((x) => `<option${x === f ? ' selected' : ''}>${esc(x)}</option>`)
      .join('') +
    `<option value="skip"${f === 'skip' ? ' selected' : ''}>(주석 안 넣음)</option>`;
  box.innerHTML = `<div style="font-weight:700;font-size:12px;margin:10px 0 4px">페이지별 작업 층 <span style="font-weight:400;color:#666">— 도면명에서 자동으로 읽은 층입니다. 다르면 고쳐 주세요.</span></div>
  <div class="tw"><table style="margin-top:0"><tr><th>쪽</th><th>도면명</th><th>읽은 층</th><th>적용 층</th></tr>${planPages.map((p, i) => `<tr><td>${i + 1}</td><td style="text-align:left">${esc(p.title || '-')}</td><td>${esc(p.det || '-')}</td><td><select data-pf="${i}">${opts(pageFloors[i])}</select>${p.det && floorList.length && !floorList.includes(p.det) ? ' <span style="color:#b35c00;font-size:11px">⚠ STEP 1 목록에 없음</span>' : ''}</td></tr>`).join('')}</table></div>`;
  box.querySelectorAll('select[data-pf]').forEach((s) =>
    s.addEventListener('change', () => {
      pageFloors[+s.dataset.pf] = s.value;
      resetStep3();
    }),
  );
}
function showResBox(txt, warn) {
  const rb = document.getElementById('resBox');
  rb.style.display = 'block';
  rb.textContent = txt;
  rb.className = 'resbox' + (warn ? ' warn' : '');
}

function applyWallFloor(raw) {
  const results = [];
  for (const [tag, entries] of Object.entries(rawSchedule)) {
    const match = entries.find((e) => matchWallFloor(raw, e.floor));
    if (match) {
      resolvedSchedule[tag] = { vert: match.vert, horiz: match.horiz };
      results.push({
        tag,
        vert: match.vert,
        horiz: match.horiz,
        floor: match.floor,
        ok: true,
      });
    } else results.push({ tag, ok: false });
  }
  const m = results.filter((r) => r.ok).length;
  showResBox(
    `${floorLabel(floorToNum(raw))} 적용 → ${m}개 매칭${results.length - m ? ' / ' + (results.length - m) + '개 미매칭' : ''}`,
    m < results.length,
  );
  document.getElementById('resolvedThead').innerHTML =
    '<tr><th>WALL NO.</th><th>수직근</th><th>수평근</th><th>매칭 층수</th></tr>';
  const tbody = document.getElementById('restbody');
  tbody.innerHTML = '';
  for (const r of [...results].sort((a, b) => a.tag.localeCompare(b.tag))) {
    const tr = document.createElement('tr');
    tr.innerHTML = `<td><span class="tag">${r.tag}</span></td><td><span class="spec">${r.vert || '<span class="miss">—</span>'}</span></td><td><span class="spec">${r.horiz || '<span class="miss">—</span>'}</span></td><td>${r.floor ? `<span class="floor-badge">${r.floor}</span>` : '<span class="miss">미매칭</span>'}`;
    tbody.appendChild(tr);
  }
  document.getElementById('resolvedSection').classList.remove('hidden');
}
function applyBeamFloor(raw) {
  const n = floorToNum(raw);
  if (n === null) {
    alert('층수 오류');
    return;
  }
  const matched = [];
  for (const [tag, entries] of Object.entries(rawSchedule)) {
    if (getBeamTagFloorNum(tag) === n) {
      const s = entries[0];
      resolvedSchedule[tag] = { top: s.top, bot: s.bot, stir: s.stir };
      matched.push({ tag, ...s });
    }
  }
  const fl = floorLabel(n);
  showResBox(`${fl} 적용 → ${matched.length}개 매칭`, matched.length === 0);
  document.getElementById('resolvedThead').innerHTML =
    '<tr><th>부호</th><th>상부근</th><th>하부근</th><th>스터럽</th></tr>';
  const tbody = document.getElementById('restbody');
  tbody.innerHTML = '';
  for (const r of [...matched].sort((a, b) => a.tag.localeCompare(b.tag))) {
    const tr = document.createElement('tr');
    tr.innerHTML = `<td><span class="tag">${r.tag}</span></td><td><span class="spec">${r.top || '<span class="miss">—</span>'}</span></td><td><span class="spec">${r.bot || '<span class="miss">—</span>'}</span></td><td><span class="spec">${r.stir || '<span class="miss">—</span>'}</span></td>`;
    tbody.appendChild(tr);
  }
  document.getElementById('resolvedSection').classList.remove('hidden');
}
function applyColumnFloor(raw) {
  const n = floorToNum(raw);
  if (n === null) {
    alert('층수 오류');
    return;
  }
  const results = [];
  for (const [tag, entries] of Object.entries(rawSchedule)) {
    const match = entries.find(
      (e) => e.min !== null && e.max !== null && n >= e.min && n <= e.max,
    );
    if (match) {
      resolvedSchedule[tag] = {
        main: match.main,
        tieTop: match.tieTop,
        tieMid: match.tieMid,
      };
      results.push({ tag, ...match, ok: true });
    } else results.push({ tag, ok: false });
  }
  const m = results.filter((r) => r.ok).length,
    fl = floorLabel(n);
  showResBox(
    `${fl} 적용 → ${m}개 매칭${results.length - m ? ' / ' + (results.length - m) + '개 미매칭' : ''}`,
    m < results.length,
  );
  document.getElementById('resolvedThead').innerHTML =
    '<tr><th>부호</th><th>주근</th><th>대근 상하단부</th><th>대근 중앙부</th><th>매칭 층수</th></tr>';
  const tbody = document.getElementById('restbody');
  tbody.innerHTML = '';
  for (const r of [...results].sort((a, b) => a.tag.localeCompare(b.tag))) {
    const tr = document.createElement('tr');
    tr.innerHTML = `<td><span class="tag">${r.tag}</span></td><td><span class="spec">${r.main || '<span class="miss">—</span>'}</span></td><td><span class="spec">${r.tieTop || '<span class="miss">—</span>'}</span></td><td><span class="spec">${r.tieMid || '<span class="miss">—</span>'}</span></td><td>${r.ok ? `<span class="floor-badge">${r.floorRange}</span>` : '<span class="miss">미매칭</span>'}`;
    tbody.appendChild(tr);
  }
  document.getElementById('resolvedSection').classList.remove('hidden');
}

// ── Step 2: floor plan (동일) ─────────────────────────
let busy2 = false;
async function handlePlan(file) {
  if (busy2) {
    alert('평면도를 처리하는 중입니다. 잠시 후 다시 시도하세요.');
    return;
  }
  busy2 = true;
  const dz = document.getElementById('dz2');
  dz.textContent = '탐색 중…';
  setStat(2, '', '분석 중…');
  try {
    shLast = null;
    let buf = await file.arrayBuffer();
    // ver.2.12: 여러 도곽을 한 장에 출력한 PDF면 도곽별 A3 페이지로 자동 분할
    setStat(2, '', '도곽 확인 중…');
    const spl = await shSplitIfMulti(buf, file.name).catch((e) => {
      console.warn('도곽 분할 생략', e);
      return null;
    });
    if (spl) {
      file = spl;
      buf = await file.arrayBuffer();
      setStat(2, '', `도곽 ${shLast.sheets.length}개로 분할 — 부호 분석 중…`);
    }
    if (fdIsMode()) {
      if (!Object.keys(fdTypes).length) {
        throw new Error('STEP 1에서 기초 일람표를 먼저 올려 주세요.');
      }
      planFile = file;
      const tot = await fdHandlePlan(buf);
      const n = Object.values(tot).reduce((a, b) => a + b, 0);
      dz.className = 'dz done';
      dz.textContent = `✓ ${file.name} — 기초 부호 ${n}곳 (${Object.keys(tot).length}종류)`;
      setStat(
        2,
        n ? 'ok' : 'er',
        n
          ? `상세 삽입 대상: ${Object.keys(tot).sort(fdCmp).join(', ')}`
          : '일람표의 기초 부호를 평면도에서 찾지 못했습니다.',
      );
      document.getElementById('tagprev').innerHTML =
        shReport() + fdPlanReport(tot);
      document.getElementById('res2').classList.toggle('hidden', !n);
      return;
    }
    const pdf = await pdfjsLib.getDocument({
      isEvalSupported: false,
      data: buf,
    }).promise;
    const all = [];
    for (let p = 1; p <= pdf.numPages; p++) {
      const page = await pdf.getPage(p);
      const tc = await page.getTextContent();
      const vb = page.view;
      for (const item of tc.items) {
        const s = normText(item.str).trim();
        if (!s) continue;
        if (
          item.transform[4] < vb[0] - 1 ||
          item.transform[4] > vb[2] + 1 ||
          item.transform[5] < vb[1] - 1 ||
          item.transform[5] > vb[3] + 1
        )
          continue; // 페이지 밖(분할 PDF의 다른 도곽)
        const a = item.transform[0],
          b = item.transform[1];
        let rotAngle = 0;
        if (Math.abs(b) > Math.abs(a)) rotAngle = b > 0 ? 90 : -90;
        const h = Math.hypot(a, b) || 1;
        all.push({
          str: s,
          x: item.transform[4],
          y: item.transform[5],
          pg: p - 1,
          rotAngle,
          fs: Math.hypot(a, b) || 8,
          w: item.width || 0,
          ux: a / h,
          uy: b / h,
        });
      }
      page.cleanup();
    }
    try {
      await pdf.destroy();
    } catch (e) {}
    const TAG_RE =
      scheduleMode === 'wall'
        ? WALL_TAG_RE
        : scheduleMode === 'beam'
          ? BEAM_TAG_RE
          : COLUMN_TAG_RE;
    // ver.2.5: "HW41 HW42"처럼 부호 여러 개가 텍스트 하나로 들어 있으면 나눠서 등록
    // 모든 조각이 부호 형식일 때만 나눔("W1 참조" 같은 주기 문구에는 주석을 넣지 않기 위함)
    // 각 부호 위치 = 덩어리 시작점 + 글자 방향 × (전체 폭 × 앞 글자 수 비율) — 추정값이라 수 pt 오차 가능
    let nSplit = 0;
    const cand = [];
    for (const i of all) {
      if (TAG_RE.test(i.str) || !/\s/.test(i.str)) {
        cand.push(i);
        continue;
      }
      const toks = [...i.str.matchAll(/\S+/g)];
      if (toks.length < 2 || !toks.every((m) => TAG_RE.test(m[0]))) {
        cand.push(i);
        continue;
      }
      const n = i.str.length,
        w = i.w > 0 ? i.w : (i.fs || 8) * 0.6 * n;
      nSplit++;
      for (const m of toks) {
        const off = (w * m.index) / n;
        cand.push({
          ...i,
          str: m[0],
          x: i.x + i.ux * off,
          y: i.y + i.uy * off,
          w: (w * m[0].length) / n,
          split: true,
        });
      }
    }
    const matched = cand.filter((i) => TAG_RE.test(i.str));
    // 진단
    const dbg = document.getElementById('dbg2');
    document.getElementById('dbgSummary2').innerHTML =
      `전체 텍스트: <b>${all.length}개</b> &nbsp;|&nbsp; TAG_RE 매칭: <b style="color:${matched.length ? '#1a7a3c' : '#c00'}">${matched.length}개</b>${nSplit ? ` (한 텍스트에 붙은 부호 ${nSplit}건 분리)` : ''}${
        matched.length
          ? ` (${esc(
              matched
                .slice(0, 5)
                .map((i) => i.str)
                .join(', '),
            )}…)`
          : ''
      }`;
    document.getElementById('dbgPattern').textContent = TAG_RE.toString();
    document.getElementById('dbgText2').innerHTML = all
      .slice(0, 150)
      .map(
        (i) =>
          `<span style="${TAG_RE.test(i.str) ? 'color:#003c8f;font-weight:700' : ''}">${esc(i.str)}</span>`,
      )
      .join(' ');
    dbg.classList.remove('hidden');
    dbg.style.display = 'block'; // .hidden(!important)이 남아 있으면 진단 패널이 보이지 않던 문제 수정
    planFile = file;
    // ver.2.16: 주석이 가리면 안 되는 부호 글자 — 이번 부재 종류가 아니거나 일람표에 없는 부호까지 모두 (영문+숫자 2~8자, 예: W21A, THW3, 1G5, C1)
    planTagTexts = all.filter((i) => {
      const t = i.str.replace(/[\s']/g, '');
      return /^[A-Z0-9()\-.]{2,12}$/.test(t) && /[A-Z]/.test(t) && /\d/.test(t);
    }); // W4(D), 1G5A 등 괄호 포함 부호도
    // ver.2.14: 페이지별 도면명(분할 정보 우선, 없으면 '층/평면도'가 든 가장 큰 한글 글자)과 층
    {
      const np = Math.max(0, ...all.map((i) => i.pg)) + 1,
        sh = shLast && shLast.sheets;
      planPages = [];
      for (let p = 0; p < np; p++) {
        let title = sh && sh[p] ? sh[p].title : '';
        if (!title) {
          const c = all.filter(
            (i) =>
              i.pg === p && /[가-힣]/.test(i.str) && /(층|평면도)/.test(i.str),
          );
          if (c.length) title = c.reduce((a, b) => (b.fs > a.fs ? b : a)).str;
        }
        planPages.push({ title, det: detectFloor(title) });
      }
    }
    tagInstances = matched.map((i) => ({
      tag: i.str.toUpperCase().replace(/\s/g, ''),
      x: i.x,
      y: i.y,
      pg: i.pg,
      rotAngle: i.rotAngle,
      fs: i.fs,
      w: i.w,
    }));
    const unique = [...new Set(tagInstances.map((i) => i.tag))].sort();
    dz.className = 'dz done';
    dz.textContent = `✓ ${file.name} — ${tagInstances.length}개 태그 위치 감지 (${unique.length}종류)`;
    setStat(
      2,
      tagInstances.length ? 'ok' : 'er',
      tagInstances.length
        ? `태그 감지: ${tagInstances.length}개`
        : '태그 0개 — 진단 패널 확인',
    );
    document.getElementById('tagprev').innerHTML =
      shReport() + unique.map((t) => `<span>${esc(t)}</span>`).join('');
    document.getElementById('res2').classList.remove('hidden');
    refreshPageFloors();
    resetStep3();
  } catch (e) {
    planFile = null;
    tagInstances = [];
    planPages = [];
    pageFloors = [];
    try {
      refreshPageFloors();
    } catch (e) {}
    resetStep3();
    document.getElementById('res2').classList.add('hidden');
    dz.className = 'dz err';
    dz.textContent = '오류 — 다시 시도하세요';
    setStat(2, 'er', '오류: ' + friendlyErr(e));
    console.error(e);
  } finally {
    busy2 = false;
  }
}

// ── Step 3: generate (동일) ───────────────────────────
// 보 스터럽 문자열에서 복부근(X:…) 분리: "3-HDS13@100 / X:16-HD10" → {stir:"3-HDS13@100", webs:["X:16-HD10"]}
function splitBeamStir(s) {
  s = (s || '').trim();
  if (!s) return { stir: '', webs: [] };
  const idx = s.search(/X\s*[:：]/i);
  if (idx < 0) return { stir: s, webs: [] };
  const stir = s
    .slice(0, idx)
    .replace(/[\s\/]+$/, '')
    .trim();
  const webs = [
    ...new Set(
      s
        .slice(idx)
        .split(/(?=X\s*[:：])/i)
        .map((w) => w.replace(/[\s\/]+$/, '').trim())
        .filter(Boolean),
    ),
  ];
  return { stir, webs };
}
// ── 주석 겹침 회피 배치 ───────────────────────────────
// 각 블록(한 태그의 주석 묶음)의 외곽 사각형을 계산하고, 이미 배치된 블록과 겹치면
// 줄 쌓임 방향·글자 방향으로 조금씩 옮겨 가며 겹치지 않는 가장 가까운 위치를 찾는다.
function annoBox(op, font, pad) {
  const s = op.o.size,
    w = font.widthOfTextAtSize(op.text, s);
  const a = (((op.o.rotate && op.o.rotate.angle) || 0) * Math.PI) / 180,
    c = Math.cos(a),
    n = Math.sin(a);
  const pts = [
    [0, -0.22 * s],
    [w, -0.22 * s],
    [w, 0.8 * s],
    [0, 0.8 * s],
  ].map(([u, v]) => [op.o.x + u * c - v * n, op.o.y + u * n + v * c]);
  const xs = pts.map((p) => p[0]),
    ys = pts.map((p) => p[1]);
  return {
    x0: Math.min(...xs) - pad,
    y0: Math.min(...ys) - pad,
    x1: Math.max(...xs) + pad,
    y1: Math.max(...ys) + pad,
  };
}
function placeAnnotationBlocks(
  blocks,
  { font, size, lineGap, pad, avoid, prior, extraTags },
) {
  let moved = 0;
  const hit = (a, b) =>
    a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
  const area = (a, b) =>
    Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) *
    Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
  const placedByPage = {};
  // 이전 실행에서 넣은 주석 영역 (같은 PDF에 벽체→기둥 등 순차 삽입 시)
  for (const [pg, x0, y0, x1, y1] of prior || [])
    (placedByPage[pg] ??= []).push({ x0, y0, x1, y1 });
  // 평면도 부호 글자 영역을 장애물로 등록 (자기 부호는 제외 — 기본 위치는 원래대로 유지)
  const tagBox = (inst) => {
    const fs = inst.fs || 8,
      len = inst.w && inst.w > 0 ? inst.w : fs * 0.6 * inst.tag.length;
    const a = ((inst.rotAngle || 0) * Math.PI) / 180,
      c = Math.cos(a),
      n = Math.sin(a);
    const pts = [
      [0, -0.2 * fs],
      [len, -0.2 * fs],
      [len, 0.8 * fs],
      [0, 0.8 * fs],
    ].map(([u, v]) => [inst.x + u * c - v * n, inst.y + u * n + v * c]);
    const xs = pts.map((p) => p[0]),
      ys = pts.map((p) => p[1]);
    return {
      x0: Math.min(...xs),
      y0: Math.min(...ys),
      x1: Math.max(...xs),
      y1: Math.max(...ys),
      own: inst,
    };
  };
  const tagObs = {};
  for (const b of blocks) (tagObs[b.pg] ??= []).push(tagBox(b.inst));
  // 주석이 붙지 않는 부호(다른 부재·일람표에 없는 부호)도 가리지 않도록 장애물에 추가
  for (const t of extraTags || []) {
    if (
      blocks.some(
        (b) =>
          b.pg === t.pg &&
          Math.abs(b.inst.x - t.x) < 1 &&
          Math.abs(b.inst.y - t.y) < 1 &&
          b.inst.tag === t.str.replace(/[\s']/g, '').toUpperCase(),
      )
    )
      continue; // 같은 글자일 때만 중복('C1 C2'처럼 붙은 글자는 전체를 보호)
    (tagObs[t.pg] ??= []).push({
      ...tagBox({
        tag: t.str,
        x: t.x,
        y: t.y,
        fs: t.fs,
        w: t.w,
        rotAngle: t.rotAngle,
      }),
      own: null,
    });
  }
  // ── 이웃 주석 비켜 놓기 (ver.2.6 → 2.7) ───────────────
  // 새 주석이 이번 실행에서 먼저 놓인 주석 하나와 겹치면, 새 주석을 멀리 보내기 전에
  // 두 주석을 글자 방향(줄 방향)으로 한 칸(=숫자 한 글자 폭)씩 옮겨 자리를 만든다.
  //  · 이웃은 새 주석에서 멀어지는 쪽으로, 새 주석은 양쪽 어느 방향으로든 이동 가능 (사실상 제한 없음)
  //  · 두 주석의 좌우 순서는 부호 순서와 같게 유지 (예: [HW41 주석][HW42 주석] 위에 [HW41][HW42])
  //  · 선택 기준: ① 관계없는 다른 부호 바로 위·아래에 놓이는 주석 수 최소 (그 부호 것으로 오해되지 않게)
  //              ② 두 주석의 이동 칸 수 합 최소  ③ 새 주석 이동 최소
  //    (지시선 수는 기준에 넣지 않음 — 옮긴 주석은 지시선으로 연결하는 편이 읽기 쉬움, ver.2.8)
  //  · 두 주석 모두 다른 주석·부호 글자·이전 실행 주석·표제 박스와 겹치지 않을 때만 적용
  const chW = font.widthOfTextAtSize('0', size),
    NUDGE_MAX = 40;
  const angOf = (k) => (k.ops[0].o.rotate && k.ops[0].o.rotate.angle) || 0;
  const mv = (r, sx, sy) => ({
    x0: r.x0 + sx,
    y0: r.y0 + sy,
    x1: r.x1 + sx,
    y1: r.y1 + sy,
  });
  const distTo = (p, r) =>
    Math.hypot(
      Math.max(r.x0 - p.x, 0, p.x - r.x1),
      Math.max(r.y0 - p.y, 0, p.y - r.y1),
    );
  // ver.2.16: 자기 부호도 가리면 안 됨 (현장에서 부호와 주석을 대조해야 하므로)
  const ownTagOk = (k, r) => {
    const o = (tagObs[k.pg] || []).find((q) => q.own === k.inst);
    return !o || !hit(o, r);
  };
  const tagsFor = (k) => (tagObs[k.pg] || []).filter((o) => o.own !== k.inst);
  // 주석 영역 r 바로 위·아래(줄 방향으로 겹치고, 수직 간격 1.5줄 이내)에 있는 관계없는 부호 수
  const strangersUnder = (r, pg, horiz, skip) => {
    let n = 0;
    for (const o of tagObs[pg] || []) {
      if (skip.includes(o.own)) continue;
      const ov = horiz
        ? Math.min(r.x1, o.x1) - Math.max(r.x0, o.x0)
        : Math.min(r.y1, o.y1) - Math.max(r.y0, o.y0);
      const len = horiz ? o.x1 - o.x0 : o.y1 - o.y0;
      const gap = horiz
        ? Math.max(o.y0 - r.y1, r.y0 - o.y1, 0)
        : Math.max(o.x0 - r.x1, r.x0 - o.x1, 0);
      if (ov > 0.3 * len && gap < lineGap * 1.5) n++;
    }
    return n;
  };
  const tryNudge = (b, box, placed) => {
    const hits = placed.filter((p) => hit(p, box));
    if (hits.length !== 1 || !hits[0].blk) return false; // 겹친 상대가 이번 실행 주석 1개일 때만
    const nb = hits[0].blk;
    if (angOf(nb) !== angOf(b)) return false; // 같은 글자 방향끼리만
    const a = (angOf(b) * Math.PI) / 180,
      t = [Math.cos(a), Math.sin(a)],
      horiz = Math.abs(t[0]) > 0.5;
    const ctr = (r) => [(r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2],
      along = (p, q) => (q[0] - p[0]) * t[0] + (q[1] - p[1]) * t[1];
    const sgn = Math.sign(along(ctr(box), ctr(nb.box))) || -1; // 이웃이 글자 방향 앞쪽이면 -1
    const others = placed.filter((p) => p !== nb.box),
      skip = [b.inst, nb.inst];
    const combos = [];
    for (let k1 = 0; k1 <= NUDGE_MAX; k1++)
      for (let k2 = -NUDGE_MAX; k2 <= NUDGE_MAX; k2++)
        if (k1 || k2) combos.push([k1, k2]);
    combos.sort(
      (p, q) =>
        p[0] + Math.abs(p[1]) - (q[0] + Math.abs(q[1])) ||
        Math.abs(p[1]) - Math.abs(q[1]),
    );
    let best = null;
    for (const [k1, k2] of combos) {
      if (best && best.pen === 0) break; // 합이 작은 순으로 보므로, 오해 없는 첫 배치가 최선
      const nsx = nb.sx + t[0] * sgn * k1 * chW,
        nsy = nb.sy + t[1] * sgn * k1 * chW;
      const nBox = mv(nb.box0, nsx, nsy),
        bsx = -t[0] * sgn * k2 * chW,
        bsy = -t[1] * sgn * k2 * chW,
        bBox = mv(box, bsx, bsy);
      if (hit(nBox, bBox)) continue;
      if (along(ctr(bBox), ctr(nBox)) * sgn <= 0) continue; // 좌우 순서 뒤바뀜 금지
      if (
        others.some((p) => hit(p, nBox)) ||
        tagsFor(nb).some((o) => hit(o, nBox)) ||
        !ownTagOk(nb, nBox)
      )
        continue;
      if (
        others.some((p) => hit(p, bBox)) ||
        tagsFor(b).some((o) => hit(o, bBox)) ||
        !ownTagOk(b, bBox)
      )
        continue;
      const pen =
        strangersUnder(nBox, b.pg, horiz, skip) +
        strangersUnder(bBox, b.pg, horiz, skip);
      if (!best || pen < best.pen) best = { pen, nsx, nsy, nBox, bsx, bsy };
    }
    if (!best) return false;
    nb.sx = best.nsx;
    nb.sy = best.nsy;
    Object.assign(nb.box, best.nBox);
    b.sx = best.bsx;
    b.sy = best.bsy;
    b.nudged = true;
    return true;
  };
  for (const b of blocks) {
    b.sx = 0;
    b.sy = 0;
    b.leader = null;
    const lineBoxes = b.ops.map((op) => annoBox(op, font, pad));
    const box = {
      x0: Math.min(...lineBoxes.map((r) => r.x0)),
      y0: Math.min(...lineBoxes.map((r) => r.y0)),
      x1: Math.max(...lineBoxes.map((r) => r.x1)),
      y1: Math.max(...lineBoxes.map((r) => r.y1)),
    };
    b.box0 = box;
    const placed = (placedByPage[b.pg] ??= []);
    // ver.2.16: 부호(자기 것 포함)도 장애물 — 주석끼리뿐 아니라 부호 글자와 겹쳐도 옮김
    const tagsHere = tagObs[b.pg] || [];
    const obstacles = placed.concat(tagsHere);
    const shifted = (sx, sy) => ({
      x0: box.x0 + sx,
      y0: box.y0 + sy,
      x1: box.x1 + sx,
      y1: box.y1 + sy,
    });
    // 겹침 판정은 줄 단위(줄 사이 빈 곳은 겹쳐도 무방)로 하되, 옮길 자리는 블록 전체로 찾음
    const lineHit = (sx, sy, list) =>
      lineBoxes.some((l) =>
        list.some((o) =>
          hit(o, {
            x0: l.x0 + sx,
            y0: l.y0 + sy,
            x1: l.x1 + sx,
            y1: l.y1 + sy,
          }),
        ),
      );
    const hitAnno = placed.some((p) => hit(p, box)),
      hitTag = lineHit(0, 0, tagsHere);
    if (avoid && hitAnno && !hitTag && tryNudge(b, box, placed)) {
      moved++;
    } else if (avoid && (hitAnno || hitTag)) {
      // 이동 방향: 글자 방향(t)과 줄 쌓임 방향(n)
      const a =
        (((b.ops[0].o.rotate && b.ops[0].o.rotate.angle) || 0) * Math.PI) / 180;
      const t = [Math.cos(a), Math.sin(a)],
        nv = [-Math.sin(a), Math.cos(a)];
      const cands = [];
      for (let i = -16; i <= 16; i++)
        for (let j = -10; j <= 10; j++) {
          if (!i && !j) continue;
          const sx = nv[0] * i * lineGap + t[0] * j * size * 1.5,
            sy = nv[1] * i * lineGap + t[1] * j * size * 1.5;
          cands.push({ sx, sy, d: Math.hypot(sx, sy) });
        }
      cands.sort((p, q) => p.d - q.d);
      let best = null,
        bestOv = Infinity;
      for (const c of cands) {
        const r = shifted(c.sx, c.sy);
        let ov = 0;
        for (const p of placed) {
          if (hit(p, r)) {
            ov += area(p, r);
            if (ov >= bestOv) break;
          }
        }
        if (ov < bestOv && lineHit(c.sx, c.sy, tagsHere)) ov += 1e6; // 부호 글자를 가리는 자리는 사실상 제외
        if (ov === 0) {
          best = c;
          break;
        }
        if (ov < bestOv) {
          bestOv = ov;
          best = c;
        }
      }
      if (best) {
        b.sx = best.sx;
        b.sy = best.sy;
        moved++;
      }
    }
    b.box = shifted(b.sx, b.sy);
    b.box.blk = b;
    placed.push(b.box);
  }
  // ── 지시선 (ver.2.8) ─────────────────────────────────
  // 배치가 모두 끝난 뒤 한 번에 결정: 기본 위치에서 숫자 2글자 폭 이상 옮겨진 주석은 모두 부호와 잇는다
  // (이웃 비켜 놓기·빈자리 찾기 구분 없이 같은 규칙). 도면 인출선처럼:
  //  부호 쪽 끝 = 부호 글자 영역에서 주석을 향한 변의 가운데, 주석 쪽 끝 = 주석 영역 네 변 가운데 중 가장 가까운 점
  const mid = (r) => ({ x: (r.x0 + r.x1) / 2, y: (r.y0 + r.y1) / 2 });
  for (const b of blocks) {
    b.leader = null;
    if (!b.box || Math.hypot(b.sx, b.sy) < 2 * chW) continue;
    const T = tagBox(b.inst),
      A = b.box,
      tc = mid(T),
      ac = mid(A);
    const gap = Math.hypot(
      Math.max(T.x0 - A.x1, A.x0 - T.x1, 0),
      Math.max(T.y0 - A.y1, A.y0 - T.y1, 0),
    );
    if (gap <= lineGap * 0.5) continue; // 부호 바로 옆이면 지시선 불필요 (ver.2.16)
    const hw = Math.max((T.x1 - T.x0) / 2, 0.1),
      hh = Math.max((T.y1 - T.y0) / 2, 0.1);
    const from =
      Math.abs((ac.y - tc.y) / hh) > Math.abs((ac.x - tc.x) / hw)
        ? { x: tc.x, y: ac.y > tc.y ? T.y1 : T.y0 }
        : { x: ac.x > tc.x ? T.x1 : T.x0, y: tc.y };
    const sides = [
      { x: ac.x, y: A.y0 },
      { x: ac.x, y: A.y1 },
      { x: A.x0, y: ac.y },
      { x: A.x1, y: ac.y },
    ];
    const to = sides.reduce((p, q) =>
      Math.hypot(q.x - from.x, q.y - from.y) <
      Math.hypot(p.x - from.x, p.y - from.y)
        ? q
        : p,
    );
    if (Math.hypot(to.x - from.x, to.y - from.y) > 1) b.leader = { from, to };
  }
  return moved;
}
async function generate() {
  if (fdIsMode()) return fdGenerate();
  if (!planFile || !tagInstances.length) {
    alert('STEP 2에서 평면도를 먼저 올려 주세요.');
    return;
  }
  if (!Object.keys(resolvedSchedule).length) {
    alert('STEP 1에서 작업 층수를 먼저 적용해 주세요.');
    return;
  }
  // 이번 출력에 쓰이는 값 중 검증 경고가 있으면 확인
  const wl = [];
  for (const [tag, spec] of Object.entries(resolvedSchedule))
    for (const [k, v] of Object.entries(spec)) {
      const w = checkSpec(v);
      if (w.length) wl.push(`${tag} ${v} — ${w[0]}`);
    }
  if (
    wl.length &&
    !confirm(
      `이번 출력에 쓰이는 값 중 검증 경고가 ${wl.length}건 있습니다.\n\n${wl.slice(0, 8).join('\n')}${wl.length > 8 ? '\n…' : ''}\n\n그대로 생성할까요? (취소하면 STEP 1 표에서 확인할 수 있습니다)`,
    )
  )
    return;
  const btn = document.getElementById('genbtn');
  btn.disabled = true;
  btn.textContent = '처리 중…';
  document.getElementById('genres').classList.add('hidden');
  outputBytes = null;
  try {
    // 입력값 0을 기본값으로 바꿔버리던 문제 수정 (|| 대신 유한수 검사), 범위 제한
    const num = (id, def, lo, hi) => {
      const v = parseFloat(document.getElementById(id).value);
      return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : def;
    };
    const size = num('optSize', 7, 4, 20),
      dx = num('optX', 10, -80, 80),
      dy = num('optY', 0, -40, 40);
    const lineGap = size * 1.08; // 줄 간격 최소화 (글자 높이 + 외곽선 여유)
    setPg(20, 'PDF 로딩 중…');
    await sleep(50);
    const { PDFDocument, rgb, StandardFonts, degrees, PDFName, PDFHexString } =
      PDFLib;
    const pdfDoc = await PDFDocument.load(await planFile.arrayBuffer());
    const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
    setPg(55, '주석 삽입 중…');
    await sleep(50);
    const pages = pdfDoc.getPages();
    const RED = rgb(1.0, 0.15, 0.15),
      BLUE = rgb(0.0, 0.45, 1.0),
      MAGENTA = rgb(0.85, 0.02, 0.85);
    const WHITE = rgb(1, 1, 1);
    const useHalo = document.getElementById('haloChk')?.checked ?? true;
    // 흰색 외곽선: 글자 뒤에 흰색 사본을 8방향으로 미세 이동해 깔고 그 위에 본 색상 출력
    const haloD = size * 0.03; // 흰색 외곽선 두께: 글자 크기의 3%
    const paintText = (page, text, o) => {
      if (useHalo) {
        for (const [ox, oy] of [
          [haloD, 0],
          [-haloD, 0],
          [0, haloD],
          [0, -haloD],
          [haloD, haloD],
          [haloD, -haloD],
          [-haloD, haloD],
          [-haloD, -haloD],
        ])
          page.drawText(text, { ...o, x: o.x + ox, y: o.y + oy, color: WHITE });
      }
      page.drawText(text, o);
    };
    // 1단계: 태그별 주석 블록 수집 (아직 그리지 않음)
    const blocks = [];
    let curOps = null;
    // 표준 폰트로 출력할 수 없는 문자가 있으면 그 문자만 '?'로 바꿔 전체 실패를 막고, 결과에 알림
    const badText = new Set();
    const safeText = (t) => {
      t = cleanVal(t);
      try {
        font.widthOfTextAtSize(t, 1);
        return t;
      } catch (e) {
        badText.add(t);
        return t.replace(/[^\x20-\x7E]/g, '?');
      }
    };
    const drawAnno = (page, text, o) => {
      curOps.push({ text: safeText(text), o });
    };
    let ok = 0;
    const missed = new Set();
    for (const inst of tagInstances) {
      curOps = [];
      const pf = pageFloors[inst.pg];
      if (pf === 'skip') continue; // 주석 안 넣는 페이지
      const spec = (
        pf && resolvedByFloor[pf] ? resolvedByFloor[pf] : resolvedSchedule
      )[inst.tag];
      if (!spec) {
        missed.add(inst.tag);
        continue;
      }
      const pg = pages[inst.pg];
      if (!pg) continue;
      const isVert = inst.rotAngle !== 0,
        fc = isVert ? RED : BLUE,
        rot = degrees(inst.rotAngle);
      try {
        if (scheduleMode === 'wall') {
          if (isVert) {
            // 회전 평면도의 화면상 '가로' 태그: user-space +x가 화면 위쪽 → 수직근에 +lineGap
            if (spec.vert)
              drawAnno(pg, spec.vert, {
                x: inst.x + dx + lineGap,
                y: inst.y + dy,
                size,
                font,
                color: fc,
                rotate: rot,
              });
            if (spec.horiz)
              drawAnno(pg, spec.horiz, {
                x: inst.x + dx,
                y: inst.y + dy,
                size,
                font,
                color: fc,
                rotate: rot,
              });
          } else {
            // 회전 평면도의 화면상 '세로' 태그: 수직근이 읽기 순서상 먼저 오도록 +lineGap
            if (spec.vert)
              drawAnno(pg, spec.vert, {
                x: inst.x + dx,
                y: inst.y + dy + lineGap,
                size,
                font,
                color: fc,
              });
            if (spec.horiz)
              drawAnno(pg, spec.horiz, {
                x: inst.x + dx,
                y: inst.y + dy,
                size,
                font,
                color: fc,
              });
          }
        } else if (scheduleMode === 'beam') {
          // 읽기 순서: 상부근 → 하부근 → 스터럽 → 복부근(X:…) (ver.2.3)
          // 빨간색(화면상 가로)은 x 오프셋이 클수록 위, 파란색(화면상 세로)은 y 오프셋이 클수록 먼저 읽힘
          // → 첫 줄에 가장 큰 오프셋을 주고 차례로 줄임. 빈 항목은 건너뛰어 줄 사이 빈칸이 생기지 않게 함
          const { stir: stirOnly, webs } = splitBeamStir(spec.stir);
          const lines = [spec.top, spec.bot, stirOnly, ...webs].filter(Boolean);
          lines.forEach((t, k) => {
            const off = lineGap * (lines.length - 1 - k);
            if (isVert)
              drawAnno(pg, t, {
                x: inst.x + dx + off,
                y: inst.y + dy,
                size,
                font,
                color: fc,
                rotate: rot,
              });
            else
              drawAnno(pg, t, {
                x: inst.x + dx,
                y: inst.y + dy + off,
                size,
                font,
                color: fc,
              });
          });
        } else {
          if (isVert) {
            // 화면상 가로 주석 (순서 정상 확인됨) — 색상만 마젠타 통일
            if (spec.tieMid)
              drawAnno(pg, spec.tieMid, {
                x: inst.x + dx,
                y: inst.y + dy,
                size,
                font,
                color: MAGENTA,
                rotate: rot,
              });
            if (spec.tieTop)
              drawAnno(pg, spec.tieTop, {
                x: inst.x + dx + lineGap,
                y: inst.y + dy,
                size,
                font,
                color: MAGENTA,
                rotate: rot,
              });
            if (spec.main)
              drawAnno(pg, spec.main, {
                x: inst.x + dx + lineGap * 2,
                y: inst.y + dy,
                size,
                font,
                color: MAGENTA,
                rotate: rot,
              });
          } else {
            // 화면상 세로 주석: 읽기 순서 주근 → 대근 상하단부 → 중앙부 (y 오프셋 클수록 먼저)
            if (spec.main)
              drawAnno(pg, spec.main, {
                x: inst.x + dx,
                y: inst.y + dy + lineGap * 2,
                size,
                font,
                color: MAGENTA,
              });
            if (spec.tieTop)
              drawAnno(pg, spec.tieTop, {
                x: inst.x + dx,
                y: inst.y + dy + lineGap,
                size,
                font,
                color: MAGENTA,
              });
            if (spec.tieMid)
              drawAnno(pg, spec.tieMid, {
                x: inst.x + dx,
                y: inst.y + dy,
                size,
                font,
                color: MAGENTA,
              });
          }
        }
        if (curOps.length)
          blocks.push({
            inst,
            pg: inst.pg,
            ops: curOps,
            color: curOps[0].o.color,
          });
        ok++;
      } catch (e) {
        console.warn(inst.tag, e);
      }
    }
    // 2단계: 겹침 회피 배치 후 그리기
    const avoid = document.getElementById('avoidChk')?.checked ?? true;
    // 이전 실행 주석 기록 읽기 (출력 PDF 정보 사전에 저장된 영역 목록)
    const ANNO_KEY = PDFName.of('ClaudeAnnoBoxes');
    let priorBoxes = [];
    try {
      const v = pdfDoc.getInfoDict().lookup(ANNO_KEY);
      if (v && v.decodeText) {
        const j = JSON.parse(v.decodeText());
        if (Array.isArray(j.boxes)) priorBoxes = j.boxes;
      }
    } catch (e) {
      console.warn('이전 주석 기록 읽기 실패', e);
    }
    const usePrior = document.getElementById('priorChk')?.checked ?? true;
    // 표제 박스 (ver.2.5): 도면 여백(흰 바탕)을 찾아 우측 상단에 가장 가까운 빈 자리에 배치.
    // 위치를 PDF에 기록해 두고, 이어서 실행할 때(벽체→기둥→보) 같은 쪽에 박스를 또 그리지 않음.
    // 영역은 주석보다 먼저 정해 주석이 이 자리를 피하도록 장애물로 등록
    const TITLE_KEY = PDFName.of('ClaudeTitleBox');
    let priorTitles = [];
    try {
      const v = pdfDoc.getInfoDict().lookup(TITLE_KEY);
      if (v && v.decodeText) {
        const j = JSON.parse(v.decodeText());
        if (Array.isArray(j.boxes)) priorTitles = j.boxes;
      }
    } catch (e) {
      console.warn('표제 박스 기록 읽기 실패', e);
    }
    const useTitle = document.getElementById('titleChk')?.checked ?? true;
    const titleNotes = [],
      titleBoxes = [];
    // 여백 지도는 페이지마다 한 번만 만들어 표제 박스·철근 표가 함께 사용
    let jsDoc = null;
    const maps = {};
    const getMap = async (i) =>
      maps[i] || (maps[i] = await blankMap(await jsDoc.getPage(i + 1)));
    const useRebar = document.getElementById('rebarChk')?.checked ?? true;
    if (useTitle || useRebar) {
      try {
        jsDoc = await pdfjsLib.getDocument({
          isEvalSupported: false,
          data: new Uint8Array(await planFile.arrayBuffer()),
        }).promise;
      } catch (e) {
        console.warn('여백 탐색용 PDF 로드 실패', e);
      }
    }
    if (useTitle) {
      const boldFont = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
      setPg(60, '표제 박스 여백 탐색 중…');
      for (let i = 0; i < pages.length; i++) {
        if (pageFloors[i] === 'skip') continue;
        const curFloor =
          pageFloors[i] && pageFloors[i] !== 'skip'
            ? pageFloors[i]
            : floorLabel(floorToNum(floorList[0] || floorApplied));
        const tLines = ['FLOOR : ' + curFloor, 'DATE  : ' + localDateStr()];
        const ex = priorTitles.find((t) => t.pg === i);
        if (ex) {
          if (ex.floor !== curFloor)
            titleNotes.push(
              `${i + 1}쪽: 이 PDF에는 이미 ${ex.floor} 표제 박스가 있어 새로 그리지 않았습니다. 작업 층(${curFloor})이 다르므로 원본 평면도로 다시 생성하는 것을 권합니다.`,
            );
          continue;
        }
        let t = layoutTitleBox(pages[i], i, boldFont, tLines),
          spot = null;
        if (jsDoc) {
          try {
            spot = (await getMap(i)).find(t.w, t.h);
          } catch (e) {
            console.warn('여백 탐색 실패', e);
          }
        }
        if (spot) t = layoutTitleBox(pages[i], i, boldFont, tLines, spot);
        else
          titleNotes.push(
            `${i + 1}쪽: 표제 박스를 놓을 빈 여백을 찾지 못해 우측 상단 기본 위치에 넣었습니다. 도면 내용과 겹치는지 확인하세요.`,
          );
        titleBoxes.push(t);
      }
    }
    // 철근 정착·이음 표 (ver.2.9): 표제 박스를 피해 가장 가까운 여백에, 들어가는 가장 큰 글자 크기(7→4pt)로 배치.
    // 도면당 1회만 넣고(PDF에 기록), 이어서 실행할 때는 기록된 영역을 주석이 피하도록만 사용
    const RB_KEY = PDFName.of('ClaudeRebarTable');
    let priorRebar = [];
    try {
      const v = pdfDoc.getInfoDict().lookup(RB_KEY);
      if (v && v.decodeText) {
        const j = JSON.parse(v.decodeText());
        if (Array.isArray(j.boxes)) priorRebar = j.boxes;
      }
    } catch (e) {
      console.warn('철근 표 기록 읽기 실패', e);
    }
    const rebarBoxes = [],
      rebarNotes = [];
    if (useRebar && pages.some((_, i) => !priorRebar.some((r) => r.pg === i))) {
      setPg(65, '철근 정착·이음 표 배치 중…');
      let kfont = null,
        go = true;
      const d = rbDiffs();
      if (d.length)
        go = confirm(
          `철근 정착·이음 표에 KDS 계산값과 5% 넘게 다른 칸이 ${d.length}건 있습니다.\n\n${d
            .slice(0, 6)
            .map(
              (x) =>
                `${x.row.name} ${x.kind === 'ld' ? '정착' : '이음'} ${rbHead(x.D)}: 입력 ${x.v} / 계산 ${x.c}`,
            )
            .join(
              '\n',
            )}\n\n[확인] 입력값 그대로 표 삽입   [취소] 이번에는 표 없이 주석만 삽입\n(값 수정은 상단 '철근 정착·이음표' 탭에서)`,
        );
      if (!go)
        rebarNotes.push(
          '계산값과 다른 칸 확인 후 취소하여 이번 출력에는 철근 표를 넣지 않았습니다.',
        );
      else
        try {
          const fb = await getKoreanFont();
          pdfDoc.registerFontkit(fontkit);
          kfont = await pdfDoc.embedFont(fb, { subset: false });
        } catch (e) {
          rebarNotes.push(
            `철근 표를 넣지 못했습니다: ${e.message}. 인터넷 연결을 확인하거나, 상단 '철근 정착·이음표' 탭의 '한글 글꼴 파일 지정'으로 PC의 한글 글꼴(예: C:\\Windows\\Fonts\\malgun.ttf)을 선택하세요.`,
          );
          console.warn(e);
        }
      if (kfont)
        for (let i = 0; i < pages.length; i++) {
          if (priorRebar.some((r) => r.pg === i)) continue;
          const avoid = titleBoxes
            .filter((t) => t.pg === i)
            .map((t) => ({ u0: t.u0, v0: t.v0, w: t.w, h: t.h }));
          let lay = null,
            spot = null;
          if (jsDoc)
            for (let fs = 7; fs >= 4 && !spot; fs -= 0.5) {
              lay = layoutRebarLegend(kfont, fs);
              try {
                spot = (await getMap(i)).find(lay.w, lay.h, 6, avoid);
              } catch (e) {
                console.warn(e);
                break;
              }
            }
          if (!spot) {
            rebarNotes.push(
              `${i + 1}쪽: 철근 표(글자 4pt 기준 ${Math.round(layoutRebarLegend(kfont, 4).w)}×${Math.round(layoutRebarLegend(kfont, 4).h)}pt)가 들어갈 빈 여백이 없어 넣지 않았습니다.`,
            );
            continue;
          }
          const { d2u } = pageFrame(pages[i]);
          const cs = [
            d2u(spot.u0, spot.v0),
            d2u(spot.u0 + lay.w, spot.v0 + lay.h),
          ];
          const rect = [
            Math.min(cs[0].x, cs[1].x),
            Math.min(cs[0].y, cs[1].y),
            Math.max(cs[0].x, cs[1].x),
            Math.max(cs[0].y, cs[1].y),
          ];
          rebarBoxes.push({ pg: i, lay, spot, rect, font: kfont });
          if (lay.fs < 5)
            rebarNotes.push(
              `${i + 1}쪽: 여백이 좁아 철근 표를 ${lay.fs}pt 작은 글씨로 넣었습니다. 출력 후 판독 가능한지 확인하세요.`,
            );
        }
    }
    if (jsDoc)
      try {
        await jsDoc.destroy();
      } catch (e) {}
    let priorFd = [];
    try {
      const v = pdfDoc.getInfoDict().lookup(PDFName.of('ClaudeFootingDetail'));
      if (v && v.decodeText) priorFd = JSON.parse(v.decodeText()).boxes || [];
    } catch (e) {}
    const titleObs = titleBoxes
      .map((t) => [t.pg, ...t.rect])
      .concat(
        priorTitles
          .filter((t) => Array.isArray(t.rect))
          .map((t) => [t.pg, ...t.rect]),
      )
      .concat(
        rebarBoxes.map((b) => [b.pg, ...b.rect]),
        priorRebar
          .filter((r) => Array.isArray(r.rect))
          .map((r) => [r.pg, ...r.rect]),
        priorFd
          .filter((r) => Array.isArray(r.rect))
          .map((r) => [r.pg, ...r.rect]),
      );
    const moved = placeAnnotationBlocks(blocks, {
      font,
      size,
      lineGap,
      pad: useHalo ? haloD : 0.3,
      avoid,
      prior: (usePrior ? priorBoxes : []).concat(titleObs),
      extraTags: planTagTexts,
    });
    // 이번 실행 주석 영역을 누적 기록 (다음 실행에서 장애물로 사용)
    const r1 = (x) => Math.round(x * 10) / 10;
    const allBoxes = priorBoxes.concat(
      blocks
        .filter((b) => b.box)
        .map((b) => [
          b.pg,
          r1(b.box.x0),
          r1(b.box.y0),
          r1(b.box.x1),
          r1(b.box.y1),
        ]),
    );
    try {
      pdfDoc
        .getInfoDict()
        .set(
          ANNO_KEY,
          PDFHexString.fromText(JSON.stringify({ v: 1, boxes: allBoxes })),
        );
    } catch (e) {
      console.warn('주석 기록 저장 실패', e);
    }
    if (titleBoxes.length) {
      const recs = priorTitles.concat(
        titleBoxes.map((t) => ({
          pg: t.pg,
          floor:
            pageFloors[t.pg] ||
            floorLabel(floorToNum(floorList[0] || floorApplied)),
          rect: t.rect.map(r1),
        })),
      );
      try {
        pdfDoc
          .getInfoDict()
          .set(
            TITLE_KEY,
            PDFHexString.fromText(JSON.stringify({ v: 1, boxes: recs })),
          );
      } catch (e) {
        console.warn('표제 박스 기록 저장 실패', e);
      }
    }
    if (rebarBoxes.length) {
      const recs = priorRebar.concat(
        rebarBoxes.map((b) => ({
          pg: b.pg,
          fs: b.lay.fs,
          rect: b.rect.map(r1),
        })),
      );
      try {
        pdfDoc
          .getInfoDict()
          .set(
            RB_KEY,
            PDFHexString.fromText(JSON.stringify({ v: 1, boxes: recs })),
          );
      } catch (e) {
        console.warn('철근 표 기록 저장 실패', e);
      }
    }
    if (priorBoxes.length)
      console.log(
        `이전 주석 ${priorBoxes.length}개 영역 ${usePrior ? '회피 적용' : '무시'}`,
      );
    for (const b of blocks) {
      const page = pages[b.pg];
      for (const op of b.ops)
        paintText(page, op.text, {
          ...op.o,
          x: op.o.x + b.sx,
          y: op.o.y + b.sy,
        });
      if (b.leader) {
        page.drawLine({
          start: b.leader.from,
          end: b.leader.to,
          thickness: 0.4,
          color: b.color,
          opacity: 0.85,
        });
        page.drawCircle({
          x: b.leader.from.x,
          y: b.leader.from.y,
          size: Math.max(0.6, size * 0.1),
          color: b.color,
          opacity: 0.85,
        }); // 부호 쪽 끝점 표시
      }
    }
    for (const t of titleBoxes) drawTitleBox(pages[t.pg], t, { rgb, degrees });
    for (const b of rebarBoxes)
      drawRebarLegend(pages[b.pg], b.lay, b.spot, b.font, { rgb, degrees });
    console.log(`겹침 회피: ${moved}개 블록 위치 조정`);
    setPg(90, '저장 중…');
    outputBytes = await pdfDoc.save();
    setPg(100, '완료');
    await sleep(200);
    document.getElementById('rOk').textContent = ok;
    const excl = new Set(classifyMissed(missed).other);
    const target = tagInstances.filter((i) => !excl.has(i.tag));
    document.getElementById('rMiss').textContent = target.filter((i) =>
      missed.has(i.tag),
    ).length;
    document.getElementById('rTotal').textContent = target.length;
    const nEx = tagInstances.length - target.length;
    document.getElementById('rExcl').textContent = nEx
      ? `이번 부재 종류가 아닌 텍스트 ${nEx}개 위치(다른 부재 부호·그리드 번호 등)는 집계에서 제외했습니다.`
      : '';
    renderMatchReport(missed);
    if (rebarNotes.length || rebarBoxes.length)
      document.getElementById('msn').innerHTML +=
        `<div class="rep r2"><div class="rep-h">ℹ 철근 정착·이음 표</div><div class="rep-b">${rebarBoxes.map((b) => `<div>${b.pg + 1}쪽: 글자 ${b.lay.fs}pt로 삽입</div>`).join('')}${rebarNotes.map((t) => `<div>${esc(t)}</div>`).join('')}</div></div>`;
    if (titleNotes.length)
      document.getElementById('msn').innerHTML +=
        `<div class="rep r2"><div class="rep-h">ℹ 표제 박스</div><div class="rep-b">${titleNotes.map((t) => `<div>${esc(t)}</div>`).join('')}</div></div>`;
    if (badText.size)
      document.getElementById('msn').innerHTML +=
        `<div class="rep r2"><div class="rep-h">⚠ PDF 표준 글꼴로 출력할 수 없는 문자가 있어 '?'로 표시됨 (${badText.size}건)</div><div class="rep-b">${[...badText].map((t) => `<span>${esc(t)}</span>`).join('')}</div><div class="rep-n">한글·특수문자는 출력되지 않습니다. STEP 1 표에서 영문·숫자로 수정 후 재실행하세요.</div></div>`;
    document.getElementById('genres').classList.remove('hidden');
    renderOutSplit().catch((e) => console.warn(e));
  } catch (e) {
    alert('오류: ' + friendlyErr(e));
    console.error(e);
    document.getElementById('pgwrap').style.display = 'none';
  } finally {
    btn.disabled = false;
    btn.textContent = '주석 삽입 실행';
  }
}
// ── 표제 박스 (ver.2.1) ──────────────────────────────
// 페이지 회전(/Rotate)을 고려해 "화면에 보이는" 우측 상단에 배치
function localDateStr() {
  const d = new Date(),
    z = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`;
}
function pageFrame(page) {
  const cb = page.getCropBox ? page.getCropBox() : page.getMediaBox();
  const R = (((page.getRotation().angle || 0) % 360) + 360) % 360;
  const x0 = cb.x,
    y0 = cb.y,
    x1 = cb.x + cb.width,
    y1 = cb.y + cb.height;
  const sw = R === 90 || R === 270,
    Dw = sw ? cb.height : cb.width,
    Dh = sw ? cb.width : cb.height;
  // 화면 좌표(u: 오른쪽, v: 위쪽, 원점: 화면 좌하단) → PDF 사용자 좌표
  const d2u = (u, v) =>
    R === 90
      ? { x: x1 - v, y: y0 + u }
      : R === 180
        ? { x: x1 - u, y: y1 - v }
        : R === 270
          ? { x: x0 + v, y: y1 - u }
          : { x: x0 + u, y: y0 + v };
  return { R, Dw, Dh, d2u };
}
function layoutTitleBox(page, pgIdx, font, lines, pos) {
  const { R, Dw, Dh, d2u } = pageFrame(page);
  const fs = Math.max(9, Math.min(18, Math.min(Dw, Dh) * 0.008));
  const pad = fs * 0.6,
    lineH = fs * 1.4,
    margin = Math.min(Dw, Dh) * 0.045;
  const w =
    Math.max(...lines.map((l) => font.widthOfTextAtSize(l, fs))) + pad * 2;
  const h = pad * 2 + fs * 0.95 + (lines.length - 1) * lineH;
  // pos: findBlankSpot이 찾은 빈 자리(화면 좌표). 없으면 우측 상단 기본 위치(짧은 변의 4.5% 여백)
  const u0 = pos ? pos.u0 : Dw - margin - w,
    v0 = pos ? pos.v0 : Dh - margin - h;
  const cs = [
    d2u(u0, v0),
    d2u(u0 + w, v0),
    d2u(u0 + w, v0 + h),
    d2u(u0, v0 + h),
  ];
  const rect = [
    Math.min(...cs.map((c) => c.x)),
    Math.min(...cs.map((c) => c.y)),
    Math.max(...cs.map((c) => c.x)),
    Math.max(...cs.map((c) => c.y)),
  ];
  return { pg: pgIdx, R, d2u, u0, v0, w, h, fs, pad, lineH, lines, font, rect };
}
// ── 도면 여백 탐색 (ver.2.5) ─────────────────────────
// 페이지를 저해상도(약 30dpi)로 그려 흰색이 아닌 픽셀을 모두 도면 내용으로 보고,
// 박스(+여유 6pt)가 통째로 들어가는 빈 자리 중 도면 영역(=도면 내용의 바깥 경계, 보통 도곽선) 우측 상단에
// 가장 가까운 곳을 찾는다. 이전 실행에서 넣은 주석도 그림에 포함되므로 자동으로 피한다.
// 반환: 화면 좌표(u: 오른쪽, v: 위쪽, pt) {u0,v0} — layoutTitleBox와 같은 좌표계. 못 찾으면 null
async function findBlankSpot(jsPage, wPt, hPt, gapPt = 6) {
  return (await blankMap(jsPage)).find(wPt, hPt, gapPt);
}
// ver.2.9: 페이지를 한 번만 그려 두고 여러 크기·회피 영역으로 반복 탐색
// avoid: 화면 좌표 사각형 [{u0,v0,w,h}] (이번 실행에서 먼저 자리 잡은 표제 박스 등)
async function blankMap(jsPage) {
  const sc = 30 / 72;
  const vp = jsPage.getViewport({ scale: sc }); // 페이지 회전 반영 = 화면에 보이는 방향
  const W = Math.ceil(vp.width),
    H = Math.ceil(vp.height);
  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  const cx = cv.getContext('2d', { willReadFrequently: true });
  cx.fillStyle = '#fff';
  cx.fillRect(0, 0, W, H);
  await jsPage.render({ canvasContext: cx, viewport: vp }).promise;
  const px = cx.getImageData(0, 0, W, H).data;
  cv.width = cv.height = 0;
  // 적분 영상: 임의 사각형 안의 잉크 픽셀 수를 한 번에 계산
  const I = new Int32Array((W + 1) * (H + 1));
  let x0 = W,
    y0 = H,
    x1 = -1,
    y1 = -1;
  for (let y = 0; y < H; y++) {
    let row = 0;
    for (let x = 0; x < W; x++) {
      const k = (y * W + x) * 4,
        ink = px[k] < 245 || px[k + 1] < 245 || px[k + 2] < 245 ? 1 : 0;
      if (ink) {
        row++;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
      I[(y + 1) * (W + 1) + x + 1] = I[y * (W + 1) + x + 1] + row;
    }
  }
  const find = (wPt, hPt, gapPt = 6, avoid = []) => {
    if (x1 < 0) return null;
    const g = Math.max(1, Math.round(gapPt * sc)),
      bwIn = Math.ceil(wPt * sc),
      bhIn = Math.ceil(hPt * sc),
      bw = bwIn + 2 * g,
      bh = bhIn + 2 * g;
    const inkIn = (x, y) =>
      I[(y + bh) * (W + 1) + x + bw] -
      I[y * (W + 1) + x + bw] -
      I[(y + bh) * (W + 1) + x] +
      I[y * (W + 1) + x];
    const av = avoid.map((a) => ({
      x0: a.u0 * sc,
      x1: (a.u0 + a.w) * sc,
      y0: vp.height - (a.v0 + a.h) * sc,
      y1: vp.height - a.v0 * sc,
    }));
    let best = null;
    for (let y = y0 + 1; y + bh <= y1; y++)
      for (let x = x0 + 1; x + bw <= x1; x++) {
        if (inkIn(x, y)) continue;
        const d = (x1 - (x + bw)) ** 2 + (y - y0) ** 2;
        if (best && d >= best.d) continue;
        if (
          av.some((a) => x < a.x1 && x + bw > a.x0 && y < a.y1 && y + bh > a.y0)
        )
          continue;
        best = { d, x, y };
      }
    if (!best) return null;
    return {
      u0: (best.x + g) / sc,
      v0: (vp.height - (best.y + g + bhIn)) / sc,
    };
  };
  return { find };
}
function drawTitleBox(page, t, { rgb, degrees }) {
  const o = t.d2u(t.u0, t.v0),
    rot = degrees(t.R);
  page.drawRectangle({
    x: o.x,
    y: o.y,
    width: t.w,
    height: t.h,
    rotate: rot,
    color: rgb(1, 1, 1),
    borderColor: rgb(0, 0, 0),
    borderWidth: Math.max(0.6, t.fs * 0.07),
  });
  t.lines.forEach((l, i) => {
    const p = t.d2u(
      t.u0 + t.pad,
      t.v0 + t.h - t.pad - t.fs * 0.75 - i * t.lineH,
    );
    page.drawText(l, {
      x: p.x,
      y: p.y,
      size: t.fs,
      font: t.font,
      color: rgb(0, 0, 0),
      rotate: rot,
    });
  });
}
// ── 매칭 점검 리포트 (ver.2) ─────────────────────────
// 미매칭을 원인별로 나눠 보여줌: ① 일람표에 부호 없음 ② 부호는 있으나 해당 층 배근 없음 ③ 일람표에만 있고 평면도에 없음
// ── 오인식 부호 추천 (ver.2.2) ───────────────────────
// 모양이 비슷해 헷갈리기 쉬운 문자를 같은 문자로 보고 비교 (O↔0, I·L↔1, S↔5, B↔8, Z↔2), 괄호 유무도 무시
// ver.2.17: (목보)처럼 한글이 든 괄호는 부호가 아니라 설명으로 보고 비교에서 제외. (A)·(D) 같은 영문·숫자 괄호는 부호의 일부로 유지
const NOTE_RE = /\(([^)]*[가-힣][^)]*)\)$/;
function tagNote(t) {
  const m = String(t).match(NOTE_RE);
  return m ? m[1].replace(/\s/g, '') : '';
}
function canonTag(t) {
  return String(t)
    .replace(NOTE_RE, '')
    .toUpperCase()
    .replace(/[()\s]/g, '')
    .replace(/[OQ]/g, '0')
    .replace(/[IL|]/g, '1')
    .replace(/S/g, '5')
    .replace(/B/g, '8')
    .replace(/Z/g, '2');
}
function diffNote(a, b) {
  const A = a.replace(/[()]/g, ''),
    B = b.replace(/[()]/g, '');
  if (A.length !== B.length) return '괄호 표기 차이';
  const d = [];
  for (let i = 0; i < A.length; i++)
    if (A[i] !== B[i]) d.push(`${A[i]}↔${B[i]}`);
  return d.length ? d.join(', ') : a !== b ? '괄호 표기 차이' : '';
}
// 평면도에는 있으나 일람표에 없는 부호 T → 일람표 중 평면도에서 안 쓰인 부호 S 가운데 canon이 같은 것
function suggestFor(T, planSet) {
  const c = canonTag(T),
    n = tagNote(T);
  return Object.keys(rawSchedule).filter(
    (S) =>
      S !== T &&
      !planSet.has(S) &&
      canonTag(S) === c &&
      (!n || !tagNote(S) || tagNote(S) === n),
  ); // 설명이 서로 다르면 다른 부재로 봄
}
function tagPrefix(t) {
  const m = String(t)
    .replace(/\(.*\)$/, '')
    .match(/^-?\d*([A-Z]+)/i);
  return m ? m[1].toUpperCase() : '';
}
function renameScheduleTag(from, to) {
  if (!rawSchedule[from]) return;
  if (rawSchedule[to]) {
    alert(`일람표에 이미 ${to}가 있습니다.`);
    return;
  }
  if (
    !confirm(
      `일람표의 부호 ${from} 을(를) ${to} 로 바꿀까요?\n\n원본 일람표에서 실제로 ${to}인지 한 번 확인하세요.\n변경 후 주석 삽입을 자동으로 다시 실행합니다.`,
    )
  )
    return;
  rawSchedule[to] = rawSchedule[from].map((e) => ({
    ...e,
    _renamedFrom: e._renamedFrom || from,
  }));
  delete rawSchedule[from];
  renderRawTable(rawSchedule);
  afterRawChange();
  generate();
}
// 미매칭 분류 (ver.2.4): 결과 숫자와 리포트가 같은 기준을 쓰도록 한 곳에서 계산
// - other: 이번 부재 종류가 아닌 텍스트(기둥 모드의 벽체 부호, 그리드 번호 X1, 재료 표기 SD400 등) → 집계 제외
// - 벽체 모드는 부호 형식 자체가 벽체 전용(CW·W·HW·TW·THW)이므로 제외 대상 없음
//   (일람표를 올리지 않은 계열의 벽체 부호도 '일람표에 없는 부호'로 정확히 표시)
function classifyMissed(missed) {
  const planSet = new Set(tagInstances.map((i) => i.tag));
  const prefixes = new Set(Object.keys(rawSchedule).map(tagPrefix));
  const absent = [...missed].filter((t) => !rawSchedule[t]);
  const other =
    scheduleMode === 'wall'
      ? []
      : absent.filter(
          (t) => !prefixes.has(tagPrefix(t)) && !suggestFor(t, planSet).length,
        );
  const os = new Set(other);
  return {
    planSet,
    other,
    notInSchedule: absent.filter((t) => !os.has(t)),
    noFloor: [...missed].filter((t) => rawSchedule[t]),
  };
}
function renderMatchReport(missed) {
  const box = document.getElementById('msn');
  const cnt = {};
  for (const i of tagInstances) cnt[i.tag] = (cnt[i.tag] || 0) + 1;
  const sortT = (a) =>
    [...a].sort((x, y) => x.localeCompare(y, undefined, { numeric: true }));
  const chip = (t) =>
    `<span>${esc(t)}${cnt[t] ? ` <small style="color:#888">×${cnt[t]}</small>` : ''}</span>`;
  const c = classifyMissed(missed),
    planSet = c.planSet;
  const other = sortT(c.other),
    notInSchedule = sortT(c.notInSchedule),
    noFloor = sortT(c.noFloor);
  const notOnPlan = sortT(
    Object.keys(resolvedSchedule).filter((t) => !planSet.has(t)),
  );
  const fl = floorList.length
    ? floorList.join(', ')
    : floorApplied
      ? floorLabel(floorToNum(floorApplied))
      : '';
  const sec = (cls, title, list, note) =>
    list.length
      ? `<div class="rep ${cls}"><div class="rep-h">${title} (${list.length}종)</div><div class="rep-b">${list.map(chip).join('')}</div><div class="rep-n">${note}</div></div>`
      : '';
  // ① 일람표에 없는 부호: 추천이 있으면 줄 단위로 추천·변경 버튼 표시
  let r1 = '';
  if (notInSchedule.length) {
    const withSug = [],
      plain = [];
    for (const t of notInSchedule) {
      const sg = suggestFor(t, planSet);
      (sg.length ? withSug : plain).push({ t, sg });
    }
    r1 =
      `<div class="rep r1"><div class="rep-h">⚠ 평면도에 있으나 일람표에 없는 부호 (${notInSchedule.length}종)</div>` +
      (withSug.length
        ? `<div class="rep-b">` +
          withSug
            .map(
              ({ t, sg }) =>
                `<div style="margin:3px 0">${chip(t)} ← 일람표의 ` +
                sg
                  .map(
                    (S) =>
                      `<b>${esc(S)}</b> <small style="color:#888">(${esc(diffNote(t, S))})</small> <button class="ghost sug-btn" data-from="${esc(S)}" data-to="${esc(t)}" style="font-size:11px;padding:1px 8px">일람표 부호를 ${esc(t)}(으)로 변경</button>`,
                  )
                  .join(' 또는 ') +
                ` 와 비슷합니다 — 같은 부재일 가능성</div>`,
            )
            .join('') +
          `</div>`
        : '') +
      (plain.length
        ? `<div class="rep-b">${plain.map((x) => chip(x.t)).join('')}</div>`
        : '') +
      `<div class="rep-n">일람표 파싱 누락, 부호 오인식, 또는 아직 올리지 않은 다른 일람표 PDF에 있는 부호일 수 있습니다. 비슷한 부호가 있으면 위 버튼으로 바로 고칠 수 있고, 없으면 STEP 1 표에서 추가하세요. 이 위치에는 주석이 들어가지 않았습니다.</div></div>`;
  }
  let html =
    r1 +
    sec(
      'r2',
      `⚠ 일람표에 부호는 있으나 ${fl} 배근 정보가 없음`,
      noFloor,
      '해당 부호의 층수 범위가 작업 층을 포함하지 않습니다. STEP 1 표에서 층수 칸을 확인하세요. 이 위치에는 주석이 들어가지 않았습니다.',
    ) +
    (other.length
      ? `<div class="rep"><details><summary class="rep-h" style="cursor:pointer;color:#666">ℹ 이번 부재 종류가 아닌 텍스트 ${other.length}종 — 다른 부재 부호·그리드 번호 등, 집계에서 제외 (눌러서 보기)</summary><div class="rep-b">${other.map(chip).join('')}</div></details></div>`
      : '') +
    sec(
      'r3',
      `ℹ ${fl} 일람표에는 있으나 평면도에서 찾지 못한 부호`,
      notOnPlan,
      '해당 층에 없는 부재라면 정상입니다. 평면도에 있는데 여기 나온다면 평면도 텍스트가 선으로 변환됐거나 부호 표기 형식이 다를 수 있습니다(STEP 2 진단 패널 확인).',
    );
  if (!html)
    html =
      '<div class="rep" style="border-color:#1a7a3c"><div class="rep-h" style="color:#1a7a3c;background:#f0fff5">✓ 평면도의 모든 부호가 일람표와 매칭되었습니다.</div></div>';
  box.innerHTML = html;
}
function downloadPDF() {
  if (!outputBytes) return;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(
    new Blob([outputBytes], { type: 'application/pdf' }),
  );
  a.download = fdIsMode()
    ? '기초상세_평면도_' + localDateStr() + '.pdf'
    : '주석_평면도_' +
      (floorList.length
        ? (floorList.length > 3
            ? floorList[0] + '~' + floorList[floorList.length - 1]
            : floorList.join(',')) + '_'
        : '') +
      localDateStr() +
      '.pdf';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function resetStep3() {
  document.getElementById('genres').classList.add('hidden');
  {
    const b = document.getElementById('outSplit');
    if (b) b.innerHTML = '';
    const z = document.getElementById('zipBtn');
    if (z) z.classList.add('hidden');
  }
  document.getElementById('pgwrap').style.display = 'none';
  outputBytes = null;
  document.getElementById('msn').innerHTML = '';
}
function goStep2() {
  document.getElementById('sec2').classList.remove('disabled');
  document
    .getElementById('sec2')
    .scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function goStep3() {
  document.getElementById('sec3').classList.remove('disabled');
  document
    .getElementById('sec3')
    .scrollIntoView({ behavior: 'smooth', block: 'start' });
}
// ── 철근 정착·이음 표 (ver.2.9) ───────────────────────
// 현장 구조일반사항의 표를 기본값으로 두고, KDS 14 20 52 계산값과 비교·채우기 할 수 있게 함.
// 설정은 브라우저(localStorage)에 자동 저장되고 JSON으로 내보내기/불러오기 가능.
const RB_STORE = 'wallText.rebar.v1';
const RB_DB = {
  6: 6.35,
  10: 9.53,
  13: 12.7,
  16: 15.9,
  19: 19.1,
  22: 22.2,
  25: 25.4,
  29: 28.6,
  32: 31.8,
  35: 34.9,
  38: 38.1,
  41: 41.3,
  51: 50.8,
};
const RB_RULES = {
  simple: '약산식 (보·기둥)',
  slab: '정밀식 c=피복20+db/2 (슬래브·벽)',
  found: '정밀식 c=50 (기초)',
};
const rbV = (sizes, arr) =>
  Object.fromEntries(sizes.map((s, i) => [s, arr[i]]));
function rbDefault() {
  const S = [10, 13, 16, 19, 22, 25],
    m = (name, fck, rule, top, ld, ls) => ({
      name,
      fck,
      rule,
      top,
      ld: rbV(S, ld),
      ls: rbV(S, ls),
    });
  return {
    v: 1,
    source: '구조일반사항 기본값',
    grades: [
      { name: 'SD500', fy: 500, from: 10, to: 16, mark: 'SHD' },
      { name: 'SD600', fy: 600, from: 19, to: 99, mark: 'UHD' },
    ],
    concrete: [
      { name: '기초', val: '24 MPa' },
      { name: '아파트', val: '27 MPa' },
      { name: '지하주차장(RC) 및 부대시설', val: '27 MPa' },
    ],
    sizes: S,
    members: [
      m(
        '기초 상부근',
        24,
        'found',
        true,
        [null, 490, 610, 880, 1420, 1850],
        [null, 640, 790, 1140, 1840, 2410],
      ),
      m(
        '기초 하부근',
        24,
        'found',
        false,
        [null, 380, 470, 680, 1090, 1430],
        [null, 490, 610, 880, 1420, 1850],
      ),
      m(
        '슬래브',
        27,
        'slab',
        false,
        [300, 430, 630, 1030, 1650, 2050],
        [350, 560, 820, 1340, 2150, 2670],
      ),
      m(
        '보 상부근',
        27,
        'simple',
        true,
        [580, 770, 960, 1380, 2000, 2000],
        [750, 1000, 1250, 1790, 2600, 2980],
      ),
      m(
        '보 하부근',
        27,
        'simple',
        false,
        [440, 590, 740, 1060, 1540, 1760],
        [580, 770, 960, 1380, 2000, 2290],
      ),
      m(
        '기둥',
        27,
        'simple',
        false,
        [440, 590, 740, 1060, 1540, 1760],
        [580, 770, 960, 1380, 2000, 2290],
      ),
      m(
        '벽체',
        27,
        'slab',
        false,
        [300, 430, 630, 1030, 1650, 2050],
        [350, 560, 820, 1340, 2150, 2670],
      ),
    ],
    hook90: rbV(S, [160, 210, 260, 310, 360, 410]),
    tie90: rbV(S, [90, 120, 150, 310, 360, 410]),
    tie135: rbV(S, [90, 120, 150, 200, 230, 260]),
  };
}
let RB = (() => {
  try {
    const j = JSON.parse(localStorage.getItem(RB_STORE));
    if (j && j.v === 1 && Array.isArray(j.members)) return j;
  } catch (e) {}
  return rbDefault();
})();
function rbSave() {
  try {
    localStorage.setItem(RB_STORE, JSON.stringify(RB));
  } catch (e) {}
}
function rbGrade(D) {
  return (
    RB.grades.find((g) => D >= +g.from && D <= +g.to) ||
    RB.grades[RB.grades.length - 1]
  );
}
function rbHead(D) {
  return (rbGrade(D)?.mark || 'D') + D;
}
// KDS 14 20 52 인장 이형철근 정착길이 (λ=1, β=1, Ktr=0)
//  약산식: ld = 0.6·db·fy/√fck × (D19 이하 0.8) × α
//  정밀식: ld = 0.9·db·fy/√fck × α·γ / ((c+Ktr)/db),  (c+Ktr)/db ≤ 2.5, γ = 0.8 (D19 이하)
//  α = 1.3 (상부근), B급 이음 = 1.3·ld, 모두 300mm 이상, 10mm 단위 올림
function rbCalcRaw(row, D) {
  const db = RB_DB[D],
    fy = +rbGrade(D)?.fy,
    fck = +row.fck;
  if (!db || !fy || !fck) return null;
  const a = row.top ? 1.3 : 1,
    g = D <= 19 ? 0.8 : 1,
    sq = Math.sqrt(fck);
  if (row.rule === 'simple') return ((0.6 * db * fy) / sq) * g * a;
  const c = row.rule === 'found' ? 50 : 20 + db / 2;
  return (((0.9 * db * fy) / sq) * a * g) / Math.min(2.5, c / db);
}
const rbCeil = (x) => Math.max(300, Math.ceil(x / 10 - 1e-9) * 10);
function rbCalc(row, D, kind) {
  const r = rbCalcRaw(row, D);
  return r == null ? null : rbCeil(kind === 'ls' ? 1.3 * r : r);
}
// 계산값과 5% 넘게 다른 칸
function rbDiffs() {
  const out = [];
  for (const row of RB.members)
    for (const kind of ['ld', 'ls'])
      for (const D of RB.sizes) {
        const v = row[kind]?.[D];
        if (v == null || v === '') continue;
        const c = rbCalc(row, D, kind);
        if (c && Math.abs(v - c) / c > 0.05) out.push({ row, kind, D, v, c });
      }
  return out;
}
// 일람표에 쓰인 철근 규격 (D10, HD13, SHD16, UHD22 …)
function rbUsedSizes() {
  const set = new Set();
  for (const spec of Object.values(rawSchedule || {}))
    for (const r of Array.isArray(spec) ? spec : [spec])
      for (const v of Object.values(r || {}))
        String(v ?? '').replace(
          /(?:^|[^A-Z0-9])(?:[SU]?H)?D(\d{2})(?!\d)/gi,
          (_, d) => {
            if (RB_DB[+d]) set.add(+d);
          },
        );
  return [...set].sort((a, b) => a - b);
}
// ── 철근 정착·이음표 편집 탭 (ver.2.10) ───────────────
// 출력되는 표와 같은 모양으로 그려 칸을 바로 고치게 함. 계산 기준(출력 안 됨)은 표 오른쪽 회색 칸.
// 칸 값 변경 → 상태 저장 → 가벼운 갱신(다른 칸 값·경고 표시·미리보기). 행·열·계산 기준 변경 → 전체 다시 그림.
const RB_SITES = 'wallText.rebar.sites';
function rbNum(s) {
  s = String(s).trim();
  if (s === '' || s === '-' || s === '–') return null;
  const n = parseFloat(s.replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
}
function rbGet(path) {
  return path.split('.').reduce((o, k) => (o == null ? o : o[k]), RB);
}
function rbSet(path, val) {
  const k = path.split('.');
  let o = RB;
  for (let i = 0; i < k.length - 1; i++) {
    if (o[k[i]] == null) o[k[i]] = {};
    o = o[k[i]];
  }
  o[k[k.length - 1]] = val;
  rbSave();
}
function rbChanged(full) {
  if (full) renderRebarEditor();
  else rbRefresh();
  rbSummary();
  rbPreviewSoon();
}
// 칸 하나: 표 글자처럼 보이는 입력란. n=숫자칸
const rbE = (path, o = {}) => {
  const v = rbGet(path);
  return `<input class="e${o.num ? ' v' : ''}" data-p="${path}" data-n="${o.num ? 1 : 0}"${o.k ? ` data-k="${o.k}" data-d="${o.d}" data-i="${o.i}"` : ''} style="${o.w ? `width:${o.w}px;` : ''}${o.al ? `text-align:${o.al}` : ''}" value="${esc(v == null ? (o.num ? '-' : '') : v)}"${o.ph ? ` placeholder="${o.ph}"` : ''}>`;
};
function renderRebarEditor() {
  const el = document.getElementById('rbEd');
  if (!el) return;
  const S = RB.sizes,
    M = RB.members,
    used = rbUsedSizes(),
    miss = used.filter((D) => !S.includes(D));
  const sites = rbSiteList();
  let h = `<div class="rb-bar">
    <label>현장명 <input class="rbi" id="rbSite" style="width:180px" value="${esc(RB.site || '')}" placeholder="예: OO현장 101동"></label>
    <button class="ghost rbs" data-act="rbSiteSave">현장 목록에 저장</button>
    <select class="rbi" id="rbSiteSel"><option value="">저장된 현장 (${sites.length})</option>${sites.map((n) => `<option>${esc(n)}</option>`).join('')}</select>
    <button class="ghost rbs" data-act="rbSiteLoad">불러오기</button><button class="ghost rbs" data-act="rbSiteDel">삭제</button>
  </div>
  <div class="rb-bar">
    <button class="ghost rbs" data-act="rbNewSite" title="행 구성·fck·철근 강도는 그대로 두고 정착·이음 값을 KDS 계산값으로 새로 채움">새 현장 (계산값으로 시작)</button>
    <button class="ghost rbs" data-act="rbFillCalc">KDS 계산값으로 채우기</button>
    <button class="ghost rbs" data-act="rbReset">↺ 구조일반사항 기본값</button>
    <button class="ghost rbs" data-act="rbExport">💾 JSON 저장</button>
    <button class="ghost rbs" data-act="pickFile" data-args='["rbFi"]'>📂 JSON 불러오기</button>
    <button class="ghost rbs" data-act="pickFile" data-args='["rbFontFi"]' title="글꼴을 내려받지 못할 때 PC의 한글 TTF/OTF 글꼴 파일을 직접 지정">한글 글꼴 파일 지정</button>
    <span class="rb-note" id="rbFontName">${kFontUserName ? '사용 글꼴: ' + esc(kFontUserName) : ''}</span>
  </div>
  <div class="rb-note" style="margin:6px 0 8px">아래 표가 도면에 들어가는 내용 그대로입니다. 칸을 눌러 고치고 Enter(아래 칸으로 이동) 또는 다른 칸을 누르면 저장됩니다(이 브라우저). <b>-</b> = 사용 안 함. 회색 글씨 칸은 계산용이라 출력되지 않습니다.</div>
  <div class="rb-src">값 기준: <b>${esc(RB.source || '사용자 입력')}</b></div>`;
  h += `<div class="lg" id="rbSheet">
  <div class="lh">1)철근(공통)</div>
  <div class="lnot"><span>[1]<i>No.</i></span><span>7<i>수량</i></span><span>-</span><span>HD13<i>규격</i></span><span>(8000)<i>길이</i></span><span>@240<i>간격</i></span><span>X 2<i>개소</i></span></div>
  <div class="lh">2)재료강도</div><div class="ls">1.철근</div>
  ${RB.grades.map((g, i) => `<div class="lgr">${rbE(`grades.${i}.name`, { w: 52, al: 'left' })} (fy=${rbE(`grades.${i}.fy`, { w: 34, num: 1 })} MPa) <span class="gut">규격 D${rbE(`grades.${i}.from`, { w: 24, num: 1 })}~D${rbE(`grades.${i}.to`, { w: 24, num: 1 })} →</span> <span data-gr="${i}">${esc(rbGradeRange(g))}</span> "${rbE(`grades.${i}.mark`, { w: 34 })} 표기"</div>`).join('')}
  <div class="ls">2.콘크리트</div>
  <table class="lt"><tr><td style="width:300px">구 분</td><td style="width:110px">강 도</td><td class="gut"></td></tr>
  ${RB.concrete.map((c, i) => `<tr><td>${rbE(`concrete.${i}.name`)}</td><td>${rbE(`concrete.${i}.val`)}</td><td class="gut"><button class="rbx" data-act="rbDel" data-args='["concrete",${i}]' title="행 삭제">✕</button></td></tr>`).join('')}
  <tr><td colspan="2" class="gut add"><button class="rbx" data-act="rbAdd" data-args='["concrete"]'>+ 행 추가</button></td></tr></table>`;
  const big = (title, kind) => {
    let t = `<div class="lh">${title}</div><table class="lt"><tr class="hd"><td colspan="2" style="width:130px">구 &nbsp; 분</td><td style="width:38px;line-height:1.1">fck<br>(MPa)</td>${S.map((D) => `<td style="width:50px" data-h="${D}">${rbHead(D)}</td>`).join('')}${kind === 'ld' ? '<td class="gut">계산 기준 · 상부근(×1.3)</td>' : '<td class="gut"></td>'}</tr>`;
    M.forEach((r, i) => {
      t +=
        `<tr>${i === 0 ? `<td rowspan="${M.length}" class="vt">${[...'인장이형철근'].join('<br>')}</td>` : ''}<td>${rbE(`members.${i}.name`)}</td><td>${rbE(`members.${i}.fck`, { num: 1 })}</td>` +
        S.map(
          (D) =>
            `<td>${rbE(`members.${i}.${kind}.${D}`, { num: 1, k: kind, d: D, i })}</td>`,
        ).join('') +
        (kind === 'ld'
          ? `<td class="gut"><select class="rbi rbr" data-i="${i}">${Object.entries(
              RB_RULES,
            )
              .map(
                ([k, tx]) =>
                  `<option value="${k}"${r.rule === k ? ' selected' : ''}>${tx}</option>`,
              )
              .join(
                '',
              )}</select> <label><input type="checkbox" class="rbt" data-i="${i}"${r.top ? ' checked' : ''}>상부</label> <button class="rbx" data-act="rbDel" data-args='["members",${i}]' title="행 삭제">✕</button></td>`
          : '<td class="gut"></td>') +
        `</tr>`;
    });
    if (kind === 'ld')
      t += `<tr><td colspan="${3 + S.length}" class="gut add"><button class="rbx" data-act="rbAdd" data-args='["members"]'>+ 부재 행 추가</button> <span style="margin-left:6px">(정착·이음 표에 함께 추가)</span></td></tr>`;
    return t + '</table>';
  };
  h +=
    big('*인장 정착 길이', 'ld') + big('*인장 이음 길이(B급 이음길이)', 'ls');
  h += `<div class="lh">* 90° 표준 HOOK</div><table class="lt"><tr><td rowspan="2" style="width:168px">구 &nbsp; 분</td>${S.map((D) => `<td style="width:50px">D${D}</td>`).join('')}</tr><tr>${S.map((D) => `<td>${rbE(`hook90.${D}`, { num: 1 })}</td>`).join('')}</tr></table>`;
  h +=
    `<div class="lh">* STIRRUP &amp; TIE BAR</div><table class="lt"><tr><td rowspan="3" style="width:130px">구 &nbsp; 분</td><td style="width:38px">HOOK</td>${S.map((D) => `<td style="width:50px">D${D}</td>`).join('')}</tr>` +
    [
      ['90°', 'tie90'],
      ['135°', 'tie135'],
    ]
      .map(
        ([lb, k]) =>
          `<tr><td>${lb}</td>${S.map((D) => `<td>${rbE(`${k}.${D}`, { num: 1 })}</td>`).join('')}</tr>`,
      )
      .join('') +
    `</table>
  </div>`;
  h +=
    `<div class="rb-bar" style="margin-top:10px"><label>표에 넣을 규격 <input class="rbi" id="rbSizes" style="width:170px" value="${S.join(', ')}"></label>
    <span class="rb-note">일람표 사용 규격: ${used.length ? used.map((d) => 'D' + d).join(', ') : '(STEP 1에서 일람표를 불러오면 표시)'}</span></div>` +
    (miss.length
      ? `<div class="rb-warn">⚠ 일람표에 쓰였지만 표에 없는 규격: ${miss.map((d) => 'D' + d).join(', ')} <button class="ghost rbs" data-act="rbSetSizes" data-args='["${S.concat(miss).join()}"]'>열 추가 (계산값으로 채움)</button></div>`
      : '');
  h += `<div id="rbDiff"></div>
  <div class="rb-note">계산식 (KDS 14 20 52, λ=1·β=1·Ktr=0) — 약산식: 0.6·db·fy/√fck (D19 이하 ×0.8) · 정밀식: 0.9·db·fy/√fck × γ / min(2.5, c/db), γ=0.8(D19 이하) · 상부근 ×1.3 · B급 이음 = 1.3×정착 · 300mm 이상, 10mm 단위 올림 · 갈고리 표는 계산하지 않음. 주황 칸에 마우스를 올리면 계산값이 보입니다.</div>
  <div class="rb-h" style="margin-top:14px">출력 미리보기 <span class="rb-note" style="font-weight:400">— 도면에 그리는 것과 같은 글꼴·배치 (실제 도면에는 여백에 맞춰 글자 4~7pt로 축소)</span></div>
  <div id="rbPrevMsg" class="rb-note"></div><canvas id="rbPrev" style="border:1px solid #ddd;background:#fff;max-width:100%"></canvas>`;
  el.innerHTML = h;
  // 이벤트
  el.querySelectorAll('input.e').forEach((inp) => {
    inp.addEventListener('change', () => {
      const p = inp.dataset.p,
        num = inp.dataset.n === '1',
        raw = inp.value.trim(),
        v = num ? rbNum(raw) : inp.value;
      if (num && raw && !/^[-–]$/.test(raw) && v == null) {
        inp.classList.add('bad');
        inp.title = '숫자 또는 - 만 입력하세요';
        return;
      }
      rbSet(p, v);
      rbChanged(false);
    });
    inp.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Enter') return;
      ev.preventDefault();
      let nx = null;
      if (inp.dataset.k)
        nx = el.querySelector(
          `input[data-k="${inp.dataset.k}"][data-d="${inp.dataset.d}"][data-i="${+inp.dataset.i + 1}"]`,
        );
      else {
        const tr = inp.closest('tr');
        if (tr && tr.nextElementSibling) {
          const k = [...tr.querySelectorAll('input.e')].indexOf(inp);
          nx = tr.nextElementSibling.querySelectorAll('input.e')[k] || null;
        }
      }
      if (!nx) {
        const all = [...el.querySelectorAll('#rbSheet input.e')];
        nx = all[all.indexOf(inp) + 1] || null;
      }
      if (nx) {
        nx.focus();
        nx.select();
      } else inp.blur();
    });
    inp.addEventListener('focus', () => inp.select());
  });
  el.querySelectorAll('select.rbr').forEach((s) =>
    s.addEventListener('change', () => {
      RB.members[+s.dataset.i].rule = s.value;
      rbSave();
      rbChanged(true);
    }),
  );
  el.querySelectorAll('input.rbt').forEach((c) =>
    c.addEventListener('change', () => {
      RB.members[+c.dataset.i].top = c.checked;
      rbSave();
      rbChanged(true);
    }),
  );
  document.getElementById('rbSite').addEventListener('change', (e) => {
    RB.site = e.target.value.trim();
    rbSave();
    rbSummary();
  });
  document
    .getElementById('rbSizes')
    .addEventListener('change', (e) => rbSetSizes(e.target.value));
  rbRefresh();
  rbPreviewSoon(0);
}
function rbGradeRange(g) {
  return +g.to >= 99
    ? `D${g.from} 이상`
    : +g.from <= 10
      ? `D${g.to} 이하`
      : `D${g.from}~D${g.to}`;
}
// 가벼운 갱신: 칸 값(같은 값을 쓰는 다른 칸 포함)·머리글·경고 표시
function rbRefresh() {
  const el = document.getElementById('rbEd');
  if (!el || !el.firstChild) return;
  const diffs = rbDiffs(),
    dk = new Map(
      diffs.map((d) => [
        RB.members.indexOf(d.row) + '|' + d.kind + '|' + d.D,
        d,
      ]),
    );
  el.querySelectorAll('input.e').forEach((inp) => {
    const p = inp.dataset.p,
      v = rbGet(p),
      num = inp.dataset.n === '1';
    if (inp !== document.activeElement)
      inp.value = v == null ? (num ? '-' : '') : v;
    if (inp.dataset.k) {
      const d = dk.get(
          inp.dataset.i + '|' + inp.dataset.k + '|' + inp.dataset.d,
        ),
        c = rbCalc(RB.members[+inp.dataset.i], +inp.dataset.d, inp.dataset.k);
      inp.classList.toggle('bad', !!d);
      inp.title =
        `KDS 계산값 ${c ?? '-'}` +
        (d ? ` (입력값과 ${Math.round(((d.v - d.c) / d.c) * 100)}% 차이)` : '');
    } else inp.classList.remove('bad');
  });
  el.querySelectorAll('[data-h]').forEach(
    (x) => (x.textContent = rbHead(+x.dataset.h)),
  );
  el.querySelectorAll('[data-gr]').forEach(
    (x) => (x.textContent = rbGradeRange(RB.grades[+x.dataset.gr])),
  );
  const box = document.getElementById('rbDiff');
  if (box)
    box.innerHTML = diffs.length
      ? `<div class="rb-warn">⚠ KDS 계산값과 5% 넘게 다른 칸 ${diffs.length}건 (주황 칸):<br>${diffs.map((d) => `${esc(d.row.name)} ${d.kind === 'ld' ? '정착' : '이음'} ${rbHead(d.D)}: 입력 ${d.v} / 계산 ${d.c} <button class="rbx" data-act="rbApplyCalc" data-args='[${RB.members.indexOf(d.row)},"${d.kind}",${d.D}]'>계산값 적용</button>`).join('<br>')}</div>`
      : `<div class="rb-ok">✓ 정착·이음 값이 모두 KDS 계산값과 5% 이내로 일치합니다.</div>`;
}
function rbApplyCalc(i, k, D) {
  RB.members[i][k][D] = rbCalc(RB.members[i], D, k);
  rbSave();
  rbChanged(false);
}
// STEP 3에 보이는 요약
function rbSummary() {
  const el = document.getElementById('rbSum');
  if (!el) return;
  const d = rbDiffs();
  el.innerHTML =
    `<b>철근 정착·이음표</b> — ${esc(RB.site || '현장명 없음')} · ${esc(RB.source || '사용자 입력')} · 부재 ${RB.members.length}행 · ${RB.sizes.map(rbHead).join(' ')}` +
    (d.length
      ? ` <span style="color:#b35c00">· ⚠ 계산값과 다른 칸 ${d.length}건</span>`
      : ` <span style="color:#1a7a3c">· ✓ 계산값 일치</span>`) +
    ` <button class="ghost rbs" data-act="showTab" data-args='["rebar"]'>표 보기·수정</button>`;
}
function rbOnScheduleChange() {
  if (!document.getElementById('tabRebar')?.classList.contains('hidden'))
    renderRebarEditor();
}
function rbAdd(k) {
  if (k === 'concrete') RB.concrete.push({ name: '', val: '' });
  else {
    const r = {
      name: '새 부재',
      fck: 27,
      rule: 'simple',
      top: false,
      ld: {},
      ls: {},
    };
    for (const D of RB.sizes) {
      r.ld[D] = rbCalc(r, D, 'ld');
      r.ls[D] = rbCalc(r, D, 'ls');
    }
    RB.members.push(r);
  }
  rbSave();
  rbChanged(true);
}
function rbDel(k, i) {
  const n = k === 'members' ? RB.members[i].name : RB.concrete[i].name;
  if (!confirm(`'${n || '(빈 행)'}' 행을 삭제할까요?`)) return;
  RB[k].splice(i, 1);
  rbSave();
  rbChanged(true);
}
function rbSetSizes(s) {
  const S = [
    ...new Set(
      String(s)
        .split(/[^0-9]+/)
        .map(Number)
        .filter((d) => RB_DB[d]),
    ),
  ].sort((a, b) => a - b);
  if (!S.length) {
    alert('규격을 숫자로 입력하세요. 예: 10, 13, 16, 19, 22, 25');
    renderRebarEditor();
    return;
  }
  for (const D of S)
    if (!RB.sizes.includes(D))
      for (const r of RB.members) {
        if (r.ld[D] == null) r.ld[D] = rbCalc(r, D, 'ld');
        if (r.ls[D] == null) r.ls[D] = rbCalc(r, D, 'ls');
      }
  RB.sizes = S;
  rbSave();
  rbChanged(true);
}
function rbFillCalc() {
  if (
    !confirm(
      '정착·이음 표의 모든 칸(‘-’ 칸 제외)을 KDS 계산값으로 바꿉니다. 계속할까요?',
    )
  )
    return;
  for (const r of RB.members)
    for (const D of RB.sizes)
      for (const k of ['ld', 'ls'])
        if (r[k][D] !== null) r[k][D] = rbCalc(r, D, k);
  RB.source = 'KDS 계산값';
  rbSave();
  rbChanged(true);
}
function rbNewSite() {
  if (
    !confirm(
      '새 현장용으로 시작합니다.\n· 부재 행·fck·철근 강도·갈고리 표는 지금 값 유지\n· 정착·이음 값은 KDS 계산값으로 새로 채움\n· 현장명은 비움\n\n지금 내용을 보관하려면 먼저 [현장 목록에 저장] 또는 [JSON 저장]을 하세요. 계속할까요?',
    )
  )
    return;
  for (const r of RB.members)
    for (const D of RB.sizes)
      for (const k of ['ld', 'ls']) r[k][D] = rbCalc(r, D, k);
  RB.site = '';
  RB.source = 'KDS 계산값 (새 현장)';
  rbSave();
  rbChanged(true);
}
function rbReset() {
  if (
    !confirm('구조일반사항 기본값으로 되돌릴까요? 지금 고친 내용은 사라집니다.')
  )
    return;
  const site = RB.site;
  RB = rbDefault();
  RB.site = site;
  rbSave();
  rbChanged(true);
}
// 현장 목록 (이 브라우저에 여러 현장 보관)
function rbSites() {
  try {
    return JSON.parse(localStorage.getItem(RB_SITES)) || {};
  } catch (e) {
    return {};
  }
}
function rbSiteList() {
  return Object.keys(rbSites()).sort();
}
function rbSiteSave() {
  const n = (RB.site || '').trim() || prompt('현장명을 입력하세요');
  if (!n) return;
  RB.site = n.trim();
  const all = rbSites();
  if (
    all[RB.site] &&
    !confirm(`'${RB.site}' 현장이 이미 있습니다. 덮어쓸까요?`)
  )
    return;
  all[RB.site] = JSON.parse(JSON.stringify(RB));
  try {
    localStorage.setItem(RB_SITES, JSON.stringify(all));
  } catch (e) {
    alert('저장 공간이 부족합니다: ' + e.message);
    return;
  }
  rbSave();
  rbChanged(true);
}
function rbSiteLoad() {
  const n = document.getElementById('rbSiteSel').value;
  if (!n) return;
  const all = rbSites();
  if (!all[n]) return;
  RB = JSON.parse(JSON.stringify(all[n]));
  rbSave();
  rbChanged(true);
}
function rbSiteDel() {
  const n = document.getElementById('rbSiteSel').value;
  if (
    !n ||
    !confirm(
      `저장된 현장 '${n}'을 목록에서 삭제할까요? (지금 편집 중인 표는 그대로)`,
    )
  )
    return;
  const all = rbSites();
  delete all[n];
  try {
    localStorage.setItem(RB_SITES, JSON.stringify(all));
  } catch (e) {}
  renderRebarEditor();
}
function rbExport() {
  const b = new Blob(
    [
      JSON.stringify(
        { app: 'WallScheduleAnnotator', kind: 'rebarSettings', ...RB },
        null,
        1,
      ),
    ],
    { type: 'application/json' },
  );
  const a = document.createElement('a');
  a.href = URL.createObjectURL(b);
  a.download = `현장설정_철근정착이음_${(RB.site || '현장').replace(/[\\/:*?"<>|\s]+/g, '_')}_${localDateStr()}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
async function rbImport(f) {
  try {
    const j = JSON.parse(await f.text());
    if (j.v !== 1 || !Array.isArray(j.members) || !Array.isArray(j.sizes))
      throw new Error('형식이 다릅니다');
    delete j.app;
    delete j.kind;
    RB = j;
    rbSave();
    rbChanged(true);
  } catch (e) {
    alert('현장 설정 파일을 읽지 못했습니다: ' + e.message);
  }
}
// ── 출력 미리보기: 도면에 그릴 때와 같은 배치 계산(layoutRebarLegend)·같은 글꼴로 캔버스에 그림 ──
let rbPrevTimer = null,
  rbMeasure = null;
function rbPreviewSoon(ms = 500) {
  clearTimeout(rbPrevTimer);
  rbPrevTimer = setTimeout(rbPreview, ms);
}
async function rbMeasureFont() {
  const bytes = await getKoreanFont();
  if (rbMeasure && rbMeasure.bytes === bytes) return rbMeasure;
  const doc = await PDFLib.PDFDocument.create();
  doc.registerFontkit(fontkit);
  const font = await doc.embedFont(bytes, { subset: false });
  const ff = new FontFace('RBLegendFont', bytes.slice().buffer);
  await ff.load();
  document.fonts.add(ff);
  return (rbMeasure = { bytes, font });
}
async function rbPreview() {
  const cv = document.getElementById('rbPrev'),
    msg = document.getElementById('rbPrevMsg');
  if (!cv || cv.offsetParent === null) return;
  let m;
  try {
    msg.textContent = rbMeasure ? '' : '글꼴 불러오는 중…';
    m = await rbMeasureFont();
    msg.textContent = '';
  } catch (e) {
    msg.textContent =
      '미리보기를 그리지 못했습니다: ' +
      e.message +
      ' — [한글 글꼴 파일 지정]으로 PC 글꼴을 선택하세요.';
    return;
  }
  const lay = layoutRebarLegend(m.font, 7);
  const cssW = Math.min(cv.parentElement.clientWidth - 4, lay.w * 2.2),
    k = cssW / lay.w,
    dpr = window.devicePixelRatio || 1;
  cv.style.width = cssW + 'px';
  cv.style.height = lay.h * k + 'px';
  cv.width = Math.round(cssW * dpr);
  cv.height = Math.round(lay.h * k * dpr);
  const c = cv.getContext('2d');
  c.setTransform(k * dpr, 0, 0, k * dpr, 0, 0);
  c.fillStyle = '#fff';
  c.fillRect(0, 0, lay.w, lay.h);
  c.strokeStyle = '#000';
  c.lineWidth = Math.max(0.5, lay.fs * 0.1);
  c.strokeRect(0, 0, lay.w, lay.h);
  c.fillStyle = '#000';
  for (const it of lay.items) {
    if (it.t === 'L') {
      c.lineWidth = it.w;
      c.beginPath();
      c.moveTo(it.x1, it.y1);
      c.lineTo(it.x2, it.y2);
      c.stroke();
      continue;
    }
    c.font = `${it.s}px RBLegendFont`;
    const w = m.font.widthOfTextAtSize(it.text, it.s);
    c.fillText(it.text, it.al === 'c' ? it.x - w / 2 : it.x, it.y);
  }
  cv.dataset.w = Math.round(lay.w);
  cv.dataset.h = Math.round(lay.h);
}
// ── 탭 ──
function showTab(t) {
  document.getElementById('tabAnno').classList.toggle('hidden', t !== 'anno');
  document.getElementById('tabRebar').classList.toggle('hidden', t !== 'rebar');
  document
    .querySelectorAll('.tab')
    .forEach((b) => b.classList.toggle('active', b.dataset.t === t));
  if (t === 'rebar') renderRebarEditor();
  else rbSummary();
  window.scrollTo({ top: 0 });
}

// ── 한글 글꼴 (표 전용) ──
// 표준 PDF 글꼴은 한글을 못 쓰므로 나눔고딕을 내려받아 PDF에 넣음 (약 0.7MB 증가, 표를 처음 넣을 때 1회)
const KFONT_URL = 'fonts/NanumGothic-Regular.ttf'; // 앱에 내장 (public/fonts)
let kFontBytes = null,
  kFontUser = null,
  kFontUserName = '';
async function getKoreanFont() {
  if (kFontUser) return kFontUser;
  if (!kFontBytes) {
    try {
      const r = await fetch(new URL(KFONT_URL, document.baseURI));
      if (r.ok) kFontBytes = new Uint8Array(await r.arrayBuffer());
    } catch (e) {}
  }
  if (!kFontBytes) throw new Error('한글 글꼴(나눔고딕)을 내려받지 못했습니다');
  return kFontBytes;
}
async function rbPickFont(f) {
  kFontUser = new Uint8Array(await f.arrayBuffer());
  kFontUserName = f.name;
  const n = document.getElementById('rbFontName');
  if (n) n.textContent = '사용 글꼴: ' + f.name;
  rbPreviewSoon(0);
}
// ── 표 배치 계산 ──
// 반환 좌표: 표 좌상단 원점, 오른쪽 +x, 아래쪽 +y (pt). fs = 본문 글자 크기
function layoutRebarLegend(font, fs) {
  const S = RB.sizes,
    items = [],
    U = fs,
    rowH = U * 1.75,
    lw = Math.max(0.3, U * 0.06);
  const T = (text, x, y, o = {}) =>
    items.push({
      t: 'T',
      text: String(text),
      x,
      y,
      s: (o.s || 1) * U,
      al: o.al || 'l',
    });
  const L = (x1, y1, x2, y2, w) =>
    items.push({ t: 'L', x1, y1, x2, y2, w: w || lw });
  const tw = (t, s = 1) => font.widthOfTextAtSize(String(t), s * U);
  // 열 너비
  const cV = U * 1.6,
    cN = Math.max(U * 5.2, ...RB.members.map((r) => tw(r.name) + U * 0.8)),
    cF = Math.max(
      U * 2.4,
      tw('HOOK', 0.9) + U * 0.6,
      tw('(MPa)', 0.8) + U * 0.4,
    );
  const cS = Math.max(
    U * 3,
    ...S.map((D) => tw(rbHead(D), 0.85) + U * 0.5),
    ...RB.members.flatMap((r) => S.map((D) => tw(r.ld?.[D] ?? '-') + U * 0.6)),
  );
  const pad = U * 0.8,
    tblW = cV + cN + cF + cS * S.length,
    W = tblW + pad * 2;
  let y = pad;
  const head = (t) => {
    y += U * 0.4;
    T(t, pad, y + U);
    y += U * 1.7;
  };
  // 텍스트를 칸 가운데에 (세로 중앙 보정 0.35U)
  const cellT = (t, x0, x1, yc, s = 1) =>
    T(t, (x0 + x1) / 2, yc + 0.35 * U * s, { al: 'c', s });
  const grid = (x0, x1, ys) => {
    for (const yy of ys) L(x0, yy, x1, yy);
  };
  // 1) 철근 표기법
  head('1)철근(공통)');
  const nt = ['[1]', '7', '-', 'HD13', '(8000)', '@240', 'X 2'],
    lab = ['No.', '수량', null, '규격', '길이', '간격', '개소'];
  let x = pad + U * 0.6;
  const yb = y + U * 1.1;
  nt.forEach((t, i) => {
    T(t, x, yb, { s: 1.15 });
    let adv = tw(t, 1.15) + U * 0.7;
    if (lab[i]) {
      const x0 = x + U * 0.25;
      L(x0, yb + U * 0.35, x0, yb + U * 1.3, lw * 1.6);
      L(x0, yb + U * 1.3, x0 + U * 0.9, yb + U * 1.3, lw * 1.6);
      T(lab[i], x0 + U * 1.0, yb + U * 1.55, { s: 0.7 });
      adv = Math.max(adv, U * 1.25 + tw(lab[i], 0.7) + U * 0.5);
    } else adv = Math.max(adv, U * 0.5);
    x += adv;
  });
  y = yb + U * 2.2;
  // 2) 재료강도
  head('2)재료강도');
  T('1.철근', pad + U * 0.4, y + U * 0.6);
  y += U * 2.0;
  for (const g of RB.grades) {
    const r =
      +g.to >= 99
        ? `D${g.from} 이상`
        : +g.from <= 10
          ? `D${g.to} 이하`
          : `D${g.from}~D${g.to}`;
    T(`${g.name}  (fy=${g.fy} MPa)  ${r}  "${g.mark} 표기"`, pad + U * 0.4, y, {
      s: 0.95,
    });
    y += U * 1.3;
  }
  T('2.콘크리트', pad + U * 0.4, y + U * 0.2);
  y += U * 0.9;
  const cx0 = pad,
    cx1 = pad + tblW,
    cxm = pad + tblW * 0.72;
  {
    const ys = [y];
    let yy = y;
    const rows = [
      ['구 분', '강 도'],
      ...RB.concrete.map((c) => [c.name, c.val]),
    ];
    rows.forEach(([a, b]) => {
      cellT(a, cx0, cxm, yy + rowH / 2, 0.9);
      cellT(b, cxm, cx1, yy + rowH / 2, 0.9);
      yy += rowH;
      ys.push(yy);
    });
    grid(cx0, cx1, ys);
    L(cx0, y, cx0, yy);
    L(cxm, y, cxm, yy);
    L(cx1, y, cx1, yy);
    y = yy + U * 0.6;
  }
  // 3) 정착·이음 표 (같은 모양)
  const xs = [pad, pad + cV, pad + cV + cN, pad + cV + cN + cF];
  S.forEach((_, i) => xs.push(xs[3] + cS * (i + 1)));
  const bigTable = (title, kind) => {
    head(title);
    const y0 = y,
      hH = rowH * 1.25;
    cellT('구    분', xs[0], xs[2], y0 + hH / 2);
    T('fck', (xs[2] + xs[3]) / 2, y0 + hH * 0.45, { al: 'c', s: 0.85 });
    T('(MPa)', (xs[2] + xs[3]) / 2, y0 + hH * 0.45 + U * 0.95, {
      al: 'c',
      s: 0.8,
    });
    S.forEach((D, i) =>
      cellT(rbHead(D), xs[3 + i], xs[4 + i], y0 + hH / 2, 0.85),
    );
    let yy = y0 + hH;
    const ys = [y0, yy];
    for (const r of RB.members) {
      cellT(r.name, xs[1], xs[2], yy + rowH / 2, 0.95);
      cellT(r.fck ?? '', xs[2], xs[3], yy + rowH / 2, 0.95);
      S.forEach((D, i) => {
        const v = r[kind]?.[D];
        cellT(
          v == null || v === '' ? '-' : v,
          xs[3 + i],
          xs[4 + i],
          yy + rowH / 2,
          0.95,
        );
      });
      yy += rowH;
      ys.push(yy);
    }
    // 세로 글씨 '인장이형철근' (왼쪽 병합 칸)
    const vt = [...'인장이형철근'],
      bodyH = yy - (y0 + hH),
      step = Math.min(U * 1.25, bodyH / vt.length);
    vt.forEach((ch, k) =>
      cellT(
        ch,
        xs[0],
        xs[1],
        y0 + hH + bodyH / 2 + (k - (vt.length - 1) / 2) * step,
        0.9,
      ),
    );
    L(xs[0], y0, xs[xs.length - 1], y0);
    L(xs[0], y0 + hH, xs[xs.length - 1], y0 + hH);
    for (const yv of ys.slice(2)) L(xs[1], yv, xs[xs.length - 1], yv);
    L(xs[0], yy, xs[1], yy);
    L(xs[0], y0, xs[0], yy);
    L(xs[1], y0 + hH, xs[1], yy);
    xs.slice(2).forEach((xv) => L(xv, y0, xv, yy));
    y = yy + U * 0.6;
  };
  bigTable('*인장 정착 길이', 'ld');
  bigTable('*인장 이음 길이(B급 이음길이)', 'ls');
  // 4) 갈고리
  const val = (o, D) => (o?.[D] == null || o?.[D] === '' ? '-' : o[D]);
  head('* 90° 표준 HOOK');
  {
    const y0 = y;
    cellT('구    분', xs[0], xs[3], y0 + rowH);
    S.forEach((D, i) => {
      cellT('D' + D, xs[3 + i], xs[4 + i], y0 + rowH / 2, 0.9);
      cellT(val(RB.hook90, D), xs[3 + i], xs[4 + i], y0 + rowH * 1.5, 0.95);
    });
    L(xs[0], y0, xs[xs.length - 1], y0);
    L(xs[3], y0 + rowH, xs[xs.length - 1], y0 + rowH);
    L(xs[0], y0 + rowH * 2, xs[xs.length - 1], y0 + rowH * 2);
    [xs[0], ...xs.slice(3)].forEach((xv) => L(xv, y0, xv, y0 + rowH * 2));
    y = y0 + rowH * 2 + U * 0.6;
  }
  head('* STIRRUP & TIE BAR');
  {
    const y0 = y;
    cellT('구    분', xs[0], xs[2], y0 + rowH * 1.5);
    [
      ['HOOK', null],
      ['90°', 'tie90'],
      ['135°', 'tie135'],
    ].forEach(([lb, k], j) => {
      const yc = y0 + rowH * (j + 0.5);
      cellT(lb, xs[2], xs[3], yc, 0.9);
      S.forEach((D, i) =>
        cellT(
          k ? val(RB[k], D) : 'D' + D,
          xs[3 + i],
          xs[4 + i],
          yc,
          k ? 0.95 : 0.9,
        ),
      );
    });
    [0, 1, 2, 3].forEach((j) =>
      L(
        j === 0 || j === 3 ? xs[0] : xs[2],
        y0 + rowH * j,
        xs[xs.length - 1],
        y0 + rowH * j,
      ),
    );
    [xs[0], ...xs.slice(2)].forEach((xv) => L(xv, y0, xv, y0 + rowH * 3));
    y = y0 + rowH * 3;
  }
  return { w: W, h: y + pad, items, fs };
}
function drawRebarLegend(page, lay, pos, font, { rgb, degrees }) {
  const { R, d2u } = pageFrame(page),
    rot = degrees(R),
    K = rgb(0, 0, 0);
  const P = (x, y) => d2u(pos.u0 + x, pos.v0 + lay.h - y);
  const o = P(0, lay.h);
  page.drawRectangle({
    x: o.x,
    y: o.y,
    width: lay.w,
    height: lay.h,
    rotate: rot,
    color: rgb(1, 1, 1),
    borderColor: K,
    borderWidth: Math.max(0.5, lay.fs * 0.1),
  });
  for (const it of lay.items) {
    if (it.t === 'L') {
      page.drawLine({
        start: P(it.x1, it.y1),
        end: P(it.x2, it.y2),
        thickness: it.w,
        color: K,
      });
      continue;
    }
    const w = font.widthOfTextAtSize(it.text, it.s),
      x = it.al === 'c' ? it.x - w / 2 : it.x;
    page.drawText(it.text, {
      ...P(x, it.y),
      size: it.s,
      font,
      color: K,
      rotate: rot,
    });
  }
}
// ── 기초 모드 (ver.2.11) ─────────────────────────────
// 기초는 부호마다 주석을 반복하지 않고, 일람표의 상세(형태·배근·단면)를 벡터 그대로 발췌해 평면도 빈 공간에 대표로 1개씩 삽입.
// 배치 규칙(사용자 지정 범위 2회에서 학습):
//  · 가려도 됨: 그리드선·축 번호(빨강/회색), 치수선·치수 글자, 점선, 도면명(가장 큰 한글 글자 묶음)
//  · 피함   : 부재 부호·일반 주기 글자, 해치·부재가 그려진 영역(잉크 비율 3% 초과 또는 진한 칸 3% 초과)
//  · 가장 크게 들어가는 배율·배열(한 줄/여러 줄)을 고르고, 같은 배율이면 가려지는 선이 가장 적은 곳 → 도면 왼쪽 위에 가까운 곳
const FD_TAG_RE = /^([A-Z]{1,3}\d{1,3}[A-Z]?)(?:\s*\((.*)\))?$/;
const FD_SIZE_RE =
  /^\s*([\d,]+)\s*[Xx×]\s*([\d,]+)(?:\s*[Xx×]\s*([\d,]+))?\s*$/;
const FD_TH = 0.08,
  FD_LOCAL = 0.22,
  FD_GAP = 14,
  FD_INFO = 'ClaudeFootingDetail';
let fdSched = []; // [{name,bytes,pages:[{pg,rot,vp,W,H,gray,canvas,texts}]}]
let fdTypes = {}; // tag → {si,pg,x0,x1,y0,y1,head,size,glyph}
let fdPlan = null; // {pages:[{texts,tags:{tag:n},sizeNotes:{tag:[...]}}],unknown:{tag:n}}
const fdIsMode = () => scheduleMode === 'foundation';

function fdTextBoxes(tc, vp) {
  const out = [];
  for (const it of tc.items) {
    const s = normText(it.str).trim();
    if (!s) continue;
    const [a, b, c, d, e, f] = it.transform,
      n1 = Math.hypot(a, b) || 1,
      n2 = Math.hypot(c, d) || 1;
    const dir = [a / n1, b / n1],
      up = [c / n2, d / n2],
      w = it.width || 0;
    const pts = [
      [e, f],
      [e + dir[0] * w, f + dir[1] * w],
      [e + up[0] * n2, f + up[1] * n2],
      [e + dir[0] * w + up[0] * n2, f + dir[1] * w + up[1] * n2],
    ].map((p) => vp.convertToViewportPoint(p[0], p[1]));
    const xs = pts.map((p) => p[0]),
      ys = pts.map((p) => p[1]);
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2,
      cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    if (cx < -1 || cy < -1 || cx > vp.width + 1 || cy > vp.height + 1) continue; // 페이지 밖 글자 무시
    out.push({
      s,
      x0: Math.min(...xs),
      x1: Math.max(...xs),
      y0: Math.min(...ys),
      y1: Math.max(...ys),
      h: n2,
    });
  }
  return out;
}
// 표 선(가로·세로 40pt 이상) — 화면 좌표
async function fdLines(page, vp) {
  const O = pdfjsLib.OPS,
    ops = await page.getOperatorList();
  const mul = (m, n) => [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
  ];
  let ctm = [1, 0, 0, 1, 0, 0];
  const st = [],
    H = [],
    V = [];
  const add = (p, q) => {
    const dx = q[0] - p[0],
      dy = q[1] - p[1];
    if (Math.abs(dy) < 0.3 && Math.abs(dx) > 40)
      H.push({
        y: (p[1] + q[1]) / 2,
        x0: Math.min(p[0], q[0]),
        x1: Math.max(p[0], q[0]),
      });
    if (Math.abs(dx) < 0.3 && Math.abs(dy) > 40)
      V.push({
        x: (p[0] + q[0]) / 2,
        y0: Math.min(p[1], q[1]),
        y1: Math.max(p[1], q[1]),
      });
  };
  for (let k = 0; k < ops.fnArray.length; k++) {
    const fn = ops.fnArray[k],
      a = ops.argsArray[k];
    if (fn === O.save) st.push(ctm);
    else if (fn === O.restore) ctm = st.pop() || ctm;
    else if (fn === O.transform) ctm = mul(ctm, a);
    else if (fn === O.constructPath) {
      const [sub, co] = a;
      let i = 0,
        prev = null;
      const P = (x, y) =>
        vp.convertToViewportPoint(
          ctm[0] * x + ctm[2] * y + ctm[4],
          ctm[1] * x + ctm[3] * y + ctm[5],
        );
      for (const s of sub) {
        if (s === O.moveTo) {
          prev = P(co[i], co[i + 1]);
          i += 2;
        } else if (s === O.lineTo) {
          const q = P(co[i], co[i + 1]);
          i += 2;
          if (prev) add(prev, q);
          prev = q;
        } else if (s === O.curveTo) i += 6;
        else if (s === O.curveTo2 || s === O.curveTo3) i += 4;
        else if (s === O.rectangle) {
          const [x, y, w, h] = co.slice(i, i + 4);
          i += 4;
          const p = [P(x, y), P(x + w, y), P(x + w, y + h), P(x, y + h)];
          for (let j = 0; j < 4; j++) add(p[j], p[(j + 1) % 4]);
        }
      }
    }
  }
  return { H, V };
}
async function fdRender(page, scale) {
  const vp = page.getViewport({ scale });
  const cv = document.createElement('canvas');
  cv.width = Math.ceil(vp.width);
  cv.height = Math.ceil(vp.height);
  const cx = cv.getContext('2d', { willReadFrequently: true });
  cx.fillStyle = '#fff';
  cx.fillRect(0, 0, cv.width, cv.height);
  await page.render({ canvasContext: cx, viewport: vp }).promise;
  return {
    cv,
    data: cx.getImageData(0, 0, cv.width, cv.height).data,
    W: cv.width,
    H: cv.height,
  };
}
// 일람표 1개 파일: 부호 제목 칸을 찾아 상세 범위(제목 행 ~ 다음 제목 행 직전 또는 빈 행 직전) 결정
async function fdParseSchedule(buf, name, si) {
  const pdf = await pdfjsLib.getDocument({
    isEvalSupported: false,
    data: buf.slice(0),
  }).promise;
  const found = [];
  const pages = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p),
      vp = page.getViewport({ scale: 1 });
    const texts = fdTextBoxes(await page.getTextContent(), vp),
      { H, V } = await fdLines(page, vp),
      r = await fdRender(page, 1);
    const gray = new Uint8Array(r.W * r.H);
    for (let i = 0; i < gray.length; i++)
      gray[i] = Math.min(r.data[i * 4], r.data[i * 4 + 1], r.data[i * 4 + 2]);
    const inkIn = (x0, x1, y0, y1) => {
      let n = 0,
        mx = -1,
        Mx = -1,
        My = -1;
      for (let y = Math.max(0, y0 | 0); y < Math.min(r.H, y1 | 0); y++)
        for (let x = Math.max(0, x0 | 0); x < Math.min(r.W, x1 | 0); x++)
          if (gray[y * r.W + x] < 230) {
            n++;
            if (mx < 0 || x < mx) mx = x;
            if (x > Mx) Mx = x;
            if (y > My) My = y;
          }
      return { n, mx, Mx, My };
    };
    pages.push({
      pg: p - 1,
      rot: page.rotate,
      vp,
      W: r.W,
      H: r.H,
      canvas: r.cv,
      texts,
    });
    for (const t of texts) {
      const m = FD_TAG_RE.exec(t.s.replace(/\s+(?=\()/, ''));
      if (!m) continue;
      const cx = (t.x0 + t.x1) / 2,
        cy = (t.y0 + t.y1) / 2;
      const L = V.filter(
          (v) => v.x < t.x0 + 1 && v.y0 <= cy && v.y1 >= cy,
        ).sort((a, b) => b.x - a.x)[0],
        R = V.filter((v) => v.x > t.x1 - 1 && v.y0 <= cy && v.y1 >= cy).sort(
          (a, b) => a.x - b.x,
        )[0];
      if (!L || !R || R.x - L.x < 60) continue;
      const ys = [
        ...new Set(
          H.filter((l) => l.x0 <= L.x + 1.5 && l.x1 >= R.x - 1.5).map(
            (l) => Math.round(l.y * 2) / 2,
          ),
        ),
      ].sort((a, b) => a - b);
      const k0 = ys.findIndex((y, i) => y < cy && ys[i + 1] > cy);
      if (k0 < 0) continue;
      const top = ys[k0],
        hdrH = ys[k0 + 1] - top;
      if (hdrH > 60) continue; // 제목 행은 낮은 행
      let bot = ys[k0 + 1];
      for (let k = k0 + 1; k < ys.length - 1; k++) {
        const y0 = ys[k],
          y1 = ys[k + 1],
          rh = y1 - y0;
        if (rh < 3) {
          bot = y1;
          continue;
        }
        if (rh < 60 && Math.abs(rh - hdrH) <= Math.max(4, hdrH * 0.35)) break; // 다음 제목 행
        if (inkIn(L.x + 3, R.x - 3, y0 + 2, y1 - 2).n < 20) break; // 빈 행
        bot = y1;
      }
      if (bot <= ys[k0 + 1]) continue;
      const ink = inkIn(L.x + 3, R.x - 3, ys[k0 + 1] + 2, bot - 2);
      if (ink.n < 50) continue;
      const c = {
        si,
        pg: p - 1,
        x0: Math.max(L.x, ink.mx - 5),
        x1: Math.min(R.x, ink.Mx + 5),
        y0: top,
        y1: Math.min(bot, ink.My + 6),
        head: t.s,
        tag: m[1],
        size: m[2] || '',
      };
      // 상세 안 글자 크기(중앙값) → 배율 적용 후 판독성 안내용
      const hs = texts
        .filter(
          (q) =>
            q.x0 >= c.x0 &&
            q.x1 <= c.x1 &&
            q.y0 >= c.y0 &&
            q.y1 <= c.y1 &&
            q !== t,
        )
        .map((q) => q.h)
        .sort((a, b) => a - b);
      c.glyph = hs.length ? hs[hs.length >> 1] : 6;
      found.push(c);
    }
    page.cleanup();
  }
  try {
    await pdf.destroy();
  } catch (e) {}
  return { name, bytes: new Uint8Array(buf), pages, found };
}
async function fdHandleSchedule(files) {
  const dz = document.getElementById('dz1');
  dz.textContent = '기초 일람표 분석 중…';
  fdSched = [];
  fdTypes = {};
  const dup = [];
  for (let i = 0; i < files.length; i++) {
    setStat(1, '', `${i + 1}/${files.length}번째 일람표 분석 중…`);
    const s = await fdParseSchedule(
      await files[i].arrayBuffer(),
      files[i].name,
      i,
    );
    fdSched.push(s);
    for (const c of s.found) {
      if (fdTypes[c.tag]) {
        if (fdTypes[c.tag].si !== c.si || fdTypes[c.tag].pg !== c.pg)
          dup.push(c.tag);
        continue;
      }
      fdTypes[c.tag] = c;
    }
  }
  lastSourceNames = files.map((f) => f.name);
  const tags = Object.keys(fdTypes).sort(fdCmp);
  dz.className = 'dz done';
  dz.textContent = `✓ ${files.map((f) => f.name).join(', ')}`;
  if (!tags.length) {
    const many = fdSched.reduce(
      (n, S) =>
        n +
        S.pages.reduce(
          (m, pg) =>
            m + pg.texts.filter((t) => /^[A-Z]*F\d+[A-Z]?$/.test(t.s)).length,
          0,
        ),
      0,
    );
    if (many >= 5) {
      dz.className = 'dz err';
      dz.textContent = '평면도로 보입니다 — 여기에는 기초 일람표를 올려 주세요';
      setStat(
        1,
        'err',
        `올린 파일은 기초 평면도로 보입니다(기초 부호 ${many}곳, 일람표 칸 없음). STEP 1에는 기초 일람표를 올리고, 평면도는 STEP 2에 올려 주세요.`,
      );
      return;
    }
    setStat(
      1,
      'err',
      '기초 부호 상세 칸을 찾지 못했습니다. 일람표가 표 선(칸)으로 나뉘어 있고, 칸 제목에 부호(예: F1, PF2(…))가 텍스트로 들어 있어야 합니다.',
    );
    return;
  }
  setStat(1, 'ok', `기초 상세 ${tags.length}종 인식: ${tags.join(', ')}`);
  const el = document.getElementById('fdRes1');
  el.classList.remove('hidden');
  el.innerHTML = `<div style="font-size:12px;color:#555;margin:10px 0 6px">인식한 상세 범위 — 이 그림이 그대로 평면도에 들어갑니다.${dup.length ? ` <span style="color:#b35c00">(같은 부호가 여러 곳에 있어 처음 것을 사용: ${[...new Set(dup)].join(', ')})</span>` : ''}</div><div class="fd-thumbs">${tags.map((t) => `<figure><canvas data-fd="${t}"></canvas><figcaption>${esc(fdTypes[t].head)}<br><span>${esc(fdSched[fdTypes[t].si].name)}${fdSched[fdTypes[t].si].pages.length > 1 ? ' p' + (fdTypes[t].pg + 1) : ''}</span></figcaption></figure>`).join('')}</div>
  <div class="acts"><button data-act="goStep2">다음 → 평면도 업로드</button></div>`;
  el.querySelectorAll('canvas[data-fd]').forEach((cv) => {
    const c = fdTypes[cv.dataset.fd],
      pg = fdSched[c.si].pages[c.pg],
      w = c.x1 - c.x0,
      h = c.y1 - c.y0,
      k = Math.min(150 / w, 190 / h);
    cv.width = Math.round(w * k * 2);
    cv.height = Math.round(h * k * 2);
    cv.style.width = Math.round(w * k) + 'px';
    cv.style.height = Math.round(h * k) + 'px';
    cv.getContext('2d').drawImage(
      pg.canvas,
      c.x0,
      c.y0,
      w,
      h,
      0,
      0,
      cv.width,
      cv.height,
    );
  });
}
let fdRetryFiles = null;
// 기초 도면 여부 빠른 판별: …F+숫자 부호 개수, 일람표 제목 형태(부호(크기)) 여부
async function fdSniff(files) {
  let fd = 0,
    head = 0;
  for (const f of files) {
    try {
      const pdf = await pdfjsLib.getDocument({
        isEvalSupported: false,
        data: new Uint8Array(await f.arrayBuffer()),
      }).promise;
      for (let p = 1; p <= pdf.numPages; p++) {
        const tc = await (await pdf.getPage(p)).getTextContent();
        for (const it of tc.items) {
          const t = normText(it.str).trim();
          if (/^[A-Z]*F\d+[A-Z]?$/.test(t)) fd++;
          if (/^[A-Z]*F\d+[A-Z]?\s*\(/.test(t) || /THK\s*=/.test(t)) head++;
        }
      }
      try {
        await pdf.destroy();
      } catch (e) {}
    } catch (e) {}
  }
  return { fd: fd + head, plan: fd >= 10 && head < 3 };
}
function fdSwitchRetry() {
  const f = fdRetryFiles;
  setMode('foundation');
  if (f) handleSchedule(f);
  else
    setStat(
      1,
      '',
      '기초 모드로 전환했습니다. 기초 일람표를 올려 주세요(평면도는 STEP 2).',
    );
}
const fdCmp = (a, b) => a.localeCompare(b, 'en', { numeric: true });
// 평면도: 기초 부호 집계, 일람표에 없는 기초 부호, 크기 표기 불일치
async function fdHandlePlan(buf) {
  const pdf = await pdfjsLib.getDocument({
    isEvalSupported: false,
    data: buf.slice(0),
  }).promise;
  const pages = [];
  const unknown = {};
  const mism = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p),
      vp = page.getViewport({ scale: 1 }),
      texts = fdTextBoxes(await page.getTextContent(), vp);
    const tags = {};
    for (const t of texts) {
      const m = FD_TAG_RE.exec(t.s.replace(/\s+(?=\()/, ''));
      if (!m) continue;
      const tag = m[1];
      if (fdTypes[tag]) {
        if (!m[2]) tags[tag] = (tags[tag] || 0) + 1;
        else {
          const a = FD_SIZE_RE.exec(m[2]),
            b = FD_SIZE_RE.exec(fdTypes[tag].size);
          if (a && b) {
            const A = a
                .slice(1)
                .filter(Boolean)
                .map((v) => +v.replace(/,/g, '')),
              B = b
                .slice(1)
                .filter(Boolean)
                .map((v) => +v.replace(/,/g, ''));
            if (
              A.join() !== B.join() &&
              !mism.some((x) => x.tag === tag && x.plan === m[2])
            )
              mism.push({ tag, plan: m[2], sch: fdTypes[tag].size });
          }
        }
      } else if (!m[2] && /F\d+[A-Z]?$/.test(tag))
        unknown[tag] = (unknown[tag] || 0) + 1; // 기초 부호로 보이는 것(…F+숫자)
    }
    pages.push({ pg: p - 1, tags });
    page.cleanup();
  }
  try {
    await pdf.destroy();
  } catch (e) {}
  fdPlan = { pages, unknown, mism };
  const tot = {};
  pages.forEach((p) =>
    Object.entries(p.tags).forEach(([t, n]) => (tot[t] = (tot[t] || 0) + n)),
  );
  return tot;
}
function fdPlanReport(tot) {
  const t = Object.keys(tot).sort(fdCmp),
    u = Object.keys(fdPlan.unknown).sort(fdCmp);
  let h = `<div style="font-size:12px;margin-bottom:4px">평면도 기초 부호 (상세 삽입 대상):</div>${t.map((k) => `<span>${esc(k)} ×${tot[k]}</span>`).join('') || '<span>없음</span>'}`;
  if (u.length)
    h += `<div class="rb-warn">⚠ 일람표에 상세가 없는 기초 부호: ${u.map((k) => `${esc(k)} ×${fdPlan.unknown[k]}`).join(', ')} — 해당 일람표를 STEP 1에 함께 올리면 넣을 수 있습니다.</div>`;
  if (fdPlan.mism.length)
    h += `<div class="rb-warn">⚠ 평면도 크기 표기와 일람표가 다름 (설계자 확인 권장):<br>${fdPlan.mism.map((x) => `${esc(x.tag)}: 평면도 (${esc(x.plan)}) / 일람표 (${esc(x.sch)})`).join('<br>')}</div>`;
  return h;
}
// ── 배치 계산 ──
function fdIntegral(W, H, get) {
  const I = new Int32Array((W + 1) * (H + 1));
  for (let y = 0; y < H; y++) {
    let row = 0;
    for (let x = 0; x < W; x++) {
      row += get(y * W + x);
      I[(y + 1) * (W + 1) + x + 1] = I[y * (W + 1) + x + 1] + row;
    }
  }
  return I;
}
function fdLayouts(tags) {
  const n = tags.length,
    perms = [];
  const permute = (a, k) => {
    if (k === a.length) {
      perms.push(a.slice());
      return;
    }
    for (let i = k; i < a.length; i++) {
      [a[k], a[i]] = [a[i], a[k]];
      permute(a, k + 1);
      [a[k], a[i]] = [a[i], a[k]];
    }
  };
  if (n <= 4) permute(tags.slice(), 0);
  else perms.push(tags.slice());
  const out = [],
    seen = new Set();
  for (const P of perms)
    for (let cut = 0; cut < 1 << (n - 1); cut++) {
      const rows = [[P[0]]];
      for (let i = 1; i < n; i++) {
        if ((cut >> (i - 1)) & 1) rows.push([P[i]]);
        else rows[rows.length - 1].push(P[i]);
      }
      const key = rows.map((r) => r.join(',')).join('|');
      if (!seen.has(key)) {
        seen.add(key);
        out.push(rows);
      }
    }
  // 배율이 같으면 일람표 순서 우선
  const ord = (L) => L.flat().map((t) => tags.indexOf(t));
  return out.sort((a, b) => {
    const x = ord(a),
      y = ord(b);
    for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] - y[i];
    return a.length - b.length;
  });
}
// 페이지의 모든 선분(화면 좌표). Form XObject 안의 좌표 변환까지 반영
async function fdSegments(page, vp) {
  const O = pdfjsLib.OPS,
    ops = await page.getOperatorList();
  const mul = (m, n) => [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
  ];
  let ctm = [1, 0, 0, 1, 0, 0],
    clip = null,
    prev = null,
    start = null;
  const st = [],
    S = [],
    cst = []; // prev·start: pdf.js가 경로 하나를 여러 덩어리로 나눠 줄 때도 이어지도록 밖에 둠
  for (let k = 0; k < ops.fnArray.length; k++) {
    const fn = ops.fnArray[k],
      a = ops.argsArray[k];
    if (fn === O.save) st.push(ctm);
    else if (fn === O.restore) ctm = st.pop() || ctm;
    else if (fn === O.transform) ctm = mul(ctm, a);
    else if (fn === O.paintFormXObjectBegin) {
      st.push(ctm);
      cst.push(clip);
      if (a && a[0]) ctm = mul(ctm, a[0]);
      // 끼워 넣은 내용의 경계(BBox) 밖 선은 화면에 안 보이므로 무시
      const bb = a && a[1];
      if (bb && bb.length === 4) {
        const q = [
          [bb[0], bb[1]],
          [bb[2], bb[1]],
          [bb[0], bb[3]],
          [bb[2], bb[3]],
        ].map(([x, y]) =>
          vp.convertToViewportPoint(
            ctm[0] * x + ctm[2] * y + ctm[4],
            ctm[1] * x + ctm[3] * y + ctm[5],
          ),
        );
        const r = [
          Math.min(...q.map((p) => p[0])),
          Math.min(...q.map((p) => p[1])),
          Math.max(...q.map((p) => p[0])),
          Math.max(...q.map((p) => p[1])),
        ];
        clip = clip
          ? [
              Math.max(clip[0], r[0]),
              Math.max(clip[1], r[1]),
              Math.min(clip[2], r[2]),
              Math.min(clip[3], r[3]),
            ]
          : r;
      }
    } else if (fn === O.paintFormXObjectEnd) {
      ctm = st.pop() || ctm;
      clip = cst.pop() ?? null;
    } else if (fn === O.constructPath) {
      const [sub, co] = a;
      let i = 0;
      const P = (x, y) =>
        vp.convertToViewportPoint(
          ctm[0] * x + ctm[2] * y + ctm[4],
          ctm[1] * x + ctm[3] * y + ctm[5],
        );
      const add = (p, q) => {
        if (clip) {
          const e = 0.5;
          if (
            (p[0] < clip[0] - e && q[0] < clip[0] - e) ||
            (p[0] > clip[2] + e && q[0] > clip[2] + e) ||
            (p[1] < clip[1] - e && q[1] < clip[1] - e) ||
            (p[1] > clip[3] + e && q[1] > clip[3] + e)
          )
            return;
          // 경계를 걸치는 가로·세로선은 경계 안쪽 부분만 (사선은 그대로)
          if (Math.abs(p[1] - q[1]) < 0.2) {
            const a = Math.max(Math.min(p[0], q[0]), clip[0]),
              b = Math.min(Math.max(p[0], q[0]), clip[2]);
            if (b <= a) return;
            p = [a, p[1]];
            q = [b, q[1]];
          } else if (Math.abs(p[0] - q[0]) < 0.2) {
            const a = Math.max(Math.min(p[1], q[1]), clip[1]),
              b = Math.min(Math.max(p[1], q[1]), clip[3]);
            if (b <= a) return;
            p = [p[0], a];
            q = [q[0], b];
          }
        }
        S.push(p[0], p[1], q[0], q[1]);
      };
      for (const s of sub) {
        if (s === O.moveTo) {
          prev = start = P(co[i], co[i + 1]);
          i += 2;
        } else if (s === O.lineTo) {
          const q = P(co[i], co[i + 1]);
          i += 2;
          if (prev) add(prev, q);
          prev = q;
        } else if (s === O.closePath) {
          if (prev && start && (prev[0] !== start[0] || prev[1] !== start[1]))
            add(prev, start);
          prev = start;
        } else if (s === O.curveTo) i += 6;
        else if (s === O.curveTo2 || s === O.curveTo3) i += 4;
        else if (s === O.rectangle) {
          const [x, y, w, h] = co.slice(i, i + 4);
          i += 4;
          const q = [P(x, y), P(x + w, y), P(x + w, y + h), P(x, y + h)];
          for (let j = 0; j < 4; j++) add(q[j], q[(j + 1) % 4]);
        }
      }
    }
  }
  return S;
}
// 그리드·치수선 판별: 같은 직선 위 선분을 이어(끊김 40pt까지) 150pt 이상이고, 8pt 안에 평행선이 없는 '홀로 있는 긴 직선'
// (해치·벽선은 촘촘한 평행선이라 제외되지 않음)
function fdLoneLongLines(S, W, H) {
  const G = new Map();
  for (let k = 0; k < S.length; k += 4) {
    const x0 = S[k],
      y0 = S[k + 1],
      x1 = S[k + 2],
      y1 = S[k + 3],
      L = Math.hypot(x1 - x0, y1 - y0);
    if (L < 0.5) continue;
    let an = Math.atan2(y1 - y0, x1 - x0) % Math.PI;
    if (an < 0) an += Math.PI;
    const tx = Math.cos(an),
      ty = Math.sin(an),
      nx = -ty,
      ny = tx,
      off = x0 * nx + y0 * ny;
    const key = Math.round(an / 0.01) + ':' + Math.round(off / 1.5);
    let g = G.get(key);
    if (!g) G.set(key, (g = { ab: Math.round(an / 0.01), an, off, iv: [] }));
    const p = x0 * tx + y0 * ty,
      q = x1 * tx + y1 * ty;
    g.iv.push([Math.min(p, q), Math.max(p, q)]);
  }
  const runs = [];
  for (const g of G.values()) {
    g.iv.sort((a, b) => a[0] - b[0]);
    let cur = null;
    for (const [a, b] of g.iv) {
      if (cur && a <= cur[1] + 40) cur[1] = Math.max(cur[1], b);
      else {
        if (cur)
          runs.push({ ab: g.ab, an: g.an, off: g.off, a: cur[0], b: cur[1] });
        cur = [a, b];
      }
    }
    if (cur)
      runs.push({ ab: g.ab, an: g.an, off: g.off, a: cur[0], b: cur[1] });
  }
  const by = new Map();
  for (const r of runs) {
    if (!by.has(r.ab)) by.set(r.ab, []);
    by.get(r.ab).push(r);
  }
  for (const l of by.values()) l.sort((a, b) => a.off - b.off);
  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  const cx = cv.getContext('2d', { willReadFrequently: true });
  cx.strokeStyle = '#000';
  cx.lineWidth = 6;
  cx.lineCap = 'butt';
  cx.beginPath();
  let n = 0;
  for (const r of runs) {
    if (r.b - r.a < 150) continue;
    let nb = false;
    for (const k of [r.ab - 1, r.ab, r.ab + 1]) {
      const l = by.get(k);
      if (!l) continue;
      let lo = 0,
        hi = l.length;
      while (lo < hi) {
        const m = (lo + hi) >> 1;
        if (l[m].off < r.off - 8) lo = m + 1;
        else hi = m;
      }
      for (let i = lo; i < l.length && l[i].off <= r.off + 8; i++) {
        const q = l[i];
        if (q === r || Math.abs(q.off - r.off) < 0.3 || q.b - q.a < 20)
          continue;
        if (
          Math.min(r.b, q.b) - Math.max(r.a, q.a) >
          0.3 * Math.min(r.b - r.a, q.b - q.a)
        ) {
          nb = true;
          break;
        }
      }
      if (nb) break;
    }
    if (nb) continue;
    const tx = Math.cos(r.an),
      ty = Math.sin(r.an),
      nx = -ty,
      ny = tx;
    cx.moveTo(r.a * tx + r.off * nx, r.a * ty + r.off * ny);
    cx.lineTo(r.b * tx + r.off * nx, r.b * ty + r.off * ny);
    n++;
  }
  cx.stroke();
  const d = cx.getImageData(0, 0, W, H).data;
  cv.width = cv.height = 0;
  const m = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) if (d[i * 4 + 3] > 0) m[i] = 1;
  return { mask: m, n };
}
async function fdPlace(jsPage, tags) {
  const vp = jsPage.getViewport({ scale: 1 });
  const r = await fdRender(jsPage, 1),
    W = r.W,
    H = r.H,
    d = r.data;
  r.cv.width = r.cv.height = 0;
  const texts = fdTextBoxes(await jsPage.getTextContent(), vp);
  const any = new Uint8Array(W * H),
    red = new Uint8Array(W * H);
  let X0 = W,
    X1 = -1,
    Y0 = H,
    Y1 = -1;
  for (let i = 0; i < W * H; i++) {
    const R = d[i * 4],
      G = d[i * 4 + 1],
      B = d[i * 4 + 2];
    if (R < 245 || G < 245 || B < 245) {
      any[i] = 1;
      const x = i % W,
        y = (i / W) | 0;
      if (x < X0) X0 = x;
      if (x > X1) X1 = x;
      if (y < Y0) Y0 = y;
      if (y > Y1) Y1 = y;
    }
    if (R > 150 && R - G > 25 && R - B > 25) red[i] = 1;
  }
  const ll = fdLoneLongLines(await fdSegments(jsPage, vp), W, H);
  const ink = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++)
    ink[i] = any[i] && !red[i] && !ll.mask[i] ? 1 : 0;
  // 도면명: 한글이 든 가장 큰 글자 + 주변 글자(축척·도면번호) + 왼쪽 원 기호 → 빈 공간 취급
  const kt = texts.filter((t) => /[가-힣]/.test(t.s));
  let grp = [];
  if (kt.length) {
    const ti = kt.reduce((a, b) => (b.y1 - b.y0 > a.y1 - a.y0 ? b : a));
    grp = texts.filter(
      (t) =>
        t.x1 > ti.x0 - 60 &&
        t.x0 < ti.x1 + 60 &&
        t.y1 > ti.y0 - 40 &&
        t.y0 < ti.y1 + 40,
    );
    const tx0 = Math.max(0, (Math.min(...grp.map((t) => t.x0)) - 35) | 0),
      tx1 = Math.min(W, (Math.max(...grp.map((t) => t.x1)) + 4) | 0),
      ty0 = Math.max(0, (Math.min(...grp.map((t) => t.y0)) - 6) | 0),
      ty1 = Math.min(H, (Math.max(...grp.map((t) => t.y1)) + 6) | 0);
    for (let y = ty0; y < ty1; y++)
      for (let x = tx0; x < tx1; x++) ink[y * W + x] = 0;
  }
  // 축 번호: 같은 접두어(1~2글자)에 서로 다른 번호 4개 이상, 각 번호가 거의 반복되지 않음(부재 부호는 반복됨). 기초 부호 접두어 제외
  const AX = /^([A-Z]{1,2})(\d{1,3})'?[a-z]?$/,
    grpAx = {};
  for (const t of texts) {
    const m = AX.exec(t.s);
    if (m) (grpAx[m[1]] = grpAx[m[1]] || []).push(t.s);
  }
  const axp = new Set(
    Object.entries(grpAx)
      .filter(([p, l]) => {
        const u = new Set(l).size;
        return (
          u >= 4 &&
          u / l.length >= 0.5 &&
          !Object.keys(fdTypes).some((t) => t.startsWith(p))
        );
      })
      .map((e) => e[0]),
  );
  const hard = new Uint8Array(W * H);
  for (const t of texts) {
    if (grp.includes(t)) continue;
    const x0 = Math.round(t.x0),
      x1 = Math.round(t.x1),
      y0 = Math.round(t.y0),
      y1 = Math.round(t.y1);
    if (x1 <= x0 || y1 <= y0) continue;
    let ik = 0,
      rr = 0;
    for (let y = Math.max(0, y0); y <= Math.min(H - 1, y1); y++)
      for (let x = Math.max(0, x0); x <= Math.min(W - 1, x1); x++) {
        const i = y * W + x;
        if (any[i]) {
          ik++;
          if (red[i]) rr++;
        }
      }
    if (ik && rr / ik > 0.4) continue; // 빨간 그리드 축 번호
    if (/^[\d,.\s°'`R()\-SLTX=&@]*$/.test(t.s)) continue; // 치수·각도·레벨 숫자
    const m = AX.exec(t.s);
    if (m && axp.has(m[1])) continue; // 축 번호
    for (let y = Math.max(0, y0 - 2); y < Math.min(H, y1 + 3); y++)
      for (let x = Math.max(0, x0 - 2); x < Math.min(W, x1 + 3); x++)
        hard[y * W + x] = 1;
  }
  const Ii = fdIntegral(W, H, (i) => ink[i]),
    Ih = fdIntegral(W, H, (i) => hard[i]);
  // 국소 조건: 36pt 칸 중 잉크 22% 넘는 곳이 하나라도 있으면 안 됨
  const C = 36,
    bad = new Uint8Array(W * H);
  for (let y = 0; y + C <= H; y++)
    for (let x = 0; x + C <= W; x++) {
      const s =
        Ii[(y + C) * (W + 1) + x + C] -
        Ii[y * (W + 1) + x + C] -
        Ii[(y + C) * (W + 1) + x] +
        Ii[y * (W + 1) + x];
      if (s > FD_LOCAL * C * C) bad[y * W + x] = 1;
    }
  const Ib = fdIntegral(W, H, (i) => bad[i]);
  const bs = (I, x, y, w, h) =>
    I[(y + h) * (W + 1) + x + w] -
    I[y * (W + 1) + x + w] -
    I[(y + h) * (W + 1) + x] +
    I[y * (W + 1) + x];
  const okBox = (x, y, w, h) =>
    !bs(Ih, x, y, w, h) &&
    bs(Ii, x, y, w, h) <= FD_TH * w * h &&
    (w < C || h < C || !bs(Ib, x, y, w - C + 1, h - C + 1));
  const cw = (t) => fdTypes[t].x1 - fdTypes[t].x0,
    ch = (t) => fdTypes[t].y1 - fdTypes[t].y0;
  // 한 덩어리(행·열 배열) 배치
  const fit = (L, s) => {
    const rw = Math.max(...L.map((r) => r.reduce((a, t) => a + cw(t), 0))),
      rg = Math.max(...L.map((r) => r.length - 1)),
      hh = L.reduce((a, r) => a + Math.max(...r.map(ch)), 0);
    const w = Math.ceil(rw * s + 8 + FD_GAP * rg),
      h = Math.ceil(hh * s + 8 + FD_GAP * (L.length - 1));
    if (w > X1 - X0 - 4 || h > Y1 - Y0 - 4) return null;
    let best = null;
    for (let y = Y0 + 2; y + h <= Y1 - 2; y += 2)
      for (let x = X0 + 2; x + w <= X1 - 2; x += 2) {
        if (!okBox(x, y, w, h)) continue;
        const cov = bs(Ii, x, y, w, h),
          dd = (x - X0) ** 2 + (y - Y0) ** 2;
        if (!best || cov < best.cov || (cov === best.cov && dd < best.dd))
          best = { x, y, w, h, cov, dd };
      }
    return best;
  };
  const search = (f, lo0) => {
    let lo = lo0,
      hi = 1.0,
      b = f(hi);
    if (b) return { s: hi, b };
    b = null;
    const f0 = f(lo);
    if (!f0) return null;
    b = f0;
    while (hi - lo > 0.005) {
      const mid = (lo + hi) / 2,
        q = f(mid);
      if (q) {
        lo = mid;
        b = q;
      } else hi = mid;
    }
    return { s: lo, b };
  };
  let block = null;
  for (const L of fdLayouts(tags)) {
    if (block && !fit(L, block.s + 0.005)) continue;
    const r = search((s) => fit(L, s), block ? block.s : 0.2);
    if (r && (!block || r.s > block.s + 1e-9)) block = { s: r.s, L, ...r.b };
  }
  // 상세를 각각 따로 배치(T자·L자 같은 빈 공간 활용). 큰 것부터, 앞서 놓은 상세 가까이
  const order = tags.slice().sort((a, b) => cw(b) * ch(b) - cw(a) * ch(a));
  const indivFit = (s) => {
    const placed = [];
    for (const t of order) {
      const w = Math.ceil(cw(t) * s + 8),
        h = Math.ceil(ch(t) * s + 8);
      let best = null;
      const cxp = placed.length
          ? placed.reduce((a, p) => a + p.x + p.w / 2, 0) / placed.length
          : X0,
        cyp = placed.length
          ? placed.reduce((a, p) => a + p.y + p.h / 2, 0) / placed.length
          : Y0;
      for (let y = Y0 + 2; y + h <= Y1 - 2; y += 2)
        for (let x = X0 + 2; x + w <= X1 - 2; x += 2) {
          if (
            placed.some(
              (p) =>
                x < p.x + p.w + FD_GAP &&
                x + w + FD_GAP > p.x &&
                y < p.y + p.h + FD_GAP &&
                y + h + FD_GAP > p.y,
            )
          )
            continue;
          // 한 곳에 모이도록: 이미 놓은 상세 중 하나와 30pt 이내로 붙어 있어야 함
          if (
            placed.length &&
            !placed.some(
              (p) =>
                Math.max(p.x - (x + w), x - (p.x + p.w), 0) <= 30 &&
                Math.max(p.y - (y + h), y - (p.y + p.h), 0) <= 30,
            )
          )
            continue;
          if (!okBox(x, y, w, h)) continue;
          const cov = bs(Ii, x, y, w, h),
            dd = (x + w / 2 - cxp) ** 2 + (y + h / 2 - cyp) ** 2;
          if (!best || cov < best.cov || (cov === best.cov && dd < best.dd))
            best = { t, x, y, w, h, cov, dd };
        }
      if (!best) return null;
      placed.push(best);
    }
    return placed;
  };
  const ind = tags.length > 1 ? search(indivFit, 0.2) : null;
  if (!block && !ind) return null;
  const s2 = (v) => Math.floor(v * 100) / 100;
  if (ind && (!block || ind.s > block.s * 1.05)) {
    const frames = ind.b.map((p) => ({
        u0: p.x,
        v0: p.y,
        w: p.w,
        h: p.h,
        tags: [p.t],
      })),
      pos = {};
    ind.b.forEach((p) => (pos[p.t] = { u: p.x + 4, v: p.y + 4 }));
    return { s: s2(ind.s), frames, pos, vp, desc: '각각 배치' };
  }
  const pos = {};
  let vy = block.y + 4;
  for (const r of block.L) {
    let ux = block.x + 4;
    for (const t of r) {
      pos[t] = { u: ux, v: vy };
      ux += cw(t) * block.s + FD_GAP;
    }
    vy += Math.max(...r.map(ch)) * block.s + FD_GAP;
  }
  return {
    s: s2(block.s),
    frames: [{ u0: block.x, v0: block.y, w: block.w, h: block.h, tags }],
    pos,
    vp,
    desc: block.L.map((r) => r.join(' · ')).join(' / '),
  };
}
// ── 생성 ──
async function fdGenerate() {
  if (!planFile || !fdPlan) {
    alert('STEP 2에서 평면도를 먼저 올려 주세요.');
    return;
  }
  const btn = document.getElementById('genbtn');
  btn.disabled = true;
  btn.textContent = '처리 중…';
  document.getElementById('genres').classList.add('hidden');
  outputBytes = null;
  document.getElementById('msn').innerHTML = '';
  try {
    const { PDFDocument, rgb, degrees, PDFName, PDFHexString } = PDFLib;
    setPg(10, 'PDF 로딩 중…');
    await sleep(30);
    const planBuf = await planFile.arrayBuffer();
    const pdfDoc = await PDFDocument.load(planBuf),
      pages = pdfDoc.getPages();
    const jsDoc = await pdfjsLib.getDocument({
      isEvalSupported: false,
      data: new Uint8Array(planBuf),
    }).promise;
    let prior = [];
    try {
      const v = pdfDoc.getInfoDict().lookup(PDFName.of(FD_INFO));
      if (v && v.decodeText) prior = JSON.parse(v.decodeText()).boxes || [];
    } catch (e) {}
    const srcDocs = {};
    const notes = [],
      done = [],
      recs = prior.slice();
    let nIns = 0;
    for (const pp of fdPlan.pages) {
      const tags = Object.keys(pp.tags)
        .filter((t) => fdTypes[t])
        .sort(fdCmp);
      if (!tags.length) continue;
      if (prior.some((b) => b.pg === pp.pg)) {
        notes.push(
          `${pp.pg + 1}쪽: 이미 기초 상세가 들어 있어 다시 넣지 않았습니다.`,
        );
        continue;
      }
      setPg(
        20 + (60 * pp.pg) / fdPlan.pages.length,
        `${pp.pg + 1}쪽 빈 공간 탐색 중… (${tags.join(', ')})`,
      );
      await sleep(30);
      const jp = await jsDoc.getPage(pp.pg + 1);
      const P = await fdPlace(jp, tags);
      jp.cleanup();
      if (!P) {
        notes.push(
          `${pp.pg + 1}쪽: 상세(${tags.join(', ')})가 들어갈 빈 공간이 없어 넣지 못했습니다.`,
        );
        continue;
      }
      const pg = pages[pp.pg],
        vP = P.vp,
        planR = pg.getRotation().angle || 0;
      const rectD = (u, v, w, h) => {
        const a = vP.convertToPdfPoint(u, v),
          b = vP.convertToPdfPoint(u + w, v + h);
        return {
          x: Math.min(a[0], b[0]),
          y: Math.min(a[1], b[1]),
          width: Math.abs(b[0] - a[0]),
          height: Math.abs(b[1] - a[1]),
        };
      };
      const frames = P.frames.map((f) => rectD(f.u0, f.v0, f.w, f.h));
      for (const fr of frames)
        pg.drawRectangle({
          ...fr,
          color: rgb(1, 1, 1),
          borderColor: rgb(0, 0, 0),
          borderWidth: 0.6,
        });
      for (const t of tags) {
        const c = fdTypes[t],
          S = fdSched[c.si],
          sp = S.pages[c.pg];
        if (!srcDocs[c.si]) srcDocs[c.si] = await PDFDocument.load(S.bytes);
        const srcPage = srcDocs[c.si].getPage(c.pg);
        const a = sp.vp.convertToPdfPoint(c.x0, c.y0),
          b = sp.vp.convertToPdfPoint(c.x1, c.y1);
        const bb = {
          left: Math.min(a[0], b[0]),
          right: Math.max(a[0], b[0]),
          bottom: Math.min(a[1], b[1]),
          top: Math.max(a[1], b[1]),
        };
        const emb = await pdfDoc.embedPage(srcPage, bb);
        const th =
            (((planR - (srcPage.getRotation().angle || 0)) % 360) + 360) % 360,
          rad = (th * Math.PI) / 180,
          cs = Math.round(Math.cos(rad)),
          sn = Math.round(Math.sin(rad));
        const Wd = (bb.right - bb.left) * P.s,
          Hd = (bb.top - bb.bottom) * P.s;
        const cor = [
          [0, 0],
          [Wd, 0],
          [0, Hd],
          [Wd, Hd],
        ].map(([x, y]) => [x * cs - y * sn, x * sn + y * cs]);
        const tg = rectD(
          P.pos[t].u,
          P.pos[t].v,
          (c.x1 - c.x0) * P.s,
          (c.y1 - c.y0) * P.s,
        );
        pg.drawPage(emb, {
          x: tg.x - Math.min(...cor.map((q) => q[0])),
          y: tg.y - Math.min(...cor.map((q) => q[1])),
          xScale: P.s,
          yScale: P.s,
          rotate: degrees(th),
        });
        nIns++;
      }
      const r1 = (v) => Math.round(v * 10) / 10;
      for (const fr of frames)
        recs.push({
          pg: pp.pg,
          tags,
          s: P.s,
          rect: [fr.x, fr.y, fr.x + fr.width, fr.y + fr.height].map(r1),
        });
      const g = Math.min(...tags.map((t) => fdTypes[t].glyph)) * P.s;
      done.push(
        `${pp.pg + 1}쪽: ${P.desc} — ${P.s.toFixed(2)}배, 상세 글자 약 ${g.toFixed(1)}pt`,
      );
      if (g < 2.5)
        notes.push(
          `${pp.pg + 1}쪽: 빈 공간이 좁아 상세 글자가 약 ${g.toFixed(1)}pt로 작습니다. 출력 후 판독 가능한지 확인하세요.`,
        );
    }
    try {
      await jsDoc.destroy();
    } catch (e) {}
    if (recs.length > prior.length)
      try {
        pdfDoc
          .getInfoDict()
          .set(
            PDFName.of(FD_INFO),
            PDFHexString.fromText(JSON.stringify({ v: 1, boxes: recs })),
          );
      } catch (e) {}
    setPg(92, 'PDF 저장 중…');
    await sleep(30);
    outputBytes = await pdfDoc.save();
    setPg(100, '완료');
    const tot = {};
    fdPlan.pages.forEach((p) =>
      Object.entries(p.tags).forEach(([t, n]) => (tot[t] = (tot[t] || 0) + n)),
    );
    document.getElementById('rOk').textContent = nIns;
    document.getElementById('rMiss').textContent = Object.keys(
      fdPlan.unknown,
    ).length;
    document.getElementById('rTotal').textContent =
      Object.keys(tot).length + Object.keys(fdPlan.unknown).length;
    document.getElementById('rExcl').textContent = '';
    let h = '';
    if (done.length)
      h += `<div class="rep r3"><div class="rep-h">ℹ 삽입한 기초 상세</div><div class="rep-b">${done.map((x) => `<div>${esc(x)}</div>`).join('')}</div><div class="rep-n">가려도 되는 것(그리드·축 번호·치수·도면명)만 덮도록 배치했습니다. 도면명이 가려졌다면 출력 후 수기로 기재하세요.</div></div>`;
    const u = Object.keys(fdPlan.unknown).sort(fdCmp);
    if (u.length)
      h += `<div class="rep r1"><div class="rep-h">⚠ 일람표에 상세가 없어 넣지 못한 부호</div><div class="rep-b">${u.map((k) => `<span>${esc(k)} ×${fdPlan.unknown[k]}</span>`).join('')}</div></div>`;
    if (fdPlan.mism.length)
      h += `<div class="rep r2"><div class="rep-h">⚠ 평면도 크기 표기와 일람표가 다름 (설계자 확인 권장)</div><div class="rep-b">${fdPlan.mism.map((x) => `<div>${esc(x.tag)}: 평면도 (${esc(x.plan)}) / 일람표 (${esc(x.sch)})</div>`).join('')}</div></div>`;
    if (notes.length)
      h += `<div class="rep r2"><div class="rep-h">ℹ 참고</div><div class="rep-b">${notes.map((x) => `<div>${esc(x)}</div>`).join('')}</div></div>`;
    document.getElementById('msn').innerHTML = h;
    document.getElementById('genres').classList.remove('hidden');
    renderOutSplit().catch((e) => console.warn(e));
  } catch (e) {
    console.error(e);
    alert('생성 실패: ' + friendlyErr(e));
  } finally {
    btn.disabled = false;
    btn.textContent = '주석 삽입 실행';
  }
}
// ── 한 장 전체 출력본 자동 분할 (ver.2.12) ─────────────────
// DWG TrueView 등에서 여러 도곽을 큰 용지 한 장에 출력한 PDF → 도곽별 A3 페이지로 분할.
// 도곽 판별: 같은 크기(±2%) · A규격 비율(1.36~1.46) · 서로 겹치지 않는 사각형이 2개 이상 → 그중 가장 큰 묶음 (용지 전체 테두리 제외)
// 원본 내용은 1번만 넣고 페이지마다 위치·배율만 바꿔 공유 → 파일 크기는 원본 수준. 페이지 밖 내용은 용지 경계에서 잘림.
// (도구가 글자를 읽을 때 페이지 밖 글자는 무시하므로 다른 도곽의 부호가 섞이지 않음)
const SH_A3 = [1190.55, 841.89];
let shLast = null; // 마지막 분할 결과 {name,bytes,sheets:[{num,title}]}
async function shDetectFrames(page, vp) {
  const S = await fdSegments(page, vp);
  // 같은 직선 위 조각을 이어(틈 1pt 이하) 하나의 선으로: 가로 {y,a,b}, 세로 {x,a,b}
  const runs = (arr) => {
    const g = new Map();
    for (const [c, a, b] of arr) {
      const k = Math.round(c * 2);
      if (!g.has(k)) g.set(k, []);
      g.get(k).push([a, b, c]);
    }
    const out = [];
    for (const l of g.values()) {
      l.sort((p, q) => p[0] - q[0]);
      let cur = null;
      for (const [a, b, c] of l) {
        if (cur && a <= cur.b + 1) {
          cur.b = Math.max(cur.b, b);
        } else {
          if (cur) out.push(cur);
          cur = { c, a, b };
        }
      }
      if (cur) out.push(cur);
    }
    return out;
  };
  const Hs = [],
    Vs = [];
  for (let k = 0; k < S.length; k += 4) {
    const x0 = S[k],
      y0 = S[k + 1],
      x1 = S[k + 2],
      y1 = S[k + 3];
    if (Math.abs(y0 - y1) < 0.2 && Math.abs(x0 - x1) > 1)
      Hs.push([(y0 + y1) / 2, Math.min(x0, x1), Math.max(x0, x1)]);
    else if (Math.abs(x0 - x1) < 0.2 && Math.abs(y0 - y1) > 1)
      Vs.push([(x0 + x1) / 2, Math.min(y0, y1), Math.max(y0, y1)]);
  }
  const H = runs(Hs).filter((r) => r.b - r.a > 60),
    V = runs(Vs).filter((r) => r.b - r.a > 40);
  const minA = vp.width * vp.height * 0.05,
    near = (a, b) => Math.abs(a - b) <= 1;
  // 후보: 가로선 2개(같은 가로 범위) + 양 끝을 덮는 세로선. 가로선은 조각 그대로(이웃 도곽과 공유돼 길게 이어진 경우 대비) + 이은 선 모두 사용
  const Hraw = Hs.filter((h) => h[2] - h[1] > 60).map((h) => ({
    c: h[0],
    a: h[1],
    b: h[2],
  }));
  const g = new Map();
  for (const h of Hraw.concat(H)) {
    const key = Math.round(h.a) + ':' + Math.round(h.b);
    if (!g.has(key)) g.set(key, []);
    g.get(key).push(h);
  }
  const rects = [];
  // 테두리를 가로질러 안팎으로 뻗는 선 수(표 칸은 많고, 도곽은 내용이 테두리 안에서 잘려 거의 없음)
  const cross = (x0, y0, x1, y1) => {
    let n = 0;
    for (const h of H) {
      if (h.c > y0 + 2 && h.c < y1 - 2) {
        if (h.a < x0 - 2 && h.b > x0 + 2) n++;
        if (h.a < x1 - 2 && h.b > x1 + 2) n++;
      }
    }
    for (const v of V) {
      if (v.c > x0 + 2 && v.c < x1 - 2) {
        if (v.a < y0 - 2 && v.b > y0 + 2) n++;
        if (v.a < y1 - 2 && v.b > y1 + 2) n++;
      }
    }
    return n;
  };
  for (const l of g.values()) {
    const ys = [...new Set(l.map((h) => Math.round(h.c * 10) / 10))].sort(
      (p, q) => p - q,
    );
    const x0 = l[0].a,
      x1 = l[0].b;
    for (let i = 0; i < ys.length; i++)
      for (let j = i + 1; j < ys.length; j++) {
        const y0 = ys[i],
          y1 = ys[j],
          w = x1 - x0,
          h = y1 - y0,
          ar = w / h;
        const edge =
          x0 <= 2 || x1 >= vp.width - 2 || y0 <= 2 || y1 >= vp.height - 2; // 용지 경계에 닿음(출력 영역에 잘렸을 수 있음)
        const arOk = (a) => a > 1.36 && a < 1.46,
          arCut = (a) => a > 1.15 && a < 1.46;
        if (!(
          arOk(ar) ||
          arOk(1 / ar) ||
          (edge && (arCut(ar) || arCut(1 / ar)))
        ))
          continue;
        if (w * h < minA) continue;
        if (w > vp.width * 0.9 && h > vp.height * 0.9) continue; // 용지 전체 테두리
        if (
          rects.some(
            (r) =>
              near(r.x, x0) && near(r.y, y0) && near(r.w, w) && near(r.h, h),
          )
        )
          continue;
        const side = (x) =>
          V.some((v) => near(v.c, x) && v.a <= y0 + 1 && v.b >= y1 - 1);
        if (!side(x0) || !side(x1)) continue;
        if (cross(x0, y0, x1, y1) > 3) continue;
        if (x0 < -1 || y0 < -1 || x1 > vp.width + 1 || y1 > vp.height + 1)
          continue; // 페이지 밖
        // 도곽 2개가 붙어 생긴 큰 사각형 제외: 안쪽을 끝에서 끝까지 가로지르는 선(경계선)이 있음
        // (A규격은 반으로 나눠도 같은 비율이라, 경계선은 정확히 가운데에 있음)
        if (
          H.some(
            (q) =>
              Math.abs(q.c - (y0 + y1) / 2) < h * 0.02 &&
              q.a <= x0 + 1 &&
              q.b >= x1 - 1,
          ) ||
          V.some(
            (q) =>
              Math.abs(q.c - (x0 + x1) / 2) < w * 0.02 &&
              q.a <= y0 + 1 &&
              q.b >= y1 - 1,
          )
        )
          continue;
        rects.push({ x: x0, y: y0, w, h });
      }
  }
  // 거의 겹치는 후보(도곽 테두리와 그 안쪽 표 테두리 등)는 큰 쪽(바깥)만 남김
  const ov = (p, q) => {
    const ix = Math.min(p.x + p.w, q.x + q.w) - Math.max(p.x, q.x),
      iy = Math.min(p.y + p.h, q.y + q.h) - Math.max(p.y, q.y);
    return ix > 0 && iy > 0 ? ix * iy : 0;
  };
  for (let i = rects.length - 1; i >= 0; i--) {
    const r = rects[i];
    if (
      rects.some(
        (q) =>
          q !== r &&
          q.w * q.h > r.w * r.h &&
          ov(q, r) > 0.9 * r.w * r.h &&
          q.w * q.h < 1.15 * r.w * r.h,
      )
    )
      rects.splice(i, 1);
  }
  // 크기별 묶음 → 겹치지 않는 2개 이상 중 가장 큰 묶음.
  // 출력 영역에 양 끝이 잘린 도곽(용지 경계에 닿고 한 변만 85~100%)도 같은 묶음으로 보고 원래 크기로 복원
  const W = vp.width,
    Hh = vp.height;
  const fits = (q, r) => {
    const okW = Math.abs(q.w - r.w) <= 0.02 * r.w,
      okH = Math.abs(q.h - r.h) <= 0.02 * r.h;
    const cutW =
        (q.x <= 2 || q.x + q.w >= W - 2) && q.w < r.w && q.w >= 0.85 * r.w,
      cutH =
        (q.y <= 2 || q.y + q.h >= Hh - 2) && q.h < r.h && q.h >= 0.85 * r.h;
    return (okW || cutW) && (okH || cutH);
  };
  const restore = (q, r) => {
    let { x, y, w, h } = q;
    if (w < r.w * 0.98) {
      if (x <= 2) x = x + w - r.w;
      w = r.w;
    }
    if (h < r.h * 0.98) {
      if (y <= 2) y = y + h - r.h;
      h = r.h;
    }
    return { x, y, w, h, cut: q.w < r.w * 0.98 || q.h < r.h * 0.98 };
  };
  let best = null;
  for (const r of rects) {
    const ar = r.w / r.h;
    if (!(ar > 1.36 && ar < 1.46) && !(1 / ar > 1.36 && 1 / ar < 1.46))
      continue; // 기준은 잘리지 않은 온전한 도곽
    const grp = rects.filter((q) => fits(q, r)).map((q) => restore(q, r));
    const sel = [];
    for (const q of grp.sort((a, b) => a.y - b.y || a.x - b.x)) {
      if (
        !sel.some((s) => {
          const ix = Math.min(s.x + s.w, q.x + q.w) - Math.max(s.x, q.x),
            iy = Math.min(s.y + s.h, q.y + q.h) - Math.max(s.y, q.y);
          return ix > 0 && iy > 0 && ix * iy > 0.01 * q.w * q.h;
        })
      )
        sel.push(q);
    }
    if (
      sel.length >= 2 &&
      (!best ||
        sel.length > best.sel.length ||
        (sel.length === best.sel.length && r.w * r.h > best.a))
    )
      best = { a: r.w * r.h, sel };
  }
  return best ? best.sel : [];
}
// 도곽 안 글자에서 도면번호(예: S-1501a, 1501b)·도면명(가장 긴 한글 글자)
function shSheetInfo(fr, texts) {
  const inF = texts.filter((t) => {
    const cx = (t.x0 + t.x1) / 2,
      cy = (t.y0 + t.y1) / 2;
    return cx >= fr.x && cx <= fr.x + fr.w && cy >= fr.y && cy <= fr.y + fr.h;
  });
  let num = null;
  for (const t of inF) {
    const s = t.s.replace(/\s+/g, '');
    if (/^(SL|EL|FL|GL|TL|BL|CL)[-+]/i.test(s)) continue; // 레벨 표기 제외
    if (
      /^(?:[A-Z]{1,2}-)?\d{3,4}[A-Za-z]\d?$/.test(s) ||
      /^[A-Z]{1,2}-\d{3,4}[A-Za-z]?\d?$/.test(s)
    ) {
      num = s;
      break;
    }
  }
  const kt = inF.filter(
    (t) => /[가-힣]/.test(t.s) && /(도|표)\s*-?\s*\d*$/.test(t.s),
  );
  const title = (
    kt.length ? kt : inF.filter((t) => /[가-힣]/.test(t.s))
  ).reduce((a, b) => (!a || b.s.length > a.s.length ? b : a), null);
  return { num, title: title ? title.s : '' };
}
// 여러 도곽이 한 페이지에 있으면 도곽별 A3 페이지로 나눈 File을, 나눌 게 없으면 null
// 여러 페이지 PDF도 페이지마다 검사(도곽 1개 이하인 페이지는 그대로 유지)
async function shSplitIfMulti(buf, name) {
  const pdf = await pdfjsLib.getDocument({
    isEvalSupported: false,
    data: new Uint8Array(buf.slice(0)),
  }).promise;
  try {
    const plan = [];
    let any = false;
    for (let p = 1; p <= pdf.numPages; p++) {
      const page = await pdf.getPage(p),
        vp = page.getViewport({ scale: 1 });
      const frames = await shDetectFrames(page, vp);
      if (frames.length < 2) {
        plan.push({ p, keep: true });
        page.cleanup();
        continue;
      }
      any = true;
      const texts = fdTextBoxes(await page.getTextContent(), vp);
      let sheets = frames.map((fr) => ({ fr, ...shSheetInfo(fr, texts) }));
      if (sheets.every((s) => s.num))
        sheets.sort((a, b) =>
          a.num.localeCompare(b.num, 'en', { numeric: true }),
        );
      else
        sheets.sort((a, b) =>
          Math.abs(a.fr.y - b.fr.y) > a.fr.h * 0.3
            ? a.fr.y - b.fr.y
            : a.fr.x - b.fr.x,
        );
      plan.push({ p, vp, sheets });
      page.cleanup();
    }
    if (!any) return null;
    const {
      PDFDocument,
      PDFName,
      PDFArray,
      PDFRawStream,
      decodePDFRawStream,
      degrees,
    } = PDFLib;
    const src = await PDFDocument.load(buf),
      out = await PDFDocument.create();
    const info = [];
    let kMax = 0,
      nW = 0;
    for (const it of plan) {
      const sp = src.getPage(it.p - 1);
      if (it.keep) {
        const [c] = await out.copyPages(src, [it.p - 1]);
        out.addPage(c);
        info.push({ num: null, title: `(원래 ${it.p}쪽)` });
        continue;
      }
      const vp = it.vp,
        rot = sp.getRotation().angle || 0;
      const ur = (fr) => {
        const a = vp.convertToPdfPoint(fr.x, fr.y),
          b = vp.convertToPdfPoint(fr.x + fr.w, fr.y + fr.h);
        return {
          x: Math.min(a[0], b[0]),
          y: Math.min(a[1], b[1]),
          w: Math.abs(b[0] - a[0]),
          h: Math.abs(b[1] - a[1]),
        };
      };
      const u0 = ur(it.sheets[0].fr),
        k = Math.max(...SH_A3) / Math.max(u0.w, u0.h);
      kMax = Math.max(kMax, k);
      // 선 굵기 보정: 확대 배율만큼 굵어지지 않도록 0보다 큰 선 굵기(w)를 배율로 나눔 (0 = 가장 가는 선은 그대로)
      try {
        const c = sp.node.get(PDFName.of('Contents'));
        const refs = c instanceof PDFArray ? c.asArray() : [c];
        for (const ref of refs) {
          const st = src.context.lookup(ref);
          if (!(st instanceof PDFRawStream)) continue;
          const raw = decodePDFRawStream(st).decode();
          let s = '';
          for (let i = 0; i < raw.length; i += 8192)
            s += String.fromCharCode.apply(null, raw.subarray(i, i + 8192));
          let n = 0;
          const fixed = s.replace(/(^|\s)(\d*\.?\d+) w(?=\s)/g, (m, a, v) => {
            if (+v === 0) return m;
            n++;
            return a + (+v / k).toFixed(4) + ' w';
          });
          if (n) {
            nW += n;
            const bytes = new Uint8Array(fixed.length);
            for (let i = 0; i < fixed.length; i++)
              bytes[i] = fixed.charCodeAt(i) & 255;
            src.context.assign(ref, src.context.flateStream(bytes));
          }
        }
      } catch (e) {
        console.warn('선 굵기 보정 생략', e);
      }
      const [emb] = await out.embedPages([sp]);
      for (const s of it.sheets) {
        const u = ur(s.fr),
          land = u.w >= u.h,
          PW = land ? SH_A3[0] : SH_A3[1],
          PH = land ? SH_A3[1] : SH_A3[0],
          kk = PW / u.w;
        const pg = out.addPage([PW, PH]);
        if (rot) pg.setRotation(degrees(rot));
        pg.drawPage(emb, {
          x: -u.x * kk,
          y: -u.y * kk,
          xScale: kk,
          yScale: kk,
        });
        info.push({ num: s.num, title: s.title });
      }
    }
    out.setTitle(name.replace(/\.pdf$/i, '') + ' (도곽 분할)');
    try {
      out
        .getInfoDict()
        .set(
          PDFName.of('ClaudeSheets'),
          PDFLib.PDFHexString.fromText(JSON.stringify(info)),
        );
    } catch (e) {}
    const bytes = await out.save();
    const nm = name.replace(/\.pdf$/i, '') + '_도곽분할.pdf';
    shLast = { name: nm, bytes, sheets: info, k: kMax, nW };
    return new File([bytes], nm, { type: 'application/pdf' });
  } finally {
    try {
      await pdf.destroy();
    } catch (e) {}
  }
}
// 일람표 여러 파일: 각각 검사해 분할된 것은 바꿔 넣음. 반환: {files, notes}
async function shExpandFiles(files) {
  const out = [],
    notes = [];
  for (const f of files) {
    let r = null;
    try {
      r = await shSplitIfMulti(await f.arrayBuffer(), f.name);
    } catch (e) {
      console.warn('일람표 도곽 분할 생략', e);
    }
    if (r) {
      out.push(r);
      notes.push({
        name: f.name,
        file: r,
        bytes: shLast.bytes,
        sheets: shLast.sheets,
      });
    } else out.push(f);
  }
  shLast = null;
  return { files: out, notes };
}
let shSchNotes = [];
function shSchReport() {
  if (!shSchNotes.length) return '';
  return `<div class="rb-ok" style="margin:8px 0">✓ 한 장에 출력된 일람표를 도곽별로 나눠 각각 읽었습니다:<br>${shSchNotes.map((n, i) => `${esc(n.name)} → ${n.sheets.length}장 (${n.sheets.map((s) => esc(s.num || s.title || '?')).join(', ')}) <button class="ghost rbs" data-act="shSchDownload" data-args='[${i}]'>분할 PDF 받기</button>`).join('<br>')}</div>`;
}
function shSchDownload(i) {
  const n = shSchNotes[i];
  if (!n) return;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(
    new Blob([n.bytes], { type: 'application/pdf' }),
  );
  a.download = n.file.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function shDownload() {
  if (!shLast) return;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(
    new Blob([shLast.bytes], { type: 'application/pdf' }),
  );
  a.download = shLast.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function shReport() {
  if (!shLast) return '';
  return `<div class="rb-ok" style="margin-bottom:8px">✓ 한 장에 출력된 도곽 ${shLast.sheets.length}개를 A3 ${shLast.sheets.length}페이지로 나눴습니다 (확대 ${shLast.k.toFixed(2)}배${shLast.nW ? `, 선 굵기 ${shLast.nW}곳 보정` : ''}). <button class="ghost rbs" data-act="shDownload">분할 PDF 받기</button><br>${shLast.sheets.map((s, i) => `${i + 1}쪽: ${esc(s.num || '(번호 없음)')} ${esc(s.title)}`).join('<br>')}</div>`;
}

// ── 결과를 장별 PDF로 (ver.2.14) ──
// 각 장 = 결과 PDF의 1쪽. 이 도구의 기록(표제 박스·주석 영역 등)도 그 장 것만 남겨 다시 불러와도 이어서 작업 가능
const OUT_KEYS = [
  'ClaudeTitleBox',
  'ClaudeRebarTable',
  'ClaudeAnnoBoxes',
  'ClaudeFootingDetail',
];
async function outSheetInfo() {
  const { PDFDocument, PDFName } = PDFLib;
  const d = await PDFDocument.load(outputBytes);
  const n = d.getPageCount();
  let sheets = [];
  try {
    const v = d.getInfoDict().lookup(PDFName.of('ClaudeSheets'));
    if (v && v.decodeText) sheets = JSON.parse(v.decodeText());
  } catch (e) {}
  const clean = (s) =>
    String(s || '')
      .replace(/[\\/:*?"<>|]+/g, '_')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 60);
  const base = fdIsMode() ? '기초상세' : '주석';
  return {
    d,
    n,
    names: [...Array(n)].map((_, i) => {
      const sh = sheets[i] || {},
        fl =
          !fdIsMode() && pageFloors[i] && pageFloors[i] !== 'skip'
            ? pageFloors[i]
            : '';
      return (
        [
          String(i + 1).padStart(2, '0'),
          clean(sh.num),
          clean(sh.title && !/^\(원래/.test(sh.title) ? sh.title : ''),
          fl,
          base,
        ]
          .filter(Boolean)
          .join('_') + '.pdf'
      );
    }),
  };
}
async function outPageBytes(d, i) {
  const { PDFDocument, PDFName, PDFHexString } = PDFLib;
  const o = await PDFDocument.create();
  const [c] = await o.copyPages(d, [i]);
  o.addPage(c);
  const info = d.getInfoDict();
  for (const k of OUT_KEYS) {
    try {
      const v = info.lookup(PDFName.of(k));
      if (!v || !v.decodeText) continue;
      const j = JSON.parse(v.decodeText());
      const keep = (j.boxes || [])
        .filter((b) => (Array.isArray(b) ? b[0] : b.pg) === i)
        .map((b) => (Array.isArray(b) ? [0, ...b.slice(1)] : { ...b, pg: 0 }));
      if (keep.length)
        o.getInfoDict().set(
          PDFName.of(k),
          PDFHexString.fromText(JSON.stringify({ ...j, boxes: keep })),
        );
    } catch (e) {}
  }
  try {
    const v = info.lookup(PDFName.of('ClaudeSheets'));
    if (v && v.decodeText) {
      const sh = JSON.parse(v.decodeText());
      if (sh[i])
        o.getInfoDict().set(
          PDFName.of('ClaudeSheets'),
          PDFHexString.fromText(JSON.stringify([sh[i]])),
        );
    }
  } catch (e) {}
  return o.save();
}
let outNames = [];
async function renderOutSplit() {
  const box = document.getElementById('outSplit'),
    zb = document.getElementById('zipBtn');
  box.innerHTML = '';
  zb.classList.add('hidden');
  if (!outputBytes) return;
  const { n, names } = await outSheetInfo();
  outNames = names;
  if (n < 2) return;
  zb.classList.remove('hidden');
  box.innerHTML = `<div class="rep"><div class="rep-h">장별 PDF (${n}장)</div><div class="rep-b">${names.map((nm, i) => `<div style="margin:2px 0"><button class="ghost rbs" data-act="downloadOnePage" data-args='[${i}]'>받기</button> ${esc(nm)}</div>`).join('')}</div></div>`;
}
function saveBlob(bytes, name, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([bytes], { type }));
  a.download = name;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
async function downloadOnePage(i) {
  const { d, names } = await outSheetInfo();
  saveBlob(await outPageBytes(d, i), names[i], 'application/pdf');
}
async function downloadSplitZip() {
  const zb = document.getElementById('zipBtn'),
    t = zb.textContent;
  zb.disabled = true;
  zb.textContent = '묶는 중…';
  try {
    const { d, n, names } = await outSheetInfo();
    const z = new JSZip();
    for (let i = 0; i < n; i++) z.file(names[i], await outPageBytes(d, i));
    const blob = await z.generateAsync({ type: 'uint8array' });
    saveBlob(
      blob,
      (fdIsMode() ? '기초상세' : '주석') + '_장별_' + localDateStr() + '.zip',
      'application/zip',
    );
  } catch (e) {
    console.error(e);
    alert('장별 저장 실패: ' + friendlyErr(e));
  } finally {
    zb.disabled = false;
    zb.textContent = t;
  }
}

// ── 화면 연결 ──
const pickFile = (id) => document.getElementById(id).click();
export const actions = {
  pickFile,
  addRawRow,
  applyFloor,
  downloadOnePage,
  downloadPDF,
  downloadSplitZip,
  fdSwitchRetry,
  generate,
  goStep2,
  goStep3,
  rbAdd,
  rbApplyCalc,
  rbDel,
  rbExport,
  rbFillCalc,
  rbImport,
  rbNewSite,
  rbPickFont,
  rbReset,
  rbSetSizes,
  rbSiteDel,
  rbSiteLoad,
  rbSiteSave,
  resetStep1,
  resetStep3,
  saveJSON,
  setMode,
  shDownload,
  shSchDownload,
  showTab,
};
// 화면이 그려진 뒤 한 번 호출. signal이 중단되면 이벤트 연결을 모두 해제
export function mountAnnotator(root, signal) {
  setupDrop('dz1', 'fi1', handleSchedule, true, signal);
  setupDrop('dz2', 'fi2', (f) => handlePlan(f[0]), false, signal);
  // 엔진이 만든 HTML 안의 버튼: data-act(동작 이름)·data-args(JSON 배열)
  // 캡처 단계에서 처리해, 업로드 영역 안의 버튼을 눌러도 파일 선택 창이 열리지 않게 함
  mountRawTable(signal);
  root.addEventListener(
    'click',
    (ev) => {
      const sug = ev.target.closest('.sug-btn');
      if (sug) {
        renameScheduleTag(sug.dataset.from, sug.dataset.to);
        return;
      }
      const b = ev.target.closest('[data-act]');
      if (!b) return;
      ev.stopPropagation();
      actions[b.dataset.act](...JSON.parse(b.dataset.args || '[]'));
    },
    { signal, capture: true },
  );
  rbSummary();
}

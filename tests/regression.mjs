// 이전 단일 HTML(legacy)과 새 빌드(docs)를 같은 조작으로 돌려 엔진이 채운 화면 글자와 결과 파일이 같은지 비교한다.
// 시각과 난수를 고정하므로 결과 PDF는 바이트까지 같아야 한다.
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';

import { chromium } from 'playwright';

import { cases } from './fixtures.mjs';

const root = path.join(import.meta.dirname, '..');
const modules = path.join(root, 'node_modules');
const cdn = {
  'pdf.min.js': 'pdfjs-dist/build/pdf.min.js',
  'pdf.worker.min.js': 'pdfjs-dist/build/pdf.worker.min.js',
  'pdf-lib.min.js': 'pdf-lib/dist/pdf-lib.min.js',
  'fontkit.umd.min.js': '@pdf-lib/fontkit/dist/fontkit.umd.min.js',
  'jszip.min.js': 'jszip/dist/jszip.min.js',
  'NanumGothic-Regular.ttf': '../public/fonts/NanumGothic-Regular.ttf',
};
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
};

const server = createServer(async (request, response) => {
  try {
    const { pathname } = new URL(request.url, 'http://localhost');
    const file = path.join(root, decodeURIComponent(pathname));
    const body = await readFile(file);
    response.setHeader('content-type', types[path.extname(file)] ?? '');
    response.end(body);
  } catch {
    response.writeHead(404).end();
  }
});
await once(server.listen(0), 'listening');
const origin = `http://localhost:${server.address().port}`;

const browser = await chromium.launch();
const versions = {
  legacy: `${origin}/legacy/Wall_text_v2.17.html`,
  current: `${origin}/docs/index.html`,
};

const upload = (page, id, files) =>
  page.locator(id).setInputFiles(
    files.map((buffer, i) => ({
      name: `도면${i + 1}.pdf`,
      mimeType: 'application/pdf',
      buffer,
    })),
  );

async function save(page, selector) {
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    page.locator(selector).click(),
  ]);

  return {
    name: file.suggestedFilename(),
    body: await readFile(await file.path()),
  };
}

async function open(version) {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const log = [];
  const external = [];
  await context.route(/^https:/u, (route) => {
    const url = route.request().url();
    external.push(url);

    return route.fulfill({
      path: path.join(modules, cdn[url.split('/').at(-1)]),
      headers: { 'access-control-allow-origin': '*' },
    });
  });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  await page.clock.setFixedTime(new Date('2026-01-02T03:04:05Z'));
  await page.addInitScript(() => {
    let seed = 1;
    Math.random = () => {
      seed = (seed * 16_807) % 2_147_483_647;

      return seed / 2_147_483_647;
    };
  });
  page.on('dialog', (dialog) => {
    log.push(`대화상자: ${dialog.message()}`);
    dialog.accept(dialog.type() === 'prompt' ? 'W77' : undefined);
  });
  page.on('pageerror', (error) => log.push(`오류: ${error.message}`));
  await page.goto(versions[version]);

  return { context, external, log, page };
}

// 엔진이 내용을 채우는 영역. 화면 틀의 문구와 배치는 버전마다 달라도 된다
const regions =
  'dz1 st1 shSch1 mergeWarn dbg1 fdRes1 rawThead rawtbody rawSum rawWarn floorHint resBox resolvedThead restbody dz2 st2 tagprev pageFloors rbSum rOk rOkL rMiss rMissL rTotal rTotalL rExcl msn outSplit rbEd'.split(
    ' ',
  );

const screen = async (page) => {
  const texts = await page.evaluate(
    (ids) =>
      ids.map((id) => {
        const element = document.querySelector(`#${id}`);

        // 숨긴 영역은 빼고 보이는 글자만 비교하므로 innerText가 필요하다
        // oxlint-disable-next-line unicorn/prefer-dom-node-text-content
        return `[${id}] ${element.checkVisibility() ? element.innerText : ''}`;
      }),
    regions,
  );

  return texts.join('').replaceAll(/[\s💾📂↺]/gu, '');
};

async function runCase(version, test, previous) {
  const { context, external, log, page } = await open(version);
  const result = { log, screens: [], files: [] };
  const generate = async () => {
    await page.locator('#genbtn').click();
    await page.locator('#genres:not(.hidden)').waitFor();
    await page.locator('#genbtn:enabled').waitFor();
    // 장별 목록은 생성이 끝난 뒤 비동기로 채워진다
    await page.waitForTimeout(300);
    result.screens.push(await screen(page));
  };

  const buttons = { beam: '#modeBeamBtn', column: '#modeColBtn' };

  if (buttons[test.mode]) {
    await page.locator(buttons[test.mode]).click();
  }

  await upload(page, '#fi1', test.schedules);

  if (test.switchToFooting) {
    await page.getByRole('button', { name: '기초 모드로 전환' }).click();
    await page.locator('#fdRes1 button').click();
  } else {
    await page.locator('#res1:not(.hidden)').waitFor();

    if (test.edit) {
      // 칸 수정 → 부호 추가 → 부호 삭제
      await page
        .locator('input[data-tag="W1"][data-k="vert"]')
        .first()
        .fill('HD16@100');
      await page
        .locator('input[data-tag="W1"][data-k="vert"]')
        .first()
        .press('Enter');
      await page.getByRole('button', { name: '항목 추가' }).click();
      await page.locator('.del-btn[data-tag="HW42"]').click();
      result.screens.push(await screen(page));
    }

    result.files.push(await save(page, 'text=JSON으로 저장'));
    await page.locator('#floorInput').fill(test.floor);
    await page.locator('#floorInput').press('Enter');
    await page.locator('#resolvedSection button').click();
  }

  await upload(page, '#fi2', [
    test.plan === 'previous-wall' ? previous : test.plan,
  ]);
  await page.locator('#res2:not(.hidden) .acts button').click();
  await generate();

  if (test.suggest) {
    while (await page.locator('.sug-btn').count()) {
      await page.locator('.sug-btn').first().click();
      await page.waitForTimeout(100);
      await page.locator('#genbtn:enabled').waitFor();
      await page.waitForTimeout(300);
    }

    result.screens.push(await screen(page));
  }

  result.files.push(await save(page, 'text=PDF 다운로드'));

  if (test.zip) {
    const zip = await save(page, '#zipBtn');
    result.files.push(zip, await save(page, '#outSplit button >> nth=1'));
  }

  await context.close();

  return { ...result, external };
}

// 철근 정착·이음표 탭: 편집, 행 추가·삭제, 현장 저장, JSON 저장·불러오기, 미리보기
async function runRebar(version) {
  const { context, external, log, page } = await open(version);
  const result = { log, screens: [], files: [] };
  const shot = async () => {
    await page.waitForTimeout(700);
    result.screens.push(
      (await screen(page)) +
        (await page
          .locator('#rbEd input')
          .evaluateAll((all) => all.map((i) => i.value).join('|'))),
    );
    const preview = await page
      .locator('#rbPrev')
      .evaluate((canvas) => canvas.toDataURL());
    result.files.push({ name: 'preview', body: Buffer.from(preview) });
  };
  await page.locator('[data-t=rebar]').click();
  await page.locator('#rbPrev[data-w]').waitFor();
  await shot();
  await page.locator('input[data-p="members.3.ld.13"]').fill('300');
  await page.locator('input[data-p="members.3.ld.13"]').press('Enter');
  await shot();
  await page.locator('#rbDiff button').first().click();
  await page.locator('text=+ 부재 행 추가').click();
  await page.locator('text=✕').first().click();
  await page.locator('#rbSite').fill('시험현장');
  await page.locator('#rbSite').press('Tab');
  await page.locator('text=현장 목록에 저장').click();
  await shot();
  const json = await save(page, 'text=JSON 저장');
  result.files.push(json);
  await page.locator('text=새 현장 (계산값으로 시작)').click();
  await shot();
  await page.locator('#rbSiteSel').selectOption('시험현장');
  await page.getByRole('button', { name: '불러오기', exact: true }).click();
  await shot();
  await page
    .locator('#rbEd button >> text=구조일반사항 기본값 >> nth=0')
    .click();
  await page.locator('#rbFi').setInputFiles({
    name: 'a.json',
    mimeType: 'application/json',
    buffer: json.body,
  });
  await shot();
  await page.locator('[data-t=anno]').click();
  result.screens.push(await screen(page));
  await context.close();

  return { ...result, external };
}

const hash = (body) => createHash('sha256').update(body).digest('hex');
let failures = 0;

function compare(name, before, after) {
  const problems = [];
  for (const [i, text] of before.screens.entries()) {
    if (text !== after.screens[i]) {
      const at = [...text].findIndex((c, k) => c !== after.screens[i]?.[k]);
      problems.push(
        `화면 ${i + 1} 다름: "${text.slice(at - 20, at + 60)}" / "${after.screens[i]?.slice(at - 20, at + 60)}"`,
      );
    }
  }

  if (before.log.join('\n') !== after.log.join('\n')) {
    problems.push(`대화상자·오류 다름: ${before.log} / ${after.log}`);
  }

  if (after.log.some((line) => line.startsWith('오류'))) {
    problems.push(after.log.join('\n'));
  }

  for (const [i, file] of before.files.entries()) {
    const other = after.files[i];

    if (file.name !== other?.name || hash(file.body) !== hash(other.body)) {
      problems.push(`파일 다름: ${file.name} / ${other?.name}`);
    }
  }

  if (after.external.length) {
    problems.push(`외부 요청 발생: ${after.external}`);
  }

  failures += problems.length ? 1 : 0;
  console.log(
    `${problems.length ? '✗' : '✓'} ${name} (화면 ${before.screens.length}, 파일 ${before.files.length})`,
  );

  for (const problem of problems) {
    console.log(`   ${problem}`);
  }
}

const pair = (run) => Promise.all([run('legacy'), run('current')]);

try {
  const [first, ...rest] = cases;
  const wall = await pair((version) => runCase(version, first));
  compare(first.name, ...wall);
  const previous = wall[0].files.at(-1).body;
  const results = await Promise.all([
    ...rest.map((test) => pair((version) => runCase(version, test, previous))),
    pair(runRebar),
  ]);
  const names = [...rest.map((test) => test.name), '철근 정착·이음표 탭'];
  for (const [i, result] of results.entries()) {
    compare(names[i], ...result);
  }
} finally {
  await browser.close();
  server.close();
}

process.exitCode = failures ? 1 : 0;

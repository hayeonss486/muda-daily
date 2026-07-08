// Renders one day's MUDA slide set (6 Instagram PNGs + 4 Twitter PNGs) from a content CSV.
// Usage: node render.js [YYYY-MM-DD]
// If no date is given, defaults to "tomorrow" in the configured timezone.

const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const ROOT = __dirname;
const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));

const CHARACTERS = [
  { key: '개', img: 'dog.png', number: '1' },
  { key: '동자', img: 'child.png', number: '2' },
  { key: '쥐', img: 'rat.png', number: '3' },
  { key: '고양이', img: 'cat.png', number: '4' },
];

const WEEKDAYS_KO = ['일', '월', '화', '수', '목', '금', '토'];

function targetDateString(argDate) {
  if (argDate) return argDate;
  const now = new Date(new Date().toLocaleString('en-US', { timeZone: config.timezone }));
  now.setDate(now.getDate() + 1);
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function formatKoreanDate(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return `${y}년 ${m}월 ${d}일 ${WEEKDAYS_KO[dt.getDay()]}요일`;
}

// Minimal RFC4180-ish CSV parser: handles quoted fields, commas/newlines inside quotes, "" escapes.
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  text = text.replace(/\r\n/g, '\n');
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else { inQuotes = false; }
      } else {
        field += c;
      }
    } else {
      if (c === '"') inQuotes = true;
      else if (c === ',') { row.push(field); field = ''; }
      else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
      else field += c;
    }
  }
  if (field.length > 0 || row.length > 0) { row.push(field); rows.push(row); }
  return rows.filter(r => r.some(f => f.trim() !== ''));
}

function loadRows() {
  if (config.sheetCsvUrl && config.sheetCsvUrl.trim()) {
    return fetch(config.sheetCsvUrl).then(res => {
      if (!res.ok) throw new Error(`시트를 불러오지 못했습니다 (HTTP ${res.status}). sheetCsvUrl을 확인하세요.`);
      return res.text();
    }).then(parseCsv);
  }
  const localPath = path.join(ROOT, 'data', 'sample.csv');
  return Promise.resolve(parseCsv(fs.readFileSync(localPath, 'utf8')));
}

function rowsToRecords(rows) {
  const header = rows[0].map(h => h.trim());
  return rows.slice(1).map(r => {
    const rec = {};
    header.forEach((h, i) => { rec[h] = (r[i] || '').trim(); });
    return rec;
  });
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

// "/" in a sheet cell marks a manual line break, e.g. "성난 마음은/사나운 불보다 빠르구나."
function textToHtml(str) {
  return escapeHtml(str).split('/').join('<br>');
}

function fillTemplate(templateName, replacements) {
  let html = fs.readFileSync(path.join(ROOT, 'templates', templateName), 'utf8');
  for (const [token, value] of Object.entries(replacements)) {
    html = html.split(`{{${token}}}`).join(value);
  }
  return html;
}

async function renderHtmlToPng(browser, html, width, height, outPath) {
  // Write next to the templates so template-relative asset paths (../assets/...) keep resolving.
  const tmpPath = path.join(ROOT, 'templates', `._tmp_${path.basename(outPath)}.html`);
  fs.writeFileSync(tmpPath, html, 'utf8');
  const page = await browser.newPage({ viewport: { width, height } });
  try {
    await page.goto('file://' + tmpPath, { waitUntil: 'networkidle' });
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: outPath });
  } finally {
    await page.close();
    fs.unlinkSync(tmpPath);
  }
}

async function main() {
  const argDate = process.argv[2];
  const dateStr = targetDateString(argDate);
  const koreanDate = formatKoreanDate(dateStr);

  const rows = await loadRows();
  const records = rowsToRecords(rows);
  const record = records.find(r => r['게시일'] === dateStr);

  if (!record) {
    console.error(`[muda-render] ${dateStr}(${koreanDate}) 게시일에 해당하는 행을 시트에서 찾을 수 없습니다.`);
    console.error('[muda-render] 시트의 "게시일" 열에 해당 날짜(YYYY-MM-DD)가 있는지 확인해 주세요.');
    process.exit(1);
  }

  const coverTitle = (record['표지문구'] || config.defaults.coverTitle);
  const closingLine = (record['마무리문구'] || config.defaults.closingLine);

  const outDir = path.join(ROOT, 'output');
  fs.mkdirSync(outDir, { recursive: true });

  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium-1194/chrome-linux/chrome' });
  try {
    // 1. Instagram cover
    await renderHtmlToPng(
      browser,
      fillTemplate('cover.html', {
        DATE: koreanDate,
        COVER_TITLE: textToHtml(coverTitle),
        COVER_SUB: escapeHtml(config.defaults.coverSub),
      }),
      1080, 1350,
      path.join(outDir, `${dateStr}_ig-1-cover.png`)
    );

    // 2-5. Instagram quote slides (portrait) + Twitter quote slides (square)
    const igNames = ['ig-2-dog', 'ig-3-child', 'ig-4-rat', 'ig-5-cat'];
    const xNames = ['x-1-dog', 'x-2-child', 'x-3-rat', 'x-4-cat'];
    for (let i = 0; i < CHARACTERS.length; i++) {
      const c = CHARACTERS[i];
      const quote = record[`${c.key}_문구`];
      const source = record[`${c.key}_출처`];
      if (!quote || !source) {
        throw new Error(`"${c.key}_문구" 또는 "${c.key}_출처" 칸이 비어 있습니다 (${dateStr} 행).`);
      }

      await renderHtmlToPng(
        browser,
        fillTemplate('quote.html', {
          DATE: koreanDate,
          NUMBER: c.number,
          QUOTE: textToHtml(quote),
          SOURCE: escapeHtml(source),
          CHAR_IMG: `../assets/${c.img}`,
        }),
        1080, 1350,
        path.join(outDir, `${dateStr}_${igNames[i]}.png`)
      );

      await renderHtmlToPng(
        browser,
        fillTemplate('quote-square.html', {
          DATE: koreanDate,
          NUMBER: c.number,
          QUOTE: textToHtml(quote),
          SOURCE: escapeHtml(source),
          CHAR_IMG: `../assets/${c.img}`,
        }),
        1080, 1080,
        path.join(outDir, `${dateStr}_${xNames[i]}.png`)
      );
    }

    // 6. Instagram closing
    await renderHtmlToPng(
      browser,
      fillTemplate('closing.html', {
        CLOSING_LINE: textToHtml(closingLine),
      }),
      1080, 1350,
      path.join(outDir, `${dateStr}_ig-6-closing.png`)
    );
  } finally {
    await browser.close();
  }

  console.log(`[muda-render] ${dateStr}(${koreanDate}) 이미지 10장 생성 완료 → ${outDir}`);
}

main().catch(err => {
  console.error('[muda-render] 실패:', err.message);
  process.exit(1);
});

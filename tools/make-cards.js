// 카톡 공유 카드에 쓰는 달력 그림(card/연도-월.png)과 기본 그림(card/plain.png)을 만든다.
// 공휴일은 index.html의 표를 그대로 읽는다. 표에 새 해를 넣으면 다시 실행: node tools/make-cards.js  (Playwright 필요)
const fs = require('fs'), path = require('path');
const { chromium } = require('playwright');
const root = path.join(__dirname, '..'), out = path.join(root, 'card');
const src = /<script id="core">([\s\S]*?)<\/script>/.exec(fs.readFileSync(path.join(root, 'index.html'), 'utf8'))[1];
const Core = new Function('module', src + ';return Core;')(undefined);
const FIRST = [2026, 12];

function calendar(y, m){
  const lead = new Date(y, m-1, 1).getDay(), last = new Date(y, m, 0).getDate();
  let s = [...'일월화수목금토'].map((w, i) => `<b class="${i ? '' : 'red'}">${w}</b>`).join('') + '<i></i>'.repeat(lead);
  for (let d = 1; d <= last; d++) s += `<i class="${(lead+d-1) % 7 === 0 || Core.isHoli(y, m, d) ? 'red' : ''}">${d}</i>`;
  return `<div class="cal">${s}</div>`;
}
const css = `*{box-sizing:border-box;margin:0}
body{width:800px;height:400px;background:#1f3b4d;color:#f6f3ec;font-family:"IBM Plex Sans KR";display:flex;align-items:center;justify-content:space-between;padding:0 46px 0 60px}
.month{font-size:215px;font-weight:700;letter-spacing:-.05em;line-height:1;white-space:nowrap}.month span{font-size:78px;margin-left:10px;letter-spacing:0}
.month.two{font-size:172px;letter-spacing:-.03em}.month.two span{font-size:66px}
.cal{display:grid;grid-template-columns:repeat(7,50px);text-align:center;font-size:25px;line-height:46px;font-variant-numeric:tabular-nums}
.cal b{font-weight:500;font-size:22px;color:#9fb0bb}.cal i{font-style:normal;font-weight:500}.cal .red{color:#f0988d}
.plain{font-size:70px;font-weight:700;letter-spacing:-.04em;line-height:1.25}svg{width:250px;height:250px}`;
const page = body => `<!DOCTYPE html><meta charset="utf-8"><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+KR:wght@500;700&display=block"><style>${css}</style>${body}`;

(async () => {
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch(), p = await browser.newPage({ viewport: { width: 800, height: 400 } });
  const shot = async (name, body) => {
    await p.setContent(page(body), { waitUntil: 'networkidle' });
    await p.evaluate(() => document.fonts.ready);
    await p.screenshot({ path: path.join(out, name + '.png') });
  };
  const icon = fs.readFileSync(path.join(root, 'favicon.svg'), 'utf8').replace('viewBox="0 0 512 512"', 'viewBox="100 90 312 320"');
  await shot('plain', `<div class="plain">언제<br>만날까요?</div>${icon}`);
  for (const y of Core.HOLI_YEARS) for (let m = 1; m <= 12; m++) {
    if (y < FIRST[0] || (y === FIRST[0] && m < FIRST[1])) continue;
    await shot(`${y}-${String(m).padStart(2, '0')}`, `<div class="month${m > 9 ? ' two' : ''}">${m}<span>월</span></div>${calendar(y, m)}`);
  }
  await browser.close();
})();

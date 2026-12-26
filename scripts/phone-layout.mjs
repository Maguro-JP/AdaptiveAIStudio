/**
 * スマホの画面の、承認が出ている間の並びを、実際のブラウザで測る（scripts/check-phone.mjs の phone-approval-fits-small）。
 *
 * 承認の箱を、phone.js の approval() と同じ形で差し込み、測ったら消す。本物の承認は、モデルの出方に左右されるので使わない。
 * 見るのは 3 つ。頁が縦にはみ出していないか（はみ出すと、書く欄が画面の外に出る）、命令の文が 2 行より縮んでいないか
 * （縮むと、読めないまま「許可」を押せる）、許可と拒否が並びの中に見えているか。
 */

/** 測る大きさ（幅と高さ）。縦の画面、幅の狭い低い画面（画面を分けて使うときなど）、横向きの低い画面。 */
export const APPROVAL_SIZES = [[360, 640], [360, 400], [360, 335], [360, 300], [320, 300], [479, 300], [480, 320], [667, 375]];

const COMMANDS = ['npm test', 'node scripts/build.mjs --target win32 --arch x64 --out dist/release --sign --verbose && echo done '.repeat(4)];

/**
 * 頁の中で動く。承認の箱を 1 件差し込んで測り、消す。
 *
 * @param {string} command
 */
function measure(command) {
  const host = document.getElementById('approvals');
  const box = document.createElement('div');
  box.className = 'approval';
  box.dataset.layoutCheck = '1';
  const head = document.createElement('strong');
  head.textContent = 'コマンドを動かします';
  const pre = document.createElement('pre');
  pre.textContent = command;
  const row = document.createElement('div');
  row.className = 'row';
  for (const label of ['許可', '拒否']) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    if (label === '許可') b.className = 'big';
    row.append(b);
  }
  box.append(head, pre, row);
  host.append(box);
  const screen = window.innerHeight;
  const list = host.getBoundingClientRect();
  const line = parseFloat(getComputedStyle(pre).lineHeight) || parseFloat(getComputedStyle(pre).fontSize) * 1.5;
  const buttons = [...box.querySelectorAll('button')].map((b) => b.getBoundingClientRect());
  const got = {
    over: Math.round(Math.max(document.documentElement.scrollHeight, document.getElementById('sendForm').getBoundingClientRect().bottom) - screen),
    lines: pre.clientHeight / line,
    buttons: buttons.every((b) => b.height >= 48 && b.top >= list.top - 0.5 && b.bottom <= Math.min(list.bottom, screen) + 0.5),
  };
  box.remove();
  return got;
}

/**
 * 繋いだあとのスマホの頁（会話の画面が出ている）で、大きさを変えながら測る。終わったら、差し込んだ物を消して、大きさを戻す。
 *
 * @param {import('playwright-core').Page} page
 * @returns {Promise<{ ok: boolean, why: string }>}
 */
export async function approvalsFit(page) {
  const before = page.viewportSize();
  const bad = [];
  let seen = 0;
  try {
    for (const [width, height] of APPROVAL_SIZES) {
      await page.setViewportSize({ width, height });
      for (const command of COMMANDS) {
        const got = await page.evaluate(measure, command);
        seen += 1;
        if (got.over > 0 || got.lines < 1.95 || !got.buttons) {
          bad.push(`${width}x${height}: 頁のはみ出し ${got.over}px、命令の文 ${got.lines.toFixed(1)} 行、許可と拒否は${got.buttons ? '見える' : '隠れる'}`);
        }
      }
    }
  } finally {
    await page.evaluate(() => { for (const box of document.querySelectorAll('.approval[data-layout-check]')) box.remove(); });
    if (before) await page.setViewportSize(before);
  }
  return bad.length === 0
    ? { ok: true, why: `${APPROVAL_SIZES.length} つの大きさと ${COMMANDS.length} 通りの命令で、頁のはみ出し 0、命令の文は 2 行以上、許可と拒否は並びの中に見えた` }
    : { ok: false, why: `${seen} 通りのうち ${bad.length} 通りで崩れた: ${bad.slice(0, 3).join(' / ')}` };
}

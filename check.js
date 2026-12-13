const fs = require('fs');
const { chromium } = require('playwright');

const TARGET_URL = 'https://www.mens-rize.com/available/';
const WEBHOOK_URL = process.env.DISCORD_WEBHOOK_URL;
const KARTE_NO = process.env.KARTE_NO || '';
const EVENT_NAME = process.env.EVENT_NAME || '';
const STATE_FILE = 'last_notified.txt';

(async () => {
  if (!WEBHOOK_URL) {
    console.error('エラー: DISCORD_WEBHOOK_URL が設定されていません。');
    process.exit(1);
  }

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    locale: 'ja-JP',
    timezoneId: 'Asia/Tokyo'
  });
  const page = await context.newPage();

  try {
    console.log('ページへアクセス開始...');
    await page.goto(TARGET_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });

    console.log('「京都院」の表示を待機中...');
    const kyotoEl = page.locator('text="京都院"').first();
    await kyotoEl.waitFor({ state: 'visible', timeout: 30000 });

    console.log('「京都院」をクリックして展開...');
    await kyotoEl.click();
    await page.waitForTimeout(1500);

    // 電話番号を含む親ブロックのテキストを取得
    const rawText = await kyotoEl.evaluate((el) => {
      let current = el;
      for (let i = 0; i < 6; i++) {
        if (!current.parentElement) break;
        current = current.parentElement;
        if (current.innerText && current.innerText.includes('075-256-8235')) {
          return current.innerText;
        }
      }
      return document.body.innerText;
    });

    // 1. 行ごとに分割し、前後の空白除去＆空行削除
    const lines = rawText
      .split('\n')
      .map(line => line.trim())
      .filter(line => line.length > 0);

    // 2. 「京都院」から始まり、次の「〇〇院」が出てくる直前までを切り出す
    const startIdx = lines.findIndex(line => line === '京都院');
    let kyotoLines = [];

    if (startIdx !== -1) {
      for (let i = startIdx + 1; i < lines.length; i++) {
        if (/^.{2,6}院$/.test(lines[i])) {
          break;
        }
        if (lines[i] === '075-256-8235') {
          continue;
        }
        kyotoLines.push(lines[i]);
      }
    }

    // 3. 不要な行（針脱毛・肌治療・受け入れ・見出し類）を除外して整形
    const formattedBody = kyotoLines
      .filter(line => {
        if (line === '部位\t時間' || line === '部位' || line === '時間') return false;
        if (line === 'レーザー脱毛') return false;
        if (line.startsWith('針脱毛') || line.startsWith('肌治療')) return false;
        if (line.includes('受け入れ')) return false;
        return true;
      })
      .join('\n')
      .replace(/\n(\d{1,2}[:：時]\d{0,2}分?[〜~～])/g, ' / $1');

    console.log('整形後テキスト:\n', formattedBody);

    // 時間表記（空き枠）が含まれているか判定
    const normalized = formattedBody.normalize('NFKC');
    const hasTimeSlot = /(\d{1,2}[:時]\d{0,2}分?[〜~～])/.test(normalized);

    if (!hasTimeSlot) {
      console.log('現在、時間指定の空き枠表記はありません。状態をリセットします。');
      fs.writeFileSync(STATE_FILE, '', 'utf8');
      return;
    }

    // 前回通知した内容を読み込み
    const lastNotified = fs.existsSync(STATE_FILE) ? fs.readFileSync(STATE_FILE, 'utf8').trim() : '';
    const isManualRun = EVENT_NAME === 'workflow_dispatch';

    if (!isManualRun && formattedBody === lastNotified) {
      console.log('前回通知時と空き枠内容が変わっていないため、通知をスキップします。');
      return;
    }

    console.log(isManualRun ? '手動実行のため通知を送信します。' : '空き枠内容に変化があったため通知を送信します！');

    const message = {
      content: [
        `🔔 **メンズリゼ京都院 空き枠あり**`,
        KARTE_NO ? `🪪 カルテNo: **${KARTE_NO}**` : null,
        `📞 電話発信: [075-256-8235](https://rs-dev-note.github.io/rize-check/call.html)`,
        `🌐 予約状況: <${TARGET_URL}>`,
        `──────────────`,
        formattedBody
      ].filter(Boolean).join('\n')
    };

    const res = await fetch(WEBHOOK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(message)
    });

    if (!res.ok) {
      throw new Error(`Discord通知エラー: ${res.status}`);
    }

    // 通知に成功した内容を保存
    fs.writeFileSync(STATE_FILE, formattedBody, 'utf8');
    console.log('Discordへの通知送信と状態保存が完了しました！');

  } catch (err) {
    console.error('監視処理中にエラーが発生しました:', err);
    process.exit(1);
  } finally {
    await browser.close();
  }
})();

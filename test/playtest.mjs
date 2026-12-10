import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';

const { positionals: [port], values: { screenshot, offline, choices } } = parseArgs({
    options: {
        screenshot: { type: 'string' },
        offline: { type: 'boolean' },
        choices: { type: 'boolean' }
    },
    allowPositionals: true
});
assert(/^\d+$/u.test(port), 'Usage: node test/playtest.mjs <debug-port> [--screenshot file.png] [--offline] [--choices]');
assert(!(offline && choices), 'Run choice and offline checks separately');

const gamePage = await waitFor('NW.js game page', async () => {
    const response = await fetch(`http://127.0.0.1:${port}/json/list`, {
        signal: AbortSignal.timeout(1000)
    }).catch(() => null);
    if (!response?.ok) return null;
    const targets = await response.json();
    return targets.find(target => target.type === 'page' && target.url.endsWith('/index.html'));
});
const debugUrl = new URL(gamePage.webSocketDebuggerUrl);
debugUrl.hostname = '127.0.0.1';
debugUrl.port = port;
const socket = new WebSocket(debugUrl);
const pending = new Map();
let nextId = 0;

socket.addEventListener('message', ({ data }) => {
    const { id, result, error } = JSON.parse(data);
    const handle = pending.get(id);
    if (!handle) return;
    pending.delete(id);
    if (error) handle.reject(new Error(error.message));
    else handle.resolve(result);
});
socket.addEventListener('close', () => {
    for (const handle of pending.values()) handle.reject(new Error('NW.js closed the debug connection'));
    pending.clear();
});

function send(method, params = {}) {
    const id = ++nextId;
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            pending.delete(id);
            reject(new Error(`NW.js did not answer ${method}`));
        }, 5000);
        pending.set(id, {
            resolve(result) { clearTimeout(timer); resolve(result); },
            reject(error) { clearTimeout(timer); reject(error); }
        });
        socket.send(JSON.stringify({ id, method, params }));
    });
}

async function evaluate(expression) {
    const evaluation = await send('Runtime.evaluate', { expression, returnByValue: true });
    if (evaluation.exceptionDetails) {
        throw new Error(evaluation.exceptionDetails.exception?.description || evaluation.exceptionDetails.text);
    }
    return evaluation.result.value;
}

async function waitFor(description, read, timeout = 30000) {
    const expires = Date.now() + timeout;
    while (Date.now() < expires) {
        const value = await read();
        if (value) return value;
        await sleep(80);
    }
    throw new Error(`Timed out waiting for ${description}`);
}

async function press(key, keyCode) {
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code: key, windowsVirtualKeyCode: keyCode });
    await sleep(80);
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: keyCode });
}

const readOverlay = () => evaluate(`(() => {
    const panel = document.getElementById('on-demand-translation');
    if (!panel || panel.hidden || !panel.getClientRects().length) return null;
    return { state: panel.dataset.state, text: panel.textContent.trim() };
})()`);
const readPausedSource = () => evaluate(`(() => {
    const window = SceneManager._scene?._messageWindow;
    if (!window?.isOpen() || !window.pause) return '';
    return $gameMessage.allText();
})()`);
const japanese = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

async function showTranslation(expected) {
    await press('F6', 117);
    const overlay = await waitFor('the translation response', async () => {
        const state = await readOverlay();
        return state?.state === 'ready' || state?.state === 'error' ? state : null;
    }, 40000);
    assert.equal(overlay.state, expected, overlay.text);
    return overlay.text;
}

try {
    await waitFor('an open debugger connection', () => socket.readyState === WebSocket.OPEN, 5000);
    await send('Page.bringToFront');
    const engine = await waitFor('the New Game command', () => evaluate(`(() => {
        if (!globalThis.SceneManager || !globalThis.Scene_Title) return null;
        const scene = SceneManager._scene;
        if (!(scene instanceof Scene_Title) || !scene._commandWindow?.isOpenAndActive()) return null;
        scene._commandWindow.selectSymbol('newGame');
        return Utils.RPGMAKER_NAME;
    })()`));
    await press('Enter', 13);
    let source = '';
    for (let pages = 0; pages < 12; pages++) {
        source = await waitFor('an opening dialogue page', readPausedSource);
        if (japanese.test(source)) break;
        await press('Enter', 13);
    }
    assert(japanese.test(source), `Expected real Japanese opening dialogue in ${engine}`);

    await evaluate(`(() => {
        globalThis.playtestTranslationRequests = 0;
        for (const protocol of ['http', 'https']) {
            const client = require(protocol);
            const original = client.request;
            client.request = function (url) {
                const request = original.apply(this, arguments);
                if (typeof url === 'string' && url.includes('/v1/chat/completions')) {
                    globalThis.playtestTranslationRequests++;
                    const end = request.end;
                    request.end = function (body) {
                        globalThis.playtestLastSource = JSON.parse(body).messages[0].content;
                        return end.apply(this, arguments);
                    };
                }
                return request;
            };
        }
    })()`);
    const requests = () => evaluate('globalThis.playtestTranslationRequests');

    const translation = await showTranslation(offline ? 'error' : 'ready');
    if (!offline) {
        assert(!japanese.test(translation) && /[a-z]{3}/iu.test(translation), translation);
        assert.equal(await readPausedSource(), source, 'Translation changed the original dialogue');
    }
    if (screenshot) {
        const { data } = await send('Page.captureScreenshot', { format: 'png' });
        await writeFile(screenshot, Buffer.from(data, 'base64'));
    }
    if (!offline) {
        const requestsBeforeReopen = await requests();
        await press('F6', 117);
        await waitFor('the overlay to close on F6', async () => !await readOverlay());
        assert.equal(await showTranslation('ready'), translation);
        assert.equal(await requests(), requestsBeforeReopen, 'Reopening sent another translation request');
    }
    await press('Enter', 13);
    await waitFor('the overlay to clear when dialogue advances', async () => !await readOverlay());
    console.log(`${engine} opening dialogue: ${source.replace(/\n/gu, ' ')}\n${translation}`);

    if (choices) {
        const typedSource = '雨が止んだら、一緒に駅まで歩こう。';
        await evaluate(`(() => {
            const message = SceneManager._scene._messageWindow;
            message._textState = null;
            message.pause = false;
            message.terminateMessage();
            $gameMessage.add(${JSON.stringify('\\|\\C[2]' + typedSource)});
        })()`);
        await waitFor('dialogue in a timed reveal', () => evaluate(`(() => {
            const message = SceneManager._scene._messageWindow;
            return message.isOpen() && message._waitCount > 15;
        })()`));
        const requestsBeforeReveal = await requests();
        await press('F6', 117);
        assert.match((await readOverlay()).text, /waiting for dialogue/iu);
        assert.equal(await requests(), requestsBeforeReveal);
        await waitFor('the complete dialogue translation', async () => (await readOverlay())?.state === 'ready');
        assert.equal(await evaluate('globalThis.playtestLastSource'), typedSource);
        await press('Enter', 13);
        await waitFor('the overlay to clear after the timed dialogue', async () => !await readOverlay());

        await evaluate(`(() => {
            const message = SceneManager._scene._messageWindow;
            message._textState = null;
            message.pause = false;
            message.terminateMessage();
            $gameMessage.setChoices(['宿に泊まる', '外に出る'], 0, -1);
            $gameMessage.setChoiceCallback(index => { globalThis.playtestChoice = index; });
        })()`);
        const readChoice = () => evaluate(`(() => {
            const message = SceneManager._scene._messageWindow;
            const window = message._choiceListWindow || message._choiceWindow;
            return window.active && window.isOpen() ? { index: window.index(), labels: $gameMessage.choices() } : null;
        })()`);
        const original = await waitFor('the two RPG Maker choices', readChoice);
        assert.deepEqual(original, { index: 0, labels: ['宿に泊まる', '外に出る'] });
        const translated = await showTranslation('ready');
        assert.match(translated, /(?:inn|stay)/iu);
        assert.match(translated, /(?:outside|go out)/iu);
        assert.deepEqual(await readChoice(), original, 'Translation changed the original choices');
        await press('ArrowDown', 40);
        await waitFor('the second choice to be selected', async () => (await readChoice())?.index === 1);
        await press('Enter', 13);
        await waitFor('the original choice callback', () => evaluate('globalThis.playtestChoice === 1'));
        await waitFor('the overlay to clear after choosing', async () => !await readOverlay());
        console.log(`${engine} choice translation preserves selection and callback: ${translated}`);
    }
} finally {
    socket.close();
}

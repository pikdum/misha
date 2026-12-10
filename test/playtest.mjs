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

const japanese = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const english = text => /[a-z]{2,}/iu.test(text) && !japanese.test(text);
const paint = target => evaluate('playtestPaint(' + target + ')');
const commandPaint = () => paint('SceneManager._scene._commandWindow?.contents');
const sceneIs = name => evaluate('SceneManager._scene instanceof ' + name);
const pressEnter = () => press('Enter', 13);
const pressEscape = () => press('Escape', 27);
const toggle = () => press('F6', 117);

async function installPaintTrace() {
    await evaluate(String.raw`(() => {
        const drawn = new WeakMap();
        const drawText = Bitmap.prototype._drawTextBody;
        const clearRect = Bitmap.prototype.clearRect;
        Bitmap.prototype._drawTextBody = function (text, x, y, width) {
            if (!drawn.has(this)) drawn.set(this, []);
            drawn.get(this).push({ text: String(text), x, y });
            return drawText.call(this, text, x, y, width);
        };
        Bitmap.prototype.clearRect = function (x, y, width, height) {
            if (drawn.has(this)) {
                drawn.set(this, drawn.get(this).filter(mark =>
                    mark.x < x || mark.x > x + width || mark.y < y || mark.y > y + height
                ));
            }
            return clearRect.call(this, x, y, width, height);
        };
        globalThis.playtestPaint = bitmap => {
            let text = '';
            let baseline;
            for (const mark of drawn.get(bitmap) || []) {
                if (baseline !== undefined && baseline !== mark.y) text += '\n';
                text += mark.text;
                baseline = mark.y;
            }
            return text.trim();
        };
        SceneManager._scene._commandWindow.refresh();
    })()`);
}

const readDialogue = () => evaluate(`(() => {
    const scene = SceneManager._scene;
    const message = scene._messageWindow;
    if (!message?.isOpen() || !message.pause || message._waitCount > 0 || !$gameMessage.hasText()) return null;
    return {
        source: $gameMessage.allText(),
        body: playtestPaint(message.contents),
        speaker: playtestPaint(scene._nameBoxWindow?.contents)
    };
})()`);

async function openCommand(windowName, symbol, nextScene) {
    await waitFor('the native command ' + symbol, () => evaluate(`(() => {
        const window = SceneManager._scene[${JSON.stringify(windowName)}];
        if (!window?.active || !window.isOpen()) return false;
        window.selectSymbol(${JSON.stringify(symbol)});
        return window.currentSymbol() === ${JSON.stringify(symbol)};
    })()`));
    await pressEnter();
    await waitFor(nextScene, () => sceneIs(nextScene));
}

async function saveScreenshot() {
    if (!screenshot) return;
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    await writeFile(screenshot, Buffer.from(data, 'base64'));
}

try {
    await waitFor('an open debugger connection', () => socket.readyState === WebSocket.OPEN, 5000);
    await send('Page.bringToFront');
    const engine = await waitFor('an active title screen', () => evaluate(`(() => {
        if (!globalThis.SceneManager || !globalThis.Scene_Title) return null;
        const scene = SceneManager._scene;
        return scene instanceof Scene_Title && scene._commandWindow?.isOpenAndActive()
            ? Utils.RPGMAKER_NAME
            : null;
    })()`));
    await installPaintTrace();

    const titleCommands = await waitFor('title command text', commandPaint);
    if (/new\s*game/iu.test(titleCommands)) await toggle();
    await waitFor('Japanese title commands after F6', async () => /ニューゲーム/u.test(await commandPaint()));
    await toggle();
    await waitFor('English title commands after F6', async () => /new\s*game/iu.test(await commandPaint()));
    if (!offline) {
        const title = await waitFor('English title painted in RPG Maker', async () => {
            const text = await paint('SceneManager._scene._gameTitleSprite?.bitmap');
            return english(text) && text;
        });
        const replacesTitleArtwork = await evaluate(`!$dataSystem.optDrawTitle &&
            PluginManager.parameters('OnDemandTranslation').replaceTitleArtwork === 'true'`);
        if (replacesTitleArtwork) {
            assert.equal(await evaluate('SceneManager._scene._backSprite2.visible'), false);
            await toggle();
            assert.equal(await evaluate('SceneManager._scene._backSprite2.visible'), true);
            await toggle();
            assert.equal(await evaluate('SceneManager._scene._backSprite2.visible'), false);
        }
        console.log(engine + ' title: ' + title);
    }

    await openCommand('_commandWindow', 'newGame', 'Scene_Map');
    let opening;
    for (let pages = 0; pages < 12; pages++) {
        opening = await waitFor('a paused real opening dialogue page', readDialogue);
        if (japanese.test(opening.source)) break;
        await pressEnter();
    }
    assert(japanese.test(opening.source), 'Expected Japanese game data for the opening dialogue');

    if (offline) {
        assert(japanese.test(opening.body), 'Unavailable server should leave the original dialogue readable');
        await pressEnter();
        await waitFor('dialogue advancing while the server is unavailable', async () => {
            return await evaluate('$gameMessage.allText()') !== opening.source;
        });
        console.log(engine + ' offline fallback: ' + opening.body);
    } else {
        const localized = await waitFor('English opening dialogue painted natively', async () => {
            const current = await readDialogue();
            return current?.source === opening.source && english(current.body) && current;
        });
        if (engine === 'MZ') {
            await waitFor('English speaker name painted in the native name box', async () => {
                return english((await readDialogue())?.speaker ?? '');
            });
        }
        console.log(engine + ' opening dialogue: ' + localized.body.replace(/\n/gu, ' '));
        await saveScreenshot();
        if (opening.source.split('\n').length <= 2) {
            await toggle();
            await waitFor('the open message to return to Japanese', async () => {
                const current = await readDialogue();
                return current?.source === opening.source && japanese.test(current.body);
            });
            await toggle();
            await waitFor('the same open message to return to English', async () => {
                const current = await readDialogue();
                return current?.source === opening.source && english(current.body);
            });
        }
        await pressEnter();

        if (engine === 'MV') {
            const namedPage = await waitFor('the next opening page with a speaker in the message body', async () => {
                const current = await readDialogue();
                return current?.source.includes('大天使クルスエル') && english(current.body) && current;
            });
            console.log(engine + ' inline speaker and dialogue: ' + namedPage.body.replace(/\n/gu, ' '));
        }

        const itemName = engine === 'MZ' ? '王の過ち' : 'ポーション';
        await evaluate(`(() => {
            const interpreter = $gameMap._interpreter;
            if (interpreter.eventId()) $gameMap.eraseEvent(interpreter.eventId());
            interpreter.clear();
            const message = SceneManager._scene._messageWindow;
            message._textState = null;
            message.pause = false;
            message.terminateMessage();
            $gameParty.gainItem($dataItems.find(item => item?.name === ${JSON.stringify(itemName)}), 1);
        })()`);
        await waitFor('the player able to open the menu', () => evaluate('$gamePlayer.canMove() && SceneManager._scene.isMenuEnabled()'));
        await pressEscape();
        await waitFor('the Esc menu', () => sceneIs('Scene_Menu'));
        await waitFor('English commands in the native Esc menu', async () => /items?/iu.test(await commandPaint()));
        await waitFor('English party status text in the native Esc menu', async () => {
            const status = await paint('SceneManager._scene._statusWindow?.contents');
            if (!english(status)) return false;
            if (engine === 'MV') return true;
            const names = await evaluate(`Object.values(SceneManager._scene._statusWindow._additionalSprites)
                .filter(sprite => sprite instanceof Sprite_Name && sprite.visible)
                .map(sprite => playtestPaint(sprite.bitmap))`);
            return names.every(english);
        });
        await toggle();
        await waitFor('Japanese commands in the open Esc menu after F6', async () => /アイテム/u.test(await commandPaint()));
        await toggle();
        await waitFor('English commands restored in the open Esc menu', async () => /items?/iu.test(await commandPaint()));

        await openCommand('_commandWindow', 'item', 'Scene_Item');
        await waitFor('the native inventory initialized', () => evaluate('Boolean(SceneManager._scene._itemWindow)'));
        const categorySelection = await evaluate('SceneManager._scene._categoryWindow.needsSelection?.() ?? true');
        if (categorySelection) {
            await waitFor('English inventory categories', async () => /items?/iu.test(await paint('SceneManager._scene._categoryWindow?.contents')));
            await openCommand('_categoryWindow', 'item', 'Scene_Item');
        }
        await waitFor('an English translated item name in the inventory', async () => {
            const names = await paint('SceneManager._scene._itemWindow?.contents');
            return english(names) && (engine === 'MZ' ? /king/iu : /potion/iu).test(names);
        });
        if (engine === 'MZ') {
            await waitFor('English item help text in the inventory', async () => {
                const help = await paint('SceneManager._scene._helpWindow?.contents');
                return english(help) && /seal|hero|calamity/iu.test(help);
            });
        }
        await pressEscape();
        if (categorySelection) {
            await waitFor('the inventory category window after cancelling item selection', () => evaluate('SceneManager._scene._categoryWindow?.active'));
            await pressEscape();
        }
        await waitFor('the menu after closing inventory', () => sceneIs('Scene_Menu'));

        await openCommand('_commandWindow', 'options', 'Scene_Options');
        await waitFor('English labels in Options', async () => {
            const labels = await paint('SceneManager._scene._optionsWindow?.contents');
            return /dash/iu.test(labels) && /BGM.{0,4}volume/iu.test(labels);
        });
        const dash = await evaluate(`(() => {
            SceneManager._scene._optionsWindow.selectSymbol('alwaysDash');
            return ConfigManager.alwaysDash;
        })()`);
        await pressEnter();
        await waitFor('the original Always Dash option changing', async () => await evaluate('ConfigManager.alwaysDash') !== dash);
        await pressEnter();
        await waitFor('the original Always Dash option restored', async () => await evaluate('ConfigManager.alwaysDash') === dash);
        console.log(engine + ' Esc, inventory, and Options use native English text and controls');
    }

    if (choices) {
        await pressEscape();
        await waitFor('the menu after closing Options', () => sceneIs('Scene_Menu'));
        await pressEscape();
        await waitFor('the game map after closing the menu', () => sceneIs('Scene_Map'));
        await evaluate(`(() => {
            $gameMessage.setChoices(['宿に泊まる', '外に出る'], 0, -1);
            $gameMessage.setChoiceCallback(index => { globalThis.playtestChoice = index; });
        })()`);
        const readChoice = () => evaluate(`(() => {
            const scene = SceneManager._scene;
            const message = scene._messageWindow;
            const window = scene._choiceListWindow || message._choiceListWindow || message._choiceWindow;
            return window?.active && window.isOpen() ? {
                index: window.index(),
                labels: $gameMessage.choices(),
                paint: playtestPaint(window.contents)
            } : null;
        })()`);
        const choice = await waitFor('both English labels painted in the native choice list', async () => {
            const list = await readChoice();
            return list && /(?:inn|stay)/iu.test(list.paint) && /(?:outside|go out)/iu.test(list.paint) && list;
        });
        assert.deepEqual(choice.labels, ['宿に泊まる', '外に出る']);
        assert.equal(choice.index, 0, 'Translation should preserve the default choice');
        await press('ArrowDown', 40);
        await waitFor('the second choice selected', async () => (await readChoice())?.index === 1);
        await pressEnter();
        await waitFor('the second choice reaching the original callback', () => evaluate('globalThis.playtestChoice === 1'));
        console.log(engine + ' native choice labels preserve the original order and branch');

        await evaluate(`(() => {
            $gameMessage.setScroll(2, false);
            $gameMessage.add('勇者はついに故郷へ帰った。');
        })()`);
        await waitFor('English text painted in the native scrolling window', async () => {
            const scrolling = await paint('SceneManager._scene._scrollTextWindow?.contents');
            return english(scrolling) && /hero|home/iu.test(scrolling);
        });
        console.log(engine + ' native scrolling text uses English');
    }
} finally {
    socket.close();
}

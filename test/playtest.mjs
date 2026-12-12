import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";

const {
    positionals: [port],
    values: { screenshot, offline, choices, glossary, history },
} = parseArgs({
    options: {
        screenshot: { type: "string" },
        offline: { type: "boolean" },
        choices: { type: "boolean" },
        glossary: { type: "boolean" },
        history: { type: "boolean" },
    },
    allowPositionals: true,
});
assert(
    /^\d+$/u.test(port),
    "Usage: node test/playtest.mjs <debug-port> [--screenshot file.png] [--offline] [--choices] [--glossary] [--history]",
);
assert(!(offline && (choices || glossary || history)), "Run offline checks separately");

const gamePage = await waitFor("NW.js game page", async () => {
    const response = await fetch(`http://127.0.0.1:${port}/json/list`, {
        signal: AbortSignal.timeout(1000),
    }).catch(() => null);
    if (!response?.ok) return null;
    const targets = await response.json();
    return targets.find((target) => target.type === "page" && target.url.endsWith("/index.html"));
});
const debugUrl = new URL(gamePage.webSocketDebuggerUrl);
debugUrl.hostname = "127.0.0.1";
debugUrl.port = port;
const socket = new WebSocket(debugUrl);
const pending = new Map();
let nextId = 0;

socket.addEventListener("message", ({ data }) => {
    const { id, result, error } = JSON.parse(data);
    const handle = pending.get(id);
    if (!handle) return;
    pending.delete(id);
    if (error) handle.reject(new Error(error.message));
    else handle.resolve(result);
});
socket.addEventListener("close", () => {
    for (const handle of pending.values()) handle.reject(new Error("NW.js closed the debug connection"));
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
            resolve(result) {
                clearTimeout(timer);
                resolve(result);
            },
            reject(error) {
                clearTimeout(timer);
                reject(error);
            },
        });
        socket.send(JSON.stringify({ id, method, params }));
    });
}

async function evaluate(expression) {
    const evaluation = await send("Runtime.evaluate", { expression, returnByValue: true });
    if (evaluation.exceptionDetails) {
        throw new Error(
            evaluation.exceptionDetails.exception?.description || evaluation.exceptionDetails.text,
        );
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
    const event = { key, code: key, windowsVirtualKeyCode: keyCode };
    const pressed = `Boolean(Input._previousState[Input.keyMapper[${keyCode}]])`;
    await send("Input.dispatchKeyEvent", { ...event, type: "rawKeyDown" });
    if (key !== "F6") await waitFor(key + " press", () => evaluate(pressed));
    await send("Input.dispatchKeyEvent", { ...event, type: "keyUp" });
    if (key !== "F6") await waitFor(key + " release", () => evaluate("!" + pressed));
}

const japanese = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const english = (text) => /[a-z]{2,}/iu.test(text) && !japanese.test(text);
const paint = (target) => evaluate("playtestPaint(" + target + ")");
const commandPaint = () => paint("SceneManager._scene._commandWindow?.contents");
const itemPaint = () => paint("SceneManager._scene._itemWindow?.contents");
const sceneIs = (name) =>
    evaluate(`SceneManager._scene instanceof ${name} && SceneManager._scene.isActive()`);
const pressEnter = () => press("Enter", 13);
const pressEscape = () => press("Escape", 27);
const toggle = () => press("F6", 117);

async function installPaintTrace() {
    await evaluate(String.raw`(() => {
        const drawn = new WeakMap();
        const drawText = Bitmap.prototype._drawTextBody;
        const clearRect = Bitmap.prototype.clearRect;
        Bitmap.prototype._drawTextBody = function (text, x, y, width) {
            if (!drawn.has(this)) drawn.set(this, []);
            const mark = { text: String(text), x, y, color: this.textColor, fontSize: this.fontSize };
            if (this === SceneManager._scene?._messageWindow?.contents && mark.text.trim()) {
                const ink = this._context.measureText(mark.text);
                mark.fits = x + ink.actualBoundingBoxRight <= this.width &&
                    y >= ink.actualBoundingBoxAscent && y + ink.actualBoundingBoxDescent <= this.height;
            }
            drawn.get(this).push(mark);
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
        globalThis.playtestMessageInk = () =>
            drawn.get(SceneManager._scene._messageWindow.contents).filter(mark => mark.text.trim());
        globalThis.playtestHighlights = () => {
            const message = SceneManager._scene._messageWindow;
            const palette = globalThis.ColorManager || message;
            const colors = new Map([0, 2, 3].map(index => [palette.textColor(index), index]));
            const runs = [];
            for (const mark of drawn.get(message.contents) || []) {
                const color = colors.get(mark.color);
                if (!runs.length || runs.at(-1).color !== color) runs.push({ color, text: '' });
                runs.at(-1).text += mark.text;
            }
            return runs.filter(run => run.color !== 0);
        };
        SceneManager._scene._commandWindow.refresh();
    })()`);
}

const readDialogue = () =>
    evaluate(`(() => {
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
    await waitFor("the native command " + symbol, () =>
        evaluate(`(() => {
        const window = SceneManager._scene[${JSON.stringify(windowName)}];
        if (!SceneManager._scene.isActive() || !window?.active || !window.isOpen()) return false;
        window.selectSymbol(${JSON.stringify(symbol)});
        return window.currentSymbol() === ${JSON.stringify(symbol)};
    })()`),
    );
    await pressEnter();
    await waitFor(nextScene, () => sceneIs(nextScene));
}

async function saveScreenshot() {
    if (!screenshot) return;
    const { data } = await send("Page.captureScreenshot", { format: "png" });
    await writeFile(screenshot, Buffer.from(data, "base64"));
}

async function traceTranslations() {
    await evaluate(`(() => {
        globalThis.playtestTranslationRequests = [];
        for (const protocol of ['http', 'https']) {
            const client = require(protocol);
            const original = client.request;
            client.request = function (...args) {
                const request = original.apply(this, args);
                const end = request.end;
                request.end = function (data, ...rest) {
                    if (typeof data === 'string') {
                        try {
                            const payload = JSON.parse(data);
                            if (payload.chat_template_kwargs) playtestTranslationRequests.push(payload);
                        } catch (_) {}
                    }
                    return end.call(this, data, ...rest);
                };
                return request;
            };
        }
    })()`);
}

function translationRequests(source) {
    return evaluate(
        "playtestTranslationRequests.filter(request => request.messages[0].content === " +
            JSON.stringify(source) +
            ")",
    );
}

async function glossaryFixture(itemName) {
    const path = join(await evaluate("process.cwd()"), "GLOSSARY.md");
    const original = await readFile(path, "utf8");
    const context = original.match(/^## Context[ \t]*\r?\n([\s\S]*?)^## Terms\b/mu)?.[1].trim();
    assert(context, "Generated glossary has a game context");
    const lines = original.split("\n");
    const row = lines.findIndex((line) => line.startsWith("|") && line.split("|")[1].trim() === itemName);
    assert(row >= 0, "Generated glossary contains " + itemName);
    const cells = lines[row].split("|");
    const translation = cells[2]?.trim();
    assert(translation, "Generated glossary has a translation for " + itemName);
    const revised = "Moonlit Test Relic";
    cells[2] = " " + revised + " ";
    lines[row] = cells.join("|");
    const sentence = "これは" + itemName + "です。";
    return { path, original, modified: lines.join("\n"), context, itemName, sentence, translation, revised };
}

async function checkGlossaryDialogue(fixture, expectedTranslation, requestIndex) {
    await evaluate("$gameMessage.add(" + JSON.stringify(fixture.sentence) + ")");
    const args = await waitFor("native dialogue request with glossary context", async () => {
        return (await translationRequests(fixture.sentence))[requestIndex]?.chat_template_kwargs;
    });
    assert.equal(args.context, fixture.context, "Dialogue request includes the game context");
    assert.deepEqual(args.glossary, [{ source: fixture.itemName, target: expectedTranslation }]);
    await waitFor("English native glossary dialogue", async () => {
        const current = await readDialogue();
        return current?.source === fixture.sentence && english(current.body);
    });
    await pressEnter();
    await waitFor("the native glossary dialogue to advance", () => evaluate("!$gameMessage.hasText()"));
}

async function playDialogueEvent(pages, { effects = false } = {}) {
    const commands = pages.flatMap((page) => [
        { code: 101, indent: 0, parameters: ["", 0, 0, 2, ""] },
        { code: 401, indent: 0, parameters: [page] },
    ]);
    if (effects) {
        commands.splice(
            2,
            0,
            { code: 225, indent: 0, parameters: [1, 1, 1, false] },
            { code: 230, indent: 0, parameters: [2] },
            { code: 234, indent: 0, parameters: [100, [0, 0, 0, 0], 1, false] },
            { code: 232, indent: 0, parameters: [100, 0, 0, 0, 0, 0, 100, 100, 255, 0, 1, false] },
        );
    }
    commands.push({ code: 0, indent: 0, parameters: [] });
    await evaluate("$gameMap._interpreter.setup(" + JSON.stringify(commands) + ", 0)");
    const rendered = [];
    for (const source of pages) {
        rendered.push(
            await waitFor("English native dialogue page", async () => {
                const current = await readDialogue();
                return current?.source === source && english(current.body) && current.body;
            }),
        );
        if (effects && rendered.length === 1) {
            await waitFor(
                "prefetch across a shake, wait and picture changes before advancing",
                async () => (await translationRequests(pages[1])).length,
            );
            assert.equal(await evaluate("$gameMessage.allText()"), source);
            assert.deepEqual(await translationRequests(pages[2]), [], "Prefetch stops at the next page");
        }
        await pressEnter();
    }
    await waitFor("the dialogue event to finish", () =>
        evaluate("!$gameMap._interpreter.isRunning() && !$gameMessage.hasText()"),
    );
    return rendered;
}

async function checkLargeDialogue() {
    const source = "\\{\\{どのファイルにセーブしますか？";
    await evaluate("$gameMessage.add(" + JSON.stringify(source) + ")");
    const page = await waitFor("enlarged dialogue", readDialogue);
    assert.equal(page.source, source);
    assert.equal(page.body.replace(/\s+/gu, " "), "Which file would you like to save to?");
    const size = await evaluate(
        "($gameSystem.mainFontSize?.() ?? SceneManager._scene._messageWindow.standardFontSize()) + 24",
    );
    const ink = await evaluate("playtestMessageInk()");
    assert(new Set(ink.map((mark) => mark.y)).size > 1, "Enlarged text wraps onto another line");
    assert(
        ink.every((mark) => mark.fontSize === size),
        "Both font increases survive wrapping",
    );
    assert.deepEqual(
        ink.filter((mark) => !mark.fits),
        [],
        "Enlarged text fits inside the message bitmap",
    );
    await pressEnter();
    await waitFor("the enlarged page to advance", () => evaluate("!$gameMessage.hasText()"));
}

async function checkColoredDialogue() {
    const source = String.raw`この\C[2]赤い鍵\C[0]を使えば、\C[3]北の扉\C[0]が開きます。`;
    const start = await evaluate("playtestTranslationRequests.length");
    await evaluate("$gameMessage.add(" + JSON.stringify(source) + ")");
    const page = await waitFor("English dialogue with two highlights", async () => {
        const current = await readDialogue();
        return current && english(current.body) && current;
    });
    assert.equal(page.source, source);
    assert.doesNotMatch(page.body, /[<>\\]/u);
    assert.deepEqual(
        await evaluate(`playtestTranslationRequests.slice(${start}).map(r => r.messages[0].content)`),
        ["この<c0>赤い鍵</c0>を使えば、<c1>北の扉</c1>が開きます。"],
    );
    const highlights = await evaluate("playtestHighlights()");
    assert.deepEqual(
        highlights.map((run) => run.color),
        [2, 3],
    );
    assert.match(highlights[0].text, /key/iu);
    assert.match(highlights[1].text, /north|door|gate/iu);
    console.log("Colored dialogue: " + page.body);
    await pressEnter();
    await waitFor("the colored page to advance", () => evaluate("!$gameMessage.hasText()"));
}

async function checkDialogueHistory() {
    const older = "北門の時計が止まっていた。";
    const introduction = "ミナから連絡があったよ。彼女は私たちより先に宿へ行くって。";
    const next = "彼女は着いたら部屋で待っているそうだ。";
    const current = "もう着いたみたい。部屋で待ってるって。";
    const withHistory = await playDialogueEvent([older, introduction, next, current], {
        effects: true,
    });
    assert.equal((await translationRequests(introduction)).length, 1, "Display reuses the prefetched page");
    const [first] = await translationRequests(current);
    assert(first.chat_template_kwargs.context.includes(introduction));
    assert(first.chat_template_kwargs.context.includes(next));
    assert(!first.chat_template_kwargs.context.includes(older));
    assert.equal(first.messages.length, 1, "History uses source text as context");

    const [fresh] = await playDialogueEvent([current]);
    const requests = await translationRequests(current);
    assert.equal(
        requests.length,
        2,
        "Prefetch and display share a key, while a fresh event gets its own request",
    );
    assert(!requests[1].chat_template_kwargs.context?.includes(introduction));
    assert(!requests[1].chat_template_kwargs.context?.includes(next));
    console.log("Same-event history: " + withHistory.at(-1) + "\nFresh event: " + fresh);
}

let fixture;
let restoreGlossary = false;
try {
    await waitFor("an open debugger connection", () => socket.readyState === WebSocket.OPEN, 5000);
    await send("Page.bringToFront");
    const engine = await waitFor("an active title screen", () =>
        evaluate(`(() => {
        if (!globalThis.SceneManager || !globalThis.Scene_Title) return null;
        const scene = SceneManager._scene;
        return scene instanceof Scene_Title && scene._commandWindow?.isOpenAndActive()
            ? Utils.RPGMAKER_NAME
            : null;
    })()`),
    );
    await installPaintTrace();
    if (glossary || history || choices) await traceTranslations();

    const titleCommands = await waitFor("title command text", commandPaint);
    if (/new\s*game/iu.test(titleCommands)) await toggle();
    await waitFor("Japanese title commands after F6", async () => /ニューゲーム/u.test(await commandPaint()));
    await toggle();
    await waitFor("English title commands after F6", async () => /new\s*game/iu.test(await commandPaint()));
    if (!offline) {
        const title = await waitFor("English title painted in RPG Maker", async () => {
            const text = await paint("SceneManager._scene._gameTitleSprite?.bitmap");
            return english(text) && text;
        });
        const replacesTitleArtwork = await evaluate(`!$dataSystem.optDrawTitle &&
            PluginManager.parameters('misha').replaceTitleArtwork === 'true'`);
        if (replacesTitleArtwork) {
            assert.equal(await evaluate("SceneManager._scene._backSprite2.visible"), false);
            await toggle();
            assert.equal(await evaluate("SceneManager._scene._backSprite2.visible"), true);
            await toggle();
            assert.equal(await evaluate("SceneManager._scene._backSprite2.visible"), false);
        }
        console.log(engine + " title: " + title);
    }

    await openCommand("_commandWindow", "newGame", "Scene_Map");
    let opening;
    for (let pages = 0; pages < 12; pages++) {
        opening = await waitFor("a paused real opening dialogue page", readDialogue);
        if (japanese.test(opening.source)) break;
        await pressEnter();
    }
    assert(japanese.test(opening.source), "Expected Japanese game data for the opening dialogue");

    if (offline) {
        assert(japanese.test(opening.body), "Unavailable server should leave the original dialogue readable");
        await pressEnter();
        await waitFor("dialogue advancing while the server is unavailable", async () => {
            return (await evaluate("$gameMessage.allText()")) !== opening.source;
        });
        console.log(engine + " offline fallback: " + opening.body);
    } else {
        const localized = await waitFor("English opening dialogue painted natively", async () => {
            const current = await readDialogue();
            return current?.source === opening.source && english(current.body) && current;
        });
        if (engine === "MZ") {
            await waitFor("English speaker name painted in the native name box", async () => {
                return english((await readDialogue())?.speaker ?? "");
            });
        }
        console.log(engine + " opening dialogue: " + localized.body.replace(/\n/gu, " "));
        await saveScreenshot();
        if (opening.source.split("\n").length <= 2) {
            await toggle();
            await waitFor("the open message to return to Japanese", async () => {
                const current = await readDialogue();
                return current?.source === opening.source && japanese.test(current.body);
            });
            await toggle();
            await waitFor("the same open message to return to English", async () => {
                const current = await readDialogue();
                return current?.source === opening.source && english(current.body);
            });
        }
        await pressEnter();

        if (engine === "MV") {
            const namedPage = await waitFor(
                "the next opening page with a speaker in the message body",
                async () => {
                    const current = await readDialogue();
                    return current?.source.includes("大天使クルスエル") && english(current.body) && current;
                },
            );
            if (glossary) {
                const speaker = "大天使クルスエル";
                const { translation } = await glossaryFixture(speaker);
                assert(namedPage.body.includes("【" + translation + "】"));
                assert.deepEqual(await translationRequests(speaker), [], "Inline speaker uses the glossary");
                const body = namedPage.source.split("\n").slice(1).join("\n").trim();
                const [request] = await translationRequests(body);
                assert(request.chat_template_kwargs.context.includes("Speaker: " + speaker));
            }
            console.log(engine + " inline speaker and dialogue: " + namedPage.body.replace(/\n/gu, " "));
        }

        const itemName = engine === "MZ" ? "王の過ち" : "ポーション";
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
        if (glossary) {
            fixture = await glossaryFixture(itemName);
            await checkGlossaryDialogue(fixture, fixture.translation, 0);
        }
        await waitFor("the player able to open the menu", () =>
            evaluate("$gamePlayer.canMove() && SceneManager._scene.isMenuEnabled()"),
        );
        await pressEscape();
        await waitFor("the Esc menu", () => sceneIs("Scene_Menu"));
        await waitFor("English commands in the native Esc menu", async () =>
            /items?/iu.test(await commandPaint()),
        );
        await waitFor("English party status text in the native Esc menu", async () => {
            const status = await paint("SceneManager._scene._statusWindow?.contents");
            if (!english(status)) return false;
            if (engine === "MV") return true;
            const names = await evaluate(`Object.values(SceneManager._scene._statusWindow._additionalSprites)
                .filter(sprite => sprite instanceof Sprite_Name && sprite.visible)
                .map(sprite => playtestPaint(sprite.bitmap))`);
            return names.every(english);
        });
        await toggle();
        await waitFor("Japanese commands in the open Esc menu after F6", async () =>
            /アイテム/u.test(await commandPaint()),
        );
        await toggle();
        await waitFor("English commands restored in the open Esc menu", async () =>
            /items?/iu.test(await commandPaint()),
        );

        await openCommand("_commandWindow", "item", "Scene_Item");
        await waitFor("the native inventory initialized", () =>
            evaluate("Boolean(SceneManager._scene._itemWindow)"),
        );
        const categorySelection = await evaluate(
            "SceneManager._scene._categoryWindow.needsSelection?.() ?? true",
        );
        if (categorySelection) {
            await waitFor("English inventory categories", async () =>
                /items?/iu.test(await paint("SceneManager._scene._categoryWindow?.contents")),
            );
            await openCommand("_categoryWindow", "item", "Scene_Item");
            await waitFor("item selection", () => evaluate("SceneManager._scene._itemWindow.active"));
        }
        await waitFor("an English translated item name in the inventory", async () => {
            const names = await itemPaint();
            if (fixture) return names.includes(fixture.translation);
            return english(names) && (engine === "MZ" ? /king/iu : /potion/iu).test(names);
        });
        if (fixture) {
            await toggle();
            await waitFor("the original name in the native inventory after F6", async () =>
                (await itemPaint()).includes(itemName),
            );
            restoreGlossary = true;
            await writeFile(fixture.path, fixture.modified);
            await toggle();
            await waitFor("the edited glossary name in the open native inventory", async () => {
                return (await itemPaint()).includes(fixture.revised);
            });
        }
        if (engine === "MZ") {
            await waitFor("English item help text in the inventory", async () => {
                const help = await paint("SceneManager._scene._helpWindow?.contents");
                return english(help) && /seal|hero|calamity/iu.test(help);
            });
        }
        await pressEscape();
        if (categorySelection) {
            await waitFor("the inventory category window after cancelling item selection", () =>
                evaluate("SceneManager._scene._categoryWindow?.active"),
            );
            await pressEscape();
        }
        await waitFor("the menu after closing inventory", () => sceneIs("Scene_Menu"));

        await openCommand("_commandWindow", "options", "Scene_Options");
        await waitFor("English labels in Options", async () => {
            const labels = await paint("SceneManager._scene._optionsWindow?.contents");
            return /dash/iu.test(labels) && /BGM.{0,4}volume/iu.test(labels);
        });
        const dash = await evaluate(`(() => {
            SceneManager._scene._optionsWindow.selectSymbol('alwaysDash');
            return ConfigManager.alwaysDash;
        })()`);
        await pressEnter();
        await waitFor(
            "the original Always Dash option changing",
            async () => (await evaluate("ConfigManager.alwaysDash")) !== dash,
        );
        await pressEnter();
        await waitFor(
            "the original Always Dash option restored",
            async () => (await evaluate("ConfigManager.alwaysDash")) === dash,
        );
        console.log(engine + " Esc, inventory, and Options use native English text and controls");
    }

    if (choices || fixture || history) {
        await pressEscape();
        await waitFor("the menu after closing Options", () => sceneIs("Scene_Menu"));
        await pressEscape();
        await waitFor("the game map after closing the menu", () => sceneIs("Scene_Map"));
    }
    if (fixture) {
        await checkGlossaryDialogue(fixture, fixture.revised, 1);
        console.log("Generated glossary paints in the inventory and reloads for the same native dialogue");
    }
    if (history) {
        await checkDialogueHistory();
        await checkColoredDialogue();
        await checkLargeDialogue();
    }

    if (choices) {
        await evaluate(`(() => {
            $gameMessage.setChoices(['宿に泊まる', '外に出る'], 0, -1);
            $gameMessage.setChoiceCallback(index => { globalThis.playtestChoice = index; });
        })()`);
        const readChoice = () =>
            evaluate(`(() => {
            const scene = SceneManager._scene;
            const message = scene._messageWindow;
            const window = scene._choiceListWindow || message._choiceListWindow || message._choiceWindow;
            return window?.active && window.isOpen() ? {
                index: window.index(),
                labels: $gameMessage.choices(),
                paint: playtestPaint(window.contents)
            } : null;
        })()`);
        const choice = await waitFor("both English labels painted in the native choice list", async () => {
            const list = await readChoice();
            return (
                list && /(?:inn|stay)/iu.test(list.paint) && /(?:outside|go out)/iu.test(list.paint) && list
            );
        });
        assert.deepEqual(choice.labels, ["宿に泊まる", "外に出る"]);
        assert.equal(choice.index, 0, "Translation should preserve the default choice");
        await press("ArrowDown", 40);
        await waitFor("the second choice selected", async () => (await readChoice())?.index === 1);
        await pressEnter();
        await waitFor("the second choice reaching the original callback", () =>
            evaluate("globalThis.playtestChoice === 1"),
        );
        console.log(engine + " native choice labels preserve the original order and branch");

        const questions = ["電話をどうしますか？", "赤い糸をどうしますか？"];
        for (const question of questions) {
            await evaluate(`(() => {
                globalThis.playtestChoice = null;
                $gameMessage.add(${JSON.stringify("\\C[2]" + question + "\\C[0]")});
                $gameMessage.setChoices(['切る'], 0, -1);
                $gameMessage.setChoiceCallback(index => { globalThis.playtestChoice = index; });
            })()`);
            const answer = await waitFor("an English choice for " + question, async () => {
                const list = await readChoice();
                return list && english(list.paint) && list;
            });
            assert.deepEqual(answer.labels, ["切る"]);
            console.log(engine + " " + question + " 切る → " + answer.paint);
            await pressEnter();
            await waitFor("the contextual choice callback", () =>
                evaluate("globalThis.playtestChoice === 0"),
            );
        }
        const requests = await translationRequests("切る");
        assert.deepEqual(
            requests.map((request) => request.chat_template_kwargs.context.split("\n").at(-1)),
            questions.map((question) => "Question: " + question),
            "Prefetch, measurement and drawing share one request per question",
        );

        await evaluate(`(() => {
            $gameMessage.setScroll(2, false);
            $gameMessage.add('勇者はついに故郷へ帰った。');
        })()`);
        await waitFor("English text painted in the native scrolling window", async () => {
            const scrolling = await paint("SceneManager._scene._scrollTextWindow?.contents");
            return english(scrolling) && /hero|home/iu.test(scrolling);
        });
        console.log(engine + " native scrolling text uses English");
    }
} finally {
    try {
        if (restoreGlossary) await writeFile(fixture.path, fixture.original);
    } finally {
        socket.close();
    }
}

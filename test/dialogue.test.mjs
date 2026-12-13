import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";

const plugin = readFileSync("src/misha.js", "utf8");
const glossary = "## Context\n\n## Terms\n|Source|Translation|\n|---|---|\n|ミカ|Mika|";

async function display(
    source,
    reply,
    { menuSize = 0, visits = [0], width = 800, boxWidth, inspect, createUi, actors, party, lateHeight } = {},
) {
    const requests = [];
    const http = {
        request(url, options, respond) {
            const request = new EventEmitter();
            request.end = (data) => {
                const phrase = JSON.parse(data).messages[0].content;
                requests.push(phrase);
                const content = { 赤: "Red", と: "and", 青: "Blue" }[phrase] ?? reply;
                const response = new PassThrough();
                response.statusCode = 200;
                respond(response);
                response.end(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content } }] }));
                request.emit("close");
            };
            return request;
        },
    };
    class Game_Message {
        _texts = [source];
        allText() {
            return this._texts.join("\n");
        }
        choices() {
            return [];
        }
    }
    const $gameMessage = new Game_Message();
    class Window_Message {
        contents = { fontSize: 12 };
        padding = 12;
        startMessage() {
            assert.equal(this.contents.fontSize, 12);
            this.displayed = $gameMessage.allText();
        }
        startWait() {}
        isEndOfText(state) {
            return state.index >= state.text.length;
        }
        needsNewPage(state) {
            return !this.isEndOfText(state) && state.y + state.height > this.contents.height;
        }
        resetFontSettings() {}
        makeFontBigger() {
            this.contents.fontSize += 12;
        }
        makeFontSmaller() {
            this.contents.fontSize -= 12;
        }
        newLineX() {
            return 0;
        }
        contentsWidth() {
            return width;
        }
        convertEscapeCharacters(text) {
            return text.replaceAll("\\", "\x1b");
        }
        textWidth(text) {
            return text.length * this.contents.fontSize;
        }
    }
    const modules = { http, path: { join }, fs: { readFileSync: () => glossary } };
    let now = 0;
    class Window_Base {
        constructor() {
            this.createContents();
        }
        createContents() {
            this.contents = { drawText: (text) => this.rows?.push(text) };
        }
        drawText(text) {
            this.contents.drawText(text);
        }
        drawTextEx(text) {
            for (const char of text) this.contents.drawText(char);
        }
        textWidth(text) {
            return text.length;
        }
    }
    const ui = createUi?.(Window_Base);
    const scene = { children: [] };
    const timers = new Set();
    runInNewContext(plugin, {
        $gameSystem: { mainFontSize: () => 12 },
        $gameActors: actors,
        $gameParty: party,
        $gameMessage,
        Game_Message,
        Window_Message,
        Window_Base,
        Window_ChoiceList: class {},
        Window_Help: ui?.Help ?? class {},
        Window_ScrollText: class {},
        Window_NameEdit: class {},
        Window_NameInput: class {},
        Game_Interpreter: class {},
        ImageManager: {},
        Graphics: { boxWidth },
        Utils: { RPGMAKER_NAME: "MZ" },
        Scene_Title: class {},
        SceneManager: { _scene: scene },
        window: { addEventListener() {}, ...ui },
        PluginManager: {
            parameters: (name) =>
                name === "NRP_MessageWindow" && boxWidth ? { WindowWidth: "Graphics.boxWidth" } : {},
        },
        process: { cwd: () => "/game" },
        require: (name) => modules[name],
        URL,
        Buffer,
        AbortController,
        Date: { now: () => now },
        queueMicrotask,
        clearTimeout: (callback) => timers.delete(callback),
        setTimeout(callback) {
            timers.add(callback);
            return callback;
        },
    });
    if (ui) {
        ui.show(scene);
        await setImmediate();
        for (const callback of timers) callback();
        return { requests, rows: scene.children.map((child) => child.rows) };
    }
    const menu = new Window_Base();
    for (let i = 0; i < menuSize; i++) menu.drawText("メニュー" + i);
    if (menuSize) await Promise.resolve();
    const window = new Window_Message();
    if (lateHeight) {
        scene._messageWindow = window;
        window.isOpen = () => true;
        window.pause = true;
        window.lineHeight = () => 20;
        window.contentsHeight = () => lateHeight + 24;
        window.innerHeight = lateHeight;
        window.maxFontSizeInLine = (line) => {
            if (line.includes("\x1b{")) window.makeFontBigger();
            return window.contents.fontSize;
        };
        window.resetFontSettings = () => {
            window.contents.fontSize = 12;
        };
        window.contents.clearRect = () => {
            window.displayed = "";
        };
        window.contents.drawText = (char) => {
            window.displayed += char;
        };
        window.startMessage();
        now = 2501;
        window.startMessage();
        assert.equal(window.displayed, source);
        await setImmediate();
        for (const callback of timers) callback();
        return { requests, displayed: window.displayed };
    }
    for (now of visits) {
        $gameMessage._texts = [source];
        window.displayed = undefined;
        for (let frame = 0; frame < 3 && !window.displayed; frame++) {
            window.startMessage();
            await setImmediate();
        }
        assert.equal($gameMessage.allText(), source);
    }
    inspect?.(window);
    return { requests, displayed: window.displayed };
}

const colors = String.raw`\c[2]赤\C[0]と\C[4]青\c[0]`;
const tagged = "<c0>赤</c0>と<c1>青</c1>";

test("first message fits the UI box before the game resizes its window", async () => {
    const { displayed } = await display("赤青", "First second", { width: 200, boxWidth: 128 });
    assert.equal(displayed, "First\nsecond");
});

test("translated dialogue turns the page before a line falls into window padding", async () => {
    await display("赤青", "First second third", {
        width: 104,
        inspect(window) {
            window.innerHeight = 88;
            window.contents.height = 112;
            const text = window.displayed;
            assert.equal(text, "First\nsecond\nthird");
            assert.equal(window.needsNewPage({ text, index: 6, y: 36, height: 36 }), false);
            assert.equal(window.needsNewPage({ text, index: 13, y: 72, height: 36 }), true);
            assert.equal(window.needsNewPage({ text, index: text.length, y: 72, height: 36 }), false);
        },
    });
});

test("wrapping tracks the active font and keeps commands intact", async () => {
    for (const code of ["\\{", "\\FS[24]"]) {
        const { displayed } = await display(code + "赤青", "Red blue", { width: 104 });
        assert.equal(displayed, code + "Red\nblue");
    }
    const { displayed } = await display("\\{赤青", "Blueberry", { width: 104 });
    assert.equal(displayed, "\\{Blue\nberr\ny");
    const mixed = await display("\\{赤\\}青", "", { width: 124 });
    assert.equal(mixed.displayed, "\\{Red\\}Blue");
    const icon = await display("\\I[1]赤青", "Red blue", { width: 124 });
    assert.equal(icon.displayed, "\\I[1]Red\nblue");
});

test("English continuations reflow without joining speakers, pauses or paragraphs", async () => {
    const header = "\\>【\\c[1]ミカ\\c[0]】\\<\n";
    const reply = "This is\nwhere the legend\r\nslumbers...\nwait!\nStay here.\n\njust a moment.";
    const { displayed } = await display(header + "ここが\n伝説の眠る場所……", reply);
    assert.equal(
        displayed,
        "\\>【\\c[1]Mika\\c[0]】\\<\nThis is where the legend slumbers...\nwait!\nStay here.\n\njust a moment.",
    );
});

test("visible dialogue goes next when 256 menu labels include one active request", async () => {
    const { displayed, requests } = await display("赤", "Menu", { menuSize: 256 });
    assert.deepEqual(requests.slice(0, 2), ["メニュー0", "赤"]);
    assert.equal(requests.length, 256);
    assert.equal(displayed, "Red");
});

test("a malformed translation still uses cached pieces on a later visit", async () => {
    assert.deepEqual(await display(colors, "Red and Blue", { visits: [0, 10001] }), {
        requests: [tagged, "赤", "と", "青"],
        displayed: String.raw`\c[2]Red\C[0]and\C[4]Blue\c[0]`,
    });
});

test("an incomplete response still allows a whole-sentence retry", async () => {
    const { requests } = await display(colors, undefined, { visits: [0, 10001] });
    assert.deepEqual(requests, [tagged, "赤", "と", "青", tagged]);
});

test("paired color spans use one request and restore exact codes", async () => {
    assert.deepEqual(await display(colors, "<c0>Red</c0> and <c1>Blue</c1>"), {
        requests: [tagged],
        displayed: String.raw`\c[2]Red\C[0] and \C[4]Blue\c[0]`,
    });
});

test("font emphasis stays inside the sentence and follows the translated words", async () => {
    const source = String.raw`この花は\{赤\}なんです。`;
    assert.deepEqual(await display(source, "This flower is <c0>red</c0>."), {
        requests: ["この花は<c0>赤</c0>なんです。"],
        displayed: String.raw`This flower is \{red\}.`,
    });
});

test("a glossary speaker keeps its own color outside the sentence", async () => {
    const header = "\\>【\\c[1]ミカ\\c[0]】\\<\n";
    assert.deepEqual(await display(header + colors, "<c0>Red</c0> and <c1>Blue</c1>"), {
        requests: [tagged],
        displayed: "\\>【\\c[1]Mika\\c[0]】\\<\n\\c[2]Red\\C[0] and \\C[4]Blue\\c[0]",
    });
});

for (const reply of [
    "Red and Blue",
    "<c0>Red</c0> and <c0>Blue</c0>",
    "<c0>Red</c1> and <c1>Blue</c1>",
    "<c1>Blue</c1> and <c0>Red</c0>",
    "<c0>Red</c0> and <c1>Blue</c1><c2>extra</c2>",
    "<c0>Red</c0> and <c1>Blue</c1>\\!",
]) {
    test("fallback preserves original colors for " + reply, async () => {
        assert.deepEqual(await display(colors, reply), {
            requests: [tagged, "赤", "と", "青"],
            displayed: String.raw`\c[2]Red\C[0]and\C[4]Blue\c[0]`,
        });
    });
}

test("waits and variables stay outside translation requests", async () => {
    assert.deepEqual(await display(String.raw`赤\.と\V[2]青`), {
        requests: ["赤", "と", "青"],
        displayed: String.raw`Red\.and\V[2]Blue`,
    });
});

test("Janken tooltips and deck details translate a description before measuring and drawing rows", async () => {
    const source = "攻撃力が上がり、\n守りが下がる。";
    function createUi(Base) {
        class Tooltip extends Base {
            normalizedLines(text) {
                return text.split("\n");
            }
            wrapLine(line, width) {
                for (let i = 2; i <= line.length; ++i) {
                    if (this.textWidth(line.slice(0, i)) > width)
                        return [line.slice(0, i - 1), ...this.wrapLine(line.slice(i - 1), width)];
                }
                return [line];
            }
            refresh() {
                this.rows = [];
                for (const line of this.normalizedLines("ミカ\n【説明】\n" + source)) {
                    for (const row of this.wrapLine(line, 14)) this.drawText(row);
                }
            }
        }
        class Detail extends Base {
            innerWidth = 14;
            descriptionLines(text) {
                return text.split("\n");
            }
            refresh() {
                this.rows = [];
                for (const row of this.descriptionLines(source)) this.drawText(row);
            }
        }
        return {
            show(scene) {
                this.JankenBattleDeckSelectUI.setupOnScene(scene);
                scene.children.push(new Tooltip());
                for (const child of scene.children) child.refresh();
            },
            Window_JankenStatusTooltip: Tooltip,
            JankenBattleDeckSelectUI: {
                setupOnScene(scene) {
                    this._layer = { _detailWindow: new Detail() };
                    scene.children.push(this._layer._detailWindow);
                    return true;
                },
            },
        };
    }
    const { requests, rows } = await display(source, "Gain attack and lose defense.", { createUi });
    assert.deepEqual(requests, [source]);
    assert.deepEqual(rows, [
        ["Gain attack", "and lose", "defense."],
        ["Mika", "【Description】", "Gain attack", "and lose", "defense."],
    ]);
});

test("Janken support windows translate direct bitmap draws and repaint the list after scrolling", async () => {
    const profile = "攻撃力が上がる。";
    let list;
    function createUi(Base) {
        class SupportWindow extends Base {
            constructor(...labels) {
                super();
                this.labels = labels;
            }
            refresh() {
                this.rows = [];
                for (const label of this.labels) this.contents.drawText(label);
            }
        }
        class SupportList extends SupportWindow {
            refresh() {
                this.createContents();
                this.drawAllItems();
            }
            drawAllItems() {
                super.refresh();
            }
        }
        return {
            show(scene) {
                this.JankenBattleSupportSelectUI.setupOnScene(scene);
                this.JankenBattleSupportHudUI.create(scene);
                for (const child of scene.children) child.refresh();
                list = this.JankenBattleSupportSelectUI._layer._listWindow;
            },
            JankenBattleSupportSelectUI: {
                setupOnScene(scene) {
                    this._layer = {
                        _titleWindow: new SupportWindow("赤"),
                        _currentWindow: new SupportWindow("青"),
                        _listWindow: new SupportList("ミカ", profile, "設定中", "？？？"),
                    };
                    scene.children.push(...Object.values(this._layer));
                    return true;
                },
            },
            JankenBattleSupportHudUI: {
                create(scene) {
                    scene._jankenSupportHud = new SupportWindow("ミカ");
                    scene.children.push(scene._jankenSupportHud);
                },
            },
        };
    }
    const { rows } = await display(profile, "Raises attack.", { createUi });
    const entry = ["Mika", "Raises attack.", "Selected", "？？？"];
    assert.deepEqual(rows, [["Red"], ["Blue"], entry, ["Mika"]]);
    list.drawAllItems();
    assert.deepEqual(list.rows, entry);
});

test("custom windows translate direct draws after bitmap replacement and keep rich text intact", async () => {
    const label = "赤";
    const phrase = "青い鳥の歌";
    function createUi(Base) {
        class Panel extends Base {
            refresh() {
                this.createContents();
                this.rows = [];
                this.contents.drawText(label);
                this.drawTextEx(phrase);
            }
        }
        return {
            show(scene) {
                const panel = new Panel();
                scene.children.push(panel);
                panel.refresh();
            },
        };
    }
    const { requests, rows } = await display(label, "Bluebird", { createUi });
    assert.deepEqual(requests, [label, phrase]);
    assert.equal(rows[0].join(""), "RedBluebird");
});

test("emphasis to the end of a message can move with the translated verb", async () => {
    assert.deepEqual(await display("「行くと、\\{誓う！」", '"I <c0>swear</c0> to go!"'), {
        requests: ["「行くと、<c0>誓う</c0>！」"],
        displayed: '"I \\{swear\\} to go!"',
    });
});

test("a trailing color does not split the earlier highlighted sentence", async () => {
    assert.deepEqual(
        await display("\\C[2]鍵\\C[0]を得た。\n\\c[8]（追加）", "Got the <c0>key</c0>.\n<c1>(Added)</c1>"),
        {
            requests: ["<c0>鍵</c0>を得た。\n<c1>（追加）</c1>"],
            displayed: "Got the \\C[2]key\\C[0].\n\\c[8](Added)",
        },
    );
});

test("repair a transposed color reset only inside a color span", async () => {
    assert.deepEqual(await display("この\\c[2]鍵c\\[0]です。", "This is the <c0>key</c0>."), {
        requests: ["この<c0>鍵</c0>です。"],
        displayed: "This is the \\c[2]key\\c[0].",
    });
});

test("actor and party names use the current game values inside the sentence", async () => {
    const actors = { actor: (id) => (id === 1 ? { name: () => "ミカ" } : null) };
    const party = { members: () => [{ name: () => "レイ" }] };
    assert.deepEqual(await display("\\N[1]ちゃん、\\P[1]です。", "Mika, this is Rei.", { actors, party }), {
        requests: ["ミカちゃん、レイです。"],
        displayed: "Mika, this is Rei.",
    });
});

test("letter-by-letter reveals translate whole words and retain every short wait", async () => {
    assert.deepEqual(await display("\\C[4]\\.勇\\.者\\C[0]\\.\\.お\\.し\\.ま\\.い", "Hero"), {
        requests: ["勇者", "おしまい"],
        displayed: "\\C[4]\\.He\\.ro\\C[0]\\.\\.H\\.e\\.r\\.o",
    });
});

test("a long pause stays between clauses and a failed translation keeps native timing", async () => {
    assert.deepEqual(await display("赤\n\\|青"), {
        requests: ["赤", "青"],
        displayed: "Red\n\\|Blue",
    });
    const source = "\\.お\\.し\\.ま\\.い";
    assert.deepEqual(await display(source), { requests: ["おしまい"], displayed: source });
});

test("late dialogue preserves enlarged text without replaying waits or erasing a longer page", async () => {
    const source = "\\{赤\\.";
    const fits = await display(source, "", { lateHeight: 32 });
    assert.equal(fits.displayed, "\\{Red");
    const overflow = await display(source, "", { lateHeight: 31 });
    assert.equal(overflow.displayed, source);
});

test("help translates a description together and reflows it into its visible rows", async () => {
    const source = "火と氷の\n耐性が上がる。";
    function createUi(Base) {
        class Help extends Base {
            constructor(text) {
                super();
                this.text = text;
            }
            resetFontSettings() {}
            lineHeight() {
                return 36;
            }
            refresh() {
                this.rows = [];
                this.contents.height = 72;
                this.drawTextEx(this.text, 0, 0, 13);
            }
        }
        return {
            Help,
            show(scene) {
                for (const text of [source, "ミカ", "\\I[1]ミカ"]) {
                    const help = new Help(text);
                    scene.children.push(help);
                    help.refresh();
                }
            },
        };
    }
    const { requests, rows } = await display(source, "Resist\nfire and ice damage.", { createUi });
    assert.deepEqual(requests, [source]);
    assert.deepEqual(rows[0], ["Resist fire", "and ice damage."]);
    assert.equal(rows[1].join(""), "Mika");
    assert.equal(rows[2].join(""), "\\I[1]Mika");
});

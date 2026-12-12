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

async function display(source, reply, { menuSize = 0, visits = [0], width = 800 } = {}) {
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
        startMessage() {
            assert.equal(this.contents.fontSize, 12);
            this.displayed = $gameMessage.allText();
        }
        startWait() {}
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
        drawText() {}
    }
    runInNewContext(plugin, {
        $gameMessage,
        Game_Message,
        Window_Message,
        Window_Base,
        Window_ChoiceList: class {},
        Window_ScrollText: class {},
        Window_NameEdit: class {},
        Window_NameInput: class {},
        Game_Interpreter: class {},
        ImageManager: {},
        Utils: { RPGMAKER_NAME: "MZ" },
        Scene_Title: class {},
        window: { addEventListener() {} },
        PluginManager: { parameters: () => ({}) },
        process: { cwd: () => "/game" },
        require: (name) => modules[name],
        URL,
        Buffer,
        AbortController,
        Date: { now: () => now },
        queueMicrotask,
        clearTimeout,
        setTimeout: () => 1,
    });
    const menu = new Window_Base();
    for (let i = 0; i < menuSize; i++) menu.drawText("メニュー" + i);
    if (menuSize) await Promise.resolve();
    const window = new Window_Message();
    for (now of visits) {
        $gameMessage._texts = [source];
        window.displayed = undefined;
        for (let frame = 0; frame < 3 && !window.displayed; frame++) {
            window.startMessage();
            await setImmediate();
        }
        assert.equal($gameMessage.allText(), source);
    }
    return { requests, displayed: window.displayed };
}

const colors = String.raw`\c[2]赤\C[0]と\C[4]青\c[0]`;
const tagged = "<c0>赤</c0>と<c1>青</c1>";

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

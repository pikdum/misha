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

async function display(source, reply) {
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
        startMessage() {
            this.displayed = $gameMessage.allText();
        }
        startWait() {}
        resetFontSettings() {}
        newLineX() {
            return 0;
        }
        contentsWidth() {
            return 800;
        }
        convertEscapeCharacters(text) {
            return text;
        }
        textWidth(text) {
            return text.length;
        }
    }
    const modules = { http, path: { join }, fs: { readFileSync: () => glossary } };
    runInNewContext(plugin, {
        $gameMessage,
        Game_Message,
        Window_Message,
        Window_Base: class {},
        Window_ChoiceList: class {},
        Window_ScrollText: class {},
        Window_NameEdit: class {},
        Window_NameInput: class {},
        Game_Interpreter: class {},
        ImageManager: {},
        Scene_Title: class {},
        window: { addEventListener() {} },
        PluginManager: { parameters: () => ({}) },
        process: { cwd: () => "/game" },
        require: (name) => modules[name],
        URL,
        Buffer,
        AbortController,
        queueMicrotask,
        clearTimeout,
        setTimeout: () => 1,
    });
    const window = new Window_Message();
    for (let frame = 0; frame < 3 && !window.displayed; frame++) {
        window.startMessage();
        await setImmediate();
    }
    assert.equal($gameMessage.allText(), source);
    return { requests, displayed: window.displayed };
}

const colors = String.raw`\c[2]赤\C[0]と\C[4]青\c[0]`;
const tagged = "<c0>赤</c0>と<c1>青</c1>";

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

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

for (const prefix of ["", "www/"]) {
    test(`extracts speakers, not control codes, from ${prefix}data without writing a glossary`, (t) => {
        const root = mkdtempSync(join(tmpdir(), "misha-"));
        t.after(() => rmSync(root, { recursive: true, force: true }));
        const data = join(root, prefix, "data");
        mkdirSync(data, { recursive: true });
        writeFileSync(join(root, "package.json"), JSON.stringify({ main: prefix + "index.html" }));
        writeFileSync(join(root, "GLOSSARY.md"), "my notes");
        const save = (file, value) => writeFileSync(join(data, file + ".json"), JSON.stringify(value));
        save("System", { gameTitle: "夏の日", startMapId: 2 });
        for (const file of ["MapInfos", "Classes", "Weapons", "Armors", "Items"]) save(file, [null]);
        save("Actors", [null, { name: "ミカ" }]);
        function scene(displayName, speaker, ...lines) {
            const list = [
                { code: 101, parameters: ["", 0, 0, 2, speaker] },
                ...lines.map((text) => ({ code: 401, parameters: [text] })),
            ];
            return { displayName, events: [null, { pages: [{ list }] }] };
        }
        save("Map001", scene("山", "", "【レイ】", "またね。"));
        save("Map002", scene("海", "ミカ", "\\C[4]おはよう。\\!", "いい天気。"));
        const output = execFileSync(process.execPath, ["src/extract.mjs", root], { encoding: "utf8" });
        const { candidates, scenes } = JSON.parse(output);
        assert.deepEqual(scenes, [
            { map: "海", speaker: "ミカ", text: "おはよう。 いい天気。" },
            { map: "山", speaker: "レイ", text: "またね。" },
        ]);
        assert.deepEqual(
            candidates.map((term) => term.source),
            ["夏の日", "ミカ", "レイ", "海", "山"],
        );
        assert.equal(readFileSync(join(root, "GLOSSARY.md"), "utf8"), "my notes");
    });
}

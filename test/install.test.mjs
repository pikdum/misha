import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

function game(t, directory, engine) {
    const root = mkdtempSync(join(tmpdir(), "misha-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const js = join(root, directory);
    mkdirSync(js, { recursive: true });
    writeFileSync(join(js, engine), "");
    const manifest = join(root, "package.json");
    writeFileSync(
        manifest,
        JSON.stringify({ main: directory === "www/js" ? "www/index.html" : "index.html" }),
    );
    const install = () => execFileSync(process.execPath, ["src/install.mjs", root], { stdio: "pipe" });
    return { manifest, js, registry: join(js, "plugins.js"), install };
}

const read = (path) => readFileSync(path, "utf8");
const original = '// Generated\r\nvar $plugins = [{"name":"Other","status":true}];\r\n';

for (const [directory, engine] of [
    ["www/js", "rpg_objects.js"],
    ["js", "rmmz_objects.js"],
    ["js", "rpg_objects.js"],
]) {
    test(`install and update in ${directory} with ${engine} preserve settings and first backups`, (t) => {
        const { manifest, js, registry, install } = game(t, directory, engine);
        const before = read(manifest);
        writeFileSync(registry, original);
        install();
        assert.ok(JSON.parse(read(manifest)).name);
        const entries = JSON.parse(read(registry).split("= ")[1].split(";")[0]);
        assert.equal(entries.length, 2);
        assert.partialDeepStrictEqual(entries, [
            { name: "Other", status: true },
            { name: "misha", status: true, parameters: { hotkey: "F6" } },
        ]);
        const customized = read(registry).replace("F6", "F8");
        writeFileSync(registry, customized);
        const plugin = join(js, "plugins", "misha.js");
        writeFileSync(plugin, "old version");
        install();
        assert.equal(read(plugin), read("src/misha.js"));
        assert.equal(read(registry), customized);
        assert.equal(read(registry + ".before-misha"), original);
        assert.equal(read(manifest + ".before-misha"), before);
    });
}

test("rejects a non-JSON registry without changing game files", (t) => {
    const { manifest, js, registry, install } = game(t, "js", "rmmz_objects.js");
    const before = read(manifest);
    const custom = "var $plugins = loadPlugins();";
    writeFileSync(registry, custom);
    assert.throws(install, /Expected an RPG Maker generated plugins.js/);
    assert.equal(read(registry), custom);
    assert.equal(read(manifest), before);
    assert.throws(() => read(join(js, "plugins", "misha.js")), { code: "ENOENT" });
});

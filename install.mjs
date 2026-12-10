import { constants } from "node:fs";
import { copyFile, mkdir, readFile, realpath, rename, stat, unlink, writeFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";

const pluginName = "OnDemandTranslation";
const pluginFile = new URL(`./${pluginName}.js`, import.meta.url);
const layouts = [
    { engine: "MZ", script: "js/rmmz_objects.js", directory: "js" },
    { engine: "MV", script: "www/js/rpg_objects.js", directory: "www/js" },
    { engine: "MV", script: "js/rpg_objects.js", directory: "js" }
];

async function isFile(path) {
    const info = await stat(path).catch(error => {
        if (error.code !== "ENOENT") throw error;
    });
    return info?.isFile() ?? false;
}

async function findLayout(root) {
    for (const layout of layouts) {
        if (await isFile(join(root, layout.script))) return layout;
    }
    throw new Error("Pass the RPG Maker MV or MZ game directory that contains package.json.");
}

function registerPlugin(registry) {
    const match = registry.match(
        /^(\s*(?:\/\/[^\r\n]*[\r\n]+\s*)*var\s+\$plugins\s*=\s*)(\[[\s\S]*\])(\s*;\s*)$/
    );
    if (!match) {
        throw new Error("Expected an RPG Maker generated plugins.js with a JSON $plugins array.");
    }

    const [, prefix, array, suffix] = match;
    const plugins = JSON.parse(array);
    const existing = plugins.find(plugin => plugin?.name === pluginName);
    if (existing?.status === true) return registry;
    if (existing) {
        existing.status = true;
    } else {
        plugins.push({
            name: pluginName,
            status: true,
            description: "Translate the current dialogue and choices on demand.",
            parameters: {
                enabled: "true",
                hotkey: "F6",
                endpoint: "http://127.0.0.1:18080/v1/chat/completions",
                model: "plamo-3-translate",
                sourceLanguage: "ja",
                targetLanguage: "en"
            }
        });
    }
    const newline = registry.includes("\r\n") ? "\r\n" : "\n";
    const entries = plugins.map(plugin => JSON.stringify(plugin)).join(`,${newline}`);
    return `${prefix}[${newline}${entries}${newline}]${suffix}`;
}

async function replaceFile(path, contents, original) {
    if (original) {
        await copyFile(path, `${path}.before-local-translation`, constants.COPYFILE_EXCL).catch(error => {
            if (error.code !== "EEXIST") throw error;
        });
    }

    const staged = `${path}.${randomUUID()}.tmp`;
    try {
        await writeFile(staged, contents, { flag: "wx" });
        await rename(staged, path);
    } finally {
        await unlink(staged).catch(error => {
            if (error.code !== "ENOENT") throw error;
        });
    }
}

async function install(argument) {
    const root = await realpath(argument);
    const layout = await findLayout(root);
    const registryPath = join(root, layout.directory, "plugins.js");
    const manifestPath = join(root, "package.json");
    const [registry, manifestText, plugin] = await Promise.all([
        readFile(registryPath, "utf8"),
        readFile(manifestPath, "utf8"),
        readFile(pluginFile)
    ]);
    const manifest = JSON.parse(manifestText.replace(/^\uFEFF/, ""));
    if (typeof manifest?.main !== "string" || !manifest.main.trim()) {
        throw new Error("Expected an NW.js package.json with a game entry point in main.");
    }
    const updatedRegistry = registerPlugin(registry);

    const destination = join(root, layout.directory, "plugins");
    await mkdir(destination, { recursive: true });
    const destinationFile = join(destination, `${pluginName}.js`);
    const installedPlugin = await readFile(destinationFile).catch(error => {
        if (error.code !== "ENOENT") throw error;
    });
    if (!installedPlugin?.equals(plugin)) {
        await replaceFile(destinationFile, plugin);
    }
    if (typeof manifest.name !== "string" || !manifest.name.trim()) {
        const id = createHash("sha256").update(root).digest("hex").slice(0, 12);
        manifest.name = `rpgmaker-${id}`;
        await replaceFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, manifestText);
    }
    if (updatedRegistry !== registry) {
        await replaceFile(registryPath, updatedRegistry, registry);
    }
    console.log(`Installed ${pluginName} in ${layout.engine} game ${root}`);
}

if (process.argv.length !== 3) {
    console.error("Usage: node install.mjs /path/to/game");
    process.exitCode = 1;
} else {
    try {
        await install(process.argv[2]);
    } catch (error) {
        console.error(`Install failed. ${error.message}`);
        process.exitCode = 1;
    }
}

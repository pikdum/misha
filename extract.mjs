import { readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";

const japanese = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const maxTerms = 90;

async function readJson(path) {
    return JSON.parse((await readFile(path, "utf8")).replace(/^\uFEFF/, ""));
}

async function findData(root) {
    const manifest = await readJson(join(root, "package.json"));
    if (typeof manifest.main !== "string" || !manifest.main.trim()) {
        throw new Error("Expected an NW.js package.json with a game entry point in main.");
    }
    const layouts = manifest.main.replace(/\\/g, "/").replace(/^\.\//, "").startsWith("www/")
        ? ["www/data", "data"]
        : ["data", "www/data"];
    for (const layout of layouts) {
        const directory = join(root, layout);
        const system = await stat(join(directory, "System.json")).catch((error) => {
            if (error.code !== "ENOENT") throw error;
        });
        if (system?.isFile()) return directory;
    }
    throw new Error("Couldn't find RPG Maker data/System.json or www/data/System.json.");
}

function cleanText(text) {
    return String(text ?? "")
        .replace(/\\(?:[A-Za-z]+(?:\[[^\]\n]*\])?|[.$|^!><{}\\])/g, "")
        .replace(/\s+/g, " ")
        .trim();
}

function termSource(text) {
    return (
        typeof text === "string" &&
        japanese.test(text) &&
        text.length <= 100 &&
        !/^[-―ー━=]{2}|[|\r\n]/u.test(text)
    );
}

function* sceneLines(map, label) {
    for (const event of map.events || []) {
        for (const page of event?.pages || []) {
            const list = page.list || [];
            for (let index = 0; index < list.length; index++) {
                const command = list[index];
                if (command.code !== 101) continue;

                const speaker = cleanText(command.parameters?.[4]);
                const text = [];
                while (list[index + 1]?.code === 401) {
                    index++;
                    text.push(cleanText(list[index].parameters?.[0]));
                }
                const inlineSpeaker = text[0]?.match(/^【([^】]+)】$/u)?.[1];
                const body = (inlineSpeaker ? text.slice(1) : text).join(" ").trim();
                const name = speaker || inlineSpeaker;
                if (!japanese.test(body) && !name) continue;
                yield { map: label, speaker: name || "", text: body.slice(0, 260) };
            }
        }
    }
}

async function extractGame(directory) {
    const files = ["System", "Actors", "Classes", "Items", "Weapons", "Armors", "MapInfos"];
    const [system, actors, classes, items, weapons, armors, mapInfos] = await Promise.all(
        files.map((file) => readJson(join(directory, file + ".json"))),
    );
    const candidates = new Map();
    function add(source, kind, detail) {
        source = typeof source === "string" ? source.trim() : source;
        if (!termSource(source) || candidates.has(source) || candidates.size >= maxTerms) return;
        const note = cleanText(detail).slice(0, 180);
        candidates.set(source, note ? { source, kind, detail: note } : { source, kind });
    }
    function addEntries(entries, kind) {
        for (const entry of entries) {
            if (entry) add(entry.name, kind, entry.description || entry.profile);
        }
    }

    add(system.gameTitle, "game title");
    addEntries(
        (system.partyMembers || []).map((id) => actors[id]),
        "starting party member",
    );

    const scenes = [];
    const mapLabels = [];
    const maps = (await readdir(directory)).filter((name) => /^Map\d+\.json$/.test(name)).sort();
    const startMap = "Map" + String(system.startMapId).padStart(3, "0") + ".json";
    const start = maps.indexOf(startMap);
    if (start > 0) maps.unshift(...maps.splice(start, 1));
    for (const file of maps) {
        const map = await readJson(join(directory, file));
        const info = mapInfos[Number(file.slice(3, -5))];
        const label = cleanText(map.displayName || info?.name);
        mapLabels.push(label, cleanText(info?.name));
        const limit = Math.min(44, scenes.length + (file === startMap ? 14 : 5));
        for (const line of sceneLines(map, label)) {
            add(line.speaker, "speaker", line.text);
            if (scenes.length < limit) scenes.push(line);
        }
    }

    for (const entry of items.filter((item) => item?.itypeId > 1)) {
        add(entry.name, "key item", entry.description);
    }
    for (const label of mapLabels) add(label, "place");
    for (const label of system.equipTypes || []) add(label, "equipment slot");
    addEntries(classes, "class");
    addEntries(items, "item");
    addEntries(actors, "character");
    addEntries(weapons.slice(0, 15), "weapon");
    addEntries(armors.slice(0, 15), "armor");

    return {
        gameTitle: cleanText(system.gameTitle),
        candidates: Array.from(candidates.values()),
        scenes,
    };
}

try {
    if (process.argv.length !== 3) throw new Error("Usage: node extract.mjs /path/to/game");
    const directory = await findData(process.argv[2]);
    console.log(JSON.stringify(await extractGame(directory)));
} catch (error) {
    console.error(error.message);
    process.exitCode = 1;
}

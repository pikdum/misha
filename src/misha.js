/*:
 * @target MV MZ
 * @plugindesc Translate RPG Maker text in the game's native windows.
 *
 * @param enabled
 * @type boolean
 * @default true
 *
 * @param hotkey
 * @desc KeyboardEvent.key used to switch the game language.
 * @default F6
 *
 * @param endpoint
 * @desc Full URL of the PLaMo 3 chat completions endpoint.
 * @default http://127.0.0.1:18080/v1/chat/completions
 *
 * @param model
 * @default plamo-3-translate
 *
 * @param sourceLanguage
 * @default ja
 *
 * @param targetLanguage
 * @default en
 *
 * @param dialogueHistory
 * @type boolean
 * @desc Use the two preceding dialogue pages in the same event as context.
 * @default true
 *
 * @param replaceTitleArtwork
 * @type boolean
 * @desc Hide the second title image if it contains the Japanese logo.
 * @default false
 *
 * @help
 * Press F6 to switch between original and translated text in NW.js.
 * Put GLOSSARY.md beside package.json for game-specific terminology.
 * Turn translation off and back on to reload the glossary.
 * Start a PLaMo 3 llama-server separately.
 */
(function () {
    "use strict";

    const params = PluginManager.parameters("misha");
    if (params.enabled === "false" || typeof require !== "function") return;

    const hotkey = params.hotkey || "F6";
    const endpoint = params.endpoint || "http://127.0.0.1:18080/v1/chat/completions";
    const model = params.model || "plamo-3-translate";
    const sourceLanguage = params.sourceLanguage || "ja";
    const targetLanguage = params.targetLanguage || "en";
    const japaneseToEnglish = sourceLanguage === "ja" && targetLanguage === "en";
    const dialogueHistory = params.dialogueHistory !== "false";
    const replaceTitleArtwork = params.replaceTitleArtwork === "true";
    const glossaryPath = require("path").join(process.cwd(), "GLOSSARY.md");
    const cacheKey = JSON.stringify(["misha:1", endpoint, model, sourceLanguage, targetLanguage]);
    const toggleKey = "misha:enabled";
    const cache = readCache();
    const jobs = new Map();
    const failed = new Map();
    const changedText = new Set();
    const sourceScript =
        {
            ja: /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u,
            ko: /[\p{Script=Hangul}\p{Script=Han}]/u,
            "zh-hans": /\p{Script=Han}/u,
            "zh-hant": /\p{Script=Han}/u,
        }[sourceLanguage] || /\p{Letter}/u;

    let enabled = readSetting(toggleKey) !== "false";
    let glossary = readGlossary();
    let activeRequest;
    let redrawTimer;
    let saveTimer;

    function readSetting(key) {
        try {
            return localStorage.getItem(key);
        } catch {
            return null;
        }
    }

    function writeSetting(key, value) {
        try {
            localStorage.setItem(key, value);
        } catch {}
    }

    function readCache() {
        try {
            return new Map(JSON.parse(readSetting(cacheKey) || "[]"));
        } catch {
            return new Map();
        }
    }

    function parseGlossary(markdown) {
        const sections = new Map();
        let section;
        for (const line of markdown.replace(/^\uFEFF/, "").split(/\r?\n/)) {
            const heading = line.match(/^#{1,6}\s+(.+?)\s*$/);
            if (heading) {
                const name = heading[1].toLowerCase();
                section = undefined;
                if (name === "context" || name === "terms") {
                    if (sections.has(name)) throw new Error("Duplicate " + heading[1] + " section");
                    section = [];
                    sections.set(name, section);
                }
            } else if (section) {
                section.push(line);
            }
        }
        if (!sections.has("context") || !sections.has("terms")) {
            throw new Error("Expected Context and Terms sections");
        }
        const context = sections.get("context").join("\n").trim().slice(0, 1200);
        const [header, divider, ...rows] = sections
            .get("terms")
            .map((line) => line.trim())
            .filter(Boolean);
        if (
            !/^\|\s*Source\s*\|\s*Translation\s*\|$/i.test(header) ||
            !/^\|\s*:?-{3,}:?\s*\|\s*:?-{3,}:?\s*\|$/.test(divider)
        ) {
            throw new Error("Expected a Source and Translation table");
        }
        const terms = new Map();
        for (const row of rows) {
            const cells = row.match(/^\|([^|]+)\|([^|]+)\|$/);
            if (!cells) throw new Error("Invalid term row");
            const [, rawSource, rawTarget] = cells;
            const source = rawSource.trim();
            const target = rawTarget.trim();
            if (!source || !target || terms.has(source)) throw new Error("Empty or duplicate glossary term");
            terms.set(source, target);
        }
        const sources = Array.from(terms.keys()).sort((a, b) => b.length - a.length);
        const alternatives = sources.map((source) => {
            const literal = source.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            const before = /^[a-z0-9_]/i.test(source) ? "(?<![a-zA-Z0-9_])" : "";
            const after = /[a-z0-9_]$/i.test(source) ? "(?![a-zA-Z0-9_])" : "";
            return before + literal + after;
        });
        return {
            context,
            terms,
            pattern: alternatives.length ? new RegExp(alternatives.join("|"), "gu") : null,
        };
    }

    function readGlossary(previous) {
        const empty = { context: "", terms: new Map(), pattern: null };
        if (!japaneseToEnglish) return empty;
        try {
            return parseGlossary(require("fs").readFileSync(glossaryPath, "utf8"));
        } catch (error) {
            if (error.code !== "ENOENT") {
                console.warn("misha: GLOSSARY.md ignored: " + error.message);
                if (previous) return previous;
            }
            return empty;
        }
    }

    function matchingTerms(text) {
        if (!glossary.pattern) return [];
        const matches = new Set(text.match(glossary.pattern));
        return Array.from(matches)
            .slice(0, 12)
            .map((source) => ({ source, target: glossary.terms.get(source) }));
    }

    function scheduleRedraw(texts) {
        for (const text of texts) changedText.add(text);
        if (redrawTimer !== undefined || !changedText.size) return;
        redrawTimer = setTimeout(() => {
            redrawTimer = undefined;
            const changes = new Set(changedText);
            changedText.clear();
            if (enabled) {
                refreshTranslations(changes);
                refreshDialogueTranslations();
            }
        }, 40);
    }

    function remember(key, translation) {
        cache.set(key, translation);
        if (cache.size > 4096) cache.delete(cache.keys().next().value);
        if (saveTimer !== undefined) return;
        saveTimer = setTimeout(() => {
            saveTimer = undefined;
            writeSetting(cacheKey, JSON.stringify(Array.from(cache)));
        }, 300);
    }

    function textParts(text, paragraph) {
        const boundaries = paragraph
            ? /([\\\x1b](?:[A-Z]+(?:\[[^\]\r\n]*\])?|[.$|^!><{}\\])|%\d+|\f)/gi
            : /([\\\x1b](?:[A-Z]+(?:\[[^\]\r\n]*\])?|[.$|^!><{}\\])|%\d+|\r?\n|\f)/gi;
        return text.split(boundaries);
    }

    function styledPhrase(parts) {
        // A final style can run to the page boundary. English may move it
        // earlier, so keep the reset available if other words follow it.
        const open = parts.at(-2);
        const reset = open === "\\{" ? "\\}" : open === "\\}" ? "\\{" : "\\C[0]";
        const trailing =
            parts.length % 4 === 3 && (open === "\\{" || open === "\\}" || /^\\C\[[1-9]\d*\]$/i.test(open));
        if (trailing) {
            const span = parts.at(-1);
            const suffix = span.match(/[。！？♡…」』]+$/u)?.[0] || "";
            parts = [...parts.slice(0, -1), span.slice(0, span.length - suffix.length), reset, suffix];
        }
        if (parts.length < 5 || parts.length % 4 !== 1) return;
        const chunks = parts.filter((_, index) => index % 2 === 0);
        if (chunks.some((part) => /[\\\x1b<>]/.test(part))) return;
        if (chunks.filter((part) => sourceScript.test(part)).length < 2) return;
        const codes = [];
        let phrase = parts[0];
        for (let i = 1; i < parts.length; i += 4) {
            const [start, span, end, after] = parts.slice(i, i + 4);
            const color = /^\\C\[[1-9]\d*\]$/i.test(start) && /^\\C\[0\]$/i.test(end);
            const resized = (start === "\\{" && end === "\\}") || (start === "\\}" && end === "\\{");
            if (!(color || resized) || !span.trim()) return;
            const tag = "c" + codes.length;
            phrase += "<" + tag + ">" + span + "</" + tag + ">" + after;
            codes.push({ tag, start, end, trailing: trailing && i + 4 === parts.length });
        }
        if (phrase.length <= 1200) return { phrase: phrase.trim(), codes };
    }

    class InvalidStyleTranslation extends Error {}

    function restoreStyles(translation, codes) {
        if (/[\\＼]|%\d/.test(translation)) throw new InvalidStyleTranslation("Unexpected control code");
        let index = 0;
        const text = translation.replace(/<(c\d+)>([^<>]+)<\/\1>/g, (match, tag, span, offset) => {
            const code = codes[index++];
            if (code?.tag !== tag || !span.trim()) throw new InvalidStyleTranslation("Invalid style span");
            return (
                code.start +
                span +
                (code.trailing && offset + match.length === translation.length ? "" : code.end)
            );
        });
        if (index !== codes.length || /[<>]/.test(text))
            throw new InvalidStyleTranslation("Invalid style tags");
        return text;
    }

    // Some games put a colored 【speaker】 on its own line instead of using a name box.
    const inlineSpeaker = /^((?:\\>)?【(?:\\C\[\d+\])?)([^【】\\\r\n]+)((?:\\C\[0\])?】(?:\\<)?\r?\n)/i;

    function dialogueSource(text) {
        return (
            text
                // Some event data transposes the slash in a color reset.
                .replace(/(\\c\[[1-9]\d*\][^\\\r\n]+?)(c)\\\[0\]/gi, "$1\\$2[0]")
                .replace(/\\\\|\\([NP])\[(\d+)\]/gi, (code, kind, index) => {
                    if (!kind || !Number(index)) return code;
                    const actor =
                        kind.toUpperCase() === "N"
                            ? globalThis.$gameActors?.actor(Number(index))
                            : globalThis.$gameParty?.members()[Number(index) - 1];
                    const name = actor?.name();
                    return name && !/[\\\x1b\r\n]/.test(name) ? name : code;
                })
        );
    }

    // A sequence like \.お\.し\.ま\.い is a timed reveal of one word.
    // Leave ordinary pauses between phrases and leading waits in place.
    function joinTimedLetters(parts) {
        const result = [];
        for (let i = 0; i < parts.length; i++) {
            let part = parts[i];
            if (i % 2 === 0 && (parts[i - 1] === "\\." || parts[i + 3] === "\\.")) {
                while (
                    parts[i + 1] === "\\." &&
                    parts[i].length === 1 &&
                    sourceScript.test(parts[i]) &&
                    parts[i + 2].length === 1 &&
                    sourceScript.test(parts[i + 2])
                ) {
                    part += "\\." + parts[i + 2];
                    i += 2;
                }
            }
            result.push(part);
        }
        return result;
    }

    function restoreWaits(text, count) {
        const letters = Array.from(text);
        const length = letters.length;
        for (let i = count; i > 0; i--) {
            letters.splice(Math.round((i * length) / (count + 1)), 0, "\\.");
        }
        return letters.join("");
    }

    function lookup(text, options = {}, waitingFor) {
        if (!enabled || typeof text !== "string") return text;
        if (options.paragraph && !options.speaker && glossary.terms.size) {
            const header = text.match(inlineSpeaker);
            if (header && glossary.terms.has(header[2])) {
                const [line, before, speaker, after] = header;
                const body = lookup(text.slice(line.length), { ...options, speaker }, waitingFor);
                return before + glossary.terms.get(speaker) + after + body;
            }
        }
        if (options.label) {
            const label = text.trim();
            const exact = glossary.terms.get(label) || (japaneseToEnglish && commonEnglish.get(label));
            if (exact) return text.replace(label, () => exact);
            if (japaneseToEnglish && /^ファイル\s+\d+$/.test(label)) return text.replace("ファイル", "File");
        }
        if (options.paragraph && text.includes("\\")) {
            const source = dialogueSource(text);
            if (source !== text) {
                const translated = lookup(source, options, waitingFor);
                return translated === source ? text : translated;
            }
        }
        if (!sourceScript.test(text)) return text;
        const context = [
            glossary.context,
            dialogueContext(options.speaker, options.previousPages),
            options.question && "Question: " + options.question,
        ]
            .filter(Boolean)
            .join("\n");
        const parts = textParts(text, options.paragraph);
        const styled = options.paragraph && japaneseToEnglish && text.length <= 1200 && styledPhrase(parts);
        if (styled) {
            const { phrase, codes } = styled;
            const terms = matchingTerms(plainPage(text));
            const key = JSON.stringify(["color:1", text, context, terms]);
            if (cache.has(key)) return text.replace(text.trim(), () => cache.get(key));
            const job = enqueue(key, phrase, context, terms, Boolean(options.priority), text, codes);
            if (job) {
                if (waitingFor) waitingFor.push(job);
                return text;
            }
        }
        const fragments = options.paragraph && text.includes("\\.") ? joinTimedLetters(parts) : parts;
        return fragments
            .map((part, index) => {
                if (index % 2 || !sourceScript.test(part)) return part;
                const raw = part.trim();
                const phrase = raw.replaceAll("\\.", "");
                const waits = (raw.length - phrase.length) / 2;
                if (phrase.length > 1200) return part;
                const known =
                    (options.label && glossary.terms.get(phrase)) ||
                    (japaneseToEnglish && commonEnglish.get(phrase));
                const terms = matchingTerms(phrase);
                const key = JSON.stringify(terms.length ? [phrase, context, terms] : [phrase, context]);
                const translation = known || cache.get(key);
                if (translation) {
                    return part.replace(raw, () => (waits ? restoreWaits(translation, waits) : translation));
                }
                const job = enqueue(key, phrase, context, terms, Boolean(options.priority), text);
                if (waitingFor && job) waitingFor.push(job);
                return part;
            })
            .join("");
    }

    function lookupLabel(text, priority = false) {
        return lookup(text, { label: true, priority });
    }

    function enqueue(key, phrase, context, terms, priority, original, codes) {
        const existing = jobs.get(key);
        if (existing) {
            existing.priority ||= priority;
            existing.originals.add(original);
            return existing;
        }
        if ((failed.get(key) || 0) > Date.now()) return;
        if (jobs.size >= 256) {
            if (!priority) return;
            const queued = Array.from(jobs.values()).find(
                (item) => item !== activeRequest?.job && !item.priority,
            );
            if (!queued) return;
            jobs.delete(queued.key);
        }

        const job = { key, phrase, context, terms, priority, codes, originals: new Set([original]) };
        jobs.set(key, job);
        queueMicrotask(runQueue);
        return job;
    }

    async function runQueue() {
        if (activeRequest || !enabled || !jobs.size) return;
        const job = Array.from(jobs.values()).find((item) => item.priority) || jobs.values().next().value;
        const controller = new AbortController();
        activeRequest = { job, controller };
        try {
            const response = await post(
                {
                    model,
                    messages: [{ role: "user", content: job.phrase }],
                    chat_template_kwargs: {
                        source_lang: sourceLanguage,
                        target_lang: targetLanguage,
                        ...(job.context ? { context: job.context } : {}),
                        ...(job.terms.length ? { glossary: job.terms } : {}),
                    },
                    temperature: 0,
                    max_tokens: 384,
                    stop: ["<|plamo:tag|>", "<|plamo:bos|>"],
                },
                controller.signal,
            );
            const choice = response.choices?.[0];
            const contents = choice?.message?.content;
            if (choice?.finish_reason !== "stop" || typeof contents !== "string" || !contents.trim()) {
                throw new Error("Incomplete translation");
            }
            if (job.codes && /[\x1b\f]/.test(contents))
                throw new InvalidStyleTranslation("Unexpected escape or page break");
            const translation = contents
                .trim()
                .replace(/[\u0000-\u0009\u000b-\u001f]+/g, " ")
                .replace(/\\(?=[a-z[.$|^!><{}\\])/gi, "＼");
            remember(job.key, job.codes ? restoreStyles(translation, job.codes) : translation);
            failed.delete(job.key);
            scheduleRedraw(job.originals);
        } catch (error) {
            if (!controller.signal.aborted) {
                failed.set(job.key, error instanceof InvalidStyleTranslation ? Infinity : Date.now() + 10000);
                if (failed.size > 256) failed.delete(failed.keys().next().value);
                if (job.codes) scheduleRedraw(job.originals);
            }
        } finally {
            if (jobs.get(job.key) === job) jobs.delete(job.key);
            activeRequest = undefined;
            queueMicrotask(runQueue);
        }
    }

    function post(payload, signal) {
        return new Promise((resolve, reject) => {
            const url = new URL(endpoint);
            if (url.protocol !== "http:" && url.protocol !== "https:") {
                throw new Error("Expected an HTTP or HTTPS endpoint");
            }
            const data = JSON.stringify(payload);
            const client = require(url.protocol === "https:" ? "https" : "http");
            const request = client.request(
                url.href,
                {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json",
                        "Content-Length": Buffer.byteLength(data),
                    },
                },
                (response) => {
                    if (response.statusCode !== 200) {
                        response.resume();
                        reject(new Error("HTTP " + response.statusCode));
                        return;
                    }
                    response.setEncoding("utf8");
                    let body = "";
                    response.on("data", (chunk) => {
                        body += chunk;
                        if (body.length > 256 * 1024) request.destroy(new Error("Response too large"));
                    });
                    response.on("error", reject);
                    response.on("end", () => {
                        try {
                            resolve(JSON.parse(body));
                        } catch (error) {
                            reject(error);
                        }
                    });
                },
            );
            const cancel = () => request.destroy(new Error("Translation cancelled"));
            const timeout = setTimeout(() => request.destroy(new Error("Translation timed out")), 12000);
            signal.addEventListener("abort", cancel, { once: true });
            request.on("error", reject);
            request.on("close", () => {
                clearTimeout(timeout);
                signal.removeEventListener("abort", cancel);
            });
            if (signal.aborted) cancel();
            else request.end(data);
        });
    }

    window.addEventListener(
        "keydown",
        (event) => {
            if (
                event.key !== hotkey ||
                event.repeat ||
                event.isComposing ||
                event.ctrlKey ||
                event.altKey ||
                event.metaKey
            )
                return;
            event.preventDefault();
            event.stopImmediatePropagation();
            enabled = !enabled;
            writeSetting(toggleKey, String(enabled));
            if (!enabled) {
                activeRequest?.controller.abort();
                jobs.clear();
            } else {
                glossary = readGlossary(glossary);
                failed.clear();
            }
            refreshTranslations();
            pendingDialogue = new WeakMap();
            refreshDialogueTranslations();
        },
        true,
    );

    const commonEnglish = new Map([
        ["はい", "Yes"],
        ["いいえ", "No"],
        ["戦う", "Fight"],
        ["逃げる", "Escape"],
        ["攻撃", "Attack"],
        ["【説明】", "【Description】"],
        ["防御", "Guard"],
        ["アイテム", "Items"],
        ["スキル", "Skills"],
        ["装備", "Equip"],
        ["ステータス", "Status"],
        ["並び替え", "Formation"],
        ["セーブ", "Save"],
        ["ゲーム終了", "Quit Game"],
        ["オプション", "Options"],
        ["武器", "Weapons"],
        ["防具", "Armor"],
        ["大事なもの", "Key Items"],
        ["最強装備", "Optimize"],
        ["全て外す", "Clear"],
        ["ニューゲーム", "New Game"],
        ["コンティニュー", "Continue"],
        ["タイトルへ", "To Title"],
        ["やめる", "Cancel"],
        ["購入する", "Buy"],
        ["売却する", "Sell"],
        ["レベル", "Level"],
        ["ＨＰ", "HP"],
        ["ＭＰ", "MP"],
        ["ＴＰ", "TP"],
        ["経験値", "EXP"],
        ["Ｇ", "G"],
        ["最大ＨＰ", "Max HP"],
        ["最大ＭＰ", "Max MP"],
        ["攻撃力", "Attack"],
        ["防御力", "Defense"],
        ["魔法力", "Magic Attack"],
        ["魔法防御", "Magic Defense"],
        ["敏捷性", "Agility"],
        ["運", "Luck"],
        ["命中率", "Hit Rate"],
        ["回避率", "Evasion Rate"],
        ["現在の経験値", "Current EXP"],
        ["次の経験値まで", "Next Level"],
        ["常時ダッシュ", "Always Dash"],
        ["コマンド記憶", "Remember Commands"],
        ["タッチUI", "Touch UI"],
        ["BGM 音量", "BGM Volume"],
        ["BGS 音量", "BGS Volume"],
        ["ME 音量", "ME Volume"],
        ["SE 音量", "SE Volume"],
        ["持っている数", "Owned"],
        ["ファイル", "File"],
        ["オートセーブ", "Autosave"],
        ["どのファイルにセーブしますか？", "Which file would you like to save to?"],
        ["どのファイルをロードしますか？", "Which file would you like to load?"],
    ]);
    const uiTextSources = new WeakMap();
    const drawingRichText = new WeakSet();
    const untranslatedWindows = [
        Window_Message,
        Window_ChoiceList,
        Window_ScrollText,
        Window_NameEdit,
        Window_NameInput,
        typeof Window_NameBox === "function" ? Window_NameBox : null,
    ].filter(Boolean);

    function rememberUiText(owner, text) {
        if (typeof text !== "string") return;
        const core = text.trim();
        if (
            !sourceScript.test(text) &&
            !glossary.terms.has(core) &&
            !(japaneseToEnglish && commonEnglish.has(core))
        )
            return;
        let sources = uiTextSources.get(owner);
        if (!sources) uiTextSources.set(owner, (sources = new Set()));
        if (sources.size >= 256) sources.delete(sources.values().next().value);
        sources.add(core);
    }

    function uiWindow(window) {
        return !untranslatedWindows.some((klass) => window instanceof klass);
    }

    function windowLabel(owner, text) {
        rememberUiText(owner, text);
        if (
            enabled &&
            japaneseToEnglish &&
            text === "設定中" &&
            owner === window.JankenBattleSupportSelectUI?._layer?._listWindow
        ) {
            return glossary.terms.get(text) || "Selected";
        }
        return lookupLabel(text);
    }

    // Plugins can draw directly on contents and replace it on every refresh.
    const createContents = Window_Base.prototype.createContents;
    Window_Base.prototype.createContents = function (...args) {
        const result = createContents.apply(this, args);
        const bitmap = this.contents;
        const draw = bitmap.drawText;
        bitmap.drawText = (text, ...params) => {
            // MV sends individual characters here while drawing rich text.
            if (!drawingRichText.has(this) && uiWindow(this)) text = windowLabel(this, text);
            return draw.call(bitmap, text, ...params);
        };
        return result;
    };

    const measureWindowText = Window_Base.prototype.textWidth;
    Window_Base.prototype.textWidth = function (text) {
        if (!drawingRichText.has(this) && uiWindow(this)) text = lookupLabel(text);
        return measureWindowText.call(this, text);
    };

    function wrapWords(window, text, maxWidth) {
        return text.split("\n").flatMap((line) => {
            const lines = [];
            let current = "";
            for (const word of line.split(/\s+/)) {
                const next = current ? current + " " + word : word;
                if (current && measureWindowText.call(window, next) > maxWidth) {
                    lines.push(current);
                    current = word;
                } else {
                    current = next;
                }
            }
            lines.push(current);
            return lines;
        });
    }

    function drawHelpText(window, text, x = 0, y = 0, width) {
        window.resetFontSettings();
        const maxWidth = width || window.contents.width - x - 8;
        const height = window.lineHeight();
        const rows = Math.max(1, Math.floor((window.contents.height - y) / height));
        let lines = wrapWords(window, text, maxWidth);
        if (lines.length > rows) {
            const paragraph = text.replace(/\s+/g, " ");
            lines = wrapWords(window, paragraph, maxWidth);
            // Bitmap.drawText fits the last row to maxWidth when the paragraph is still too long.
            if (lines.length > rows) lines = [...lines.slice(0, rows - 1), lines.slice(rows - 1).join(" ")];
        }
        let used = 0;
        for (const line of lines) {
            window.contents.drawText(line, x, y, maxWidth, height, "left");
            used = Math.max(used, measureWindowText.call(window, line));
            y += height;
        }
        return Math.min(used, maxWidth);
    }

    // Janken measures every prefix of a line. Translate before layout so those
    // measurements and the eventual rows never become separate requests.
    function jankenText(window, text, paragraph = false) {
        rememberUiText(window, text);
        return lookup(text, { label: true, paragraph });
    }

    const tooltip = window.Window_JankenStatusTooltip?.prototype;
    if (tooltip?.normalizedLines && tooltip.wrapLine) {
        untranslatedWindows.push(window.Window_JankenStatusTooltip);
        const { normalizedLines, wrapLine } = tooltip;
        tooltip.normalizedLines = function (text) {
            const lines = normalizedLines.call(this, text);
            const start = lines[1] === "【説明】" ? 2 : 1;
            const headers = lines.slice(0, start).map((line) => jankenText(this, line));
            if (lines.length <= start) return headers;
            const body = jankenText(this, lines.slice(start).join("\n"), true);
            return headers.concat(body.split(/\r?\n/));
        };
        tooltip.wrapLine = function (line, width) {
            if (!enabled || targetLanguage !== "en" || sourceScript.test(line))
                return wrapLine.call(this, line, width);
            return wrapWords(this, line, width).flatMap((row) => wrapLine.call(this, row, width));
        };
    }

    // The deck plugin only exposes its detail class through a live instance.
    const deck = window.JankenBattleDeckSelectUI;
    if (deck?.setupOnScene) {
        const setup = deck.setupOnScene;
        deck.setupOnScene = function (...args) {
            const ready = setup.apply(this, args);
            const detail = this._layer?._detailWindow;
            if (detail?.descriptionLines && uiWindow(detail)) {
                const { constructor, descriptionLines } = detail;
                untranslatedWindows.push(constructor);
                constructor.prototype.descriptionLines = function (text) {
                    const display = jankenText(this, text, true);
                    if (display === text || targetLanguage !== "en")
                        return descriptionLines.call(this, display);
                    return wrapWords(this, display, this.innerWidth).flatMap((line) =>
                        descriptionLines.call(this, line),
                    );
                };
            }
            return ready;
        };
    }

    function callRichText(window, original, text, args, draw) {
        if (!uiWindow(window) || drawingRichText.has(window)) return original.call(window, text, ...args);
        if (draw) rememberUiText(window, text);
        const help = window instanceof Window_Help;
        const translated = lookup(text, { label: true, paragraph: help });
        drawingRichText.add(window);
        try {
            if (
                draw &&
                help &&
                translated !== text &&
                !/[\\\x1b]/.test(translated) &&
                !Utils.containsArabic?.(translated)
            ) {
                return drawHelpText(window, translated, ...args);
            }
            return original.call(window, translated, ...args);
        } finally {
            drawingRichText.delete(window);
        }
    }

    const drawRichWindowText = Window_Base.prototype.drawTextEx;
    Window_Base.prototype.drawTextEx = function (text, ...args) {
        return callRichText(this, drawRichWindowText, text, args, true);
    };

    if (typeof Window_Base.prototype.textSizeEx === "function") {
        const measureRichWindowText = Window_Base.prototype.textSizeEx;
        Window_Base.prototype.textSizeEx = function (text, ...args) {
            return callRichText(this, measureRichWindowText, text, args, false);
        };
    }

    for (const method of ["actorName", "partyMemberName"]) {
        const original = Window_Base.prototype[method];
        Window_Base.prototype[method] = function (index) {
            const name = original.call(this, index);
            if (uiWindow(this)) rememberUiText(this, name);
            return lookupLabel(name);
        };
    }

    if (typeof Sprite_Name === "function") {
        const spriteName = Sprite_Name.prototype.name;
        Sprite_Name.prototype.name = function () {
            return lookupLabel(spriteName.call(this));
        };
    }

    function withTranslatedBitmap(bitmap, draw, translate = lookupLabel) {
        if (!bitmap) return draw();
        const hadOwn = Object.hasOwn(bitmap, "drawText");
        const original = bitmap.drawText;
        bitmap.drawText = function (text, ...args) {
            return original.call(this, translate(text), ...args);
        };
        try {
            return draw();
        } finally {
            if (hadOwn) bitmap.drawText = original;
            else delete bitmap.drawText;
        }
    }

    for (const klass of [globalThis.Sprite_JankenPlayerStatus, globalThis.Sprite_JankenEnemyStatus]) {
        if (!klass) continue;
        const drawName = klass.prototype.drawName;
        klass.prototype.drawName = function (battler) {
            const translateName = (text) =>
                text.replace(/^(.*)(  Lv\..+)$/s, (_, name, level) => {
                    rememberUiText(this, name);
                    return lookupLabel(name) + level;
                });
            return withTranslatedBitmap(this.bitmap, () => drawName.call(this, battler), translateName);
        };
    }

    const objectiveUi = globalThis.JankenObjectiveUI;
    if (objectiveUi) {
        const createObjective = objectiveUi.create;
        objectiveUi.create = function (scene) {
            const previous = scene?._jankenObjectiveHud;
            const result = createObjective.call(this, scene);
            const hud = scene?._jankenObjectiveHud;
            if (!hud || hud === previous) return result;

            const labelText = hud.labelText;
            const setText = hud.setText;
            let label = labelText.call(hud);
            let source = hud._text;

            hud.labelText = () => label;
            hud.setText = function (text) {
                if (source === text) return;
                source = text;
                uiTextSources.delete(this);
                this.refresh();
            };
            hud.refresh = function () {
                const originalLabel = labelText.call(this);
                rememberUiText(this, originalLabel);
                rememberUiText(this, source);
                const translatedLabel = lookupLabel(originalLabel);
                if (label !== translatedLabel) {
                    label = translatedLabel;
                    this.refreshLabel();
                    this._textLayer.mask
                        ?.clear()
                        .beginFill(0xffffff)
                        .drawRect(0, 0, this.textAreaWidth(), this.textHeight())
                        .endFill();
                    this.refreshText();
                }
                setText.call(this, lookupLabel(source));
            };
            hud.refresh();
            return result;
        };
    }

    const drawGameTitle = Scene_Title.prototype.drawGameTitle;
    Scene_Title.prototype.drawGameTitle = function () {
        return withTranslatedBitmap(this._gameTitleSprite.bitmap, () => drawGameTitle.call(this));
    };

    function drawTitleArtworkCaption(scene) {
        const title = $dataSystem.gameTitle;
        const translated = lookupLabel(title);
        if (replaceTitleArtwork && scene._backSprite2) scene._backSprite2.visible = translated === title;
        if (translated === title) return;
        const bitmap = scene._gameTitleSprite.bitmap;
        bitmap.outlineColor = "black";
        bitmap.outlineWidth = 6;
        bitmap.fontSize = replaceTitleArtwork ? 44 : 32;
        bitmap.drawText(translated, 20, replaceTitleArtwork ? 60 : 20, Graphics.width - 40, 54, "center");
    }

    const createTitleForeground = Scene_Title.prototype.createForeground;
    Scene_Title.prototype.createForeground = function () {
        const result = createTitleForeground.call(this);
        if (!$dataSystem.optDrawTitle) drawTitleArtworkCaption(this);
        return result;
    };

    function refreshTranslations(changedTexts) {
        const scene = SceneManager._scene;
        if (!scene) return;
        const changes = changedTexts && new Set(Array.from(changedTexts, (text) => text.trim()));
        if (
            scene instanceof Scene_Title &&
            scene._gameTitleSprite &&
            (!changes || changes.has($dataSystem.gameTitle.trim()))
        ) {
            scene._gameTitleSprite.bitmap.clear();
            if ($dataSystem.optDrawTitle) scene.drawGameTitle();
            else drawTitleArtworkCaption(scene);
        }
        const children = [...(scene._windowLayer?.children || []), ...scene.children];
        for (const child of children) {
            const sources = uiTextSources.get(child);
            if (!sources || (changes && !Array.from(sources).some((text) => changes.has(text)))) continue;
            if (!child.destroyed && typeof child.refresh === "function") child.refresh();
        }
    }

    let pendingDialogue = new WeakMap();
    const drawnDialogue = new WeakMap();
    const originalSpeakerNames = new WeakMap();
    const drawnChoiceLabels = new WeakMap();
    const recentPagesByInterpreter = new WeakMap();
    const precedingPagesByQueue = new WeakMap();
    let messageTextForDrawing;

    const originalAllText = Game_Message.prototype.allText;
    Game_Message.prototype.allText = function () {
        return messageTextForDrawing?.message === this
            ? messageTextForDrawing.text
            : originalAllText.apply(this, arguments);
    };

    function withMessageText(message, text, draw) {
        const previous = messageTextForDrawing;
        messageTextForDrawing = { message, text };
        try {
            return draw();
        } finally {
            messageTextForDrawing = previous;
        }
    }

    function plainPage(source) {
        return textParts(source, true)
            .filter((_, index) => index % 2 === 0)
            .join("")
            .replace(/\s+/g, " ")
            .trim();
    }

    function lookupChoice(text, priority = false) {
        const question = plainPage(originalAllText.call($gameMessage)).slice(-160);
        return lookup(text, { label: true, priority, question });
    }

    function dialogueContext(speaker, previousPages) {
        const current = speaker ? "Speaker: " + speaker : "";
        if (!previousPages?.length) return current;
        return [current, "Previous dialogue in this event:", ...previousPages].filter(Boolean).join("\n");
    }

    function dialogueOptions(message, scrolling) {
        const previousPages = scrolling ? undefined : precedingPagesByQueue.get(message._texts);
        return {
            speaker: message.speakerName?.(),
            previousPages,
            priority: true,
            paragraph: !scrolling,
        };
    }

    // NRP allocates the full screen until the first message is placed.
    const usesBoxWidth = PluginManager.parameters("NRP_MessageWindow").WindowWidth === "Graphics.boxWidth";

    function wrapMessage(window, text, scrolling) {
        if (!scrolling && targetLanguage === "en") {
            text = text.replace(/([A-Za-z,]) *\r?\n(?=[a-z])/g, "$1 ");
        }
        window.resetFontSettings();
        const startX = scrolling ? 16 : window.newLineX({ rtl: false });
        const plannedWidth = window._reservedRect?.width ?? (!scrolling && usesBoxWidth && Graphics.boxWidth);
        const contentsWidth = plannedWidth ? plannedWidth - window.padding * 2 : window.contentsWidth();
        const maxWidth = Math.max(100, contentsWidth - startX - 4);
        const baseSize = window.contents.fontSize;
        function measure(unit) {
            if (!/^[\\\x1b]/.test(unit)) return window.textWidth(unit);
            const code = window.convertEscapeCharacters(unit);
            if (!code.startsWith("\x1b")) return window.textWidth(code);
            if (code === "\x1b{") window.makeFontBigger();
            else if (code === "\x1b}") window.makeFontSmaller();
            else if (/^\x1bFS\[\d+\]$/i.test(code) && Utils.RPGMAKER_NAME === "MZ") {
                window.contents.fontSize = Number(code.slice(4, -1));
            } else if (/^\x1bI\[\d+\]$/i.test(code)) {
                return (ImageManager.iconWidth || Window_Base._iconWidth || 32) + 4;
            }
            return 0;
        }
        let output = "";
        let width = 0;
        function breakLine(separator, size) {
            output += separator;
            width = 0;
            // A native page turn can reset a smaller font at any line break.
            window.contents.fontSize = separator === "\f" ? baseSize : Math.max(baseSize, size);
        }
        try {
            for (const word of text.match(/\r?\n|\f|(?:[\\\x1b][a-z]+\[[^\]\r\n]*\]|\S)+/gi) || []) {
                if (/^[\r\n\f]/.test(word)) {
                    breakLine(word, window.contents.fontSize);
                    continue;
                }
                const units = textParts(word, true).flatMap((part, i) => (i % 2 ? [part] : Array.from(part)));
                const size = window.contents.fontSize;
                const gap = width ? window.textWidth(" ") : 0;
                const advance = units.reduce((sum, unit) => sum + measure(unit), 0);
                if (width + gap + advance <= maxWidth) {
                    output += (width ? " " : "") + word;
                    width += gap + advance;
                    continue;
                }
                if (width) breakLine("\n", size);
                else window.contents.fontSize = size;
                for (const unit of units) {
                    let step = measure(unit);
                    if (width && width + step > maxWidth) {
                        breakLine("\n", window.contents.fontSize);
                        step = measure(unit);
                    }
                    output += unit;
                    width += step;
                }
            }
            return output;
        } finally {
            window.contents.fontSize = baseSize;
        }
    }

    function splitScrollingText(text) {
        const blocks = [];
        let lines = [];
        let length = 0;
        for (const line of text.split("\n")) {
            if (lines.length && (lines.length >= 6 || length + line.length > 240)) {
                blocks.push(lines.join("\n"));
                lines = [];
                length = 0;
            }
            lines.push(line);
            length += line.length + 1;
        }
        if (lines.length) blocks.push(lines.join("\n"));
        return blocks;
    }

    function getDialogue(window, message, source, options, scrolling) {
        const existing = pendingDialogue.get(window);
        if (existing?.queue === message._texts && existing.source === source) {
            if (existing.waitingFor.some((job) => job.codes && failed.has(job.key))) {
                existing.waitingFor.length = 0;
                lookup(source, options, existing.waitingFor);
            }
            return existing;
        }

        const blocks = scrolling ? splitScrollingText(source) : [source];
        const record = { source, queue: message._texts, deadline: Date.now() + 2500, waitingFor: [], blocks };
        pendingDialogue.set(window, record);
        lookup(blocks[0], options, record.waitingFor);
        for (const block of blocks.slice(1)) lookup(block, { ...options, priority: false });
        if (!scrolling) {
            if (message.speakerName?.()) lookupLabel(message.speakerName());
            for (const choice of message.choices()) lookupChoice(choice);
        }
        return record;
    }

    const originalScrollStart = Window_ScrollText.prototype.startMessage;
    function patchNativeMessageStart(prototype, scrolling) {
        const start = prototype.startMessage;
        prototype.startMessage = function () {
            const message = $gameMessage;
            const source = message.allText();
            const options = dialogueOptions(message, scrolling);
            let rendered = source;
            if (enabled && source) {
                const record = getDialogue(this, message, source, options, scrolling);
                if (
                    Date.now() < record.deadline &&
                    record.waitingFor.some((job) => jobs.get(job.key) === job)
                ) {
                    // The message update loop calls startMessage again in the same frame.
                    if (!scrolling) this.startWait(1);
                    return;
                }
                rendered = record.blocks
                    .map((block, index) =>
                        lookup(block, {
                            ...options,
                            priority: index === 0,
                        }),
                    )
                    .join("\n");
                if (rendered !== source) rendered = wrapMessage(this, rendered, scrolling);
            }
            drawnDialogue.set(this, { source, options, rendered, queue: message._texts });
            return withMessageText(message, rendered, () => start.apply(this, arguments));
        };
    }

    patchNativeMessageStart(Window_Message.prototype, false);
    patchNativeMessageStart(Window_ScrollText.prototype, true);

    const needsNewPage = Window_Message.prototype.needsNewPage;
    Window_Message.prototype.needsNewPage = function (state) {
        if (needsNewPage.apply(this, arguments)) return true;
        // Some plugins size the bitmap to the outer window, including its padding.
        if (state.y > 0 && state.y + state.height > (this.innerHeight ?? this.contentsHeight())) {
            const record = drawnDialogue.get(this);
            return record?.rendered !== record?.source && !this.isEndOfText(state);
        }
        return false;
    };

    const endMessageText = Window_Message.prototype.onEndOfText;
    Window_Message.prototype.onEndOfText = function () {
        const result = endMessageText.apply(this, arguments);
        refreshDialogueTranslations();
        return result;
    };

    const clearInterpreter = Game_Interpreter.prototype.clear;
    Game_Interpreter.prototype.clear = function () {
        recentPagesByInterpreter.delete(this);
        return clearInterpreter.apply(this, arguments);
    };

    function rememberDialoguePage(interpreter, message, source) {
        const mapId = $gameMap?.mapId();
        const prior = recentPagesByInterpreter.get(interpreter);
        const pages = prior && prior.mapId === mapId ? prior.pages : [];
        precedingPagesByQueue.set(message._texts, pages);

        const plain = plainPage(source);
        if (!sourceScript.test(plain)) return pages;
        const speaker = message.speakerName?.();
        const page = (speaker ? "[" + speaker + "] " : "") + plain.slice(-160);
        const recent = [...pages.slice(-1), page];
        recentPagesByInterpreter.set(interpreter, { mapId, pages: recent });
        return recent;
    }

    // Balloon, flash, shake, wait, picture operations and sound effects keep the same event path.
    const presentationCommands = new Set([213, 224, 225, 230, 231, 232, 233, 234, 235, 250]);
    const showEventText = Game_Interpreter.prototype.command101;
    Game_Interpreter.prototype.command101 = function () {
        const busy = $gameMessage.isBusy();
        const result = showEventText.apply(this, arguments);
        if (busy || !$gameMessage.hasText()) return result;
        const source = $gameMessage.allText();
        const recent = dialogueHistory ? rememberDialoguePage(this, $gameMessage, source) : undefined;
        if (!enabled) return result;
        lookup(source, dialogueOptions($gameMessage, false));

        let nextIndex = this._index + (Utils.RPGMAKER_NAME === "MZ" ? 1 : 0);
        while (presentationCommands.has(this._list?.[nextIndex]?.code)) nextIndex++;
        const next = this._list?.[nextIndex];
        if (next?.code === 101) {
            const lines = [];
            for (let index = nextIndex + 1; this._list[index]?.code === 401; index++) {
                lines.push(this._list[index].parameters[0]);
            }
            const speaker = Utils.RPGMAKER_NAME === "MZ" ? next.parameters[4] : undefined;
            lookup(lines.join("\n"), { speaker, previousPages: recent, paragraph: true });
        }
        return result;
    };

    const originalChoiceName = Window_ChoiceList.prototype.commandName;
    Window_ChoiceList.prototype.commandName = function () {
        const name = originalChoiceName.apply(this, arguments);
        return lookupChoice(name, true);
    };

    const originalChoiceWidth = Window_ChoiceList.prototype.maxChoiceWidth;
    Window_ChoiceList.prototype.maxChoiceWidth = function () {
        if (!enabled) return originalChoiceWidth.apply(this, arguments);
        let width = 96;
        for (const choice of $gameMessage.choices()) {
            const label = lookupChoice(choice, true);
            const measured = this.textSizeEx
                ? Math.ceil(this.textSizeEx(label).width) + this.itemPadding() * 2
                : this.textWidthEx(label) + this.textPadding() * 2;
            width = Math.max(width, measured);
        }
        return width;
    };

    const originalChoiceStart = Window_ChoiceList.prototype.start;
    Window_ChoiceList.prototype.start = function () {
        const result = originalChoiceStart.apply(this, arguments);
        drawnChoiceLabels.set(
            this,
            this._list.map((_, index) => this.commandName(index)),
        );
        return result;
    };

    const originalSetSpeakerName =
        typeof Window_NameBox === "undefined" ? null : Window_NameBox.prototype.setName;
    if (originalSetSpeakerName) {
        Window_NameBox.prototype.setName = function (name) {
            originalSpeakerNames.set(this, name);
            return originalSetSpeakerName.call(this, lookupLabel(name, true));
        };
    }

    function fitsMessagePage(window, text) {
        if (text.includes("\f") || Utils.containsArabic?.(text)) return false;
        const height = window.innerHeight ?? window.contentsHeight();
        if (!/\\(?:[{}]|FS)/i.test(text)) return text.split("\n").length * window.lineHeight() <= height;

        // Measure without processing message commands, which could replay waits and pauses.
        window.resetFontSettings();
        const converted = window.convertEscapeCharacters(text);
        if (Utils.RPGMAKER_NAME === "MV") {
            return window.calcTextHeight({ text: converted, index: 0 }, true) <= height;
        }
        const spacing = window.lineHeight() - $gameSystem.mainFontSize();
        let total = 0;
        for (const line of converted.split("\n")) total += window.maxFontSizeInLine(line) + spacing;
        window.resetFontSettings();
        return total <= height;
    }

    function redrawSettledMessage(window, record) {
        const candidate = enabled ? lookup(record.source, record.options) : record.source;
        const rendered = candidate === record.source ? candidate : wrapMessage(window, candidate, false);
        if (rendered === record.rendered) return;
        if (!fitsMessagePage(window, record.rendered) || !fitsMessagePage(window, rendered)) return;

        const x = window.newLineX({ rtl: false });
        const width = window.contentsWidth() - x;
        window.contents.clearRect(x, 0, width, window.contentsHeight());
        const paintText = rendered.replace(/\\(?:\\|[$.|^!><])/g, (code) => (code === "\\\\" ? code : ""));
        Window_Base.prototype.drawTextEx.call(window, paintText, x, 0, width);
        record.rendered = rendered;
    }

    function refreshScrollingTranslation(window) {
        const record = drawnDialogue.get(window);
        if (record?.queue !== $gameMessage._texts || !window._text || !$gameMessage.scrollMode()) return;
        const candidate = enabled
            ? splitScrollingText(record.source)
                  .map((text) => lookup(text, { priority: false }))
                  .join("\n")
            : record.source;
        const rendered = candidate === record.source ? candidate : wrapMessage(window, candidate, true);
        if (rendered === record.rendered) return;

        const mz = typeof window._scrollY === "number";
        const offset = mz ? window._scrollY : window.origin.y;
        withMessageText($gameMessage, rendered, () => originalScrollStart.call(window));
        if (mz) {
            window._scrollY = Math.min(offset, window._allTextHeight - 1);
            window._blockIndex = Math.floor(window._scrollY / window._blockHeight);
            window.origin.y = window._scrollY % window._blockHeight;
            window.refresh();
        } else {
            window.origin.y = Math.min(offset, window.contents.height - 1);
        }
        record.rendered = rendered;
    }

    function refreshDialogueTranslations() {
        if (!$gameMessage) return;
        const scene = SceneManager._scene;
        if (scene?._scrollTextWindow) refreshScrollingTranslation(scene._scrollTextWindow);
        const window = scene?._messageWindow;
        if (!window) return;
        const choice = window._choiceListWindow || window._choiceWindow;
        if (choice?.active) {
            const labels = choice._list.map((_, index) => choice.commandName(index));
            const previous = drawnChoiceLabels.get(choice);
            if (
                !previous ||
                labels.length !== previous.length ||
                labels.some((label, i) => label !== previous[i])
            ) {
                choice.updatePlacement();
                choice.placeCancelButton?.();
                if (choice.textSizeEx) choice.createContents();
                choice.refresh();
                if (choice.refreshCursor) choice.refreshCursor();
                else choice.updateCursor();
                drawnChoiceLabels.set(choice, labels);
            }
        }

        const box = window._nameBoxWindow;
        const name = box && originalSpeakerNames.get(box);
        if (box?.openness && name) {
            const displayName = lookupLabel(name, true);
            if (displayName !== box._name) {
                originalSetSpeakerName.call(box, displayName);
                box.start();
            }
        }

        const record = drawnDialogue.get(window);
        if (
            record?.queue === $gameMessage._texts &&
            window.isOpen() &&
            !window._textState &&
            (window.pause || choice?.active)
        ) {
            redrawSettledMessage(window, record);
        }
    }
})();

/*:
 * @target MV MZ
 * @plugindesc Translate the current dialogue or choices on demand in NW.js.
 *
 * @param enabled
 * @type boolean
 * @default true
 *
 * @param hotkey
 * @desc KeyboardEvent.key value used to show or hide the translation.
 * @default F6
 *
 * @param endpoint
 * @desc Full URL of the local chat completions endpoint.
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
 * @help
 * In an open dialogue or choice window, press F6 to show its translation.
 * Press F6 again to hide it. Advancing the page clears the translation.
 * Start a PLaMo 3 llama-server separately. Run the game in modern NW.js.
 */
(function () {
    "use strict";

    const params = PluginManager.parameters("OnDemandTranslation");
    if (params.enabled === "false" || typeof require !== "function") return;

    const hotkey = params.hotkey || "F6";
    const endpoint = params.endpoint || "http://127.0.0.1:18080/v1/chat/completions";
    const model = params.model || "plamo-3-translate";
    const sourceLanguage = params.sourceLanguage || "ja";
    const targetLanguage = params.targetLanguage || "en";
    const cacheKey = JSON.stringify(["OnDemandTranslation:1", endpoint, model, sourceLanguage, targetLanguage]);
    const cache = loadCache();
    const pageByWindow = new WeakMap();
    let active;
    let overlay;

    function loadCache() {
        try {
            return new Map(JSON.parse(localStorage.getItem(cacheKey) || "[]"));
        } catch (_) {
            return new Map();
        }
    }

    function cacheTranslation(key, translation) {
        cache.set(key, translation);
        if (cache.size > 256) cache.delete(cache.keys().next().value);
        try {
            localStorage.setItem(cacheKey, JSON.stringify(Array.from(cache)));
        } catch (_) {}
    }

    const newPage = Window_Message.prototype.newPage;
    Window_Message.prototype.newPage = function (textState) {
        const result = newPage.apply(this, arguments);
        pageByWindow.set(this, { textState, start: textState.index });
        return result;
    };

    const updateScene = SceneManager.updateScene;
    SceneManager.updateScene = function () {
        const result = updateScene.apply(this, arguments);
        if (active) {
            if (!isCurrent(active)) {
                dismiss();
            } else if (active.revealing && (!active.messageWindow._textState || active.messageWindow.pause)) {
                const snapshot = currentMessage();
                dismiss();
                if (snapshot) openTranslation(snapshot);
            }
        }
        return result;
    };

    function plainText(text) {
        return text
            .replace(/\x1b(?:[A-Z]+(?:\[[^\]\n]*\])?|[$.|^!><{}\\])/gi, "")
            .replace(/\x1b/g, "")
            .trim();
    }

    function choiceWindowOf(scene, messageWindow) {
        return scene._choiceListWindow || messageWindow._choiceListWindow || messageWindow._choiceWindow;
    }

    function currentMessage() {
        const scene = SceneManager._scene;
        const messageWindow = scene && scene._messageWindow;
        const message = $gameMessage;
        if (!messageWindow || !message) return;

        const page = pageByWindow.get(messageWindow);
        const choiceWindow = choiceWindowOf(scene, messageWindow);
        const choicesVisible = Boolean(choiceWindow && choiceWindow.active);
        const linesVisible = page && message.hasText() && messageWindow.isOpen();
        const end = linesVisible ? page.textState.index : undefined;
        const revealing = Boolean(linesVisible && messageWindow._textState && !messageWindow.pause);
        const text = end === undefined ? "" : plainText(page.textState.text.slice(page.start, end));
        const choices = choicesVisible
            ? message.choices().map(choice => plainText(choiceWindow.convertEscapeCharacters(choice)))
            : [];
        if (!revealing && !text && !choices.some(Boolean)) return;

        const speaker = typeof message.speakerName === "function"
            ? plainText(messageWindow.convertEscapeCharacters(message.speakerName()))
            : "";
        return {
            scene, message, messageWindow, page, choicesVisible, revealing, end, text, choices, speaker,
            textQueue: message._texts,
            choiceQueue: message._choices,
            controller: new AbortController()
        };
    }

    function isCurrent(snapshot) {
        const { scene, message, messageWindow, page, choicesVisible, revealing, end, textQueue, choiceQueue } = snapshot;
        if (SceneManager._scene !== scene || $gameMessage !== message) return false;
        if (pageByWindow.get(messageWindow) !== page || message._texts !== textQueue || message._choices !== choiceQueue) return false;
        if (revealing) return messageWindow.isOpen();
        if (end !== undefined && (!messageWindow.isOpen() || page.textState.index !== end)) return false;
        const choiceWindow = choiceWindowOf(scene, messageWindow);
        return choicesVisible === Boolean(choiceWindow && choiceWindow.active);
    }

    function show(state, body, choices) {
        if (!overlay) {
            overlay = document.createElement("section");
            overlay.id = "on-demand-translation";
            overlay.setAttribute("aria-live", "polite");
            Object.assign(overlay.style, {
                position: "fixed",
                zIndex: "10000",
                left: "50%",
                transform: "translateX(-50%)",
                width: "min(680px, calc(100vw - 32px))",
                boxSizing: "border-box",
                padding: "12px 17px",
                border: "1px solid #6e7689",
                borderRadius: "8px",
                background: "#141925",
                color: "#f3f5fb",
                font: "16px/1.45 system-ui, sans-serif",
                whiteSpace: "pre-wrap",
                overflowWrap: "anywhere",
                pointerEvents: "none",
                boxShadow: "0 4px 18px #0008"
            });
            document.body.appendChild(overlay);
        }
        const onTop = active.message.positionType() !== 0;
        overlay.style.top = onTop ? "16px" : "auto";
        overlay.style.bottom = onTop ? "auto" : "16px";
        overlay.dataset.state = state;
        overlay.textContent = body;
        if (choices && choices.length) {
            const list = document.createElement("ol");
            list.style.margin = body ? "8px 0 0" : "0";
            list.style.paddingInlineStart = "24px";
            for (const choice of choices) {
                const row = document.createElement("li");
                row.textContent = choice;
                list.appendChild(row);
            }
            overlay.appendChild(list);
        }
    }

    function dismiss() {
        if (active) active.controller.abort();
        active = undefined;
        if (overlay) overlay.remove();
        overlay = undefined;
    }

    function requestTranslation(text, context, signal) {
        const key = JSON.stringify([text, context]);
        if (!text || cache.has(key)) return Promise.resolve(text ? cache.get(key) : "");

        return post({
            model,
            messages: [{ role: "user", content: text }],
            chat_template_kwargs: {
                source_lang: sourceLanguage,
                target_lang: targetLanguage,
                ...(context ? { context } : {})
            },
            temperature: 0,
            max_tokens: 384,
            stop: ["<|plamo:tag|>", "<|plamo:bos|>"]
        }, signal).then(response => {
            const choice = response.choices && response.choices[0];
            const content = choice && choice.message && choice.message.content;
            if (choice?.finish_reason !== "stop" || typeof content !== "string" || !content.trim()) {
                throw new Error("Incomplete translation");
            }
            const translation = content.trim();
            cacheTranslation(key, translation);
            return translation;
        });
    }

    function post(payload, signal) {
        return new Promise((resolve, reject) => {
            const url = new URL(endpoint);
            if (url.protocol !== "http:" && url.protocol !== "https:") {
                throw new Error("Expected an HTTP or HTTPS endpoint");
            }
            const data = JSON.stringify(payload);
            const client = require(url.protocol === "https:" ? "https" : "http");
            const request = client.request(url.href, {
                method: "POST",
                headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) }
            }, response => {
                if (response.statusCode !== 200) {
                    response.resume();
                    reject(new Error("HTTP " + response.statusCode));
                    return;
                }
                response.setEncoding("utf8");
                let body = "";
                response.on("data", chunk => {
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
            });
            const cancel = () => request.destroy(new Error("Translation cancelled"));
            const timeout = setTimeout(() => request.destroy(new Error("Translation timed out")), 30000);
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

    async function translate(snapshot) {
        const { text, speaker, choices, controller } = snapshot;
        const context = speaker ? "Speaker: " + speaker : "";
        try {
            const translation = await requestTranslation(text, context, controller.signal);
            const translatedChoices = [];
            const choiceContext = [context, text].filter(Boolean).join("\n");
            for (const choice of choices) {
                if (active !== snapshot || !isCurrent(snapshot)) return;
                translatedChoices.push(await requestTranslation(choice, choiceContext, controller.signal));
            }
            if (active === snapshot && isCurrent(snapshot)) show("ready", translation, translatedChoices);
        } catch (error) {
            if (active !== snapshot || !isCurrent(snapshot)) return;
            console.warn("OnDemandTranslation:", error.message);
            show("error", "Translation unavailable. " + hotkey + " to retry.");
        }
    }

    function openTranslation(snapshot) {
        active = snapshot;
        if (snapshot.revealing) {
            show("loading", "Waiting for dialogue…");
        } else {
            show("loading", "Translating…");
            translate(snapshot);
        }
    }

    window.addEventListener("keydown", event => {
        if (event.key !== hotkey || event.repeat || event.isComposing || event.ctrlKey || event.altKey || event.metaKey) return;
        const previous = active;
        if (previous && isCurrent(previous)) {
            const retry = overlay.dataset.state === "error";
            event.preventDefault();
            event.stopImmediatePropagation();
            dismiss();
            if (!retry) return;
        }
        const snapshot = currentMessage();
        if (!snapshot) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        dismiss();
        openTranslation(snapshot);
    }, true);
})();

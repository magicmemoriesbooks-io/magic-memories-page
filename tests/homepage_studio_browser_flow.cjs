const fs = require("node:fs");
const { spawn } = require("node:child_process");
const path = require("node:path");
const { exerciseGalleryControls, verifyGalleryControls } = require("./homepage_gallery_controls.cjs");

const [chromiumPath, origin, sessionCookie, profilePath, flowMode] = process.argv.slice(2);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let currentPhase = "browser-start";
let phaseStarted = Date.now();
const phaseTimings = {};
function phase(name) {
  phaseTimings[currentPhase] = Date.now() - phaseStarted;
  process.stderr.write(JSON.stringify({phase: currentPhase, elapsedMs: phaseTimings[currentPhase], next: name}) + "\n");
  currentPhase = name;
  phaseStarted = Date.now();
}

async function waitFor(check, label, timeoutMs = 20000) {
  const start = Date.now();
  let lastError;
  while (Date.now() - start < timeoutMs) {
    try {
      const result = await check();
      if (result) return result;
    } catch (error) {
      lastError = error;
    }
    await sleep(100);
  }
  throw new Error(`[${currentPhase}] Timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ""}`);
}

async function main() {
  fs.mkdirSync(profilePath, { recursive: true });
  const browser = spawn(
    chromiumPath,
    [
      "--headless=new",
      "--no-sandbox",
      "--disable-gpu",
      "--disable-dev-shm-usage",
      "--disable-background-networking",
      "--no-first-run",
      "--remote-debugging-port=0",
      "--remote-debugging-address=127.0.0.1",
      "--remote-allow-origins=*",
      `--user-data-dir=${profilePath}`,
      "about:blank",
    ],
    { stdio: "ignore" },
  );

  let socket;
  try {
    const activePortFile = path.join(profilePath, "DevToolsActivePort");
    await waitFor(() => fs.existsSync(activePortFile), "Chromium remote debugging");
    const port = fs.readFileSync(activePortFile, "utf8").split("\n")[0];
    const targetResponse = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, {
      method: "PUT",
    });
    if (!targetResponse.ok) throw new Error(`Could not create browser tab: ${targetResponse.status}`);
    const target = await targetResponse.json();
    socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      socket.addEventListener("open", resolve, { once: true });
      socket.addEventListener("error", reject, { once: true });
    });

    let nextId = 0;
    const pending = new Map();
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (message.method === "Runtime.exceptionThrown") {
        const details = message.params?.exceptionDetails;
        process.stderr.write(JSON.stringify({
          browserException: details?.exception?.description || details?.text || "unknown exception",
          lineNumber: details?.lineNumber,
          columnNumber: details?.columnNumber,
          scriptId: details?.scriptId,
        }) + "\n");
      }
      if (message.method === "Page.javascriptDialogOpening" &&
          String(message.params?.message || "").startsWith("Volver a crear las cuatro vistas")) {
        socket.send(JSON.stringify({
          id: ++nextId,
          method: "Page.handleJavaScriptDialog",
          params: { accept: true },
        }));
        return;
      }
      if (!message.id) return;
      const request = pending.get(message.id);
      if (!request) return;
      pending.delete(message.id);
      clearTimeout(request.timer);
      if (message.error) request.reject(new Error(message.error.message));
      else request.resolve(message.result || {});
    });
    const cdp = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++nextId;
      const timeoutMs = flowMode === "roundtrip" ? 12000 : 90000;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`[${currentPhase}] CDP ${method} exceeded ${timeoutMs}ms`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      socket.send(JSON.stringify({ id, method, params }));
    });
    const evaluate = async (expression) => {
      const result = await cdp("Runtime.evaluate", {
        expression,
        awaitPromise: true,
        returnByValue: true,
      });
      if (result.exceptionDetails) {
        throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
      }
      return result.result?.value;
    };

    await cdp("Page.enable");
    await cdp("Runtime.enable");
    await cdp("Network.enable");
    await cdp("Network.setCookie", {
      name: "session",
      value: sessionCookie,
      url: origin,
      httpOnly: true,
      secure: false,
      sameSite: "Lax",
    });
    phase("editor-load");
    if (flowMode === "christmas-locale-geometry") {
      await cdp("Emulation.setDeviceMetricsOverride", {
        width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false,
      });
    }
    if (flowMode === "tablet-card-layer-editing") {
      await cdp("Emulation.setDeviceMetricsOverride", {
        width: 1600, height: 1200, deviceScaleFactor: 1, mobile: false,
      });
    }
    await cdp("Page.navigate", {
      url: `${origin}/admin/book-studio/homepage-studio`,
    });
    await waitFor(
      () => evaluate(`(() => {
        const frame = document.querySelector("#hsStage");
        const preview = frame && frame.contentDocument;
        const save = document.querySelector("#hsSave");
        const overlay = document.querySelector("#hsOverlay");
        return !!(
          save &&
          !save.disabled &&
          preview &&
          preview.querySelector("#homepageHero") &&
          overlay &&
          !overlay.classList.contains("visible")
        );
      })()`),
      "the authenticated editor and its preview",
      flowMode === "christmas-locale-geometry" ? 60000 : 20000,
    );

    if (flowMode === "visual-manager") {
      await require("./homepage_visual_manager.cjs")({
        cdp, evaluate, wait: waitFor, sleep, origin, output: profilePath,
      });
      return;
    }
    if (flowMode === "tablet-card-layer-editing") {
      let activeMode = "desktop";
      const waitInside = async (mode, locale) => waitFor(
        () => evaluate(`(() => {
          const frame = document.querySelector("#hsStage");
          const preview = frame?.contentDocument;
          return document.querySelector("#hsViewportLabel")?.textContent.includes(
            ${JSON.stringify(mode === "tablet" ? "Tablet 768" : "Tablet 1024")}
          ) &&
          document.querySelector("#hsLanguage")?.value === ${JSON.stringify(locale)} &&
          preview?.documentElement?.dataset.homepageLayoutMode === ${JSON.stringify(mode)} &&
          preview?.defaultView?.innerWidth === ${mode === "tablet" ? 768 : 1024} &&
          frame?.src.includes("lang=" + ${JSON.stringify(locale)}) &&
          !document.querySelector("#hsSave")?.disabled &&
          !document.querySelector("#hsOverlay")?.classList.contains("visible");
        })()`),
        `${mode} ${locale} preview`,
      );
      const setMode = async mode => {
        await evaluate(`document.querySelector('[data-mode="${mode}"]').click()`);
        activeMode = mode;
        await waitInside(mode, await evaluate(`document.querySelector("#hsLanguage").value`));
      };
      const setLanguage = async locale => {
        await evaluate(`(() => {
          const select = document.querySelector("#hsLanguage");
          select.value = ${JSON.stringify(locale)};
          select.dispatchEvent(new Event("change", {bubbles: true}));
        })()`);
        await waitInside(activeMode, locale);
      };
      const targetPoint = async selector => {
        const point = await evaluate(`(() => {
          const frame = document.querySelector("#hsStage");
          const preview = frame?.contentDocument;
          const element = preview?.querySelector(${JSON.stringify(selector)});
          if (!frame || !preview || !element) throw new Error("Missing Tablet layer: " + ${JSON.stringify(selector)});
          element.scrollIntoView({block: "center", inline: "center", behavior: "instant"});
          const box = element.getBoundingClientRect();
          const frameBox = frame.getBoundingClientRect();
          const sx = frameBox.width / (preview.documentElement.clientWidth || preview.defaultView.innerWidth);
          const sy = frameBox.height / (preview.documentElement.clientHeight || preview.defaultView.innerHeight);
          return {
            x: frameBox.left + (box.left + box.width / 2) * sx,
            y: frameBox.top + (box.top + box.height / 2) * sy,
            top: box.top, left: box.left, width: box.width, height: box.height,
          };
        })()`);
        if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
          throw new Error(`Could not locate Tablet layer ${selector}`);
        }
        return point;
      };
      const drag = async (selector, dx, dy) => {
        const point = await targetPoint(selector);
        await cdp("Input.dispatchMouseEvent", {
          type: "mouseMoved", x: point.x, y: point.y, button: "none", buttons: 0,
        });
        await cdp("Input.dispatchMouseEvent", {
          type: "mousePressed", x: point.x, y: point.y, button: "left", buttons: 1, clickCount: 1,
        });
        await cdp("Input.dispatchMouseEvent", {
          type: "mouseMoved", x: point.x + dx, y: point.y + dy, button: "left", buttons: 1,
        });
        await sleep(180);
        await cdp("Input.dispatchMouseEvent", {
          type: "mouseReleased", x: point.x + dx, y: point.y + dy, button: "left", buttons: 0,
        });
        await sleep(220);
        return point;
      };
      const clickLayer = async selector => {
        const point = await targetPoint(selector);
        await cdp("Input.dispatchMouseEvent", {
          type: "mouseMoved", x: point.x, y: point.y, button: "none", buttons: 0,
        });
        await cdp("Input.dispatchMouseEvent", {
          type: "mousePressed", x: point.x, y: point.y, button: "left", buttons: 1, clickCount: 1,
        });
        await cdp("Input.dispatchMouseEvent", {
          type: "mouseReleased", x: point.x, y: point.y, button: "left", buttons: 0, clickCount: 1,
        });
        await sleep(160);
        return point;
      };
      const readLayer = async (mode, locale) => evaluate(`(async () => {
        const config = await fetch("/api/admin/book-studio/homepage-studio/config").then(r => r.json());
        const geometry = config.draft.localized_geometry[${JSON.stringify(locale)}];
        const positions = geometry.responsive_text_positions?.[${JSON.stringify(mode)}] || {};
        const pageElements = geometry.page_elements?.[${JSON.stringify(mode)}] || {};
        const title = document.querySelector("#hsStage")?.contentDocument?.querySelector(
          '[data-homepage-movable-key="product-text-express-title-0"]'
        );
        const image = document.querySelector("#hsStage")?.contentDocument?.querySelector(
          '[data-homepage-movable-key="product-image-express"]'
        );
        const textX = document.querySelector('[data-responsive-text-axis="x"]');
        const textY = document.querySelector('[data-responsive-text-axis="y"]');
        const objectX = document.querySelector('#hsInspector input[data-axis="x"]');
        const objectY = document.querySelector('#hsInspector input[data-axis="y"]');
        const titleRect = title?.getBoundingClientRect();
        const imageRect = image?.getBoundingClientRect();
        return {
          titlePosition: textX && textY
            ? {x: Number(textX.value), y: Number(textY.value)}
            : positions["product:express:title"] || {x: 0, y: 0},
          titleBox: titleRect ? {left: titleRect.left, top: titleRect.top} : null,
          imagePosition: objectX && objectY
            ? {x: Number(objectX.value), y: Number(objectY.value)}
            : pageElements["product-image-express"] || null,
          imageBox: imageRect ? {left: imageRect.left, top: imageRect.top} : null,
          copyEditor: document.querySelector("#hsResponsiveCopy")?.value || null,
          imagePicker: Boolean(document.querySelector('[data-responsive-image-target="product:express:image"]')),
        };
      })()`);

      await setMode("tablet");
      const titleSelector = '[data-homepage-movable-key="product-text-express-title-0"]';
      const imageSelector = '[data-homepage-movable-key="product-image-express"]';
      const spanishTitleBefore = await readLayer("tablet", "es");
      await drag(titleSelector, 0, -32);
      const spanishTitleAfter = await readLayer("tablet", "es");
      if (!spanishTitleAfter.copyEditor) {
        throw new Error("Clicking and dragging the Spanish product title did not open its editable text controls");
      }
      const spanishImageBefore = await readLayer("tablet", "es");
      await drag(imageSelector, 24, 16);
      const spanishImageAfter = await readLayer("tablet", "es");

      await setMode("tablet_large");
      const spanishLargeBefore = await readLayer("tablet_large", "es");
      await drag(titleSelector, 0, -24);
      const spanishLargeAfter = await readLayer("tablet_large", "es");

      await setLanguage("en");
      const englishBefore = await readLayer("tablet_large", "en");
      await drag(titleSelector, 16, 0);
      const englishAfter = await readLayer("tablet_large", "en");
      if (!englishAfter.copyEditor) {
        throw new Error("Clicking the English product title did not open its editable text controls");
      }
      await evaluate(`(() => {
        const editor = document.querySelector("#hsResponsiveCopy");
        if (!editor) throw new Error("The Tablet product text editor is missing");
        editor.focus();
        editor.select();
      })()`);
      await cdp("Input.insertText", { text: "Tablet English edit verified" });
      await sleep(180);
      const englishEdited = await evaluate(`document.querySelector("#hsResponsiveCopy")?.value || ""`);
      await evaluate(`document.querySelector("#hsSave").click()`);
      await waitFor(
        () => evaluate(`document.querySelector("#hsStatusText")?.textContent.trim() === "Borrador guardado"`),
        "saved English Tablet text and content",
      );
      const saved = await evaluate(`fetch("/api/admin/book-studio/homepage-studio/config").then(r => r.json())`);
      const stored = saved.draft.localized_geometry;
      const savedProduct = saved.draft.product_cards.find(card => card.id === "express");

      await cdp("Page.reload", { ignoreCache: true });
      activeMode = "desktop";
      await waitFor(
        () => evaluate(`(() => {
          const frame = document.querySelector("#hsStage");
          return !document.querySelector("#hsOverlay")?.classList.contains("visible") &&
            frame?.contentDocument?.querySelector("#homepageHero") &&
            !document.querySelector("#hsSave")?.disabled;
        })()`),
        "reloaded editor after saving Tablet product layers",
        60000,
      );
      await setMode("tablet_large");
      await setLanguage("en");
      await clickLayer(titleSelector);
      const reloaded = await readLayer("tablet_large", "en");
      const response = {
        spanishTitleBefore: spanishTitleBefore.titlePosition,
        spanishTitleAfter: spanishTitleAfter.titlePosition,
        spanishTitleTopBefore: spanishTitleBefore.titleBox?.top,
        spanishTitleTopAfter: spanishTitleAfter.titleBox?.top,
        spanishImage: spanishImageAfter.imagePosition,
        spanishImageDelta: {
          x: (spanishImageAfter.imagePosition?.x || 0) - (spanishImageBefore.imagePosition?.x || 0),
          y: (spanishImageAfter.imagePosition?.y || 0) - (spanishImageBefore.imagePosition?.y || 0),
        },
        spanishLargeTitleBefore: spanishLargeBefore.titlePosition,
        spanishLargeTitleAfter: spanishLargeAfter.titlePosition,
        englishTitleBefore: englishBefore.titlePosition,
        englishTitleAfter: englishAfter.titlePosition,
        englishTitleEdited: savedProduct?.title?.en,
        englishInputAfterTyping: englishEdited,
        spanishTabletSaved: stored.es.page_elements.tablet["product-image-express"],
        spanishTabletLargeY: stored.es.responsive_text_positions.tablet_large["product:express:title"]?.y,
        englishTabletLargeY: stored.en.responsive_text_positions.tablet_large["product:express:title"]?.y,
        reloadedCopy: reloaded.copyEditor,
        reloadedY: reloaded.titlePosition.y,
        imagePickerVisible: spanishImageAfter.imagePicker,
      };
      process.stdout.write(`${JSON.stringify(response)}\n`);
      return;
    }
    if (flowMode === "christmas-locale-geometry") {
      const result = await evaluate(`(async () => {
        const statusOnLoad = document.querySelector("#hsStatusText")?.textContent.trim();
        const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
        const waitFor = async (check, label, timeout = 20000) => {
          const start = Date.now();
          while (Date.now() - start < timeout) {
            const value = check();
            if (value) return value;
            await sleep(100);
          }
          throw new Error("Timed out waiting for " + label);
        };
        const response = await fetch("/api/admin/book-studio/homepage-studio/config");
        const config = await response.json();
        const draft = config.draft;
        const ornament = draft?.blocks?.find(block =>
          String(block.id || "").startsWith("christmas-ornament-")
        );
        if (!ornament) throw new Error("The test draft has no Christmas ornament");
        const id = ornament.id;
        const layoutFor = locale =>
          draft.localized_geometry?.[locale]?.block_layouts?.[id]?.desktop;
        const spanishBefore = structuredClone(layoutFor("es"));
        const englishBefore = structuredClone(layoutFor("en"));
        if (!spanishBefore || !englishBefore) {
          throw new Error("The ornament is missing a locale-specific desktop layout");
        }
        const englishRow = document.querySelector(
          '[data-select-christmas-ornament="' + id + '"][data-select-christmas-language="en"]'
        );
        if (!englishRow) throw new Error("The English ornament list row is missing");
        englishRow.click();
        await waitFor(() => {
          const frame = document.querySelector("#hsStage");
          const preview = frame?.contentDocument;
          const selected = preview?.querySelector(
            '[data-homepage-block-id="' + id + '"][data-homepage-studio-block-selected="true"]'
          );
          const xField = document.querySelector('#hsInspector input[data-block-field="x"]');
          return document.querySelector("#hsLanguage")?.value === "en" &&
            !document.querySelector("#hsOverlay")?.classList.contains("visible") &&
            selected &&
            xField &&
            Number(xField.value) === Number(englishBefore.x) &&
            !document.querySelector("#hsSave").disabled;
        }, "English ornament selection and geometry");
        const frame = document.querySelector("#hsStage");
        const preview = frame.contentDocument;
        const ornamentNode = preview.querySelector(
          '[data-homepage-block-id="' + id + '"]'
        );
        const rect = ornamentNode.getBoundingClientRect();
        const scale = frame.getBoundingClientRect().width / 1440;
        const startX = rect.left + Math.min(20, rect.width / 2);
        const startY = rect.top + Math.min(20, rect.height / 2);
        const pointer = (type, x) => new PointerEvent(type, {
          bubbles: true, cancelable: true, pointerId: 41, pointerType: "mouse",
          button: 0, clientX: x, clientY: startY,
        });
        ornamentNode.dispatchEvent(pointer("pointerdown", startX));
        preview.dispatchEvent(pointer("pointermove", startX + 73 * scale));
        preview.dispatchEvent(pointer("pointerup", startX + 73 * scale));
        const changedX = Number(englishBefore.x) + 73;
        await waitFor(() =>
          Number(document.querySelector('#hsInspector input[data-block-field="x"]')?.value) === changedX,
          "dragged English ornament coordinate",
        );
        document.querySelector("#hsSave").click();
        await waitFor(
          () => ["Borrador guardado", "Error al guardar"].includes(
            document.querySelector("#hsStatusText")?.textContent.trim()
          ),
          "completed bilingual draft save",
        );
        if (document.querySelector("#hsStatusText")?.textContent.trim() === "Error al guardar") {
          throw new Error("Draft save failed: " + document.querySelector("#hsFeedback")?.textContent);
        }
        const savedResponse = await fetch("/api/admin/book-studio/homepage-studio/config");
        const savedConfig = await savedResponse.json();
        const saved = savedConfig.draft?.localized_geometry;
        const savedOrnament = {
          spanish: saved?.es?.block_layouts?.[id]?.desktop,
          english: saved?.en?.block_layouts?.[id]?.desktop,
        };
        const buttonKey = "hero-christmas-express-button";
        const buttonBefore = {
          spanish: structuredClone(draft.localized_geometry.es.page_elements.desktop[buttonKey]),
          english: structuredClone(draft.localized_geometry.en.page_elements.desktop[buttonKey]),
        };
        const previewDoc = document.querySelector("#hsStage").contentDocument;
        const buttonNode = previewDoc.querySelector(
          '[data-homepage-movable-key="' + buttonKey + '"]'
        );
        if (!buttonNode) throw new Error("The Christmas CTA is missing from the English preview");
        const buttonRect = buttonNode.getBoundingClientRect();
        const buttonScale = document.querySelector("#hsStage").getBoundingClientRect().width / 1440;
        const buttonStartX = buttonRect.left + Math.min(20, buttonRect.width / 2);
        const buttonStartY = buttonRect.top + Math.min(20, buttonRect.height / 2);
        const buttonPointer = (type, x) => new PointerEvent(type, {
          bubbles: true, cancelable: true, pointerId: 42, pointerType: "mouse",
          button: 0, clientX: x, clientY: buttonStartY,
        });
        buttonNode.dispatchEvent(buttonPointer("pointerdown", buttonStartX));
        previewDoc.dispatchEvent(buttonPointer("pointermove", buttonStartX + 61 * buttonScale));
        previewDoc.dispatchEvent(buttonPointer("pointerup", buttonStartX + 61 * buttonScale));
        const changedButtonX = Number(buttonBefore.english.x) + 61;
        await waitFor(() =>
          Number(document.querySelector('#hsInspector input[data-axis="x"]')?.value) === changedButtonX,
          "dragged English Christmas CTA coordinate",
        );
        await waitFor(
          () => !document.querySelector("#hsSave").disabled,
          "homepage studio ready for Christmas CTA save",
        );
        document.querySelector("#hsSave").click();
        await waitFor(
          () => ["Borrador guardado", "Error al guardar"].includes(
            document.querySelector("#hsStatusText")?.textContent.trim()
          ),
          "completed Christmas CTA save",
        );
        if (document.querySelector("#hsStatusText")?.textContent.trim() === "Error al guardar") {
          throw new Error("Christmas CTA save failed: " + document.querySelector("#hsFeedback")?.textContent);
        }
        const finalResponse = await fetch("/api/admin/book-studio/homepage-studio/config");
        const finalConfig = await finalResponse.json();
        const finalGeometry = finalConfig.draft?.localized_geometry;
        return {
          id,
          statusOnLoad,
          spanishBefore,
          englishBefore,
          spanishAfter: savedOrnament.spanish,
          englishAfter: savedOrnament.english,
          buttonBefore,
          buttonSpanishAfter: finalGeometry?.es?.page_elements?.desktop?.[buttonKey],
          buttonEnglishAfter: finalGeometry?.en?.page_elements?.desktop?.[buttonKey],
        };
      })()`);
      process.stdout.write(`${JSON.stringify(result)}\n`);
      return;
    }
    if (flowMode === "christmas-tablet-editor") {
      const result = await evaluate(`(async () => {
        const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
        const waitFor = async (check, label, timeout = 20000) => {
          const start = Date.now();
          while (Date.now() - start < timeout) {
            const value = check();
            if (value) return value;
            await sleep(100);
          }
          throw new Error("Timed out waiting for " + label);
        };
        const response = await fetch("/api/admin/book-studio/homepage-studio/config");
        const config = await response.json();
        const draft = config.draft;
        const ornament = draft?.blocks?.find(block =>
          String(block.id || "").startsWith("christmas-ornament-")
        );
        if (!ornament) throw new Error("The test draft has no Christmas ornament");
        const id = ornament.id;
        const xFor = locale => draft.localized_geometry?.[locale]?.block_layouts?.[id]?.tablet?.x;
        const spanishBefore = Number(xFor("es"));
        const englishBefore = Number(xFor("en"));
        if (!Number.isFinite(spanishBefore) || !Number.isFinite(englishBefore)) {
          throw new Error("Tablet coordinates are missing from a locale snapshot");
        }
        document.querySelector('[data-mode="tablet"]').click();
        await waitFor(() => {
          const preview = document.querySelector("#hsStage")?.contentDocument;
          return document.querySelector('[data-mode="tablet"]')?.classList.contains("active") &&
            preview?.documentElement?.dataset.homepageLayoutMode === "tablet" &&
            preview?.defaultView?.innerWidth === 768 &&
            preview.querySelector('[data-homepage-block-id="' + id + '"]') &&
            !document.querySelector("#hsOverlay")?.classList.contains("visible");
        }, "the 768-pixel Tablet preview and ornament");
        const tabletDoc = document.querySelector("#hsStage").contentDocument;
        const box = selector => {
          const element = tabletDoc.querySelector(selector);
          if (!element) return null;
          const rect = element.getBoundingClientRect();
          return {
            left: Math.round(rect.left),
            top: Math.round(rect.top),
            width: Math.round(rect.width),
            right: Math.round(rect.right),
            display: tabletDoc.defaultView.getComputedStyle(element).display,
          };
        };
        const tabletTitle = box('#homepageHeroBlocks [data-homepage-block-id="hero-title-image"]');
        const tabletSubtitle = box('#homepageHeroBlocks [data-homepage-block-id="hero-subtitle"]');
        const tabletBanner = box("#homepageHero .homepage-personalization-banner-layer");
        const tabletHelp = box("#homepageHero .homepage-help-button-layer");
        const subtitleFontSize = tabletDoc.defaultView.getComputedStyle(
          tabletDoc.querySelector('#homepageHeroBlocks [data-homepage-block-id="hero-subtitle"]')
        ).fontSize;
        const tabletCards = Array.from(tabletDoc.querySelectorAll(
          "#homepageProductCards > .product-card:not(.homepage-image-only-card)"
        )).slice(0, 2).map(card => {
          const rect = card.getBoundingClientRect();
          return {
            left: Math.round(rect.left),
            right: Math.round(rect.right),
            top: Math.round(rect.top),
            width: Math.round(rect.width),
          };
        });
        const photoElement = tabletDoc.querySelector("#homepageHero .hero-img-panel");
        const photoRect = photoElement?.getBoundingClientRect();
        const photoPanel = {
          left: Math.round(photoRect?.left || 0),
          right: Math.round(photoRect?.right || 0),
          display: photoElement ? tabletDoc.defaultView.getComputedStyle(photoElement).display : "missing",
        };
        const photoBackgroundActive = tabletDoc.body.classList.contains("homepage-tablet-photo-preview");
        document.querySelector('[data-mode="tablet_large"]').click();
        await waitFor(() => {
          const preview = document.querySelector("#hsStage")?.contentDocument;
          return preview?.documentElement?.dataset.homepageLayoutMode === "tablet_large" &&
            preview?.defaultView?.innerWidth === 1024 &&
            !document.querySelector("#hsOverlay")?.classList.contains("visible");
        }, "the 1024-pixel Tablet Large preview");
        const tabletLargeDoc = document.querySelector("#hsStage").contentDocument;
        const tabletLargeCards = Array.from(tabletLargeDoc.querySelectorAll(
          "#homepageProductCards > .product-card:not(.homepage-image-only-card)"
        )).slice(0, 2).map(card => {
          const rect = card.getBoundingClientRect();
          return {
            left: Math.round(rect.left),
            right: Math.round(rect.right),
            top: Math.round(rect.top),
            width: Math.round(rect.width),
          };
        });
        const tabletLargePhoto = tabletLargeDoc.querySelector("#homepageHero .hero-img-panel");
        const tabletLargePhotoRect = tabletLargePhoto?.getBoundingClientRect();
        const tabletLargeTitle = tabletLargeDoc.querySelector(
          '#homepageHeroBlocks [data-homepage-block-id="hero-title-image"]'
        )?.getBoundingClientRect();
        const tabletLargeSubtitle = tabletLargeDoc.querySelector(
          '#homepageHeroBlocks [data-homepage-block-id="hero-subtitle"]'
        );
        const tabletLargeBanner = tabletLargeDoc.querySelector(
          "#homepageHero .homepage-personalization-banner-layer"
        )?.getBoundingClientRect();
        const tabletLargeHelp = tabletLargeDoc.querySelector(
          "#homepageHero .homepage-help-button-layer"
        )?.getBoundingClientRect();
        const tabletLargeLayout = {
          viewport: tabletLargeDoc.defaultView.innerWidth,
          cards: tabletLargeCards,
          photo: {
            right: Math.round(tabletLargePhotoRect?.right || 0),
            display: tabletLargePhoto
              ? tabletLargeDoc.defaultView.getComputedStyle(tabletLargePhoto).display
              : "missing",
          },
          photoBackgroundActive: tabletLargeDoc.body.classList.contains("homepage-tablet-photo-preview"),
          title: tabletLargeTitle ? {
            left: Math.round(tabletLargeTitle.left),
            width: Math.round(tabletLargeTitle.width),
            display: tabletLargeDoc.defaultView.getComputedStyle(
              tabletLargeDoc.querySelector('#homepageHeroBlocks [data-homepage-block-id="hero-title-image"]')
            ).display,
          } : null,
          subtitle: tabletLargeSubtitle ? {
            left: Math.round(tabletLargeSubtitle.getBoundingClientRect().left),
            width: Math.round(tabletLargeSubtitle.getBoundingClientRect().width),
            fontSize: tabletLargeDoc.defaultView.getComputedStyle(tabletLargeSubtitle).fontSize,
          } : null,
          banner: tabletLargeBanner ? { left: Math.round(tabletLargeBanner.left) } : null,
          help: tabletLargeHelp ? { left: Math.round(tabletLargeHelp.left) } : null,
        };
        document.querySelector('[data-mode="tablet"]').click();
        await waitFor(() => {
          const preview = document.querySelector("#hsStage")?.contentDocument;
          return preview?.documentElement?.dataset.homepageLayoutMode === "tablet" &&
            preview?.defaultView?.innerWidth === 768 &&
            !document.querySelector("#hsOverlay")?.classList.contains("visible");
        }, "return to the 768-pixel Tablet editor");
        await waitFor(
          () => !document.querySelector("#hsSave")?.disabled,
          "Tablet preview preparation before editing",
        );
        const tabletRow = document.querySelector(
          '#hsElements [data-layer-select="block:' + id + '"]'
        );
        if (!tabletRow) throw new Error("Tablet layer list does not show the ornament");
        const englishRow = document.querySelector(
          '[data-select-christmas-ornament="' + id + '"][data-select-christmas-language="en"]'
        );
        if (!englishRow || englishRow.disabled) {
          const currentConfig = await fetch("/api/admin/book-studio/homepage-studio/config").then(response => response.json());
          throw new Error("The English Tablet ornament selector is not editable: " + JSON.stringify({
            exists: Boolean(englishRow),
            disabled: englishRow?.disabled,
            mode: document.querySelector("#hsViewportLabel")?.textContent,
            status: document.querySelector("#hsStatusText")?.textContent,
            review: currentConfig.draft?.responsive_reviews?.tablet?.status,
            rows: document.querySelectorAll("#hsChristmasOrnamentLists [data-select-christmas-ornament]").length,
          }));
        }
        englishRow.closest("details").open = true;
        englishRow.click();
        await waitFor(() =>
          document.querySelector("#hsLanguage")?.value === "en" &&
          !document.querySelector("#hsOverlay")?.classList.contains("visible"),
        "English Tablet preview reload");
        const englishSelection = await waitFor(() => {
          const preview = document.querySelector("#hsStage")?.contentDocument;
          const selected = preview?.querySelector(
            '[data-homepage-block-id="' + id + '"][data-homepage-studio-block-selected="true"]'
          );
          const input = document.querySelector('#hsInspector input[data-axis="x"]');
          return selected && input && Number(input.value) === englishBefore;
        }, "English Tablet ornament selection").catch(() => null);
        if (!englishSelection) {
          const preview = document.querySelector("#hsStage")?.contentDocument;
          throw new Error("English Tablet geometry did not become selectable: " + JSON.stringify({
            language: document.querySelector("#hsLanguage")?.value,
            input: document.querySelector('#hsInspector input[data-axis="x"]')?.value,
            review: document.querySelector("#hsReviewList")?.textContent.trim().slice(0, 250),
            selected: Boolean(preview?.querySelector(
              '[data-homepage-block-id="' + id + '"][data-homepage-studio-block-selected="true"]'
            )),
            overlay: document.querySelector("#hsOverlay")?.classList.contains("visible"),
          }));
        }
        await waitFor(
          () => !document.querySelector("#hsSave")?.disabled,
          "English Tablet preview preparation before editing",
        );
        const preview = document.querySelector("#hsStage").contentDocument;
        const resizeHandle = preview.querySelector(
          '[data-homepage-block-id="' + id + '"] [data-homepage-resize-handle]'
        );
        if (!resizeHandle) throw new Error("Tablet ornament resize handle is missing");
        const xInput = document.querySelector('#hsInspector input[data-axis="x"]');
        const englishAfter = englishBefore + 37;
        xInput.value = String(englishAfter);
        xInput.dispatchEvent(new Event("change", { bubbles: true }));
        await waitFor(
          () => Number(document.querySelector('#hsInspector input[data-axis="x"]')?.value) === englishAfter,
          "edited English Tablet coordinate",
        );
        if (document.querySelector("#hsSave").disabled) {
          throw new Error("The Tablet draft save button became disabled: " +
            document.querySelector("#hsFeedback")?.textContent.trim());
        }
        document.querySelector("#hsSave").click();
        const saveStatus = await waitFor(() => {
          const status = document.querySelector("#hsStatusText")?.textContent.trim();
          return ["Borrador guardado", "Error al guardar"].includes(status) ? status : false;
        }, "saved Tablet draft", 15000).catch(() => null);
        if (!saveStatus || saveStatus === "Error al guardar") {
          throw new Error("Tablet draft save did not complete: " + JSON.stringify({
            status: document.querySelector("#hsStatusText")?.textContent.trim(),
            feedback: document.querySelector("#hsFeedback")?.textContent.trim(),
          }));
        }
        const savedResponse = await fetch("/api/admin/book-studio/homepage-studio/config");
        const savedConfig = await savedResponse.json();
        const geometry = savedConfig.draft?.localized_geometry;
        return {
          id,
          spanishBefore,
          englishBefore,
          spanishAfter: geometry?.es?.block_layouts?.[id]?.tablet?.x,
          englishAfter: geometry?.en?.block_layouts?.[id]?.tablet?.x,
          resizeHandle: Boolean(resizeHandle),
          tabletTitle,
          tabletSubtitle,
          tabletBanner,
          tabletHelp,
          subtitleFontSize,
          tabletCards,
          photoPanel,
          photoBackgroundActive,
          tabletLargeLayout,
        };
      })()`);
      process.stdout.write(`${JSON.stringify(result)}\n`);
      return;
    }
    if (flowMode === "roundtrip") {
      phase("initial-restoration");
      await cdp("Emulation.setDeviceMetricsOverride", {
        width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false,
      });
      const ready = () => waitFor(() => evaluate(`(() => {
        const frame=document.querySelector("#hsStage");
        return frame&&frame.contentDocument&&
          frame.contentDocument.documentElement.dataset.homepageLayoutMode===document.querySelector('[data-mode].active')?.dataset.mode&&
          !document.querySelector("#hsSave").disabled&&
          !document.querySelector("#hsOverlay").classList.contains("visible")&&
          frame.contentDocument.querySelectorAll(".homepage-image-only-card").length===6&&
          frame.contentDocument.querySelectorAll(".homepage-how-it-works-button-layer").length===2;
      })()`), "restored draft and all six image layers");
      const capture = (inEditor) => evaluate(`(async () => {
        const d=${inEditor ? 'document.querySelector("#hsStage").contentDocument' : 'document'};
        await d.fonts.ready;
        await Promise.all(Array.from(d.querySelectorAll(".homepage-image-only-card img")).map(img=>img.decode().catch(()=>{})));
        await Promise.all(Array.from(d.querySelectorAll(".homepage-final-cta-image-layer img")).map(img=>img.decode().catch(()=>{})));
        const howItWorksImage=d.querySelector("#homepage-how-it-works-mockup img");
        if(howItWorksImage){howItWorksImage.loading="eager";await howItWorksImage.decode().catch(()=>{});}
        await Promise.all(Array.from(d.querySelectorAll(".homepage-how-it-works-button-layer img")).map(img=>img.decode().catch(()=>{})));
        // Public cards animate their restored widths; compare their final
        // boxes, not a transition frame immediately after navigation.
        await new Promise(resolve=>d.defaultView.requestAnimationFrame(()=>d.defaultView.requestAnimationFrame(resolve)));
        await Promise.all(d.getAnimations().filter(animation=>
          animation.effect.getComputedTiming().iterations!==Infinity
        ).map(animation=>animation.finished.catch(()=>{})));
        const rect=el=>{const r=el.getBoundingClientRect();return {
          x:r.left+d.defaultView.scrollX,y:r.top+d.defaultView.scrollY,width:r.width,height:r.height
        }};
        return {
          isStudioEditor:${inEditor},
          viewport:d.defaultView.innerWidth,
          howItWorksHidden:(()=>{const section=d.querySelector("#how-it-works");return !section||section.hidden||d.defaultView.getComputedStyle(section).display==="none"})(),
           howItWorksMockup:(()=>{const section=d.querySelector("#homepage-how-it-works-mockup");const image=section&&section.querySelector("img");return section&&image?{visible:!section.hidden&&d.defaultView.getComputedStyle(section).display!=="none",source:image.getAttribute("src")||"",naturalWidth:image.naturalWidth,naturalHeight:image.naturalHeight}:null})(),
          howItWorksLayer:(()=>{const layer=d.querySelector(".homepage-how-it-works-mockup-layer");const image=layer&&layer.querySelector("img");if(!layer||!image)return null;const css=d.defaultView.getComputedStyle(image),layerRect=layer.getBoundingClientRect(),sectionRect=layer.closest("#homepage-how-it-works-mockup").getBoundingClientRect();return {key:layer.getAttribute("data-homepage-movable-key"),translate:layer.style.translate,rect:rect(layer),relativeRect:{x:layerRect.left-sectionRect.left,y:layerRect.top-sectionRect.top,width:layerRect.width,height:layerRect.height},imageRect:rect(image),ratio:image.naturalWidth?image.naturalHeight/image.naturalWidth:Number(layer.dataset.homepageImageRatio),naturalWidth:image.naturalWidth,naturalHeight:image.naturalHeight,computed:{width:css.width,height:css.height,maxHeight:css.maxHeight,aspectRatio:css.aspectRatio,objectFit:css.objectFit,transform:css.transform,inlineStyle:image.getAttribute("style")},resizeHandle:!!layer.querySelector("[data-homepage-resize-handle]")};})(),
           howItWorksButtons:Array.from(d.querySelectorAll(".homepage-how-it-works-button-layer")).map(layer=>{const image=layer.querySelector("img"),r=layer.getBoundingClientRect(),section=layer.closest("#homepage-how-it-works-mockup"),s=section.getBoundingClientRect();return {key:layer.getAttribute("data-homepage-movable-key"),href:layer.getAttribute("href"),source:image.getAttribute("src")||"",translate:layer.style.translate,relativeRect:{x:r.left-s.left,y:r.top-s.top,width:r.width,height:r.height},ratio:image.naturalWidth?image.naturalHeight/image.naturalWidth:Number(layer.dataset.homepageImageRatio),naturalWidth:image.naturalWidth,naturalHeight:image.naturalHeight,resizeHandle:!!layer.querySelector("[data-homepage-resize-handle]")}}),
          faq:(()=>{const heading=d.querySelector(".homepage-faq-heading-layer"),content=d.querySelector(".homepage-faq-content-layer"),link=d.querySelector("#homepageFaqAllLink"),question=d.querySelector("#homepageFaqQuestion1"),answer=d.querySelector("#homepageFaqAnswer1"),questionText=d.querySelector('[data-homepage-page-text-key="faq_question_1"]'),answerText=d.querySelector('[data-homepage-page-text-key="faq_answer_1"]');return {heading:heading?{key:heading.getAttribute("data-homepage-movable-key"),translate:heading.style.translate,visible:!heading.hidden&&d.defaultView.getComputedStyle(heading).display!=="none",source:heading.querySelector("img")?.getAttribute("src")||"",rect:rect(heading)}:null,content:content?{key:content.getAttribute("data-homepage-movable-key"),translate:content.style.translate,rect:rect(content)}:null,allLink:link?{href:link.getAttribute("href"),label:link.textContent.trim()}:null,question:question&&questionText?{key:questionText.getAttribute("data-homepage-page-text-key"),text:questionText.textContent.trim(),fontSize:parseFloat(d.defaultView.getComputedStyle(questionText).fontSize)||0}:null,answer:answer&&answerText?{key:answerText.getAttribute("data-homepage-page-text-key"),text:answerText.textContent.trim(),fontSize:parseFloat(d.defaultView.getComputedStyle(answerText).fontSize)||0}:null}})(),
           trustBarBackground:(()=>{const section=d.querySelector(".trust-bar");return section?d.defaultView.getComputedStyle(section).backgroundColor:null})(),
          finalCtaImages:Array.from(d.querySelectorAll(".homepage-final-cta-image-layer")).map(el=>{const image=el.querySelector("img"),anchor=el.closest("a");return {key:el.dataset.homepageMovableKey,src:image?new URL(image.src,d.baseURI).pathname:"",alt:image?image.alt:"",href:anchor?anchor.getAttribute("href"):null,naturalWidth:image?image.naturalWidth:0,naturalHeight:image?image.naturalHeight:0,width:el.getBoundingClientRect().width,hasResizeHandle:!!el.querySelector("[data-homepage-resize-handle]")}}),
          finalCtaOldHeadingVisible:Array.from(d.querySelectorAll(".cta-banner h2")).some(el=>
            el.textContent.includes("Crea el regalo que jamás olvidarán")&&
            !el.hidden&&d.defaultView.getComputedStyle(el).visibility!=="hidden"&&el.getClientRects().length>0
          ),
          canvasBackgrounds:["body > main","#homepageHero","#precios",".cta-banner"].map(selector=>{
            const el=d.querySelector(selector);
            return {selector,color:el?d.defaultView.getComputedStyle(el).backgroundColor:null};
          }),
          noteVisible:!d.querySelector("#homepage-personalization-note").hidden,
          context:["#homepageHero",".hero-inner","#precios","#homepageProductCards",".homepage-custom-card-gallery"].map(selector=>{
            const el=d.querySelector(selector);return {selector,rect:el?rect(el):null};
          }),
          cards:Array.from(d.querySelectorAll(".homepage-image-only-card")).map(el=>({
            id:el.dataset.homepageProductId,key:el.dataset.homepageMovableKey,
            translate:el.style.translate,rect:rect(el),image:rect(el.querySelector(".homepage-image-only-art")),
            button:el.querySelector(".homepage-image-only-cta")?{
              href:el.querySelector(".homepage-image-only-cta").getAttribute("href"),
              rect:rect(el.querySelector(".homepage-image-only-cta"))
            }:null
          }))
        };
      })()`);
      const config = () => evaluate(`fetch("/api/admin/book-studio/homepage-studio/config").then(r=>r.json())`);
      const assertGeometry = (actual, expected, label) => {
        if (actual.viewport !== expected.viewport) throw new Error(label+": viewport differs");
        if (!actual.howItWorksHidden) throw new Error(label+": the How It Works section is still visible");
        const mockup=actual.howItWorksMockup;
        if (!mockup||!mockup.visible||!mockup.source||mockup.source!==expected.howItWorksMockup.source)
          throw new Error(label+": the desktop mockup is not visible in the expected location: "+JSON.stringify(mockup));
        const howItWorksLayer=actual.howItWorksLayer;
        if(!howItWorksLayer||howItWorksLayer.key!=="how-it-works-mockup-0"||(actual.isStudioEditor&&!howItWorksLayer.resizeHandle))
          throw new Error(label+": the mockup is not an editable image layer: "+JSON.stringify(howItWorksLayer));
        if(howItWorksLayer.relativeRect.width<40||howItWorksLayer.imageRect.width<40)
          throw new Error(label+": the mockup image has no usable size: "+JSON.stringify(howItWorksLayer));
        if(!howItWorksLayer.ratio||Math.abs(howItWorksLayer.imageRect.height/howItWorksLayer.imageRect.width-howItWorksLayer.ratio)>.005)
          throw new Error(label+": the mockup image aspect ratio changed: "+JSON.stringify(howItWorksLayer));
        const buttons=actual.howItWorksButtons||[],expectedButtons=expected.howItWorksButtons||[];
        if(buttons.length!==2||expectedButtons.length!==2)throw new Error(label+": the two separate CTA PNGs are missing");
        buttons.forEach(button=>{
          const reference=expectedButtons.find(item=>item.key===button.key);
          if(!reference||button.href!==reference.href||!button.source.endsWith(reference.source.split("/").pop())||button.translate!==reference.translate)
            throw new Error(label+": CTA identity, destination, or position changed: "+JSON.stringify(button));
          if(actual.isStudioEditor&&!button.resizeHandle)throw new Error(label+": CTA resize handle is missing: "+button.key);
          if(button.relativeRect.width<40||!button.ratio||Math.abs(button.relativeRect.height/button.relativeRect.width-button.ratio)>.005)
            throw new Error(label+": CTA PNG size or aspect ratio is invalid: "+JSON.stringify(button));
          for(const axis of ["x","y","width","height"])
            if(Math.abs(button.relativeRect[axis]-reference.relativeRect[axis])>.2)
              throw new Error(label+": CTA "+button.key+" "+axis+" differs from the saved layout");
        });
        if (actual.trustBarBackground!=="rgb(255, 255, 255)") throw new Error(label+": the trust strip is not white: "+actual.trustBarBackground);
        if (!actual.canvasBackgrounds || actual.canvasBackgrounds.some(item=>item.color!=="rgb(255, 248, 243)"))
          throw new Error(label+": homepage canvas backgrounds are not uniformly #FFF8F3: "+JSON.stringify(actual.canvasBackgrounds));
        if (!actual.noteVisible) throw new Error(label+": saved note disappeared");
        if (actual.cards.length!==expected.cards.length) throw new Error(label+": layers disappeared");
        actual.cards.forEach((card,index)=>{
          const reference=expected.cards[index];
          if(card.id!==reference.id||card.translate!==reference.translate)throw new Error(label+": identity/position differs for "+card.id);
          for(const component of ["rect","image"]){
            for(const axis of ["x","y","width","height"]){
              if(Math.abs(card[component][axis]-reference[component][axis])>.15)
                throw new Error(label+": "+card.id+" "+component+"."+axis+" "+card[component][axis]+" != "+reference[component][axis]);
            }
          }
          if(JSON.stringify(card.button)!==JSON.stringify(reference.button))
            throw new Error(label+": button differs for "+card.id);
        });
      };
      const assertFinalCta = (actual,label) => {
        const layers=(actual.finalCtaImages||[]).filter(layer =>
          layer.key.startsWith("final-cta-")
        );
        const keys=layers.map(layer=>layer.key).sort();
        if(JSON.stringify(keys)!==JSON.stringify(["final-cta-express-button","final-cta-heading","final-cta-photomagic-button"].sort()))
          throw new Error(label+": final banner is missing supplied image layers: "+JSON.stringify(layers));
        if(actual.finalCtaOldHeadingVisible)throw new Error(label+": the replaced Spanish heading is still visible");
        for(const layer of layers){
          if(!layer.src||layer.naturalWidth!==2172||layer.naturalHeight!==724||layer.width<40)
            throw new Error(label+": closing artwork did not render at a usable size: "+JSON.stringify(layer));
          if(actual.isStudioEditor&&!layer.hasResizeHandle)
            throw new Error(label+": closing artwork cannot be resized in Studio: "+layer.key);
        }
        const byKey=Object.fromEntries(layers.map(layer=>[layer.key,layer]));
        if(byKey["final-cta-heading"].href!==null||
           byKey["final-cta-express-button"].href!=="/express-catalog"||
           byKey["final-cta-photomagic-button"].href!=="/universos-catalog")
          throw new Error(label+": CTA artwork links changed: "+JSON.stringify(byKey));
      };
      await ready();
      const originalConfig=await config();
      const original=await capture(true);
      assertFinalCta(original,"draft editor");
      if(!original.faq.heading||!original.faq.heading.visible||original.faq.heading.key!=="faq-heading-0"||
        !original.faq.content||original.faq.content.key!=="faq-content-0"||
        !original.faq.allLink||original.faq.allLink.href!=="/faq"||
        !original.faq.question||!original.faq.answer||!original.faq.question.key||!original.faq.answer.key||
        original.faq.question.fontSize<18||original.faq.answer.fontSize<18)
        throw new Error("The FAQ title, editable content, larger text, or /faq link is missing: "+JSON.stringify(original.faq));
      if(!original.howItWorksLayer||original.howItWorksLayer.rect.width<40||!original.howItWorksLayer.resizeHandle)
        throw new Error("The mockup is not ready to move and resize: "+JSON.stringify(original.howItWorksLayer));
      for(const card of original.cards){
        const saved=originalConfig.draft.page_elements.desktop[card.key];
        if(!saved||card.translate!==saved.x+"px "+saved.y+"px")
          throw new Error("Initial restoration did not apply saved geometry for "+card.id);
        if(Math.abs(card.rect.width-saved.width)>1)
          throw new Error("Saved image width was not restored for "+card.id);
      }
      for(let round=0;round<3;round++){
        phase("save-reload-" + (round + 1));
        await evaluate(`document.querySelector("#hsSave").click()`);
        await waitFor(()=>evaluate(`document.querySelector("#hsStatusText").textContent.trim()==="Borrador guardado"`),"saved draft");
        const saved=await config();
        for(const card of original.cards){
          if(JSON.stringify(saved.draft.page_elements.desktop[card.key])!==JSON.stringify(originalConfig.draft.page_elements.desktop[card.key]))
            throw new Error("Saving changed persisted geometry for "+card.id);
        }
        await cdp("Page.reload");
        await ready();
        assertGeometry(await capture(true),original,"reload "+round);
      }
      // The server is isolated by the Python test: these actions never publish real data.
      phase("responsive-generation");
      await evaluate(`document.querySelector("#hsGenerate").click()`);
      await waitFor(()=>evaluate(`(() => {const statuses=Array.from(document.querySelectorAll("#hsReviewList .hs-review-status"));return statuses.length===4&&statuses.every(el=>el.textContent.trim()==="Lista para revisar")})()`),"responsive generation");
      for(const [mode,index] of [["tablet",0],["tablet_large",1],["mobile_large",2],["mobile_small",3]]){
        phase("approve-" + mode);
        await evaluate(`document.querySelector('[data-mode="${mode}"]').click()`);
        await ready();
        // Opening a viewport initializes geometry for its rendered elements.
        // Persist that measured composition before submitting it for review.
        await evaluate(`document.querySelector("#hsSave").click()`);
        await waitFor(()=>evaluate(`!document.querySelector("#hsSave").disabled&&document.querySelector("#hsStatusText").textContent.trim()==="Borrador guardado"`),"measured " + mode + " saved");
        await waitFor(()=>evaluate(`!document.querySelector("#hsApprove").disabled`),"approval "+mode);
        await evaluate(`document.querySelector("#hsApprove").click()`);
        await waitFor(async () => {
          const outcome = await evaluate(`({
            approved:document.querySelectorAll("#hsReviewList .hs-review-status")[${index}].textContent.trim()==="Aprobada",
            error:document.querySelector("#hsFeedback.error")?.textContent.trim()
          })`);
          if (outcome.error) throw new Error(outcome.error);
          return outcome.approved;
        },"approved "+mode);
      }
      phase("publication");
      await evaluate(`document.querySelector('[data-mode="desktop"]').click()`);
      await ready();
      assertGeometry(await capture(true),original,"return to desktop");
      await evaluate(`window.confirm=()=>true;document.querySelector("#hsPublish").click()`);
      await waitFor(()=>evaluate(`document.querySelector("#hsStatusText").textContent.trim()==="Publicado"`),"isolated publication");
      assertGeometry(await capture(true),original,"editor after publication");
      phase("public-parity");
      await cdp("Page.navigate",{url:origin+"/?studio_lang=es"});
      await waitFor(()=>evaluate(`document.querySelectorAll(".homepage-image-only-card").length===6`),"main homepage layers");
      const published=await capture(false);
      assertFinalCta(published,"isolated published homepage");
      try{assertGeometry(published,original,"main homepage");}
      catch(error){throw new Error(error.message+"\\nEDITOR "+JSON.stringify(original)+"\\nMAIN "+JSON.stringify(published));}
      const birthday=published.cards.find(card=>card.id==="home-card-birthday");
      if(birthday.button.href!=="/birthday-stories")throw new Error("Birthday destination changed");
      phase("gallery-controls");
      await cdp("Page.navigate",{url:origin+"/admin/book-studio/homepage-studio"});
      await ready();
      const beforeMockupEdit=await capture(true);
      const galleryExpected=await exerciseGalleryControls({evaluate,cdp,config,waitFor});
      phase("drag-resize-and-spanish-copy");
      const mockupKey="how-it-works-mockup-0";
       const buttonConfig=await config();
       const buttonLayout=buttonConfig.draft||buttonConfig.published||buttonConfig.config;
        const mockupStart=buttonLayout.page_elements.desktop[mockupKey];
        const realStoriesKey="real-stories-heading-0",realStoriesStart=buttonLayout.page_elements.desktop[realStoriesKey];
        const faqContentKey="faq-content-0",faqContentStart=buttonLayout.page_elements.desktop[faqContentKey];
        const faqHeadingKey="faq-heading-0",faqHeadingStart=buttonLayout.page_elements.desktop[faqHeadingKey];
       const photoKey="how-it-works-button-photomagic",expressKey="how-it-works-button-express";
       const photoStart=buttonLayout.page_elements.desktop[photoKey],expressStart=buttonLayout.page_elements.desktop[expressKey];
        if(!mockupStart||!realStoriesStart||!faqContentStart||!faqHeadingStart||!photoStart||!expressStart)throw new Error("A movable image, FAQ block, or CTA is missing saved geometry");
       await evaluate(`(() => {
         const frame=document.querySelector("#hsStage"),d=frame.contentDocument,layer=d.querySelector('[data-homepage-movable-key="${photoKey}"]'),handle=layer&&layer.querySelector("[data-homepage-resize-handle]");
         if(!layer||!handle)throw new Error("PhotoMagic button resize handle is missing");
         const scale=frame.getBoundingClientRect().width/1440,box=layer.getBoundingClientRect(),startX=box.right-8,startY=box.bottom-8,delta=30,ratio=1/3;
         const event=(type,x,y)=>new d.defaultView.PointerEvent(type,{bubbles:true,cancelable:true,pointerId:75,button:0,clientX:x,clientY:y});
         handle.dispatchEvent(event("pointerdown",startX,startY));
         layer.dispatchEvent(event("pointermove",startX+delta*scale,startY+delta*ratio*scale));
         layer.dispatchEvent(event("pointerup",startX+delta*scale,startY+delta*ratio*scale));
         return true;
       })()`);
       await evaluate(`(() => {
         const frame=document.querySelector("#hsStage"),d=frame.contentDocument,layer=d.querySelector('[data-homepage-movable-key="${expressKey}"]'),scale=frame.getBoundingClientRect().width/1440,box=layer.getBoundingClientRect(),startX=box.left+box.width/2,startY=box.top+box.height/2;
         const event=(type,x,y)=>new d.defaultView.PointerEvent(type,{bubbles:true,cancelable:true,pointerId:76,button:0,clientX:x,clientY:y});
         layer.dispatchEvent(event("pointerdown",startX,startY));
         layer.dispatchEvent(event("pointermove",startX+25*scale,startY+40*scale));
         layer.dispatchEvent(event("pointerup",startX+25*scale,startY+40*scale));
         return true;
       })()`);
       await evaluate(`(() => {
         const frame=document.querySelector("#hsStage"),d=frame.contentDocument,layer=d.querySelector('[data-homepage-movable-key="${realStoriesKey}"]'),handle=layer&&layer.querySelector("[data-homepage-resize-handle]");
         if(!layer||!handle)throw new Error("Real stories sign resize handle is missing");
         const scale=frame.getBoundingClientRect().width/1440,box=layer.getBoundingClientRect();
         const image=layer.querySelector("img"),ratio=image.naturalHeight/image.naturalWidth;
         const startX=box.right-8,startY=box.bottom-8,delta=80;
         const event=(type,x,y)=>new d.defaultView.PointerEvent(type,{bubbles:true,cancelable:true,pointerId:77,button:0,clientX:x,clientY:y});
         handle.dispatchEvent(event("pointerdown",startX,startY));
         layer.dispatchEvent(event("pointermove",startX+delta*scale,startY+delta*ratio*scale));
         layer.dispatchEvent(event("pointerup",startX+delta*scale,startY+delta*ratio*scale));
         return true;
       })()`);
       await evaluate(`(() => {
         const frame=document.querySelector("#hsStage"),d=frame.contentDocument,layer=d.querySelector('[data-homepage-movable-key="${realStoriesKey}"]'),scale=frame.getBoundingClientRect().width/1440,box=layer.getBoundingClientRect(),startX=box.left+box.width/2,startY=box.top+box.height/2;
         const event=(type,x,y)=>new d.defaultView.PointerEvent(type,{bubbles:true,cancelable:true,pointerId:78,button:0,clientX:x,clientY:y});
         layer.dispatchEvent(event("pointerdown",startX,startY));
         layer.dispatchEvent(event("pointermove",startX+32*scale,startY-48*scale));
         layer.dispatchEvent(event("pointerup",startX+32*scale,startY-48*scale));
         return true;
       })()`);
      const resizeResult=await evaluate(`(() => {
        const frame=document.querySelector("#hsStage"),d=frame.contentDocument,layer=d.querySelector(".homepage-how-it-works-mockup-layer"),handle=layer&&layer.querySelector("[data-homepage-resize-handle]");
        if(!layer||!handle)throw new Error("Mockup resize handle is missing");
        const scale=frame.getBoundingClientRect().width/1440,box=layer.getBoundingClientRect(),startX=box.right-8,startY=box.bottom-8,delta=90,ratio=Number(layer.dataset.homepageImageRatio)||2/3;
        const event=(type,x,y)=>new d.defaultView.PointerEvent(type,{bubbles:true,cancelable:true,pointerId:71,button:0,clientX:x,clientY:y});
        handle.dispatchEvent(event("pointerdown",startX,startY));
        layer.dispatchEvent(event("pointermove",startX+delta*scale,startY+delta*ratio*scale));
        layer.dispatchEvent(event("pointerup",startX+delta*scale,startY+delta*ratio*scale));
        return true;
      })()`);
      if(!resizeResult)throw new Error("Mockup resize interaction did not run");
      const moveResult=await evaluate(`(() => {
        const frame=document.querySelector("#hsStage"),d=frame.contentDocument,layer=d.querySelector(".homepage-how-it-works-mockup-layer"),scale=frame.getBoundingClientRect().width/1440,box=layer.getBoundingClientRect(),startX=box.left+box.width/2,startY=box.top+box.height/2;
        const event=(type,x,y)=>new d.defaultView.PointerEvent(type,{bubbles:true,cancelable:true,pointerId:72,button:0,clientX:x,clientY:y});
        layer.dispatchEvent(event("pointerdown",startX,startY));
        layer.dispatchEvent(event("pointermove",startX+40*scale,startY+70*scale));
        layer.dispatchEvent(event("pointerup",startX+40*scale,startY+70*scale));
        return true;
      })()`);
      if(!moveResult)throw new Error("Mockup move interaction did not run");
      phase("undo-redo-history");
      const movedMockup=(await capture(true)).howItWorksLayer;
      await evaluate(`document.querySelector("#hsUndo").click()`);
      await ready();
      const undoneMockup=(await capture(true)).howItWorksLayer;
      if(undoneMockup.translate!==mockupStart.x+"px "+mockupStart.y+"px"||
         Math.abs(undoneMockup.rect.width-(mockupStart.width+90))>.2)
        throw new Error("Undo did not reverse only the last mockup drag");
      await evaluate(`document.querySelector("#hsRedo").click()`);
      await ready();
      const redoneMockup=(await capture(true)).howItWorksLayer;
      if(redoneMockup.translate!==movedMockup.translate||
         Math.abs(redoneMockup.rect.width-movedMockup.rect.width)>.2)
        throw new Error("Redo did not restore mockup geometry");
      phase("spanish-copy");
      await evaluate(`(() => {
        const frame=document.querySelector("#hsStage"),d=frame.contentDocument,layer=d.querySelector('[data-homepage-movable-key="faq-content-0"]');
        if(!layer)throw new Error("The FAQ block is not a movable layer");
        const scale=frame.getBoundingClientRect().width/1440,box=layer.getBoundingClientRect(),startX=box.left+box.width/2,startY=box.top+box.height/2;
        const event=(type,x,y)=>new d.defaultView.PointerEvent(type,{bubbles:true,cancelable:true,pointerId:73,button:0,clientX:x,clientY:y});
        layer.dispatchEvent(event("pointerdown",startX,startY));
        layer.dispatchEvent(event("pointermove",startX+24*scale,startY-36*scale));
        layer.dispatchEvent(event("pointerup",startX+24*scale,startY-36*scale));
        return true;
      })()`);
      await evaluate(`(() => {
        const frame=document.querySelector("#hsStage"),d=frame.contentDocument,layer=d.querySelector('[data-homepage-movable-key="faq-heading-0"]');
        if(!layer)throw new Error("The FAQ title image is not a movable layer");
        const scale=frame.getBoundingClientRect().width/1440,box=layer.getBoundingClientRect(),startX=box.left+box.width/2,startY=box.top+box.height/2;
        const event=(type,x,y)=>new d.defaultView.PointerEvent(type,{bubbles:true,cancelable:true,pointerId:74,button:0,clientX:x,clientY:y});
        layer.dispatchEvent(event("pointerdown",startX,startY));
        layer.dispatchEvent(event("pointermove",startX+16*scale,startY-12*scale));
        layer.dispatchEvent(event("pointerup",startX+16*scale,startY-12*scale));
        return true;
      })()`);
      const faqQuestionKey=original.faq.question.key;
      const faqAnswerKey=original.faq.answer.key;
      await evaluate(`document.querySelector("#hsStage").contentDocument.querySelector('[data-homepage-page-text-key="faq_question_1"]').click()`);
      await waitFor(()=>evaluate(`document.querySelector("#hsCopyInput")`),"FAQ text editor");
      await evaluate(`(() => {
        const input=document.querySelector("#hsCopyInput");input.value="Pregunta FAQ editable en español";input.dispatchEvent(new Event("input",{bubbles:true}));
        const size=document.querySelector('[data-text-style="font_size"]');size.value="22";size.dispatchEvent(new Event("change",{bubbles:true}));
        return true;
      })()`);
      await evaluate(`document.querySelector("#hsStage").contentDocument.querySelector('[data-homepage-page-text-key="faq_answer_1"]').click()`);
      await waitFor(()=>evaluate(`document.querySelector("#hsCopyInput")?.value.startsWith("El eBook digital está listo")`),"Spanish FAQ answer editor");
      await evaluate(`(() => {const input=document.querySelector("#hsCopyInput");input.value="Respuesta FAQ editable en español";input.dispatchEvent(new Event("input",{bubbles:true}));return true})()`);
      await evaluate(`document.querySelector("#hsSave").click()`);
      await waitFor(()=>evaluate(`document.querySelector("#hsStatusText").textContent.trim()==="Borrador guardado"`),"saved FAQ text and movable positions");
      const editedConfig=await config(),savedMockup=editedConfig.draft.page_elements.desktop[mockupKey];
      const realStoriesSaved=editedConfig.draft.page_elements.desktop[realStoriesKey];
      if(!mockupStart||!savedMockup||Math.abs(savedMockup.x-(mockupStart.x+40))>1||Math.abs(savedMockup.y-(mockupStart.y+70))>1||Math.abs(savedMockup.width-(mockupStart.width+90))>1)
        throw new Error("The mockup move or proportional resize was not saved: "+JSON.stringify(savedMockup));
      if(!realStoriesSaved||Math.abs(realStoriesSaved.x-(realStoriesStart.x+32))>1||
        Math.abs(realStoriesSaved.y-(realStoriesStart.y-48))>1||
        Math.abs(realStoriesSaved.width-(realStoriesStart.width+80))>1)
        throw new Error("The real stories sign move or proportional resize was not saved: "+JSON.stringify(realStoriesSaved));
      const faqSaved=editedConfig.draft.page_elements.desktop[faqContentKey],faqHeadingSaved=editedConfig.draft.page_elements.desktop[faqHeadingKey];
      const faqCopy=editedConfig.draft.texts.es.page[faqQuestionKey],faqAnswerCopy=editedConfig.draft.texts.es.page[faqAnswerKey],faqTextStyle=editedConfig.draft.text_styles[faqQuestionKey];
      if(!faqSaved||Math.abs(faqSaved.x-(faqContentStart.x+24))>1||Math.abs(faqSaved.y-(faqContentStart.y-36))>1)
        throw new Error("The FAQ block move was not saved independently: "+JSON.stringify(faqSaved));
      if(!faqHeadingSaved||Math.abs(faqHeadingSaved.x-(faqHeadingStart.x+16))>1||Math.abs(faqHeadingSaved.y-(faqHeadingStart.y-12))>1)
        throw new Error("The FAQ title did not move independently: "+JSON.stringify(faqHeadingSaved));
      if(faqCopy!=="Pregunta FAQ editable en español"||faqAnswerCopy!=="Respuesta FAQ editable en español"||!faqTextStyle||Number(faqTextStyle.font_size)!==22)
        throw new Error("The Spanish FAQ question, answer, or font size was not saved: "+JSON.stringify({copy:faqCopy,answer:faqAnswerCopy,style:faqTextStyle}));
       const photoSaved=editedConfig.draft.page_elements.desktop[photoKey],expressSaved=editedConfig.draft.page_elements.desktop[expressKey];
       if(!photoSaved||Math.abs(photoSaved.width-(photoStart.width+30))>1||photoSaved.x!==photoStart.x||photoSaved.y!==photoStart.y)
         throw new Error("PhotoMagic PNG resize was not saved independently: "+JSON.stringify(photoSaved));
       if(!expressSaved||Math.abs(expressSaved.x-(expressStart.x+25))>1||Math.abs(expressSaved.y-(expressStart.y+40))>1||expressSaved.width!==expressStart.width)
         throw new Error("Express PNG move was not saved independently: "+JSON.stringify(expressSaved));
      phase("edited-reload");
      await cdp("Page.reload");
      await ready();
      const restoredMockup=(await capture(true)).howItWorksLayer;
      await verifyGalleryControls({evaluate,config},galleryExpected);
      const restoredRealStories=await evaluate(`(() => {
        const frame=document.querySelector("#hsStage"),d=frame.contentDocument;
        const layer=d.querySelector('[data-homepage-movable-key="${realStoriesKey}"]'),image=layer&&layer.querySelector("img");
        const box=layer&&layer.getBoundingClientRect(),imageBox=image&&image.getBoundingClientRect();
        return {translate:layer&&layer.style.translate,width:box&&box.width,
          ratio:imageBox&&imageBox.height/imageBox.width,naturalRatio:image.naturalHeight/image.naturalWidth};
      })()`);
      if(!restoredRealStories||restoredRealStories.translate!==realStoriesSaved.x+"px "+realStoriesSaved.y+"px"||
        Math.abs(restoredRealStories.width-realStoriesSaved.width)>.2||
        Math.abs(restoredRealStories.ratio-restoredRealStories.naturalRatio)>.005)
        throw new Error("The real stories sign geometry or proportions did not survive reload: "+JSON.stringify(restoredRealStories));
       const restoredButtons=(await capture(true)).howItWorksButtons;
       const restoredPhoto=restoredButtons.find(button=>button.key===photoKey),restoredExpress=restoredButtons.find(button=>button.key===expressKey);
      if(restoredMockup.translate!==savedMockup.x+"px "+savedMockup.y+"px"||Math.abs(restoredMockup.rect.width-savedMockup.width)>.2||
        Math.abs(restoredMockup.imageRect.height/restoredMockup.imageRect.width-restoredMockup.ratio)>.005)
        throw new Error("The mockup geometry did not survive reload: "+JSON.stringify(restoredMockup));
      const restoredFaq=(await capture(true)).faq;
      const realStories=await evaluate(`(() => {
        const d=document.querySelector("#hsStage").contentDocument;
        const header=d.querySelector("#homepageRealStoriesHeading");
        const layer=header&&header.querySelector("[data-real-stories-artwork]");
        const image=layer&&layer.querySelector("img");
        const text=header&&header.querySelector("[data-real-stories-text]");
        return {source:image&&image.getAttribute("src"),
          visible:Boolean(layer&&!layer.hidden&&image&&image.complete&&image.naturalWidth>0),
          oldHidden:Boolean(text&&text.hidden)};
      })()`);
      if(realStories.source!=="/static/images/homepage_real_stories_heading.png"||
        !realStories.visible||!realStories.oldHidden)
        throw new Error("Real stories heading replacement did not survive save/reload: "+JSON.stringify(realStories));
      const faqArtwork=await evaluate(`(() => {
        const d=document.querySelector("#hsStage").contentDocument;
        const link=d.querySelector("#homepageFaqAllLink"),label=link.querySelector('[data-homepage-page-text-key="faq_button_label"]');
        const range=d.createRange();range.selectNodeContents(label);
        return {href:link.getAttribute("href"),rasterCount:link.querySelectorAll("img").length,
          label:label&&label.textContent.trim().replace(/\\s+/g," "),
          lineCount:range.getClientRects().length,
          vectorCount:link.querySelectorAll("svg").length,
          hasArrow:Boolean(link.querySelector(".faq-cta-arrow svg")),
          enabled:link.dataset.homepageFaqButton==="true",
          background:d.defaultView.getComputedStyle(link).backgroundColor};
      })()`);
      if(faqArtwork.href!=="/faq"||faqArtwork.rasterCount!==0||
        faqArtwork.label!=="Ver todas las preguntas"||faqArtwork.lineCount!==2||faqArtwork.vectorCount<2||
        !faqArtwork.hasArrow||!faqArtwork.enabled||faqArtwork.background!=="rgba(0, 0, 0, 0)")
        throw new Error("The vector FAQ button did not survive reload with its link: "+JSON.stringify(faqArtwork));
      if(!restoredFaq.heading||restoredFaq.heading.translate!==faqHeadingSaved.x+"px "+faqHeadingSaved.y+"px"||
        !restoredFaq.content||restoredFaq.content.translate!==faqSaved.x+"px "+faqSaved.y+"px"||
        restoredFaq.question.text!=="Pregunta FAQ editable en español"||
        restoredFaq.answer.text!=="Respuesta FAQ editable en español"||restoredFaq.question.fontSize!==22||
        restoredFaq.allLink.href!=="/faq")
        throw new Error("The FAQ positions, Spanish text, font size, or destination did not survive reload: "+JSON.stringify(restoredFaq));
       if(!restoredPhoto||restoredPhoto.translate!==photoSaved.x+"px "+photoSaved.y+"px"||Math.abs(restoredPhoto.relativeRect.width-photoSaved.width)>.2||Math.abs(restoredPhoto.relativeRect.height/restoredPhoto.relativeRect.width-1/3)>.005)
         throw new Error("PhotoMagic button geometry did not survive reload: "+JSON.stringify(restoredPhoto));
       if(!restoredExpress||restoredExpress.translate!==expressSaved.x+"px "+expressSaved.y+"px"||Math.abs(restoredExpress.relativeRect.width-expressSaved.width)>.2)
         throw new Error("Express button geometry did not survive reload: "+JSON.stringify(restoredExpress));
       phase("english-copy");
       await evaluate(`(() => {const language=document.querySelector("#hsLanguage");language.value="en";language.dispatchEvent(new Event("change",{bubbles:true}));return true})()`);
       await ready();
        const englishFaqButton=await evaluate(`(() => {
          const d=document.querySelector("#hsStage").contentDocument,link=d.querySelector("#homepageFaqAllLink");
          const label=link.querySelector('[data-homepage-page-text-key="faq_button_label"]');
          const range=d.createRange();range.selectNodeContents(label);
          return {href:link.getAttribute("href"),label:label.textContent.trim().replace(/\\s+/g," "),
            lineCount:range.getClientRects().length,rasterCount:link.querySelectorAll("img").length,
            vectors:link.querySelectorAll("svg").length};
        })()`);
        if(englishFaqButton.href!=="/faq"||englishFaqButton.label!=="See all questions"||
          englishFaqButton.lineCount!==2||englishFaqButton.rasterCount!==0||englishFaqButton.vectors<2)
          throw new Error("The English FAQ CTA did not render as the two-line vector button: "+JSON.stringify(englishFaqButton));
       const englishFaq=await evaluate(`(() => {const d=document.querySelector("#hsStage").contentDocument,qt=d.querySelector('[data-homepage-page-text-key="faq_question_1"]'),at=d.querySelector('[data-homepage-page-text-key="faq_answer_1"]');return qt&&at?{question:{key:qt.getAttribute("data-homepage-page-text-key"),text:qt.textContent.trim()},answer:{key:at.getAttribute("data-homepage-page-text-key"),text:at.textContent.trim()}}:null})()`);
       if(!englishFaq||englishFaq.question.key!==faqQuestionKey||englishFaq.answer.key!==faqAnswerKey||
         englishFaq.question.text!=="How long does the printed book take to arrive?")
         throw new Error("The English FAQ copy is not independently editable: "+JSON.stringify(englishFaq));
       await evaluate(`document.querySelector("#hsStage").contentDocument.querySelector('[data-homepage-page-text-key="faq_question_1"]').click()`);
       await waitFor(()=>evaluate(`document.querySelector("#hsCopyInput")`),"English FAQ question editor");
       await evaluate(`(() => {const input=document.querySelector("#hsCopyInput");input.value="Editable English FAQ question";input.dispatchEvent(new Event("input",{bubbles:true}));return true})()`);
       await evaluate(`document.querySelector("#hsStage").contentDocument.querySelector('[data-homepage-page-text-key="faq_answer_1"]').click()`);
       await waitFor(()=>evaluate(`document.querySelector("#hsCopyInput")?.value.startsWith("The digital eBook is ready")`),"English FAQ answer editor");
       await evaluate(`(() => {const input=document.querySelector("#hsCopyInput");input.value="Editable English FAQ answer";input.dispatchEvent(new Event("input",{bubbles:true}));return true})()`);
       await evaluate(`document.querySelector("#hsSave").click()`);
       await waitFor(()=>evaluate(`document.querySelector("#hsStatusText").textContent.trim()==="Borrador guardado"`),"saved English FAQ copy");
       const bilingualConfig=await config();
       if(bilingualConfig.draft.texts.es.page[faqQuestionKey]!=="Pregunta FAQ editable en español"||
         bilingualConfig.draft.texts.es.page[faqAnswerKey]!=="Respuesta FAQ editable en español"||
         bilingualConfig.draft.texts.en.page[faqQuestionKey]!=="Editable English FAQ question"||
         bilingualConfig.draft.texts.en.page[faqAnswerKey]!=="Editable English FAQ answer")
         throw new Error("Spanish and English FAQ questions and answers were not saved separately");
       phase("saved-history");
       await evaluate(`document.querySelector("#hsLoadHistory").click()`);
       await waitFor(()=>evaluate(`document.querySelectorAll("#hsHistoryList [data-restore-index]").length>0`),"saved history list");
       const previousEntry=bilingualConfig.history[bilingualConfig.history.length-1];
       if(!previousEntry)throw new Error("Saving did not create recoverable history");
       await evaluate(`window.confirm=()=>true;document.querySelector('#hsHistoryList [data-restore-index="${bilingualConfig.history.length-1}"]').click()`);
       await waitFor(()=>evaluate(`!document.querySelector("#hsSave").disabled&&document.querySelector("#hsFeedback").textContent.includes("Composición restaurada")`),"history restoration");
       const recovered=await config();
       if(JSON.stringify(recovered.draft.page_elements.desktop)!==JSON.stringify(previousEntry.document.page_elements.desktop)||
          recovered.draft.texts.en.page[faqQuestionKey]!==previousEntry.document.texts.en.page[faqQuestionKey])
         throw new Error("Saved history did not recover the previous geometry and copy");
       if(JSON.stringify(recovered.published)!==JSON.stringify(bilingualConfig.published))
         throw new Error("History restoration changed the published homepage");
       // Leave the bilingual edited draft as the final state, still unpublished.
       const restorePoint=recovered.history[recovered.history.length-1];
       await evaluate(`document.querySelector("#hsLoadHistory").click()`);
       await waitFor(()=>evaluate(`document.querySelectorAll("#hsHistoryList [data-restore-index]").length===${recovered.history.length}`),"updated history list");
       await evaluate(`document.querySelector('#hsHistoryList [data-restore-index="${recovered.history.length-1}"]').click()`);
       await waitFor(async()=>JSON.stringify((await config()).draft.texts)===JSON.stringify(restorePoint.document.texts),"recovered bilingual draft");
       await cdp("Page.reload");
       await ready();
       const afterHistory=await config();
       if(JSON.stringify(afterHistory.draft.page_elements.desktop)!==JSON.stringify(bilingualConfig.draft.page_elements.desktop)||
          JSON.stringify(afterHistory.draft.texts)!==JSON.stringify(bilingualConfig.draft.texts))
         throw new Error("Recovered edits did not survive reload");
       phase("complete");
       console.log(JSON.stringify({reloads:3,matchedLayers:published.cards.length,mainPreviewMatches:true,birthdayHref:birthday.button.href,mockupMovable:true,mockupResizable:true,realStoriesMovable:true,realStoriesResizable:true,galleryControls:true,faqMovable:true,faqBilingualText:true,faqFontSize:22,faqButtonHref:"/faq",buttonOverlays:true,undoRedo:true,savedHistory:true,phaseTimings}));
      return;
    }

    if (flowMode === "promo") {
      const promoResult = await evaluate(`(async () => {
        const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
        const waitFor = async (check, label, timeout = 30000) => {
          const start = Date.now();
          while (Date.now() - start < timeout) {
            const value = check();
            if (value) return value;
            await sleep(100);
          }
          throw new Error("Timed out waiting for " + label);
        };
        document.querySelector("#hsPromoEditorToggle").click();
        await waitFor(() => document.querySelectorAll("#hsPromoEditorHost .mmle-layer").length === 5, "five promo image layers");
        const firstLayer = document.querySelector("#hsPromoEditorHost .mmle-layer");
        const selectedId = firstLayer.getAttribute("data-id");
        firstLayer.click();
        const xField = await waitFor(() => document.querySelector("#hsPromoEditorHost input[data-field='x']"), "layer position field");
        const before = Number(xField.value);
        xField.value = String(before + 12);
        xField.dispatchEvent(new Event("input", { bubbles: true }));
        xField.dispatchEvent(new Event("change", { bubbles: true }));
        const widthField = document.querySelector("#hsPromoEditorHost input[data-field='width']");
        const widthBefore = Number(widthField.value);
        widthField.value = String(widthBefore + 24);
        widthField.dispatchEvent(new Event("input", { bubbles: true }));
        widthField.dispatchEvent(new Event("change", { bubbles: true }));
        document.querySelector("#hsSave").click();
        await waitFor(() => document.querySelector("#hsStatusText")?.textContent.trim() === "Borrador guardado", "saved draft");
        const response = await fetch("/api/admin/book-studio/homepage-studio/config");
        const saved = await response.json();
        const selected = saved.config.section_scenes.promo_gallery.layers.find(layer => layer.id === selectedId);
        return { before, savedX: selected.x, widthBefore, savedWidth: selected.width, layerCount: saved.config.section_scenes.promo_gallery.layers.length };
      })()`);
      process.stdout.write(`${JSON.stringify(promoResult)}\n`);
      return;
    } else if (flowMode === "locale-geometry") {
      const heroAnchorResult = await evaluate(`(async () => {
        const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
        const waitFor = async (check, label, timeout = 20000) => {
          const start = Date.now();
          while (Date.now() - start < timeout) {
            const value = check();
            if (value) return value;
            await sleep(100);
          }
          throw new Error("Timed out waiting for " + label);
        };
        const frame = document.querySelector("#hsStage");
        const targets = {
          title: '[data-homepage-block-id="hero-title-image"]',
          subtitle: '[data-homepage-block-id="hero-subtitle"]',
          badge: '[data-homepage-layer="badge"]',
          personalizationCopy: '[data-homepage-shared-anchor-key="page-text:personalization_copy"]',
          banner: '[data-homepage-movable-key="personalization-banner"]',
        };
        const expressDescription = () => {
          const d = frame.contentDocument;
          const target = d.querySelector('[data-homepage-product-id="express"] [data-homepage-product-part="description"]');
          return target ? target.textContent.trim() : "";
        };
        const probeHeroSubtext = () => {
          const d = frame.contentDocument;
          const element = d.querySelector('[data-homepage-layer="subtext"]');
          if (!element) throw new Error("The Hero subtext layer is missing");
          const original = element.textContent;
          const lineCount = text => {
            element.textContent = text;
            const range = d.createRange();
            range.selectNodeContents(element);
            return range.getClientRects().length;
          };
          const style = d.defaultView.getComputedStyle(element);
          const result = {
            whiteSpace: style.whiteSpace,
            boxWidth: element.getBoundingClientRect().width,
            singleLineCount: lineCount(original),
            manualLineCount: lineCount("Una aventura única,\\ncreada especialmente para esa persona"),
          };
          element.textContent = original;
          return result;
        };
        const checkManualLineBreaks = () => {
          const d = frame.contentDocument;
          const visiblePageText = Array.from(
            d.querySelectorAll('[data-homepage-page-text-key]:not([hidden])')
          ).find((element) =>
            element.getClientRects().length > 0 &&
            d.defaultView.getComputedStyle(element).whiteSpace === "pre-line"
          );
          const samples = [
            d.querySelector('.homepage-dynamic-product-card [data-homepage-product-part="description"]'),
            visiblePageText,
          ].filter(Boolean).map((element) => {
            const original = element.textContent;
            element.textContent = "Teenagers and Adults\\nGreat Adventures";
            const range = d.createRange();
            range.selectNodeContents(element);
            const lineCount = range.getClientRects().length;
            const whiteSpace = d.defaultView.getComputedStyle(element).whiteSpace;
            element.textContent = original;
            return { whiteSpace, lineCount };
          });
          const personalizationCopy = d.querySelector('[data-homepage-page-text-key="personalization_copy"]');
          const personalizationOriginal = personalizationCopy?.textContent || "";
          const personalizationOriginalLines = personalizationCopy
            ? (() => {
              const range = d.createRange();
              range.selectNodeContents(personalizationCopy);
              return range.getClientRects().length;
            })()
            : 0;
          if (personalizationCopy) personalizationCopy.textContent = "Incluidos en todos nuestros cuentos, sin coste adicional";
          const personalizationSingleLine = personalizationCopy
            ? d.defaultView.getComputedStyle(personalizationCopy).whiteSpace === "pre"
            : false;
          const personalizationSingleLineCount = personalizationCopy
            ? (() => {
              const range = d.createRange();
              range.selectNodeContents(personalizationCopy);
              return range.getClientRects().length;
            })()
            : 0;
          if (personalizationCopy) {
            personalizationCopy.textContent = "Incluidos en todos nuestros cuentos,\\nsin coste adicional";
          }
          const personalizationManualLines = personalizationCopy
            ? (() => {
              const range = d.createRange();
              range.selectNodeContents(personalizationCopy);
              return range.getClientRects().length;
            })()
            : 0;
          if (personalizationCopy) personalizationCopy.textContent = personalizationOriginal;
          if (samples.length < 2 || samples.some((sample) =>
            sample.whiteSpace !== "pre-line" || sample.lineCount < 2
          ) || !personalizationCopy || !personalizationSingleLine || personalizationSingleLineCount !== 1 || personalizationManualLines < 2) {
            throw new Error("Manual line breaks or one-line copy mode are not rendered correctly: " + JSON.stringify({
              samples,
              personalizationOriginalLines,
              personalizationSingleLine,
              personalizationSingleLineCount,
              personalizationManualLines,
            }));
          }
          return [...samples, {
            whiteSpace: "pre",
            lineCount: personalizationSingleLineCount,
            manualLineCount: personalizationManualLines,
            originalLineCount: personalizationOriginalLines,
          }];
        };
        const capture = () => {
          const d = frame.contentDocument;
          return Object.fromEntries(Object.entries(targets).map(([name, selector]) => {
            const el = d.querySelector(selector);
            if (!el || !el.getClientRects().length) throw new Error("Missing visible Hero layer " + name);
            const rect = el.getBoundingClientRect();
            return [name, {
              x: Math.round((rect.left + d.defaultView.scrollX) * 10) / 10,
              y: Math.round((rect.top + d.defaultView.scrollY) * 10) / 10,
              width: Math.round(rect.width * 10) / 10,
            }];
          }));
        };
        const spanish = capture();
        const spanishManualLineBreaks = checkManualLineBreaks();
        const spanishHeroSubtext = probeHeroSubtext();
        const spanishExpressDescription = expressDescription();
        if (spanishExpressDescription !== "Haz tu aventura personalizada sin necesidad de fotografía. Tienes más de 10 aventuras que puedes escoger, unisex para niños entre 3 y 9 años.") {
          throw new Error("The Spanish Express card description did not load: " + spanishExpressDescription);
        }
        const language = document.querySelector("#hsLanguage");
        if (!language) throw new Error("The editor language selector is missing");
        language.value = "en";
        language.dispatchEvent(new Event("change", {bubbles:true}));
        await waitFor(() => {
          const d = frame.contentDocument;
          return d?.documentElement?.lang === "en" &&
            d.querySelector(".personalization-note-copy")?.textContent.includes("Included") &&
            !document.querySelector("#hsOverlay").classList.contains("visible");
        }, "English Hero preview");
        await sleep(250);
        const englishBefore = capture();
        const englishManualLineBreaks = checkManualLineBreaks();
        const englishHeroSubtext = probeHeroSubtext();
        const englishExpressDescription = expressDescription();
        if (englishExpressDescription !== "Create a personalized adventure—no photo needed. Choose from over 10 gender-neutral adventures for children ages 3–9.") {
          throw new Error("The English Express card description did not load: " + englishExpressDescription);
        }
        const title = frame.contentDocument.querySelector('[data-homepage-block-id="hero-title-image"]');
        if (!title) throw new Error("Missing English title image");
        title.dispatchEvent(new MouseEvent("click", {bubbles:true, cancelable:true}));
        const xField = await waitFor(
          () => document.querySelector('[data-block-field="x"]'),
          "English block position control"
        );
        if (xField.disabled) throw new Error("English position control is disabled");
        const editedX = Number(xField.value) + 36;
        xField.value = String(editedX);
        xField.dispatchEvent(new Event("input", {bubbles:true}));
        xField.dispatchEvent(new Event("change", {bubbles:true}));
        await sleep(150);
        const englishAfterEdit = capture();
        const d = frame.contentDocument;
        const banner = d.querySelector('[data-homepage-movable-key="personalization-banner"]');
        const resizeHandle = banner?.querySelector('[data-homepage-resize-handle]') ||
          d.querySelector('[data-homepage-resize-handle-for="personalization-banner"]');
        if (!banner || !resizeHandle) throw new Error("The banner resize handle is missing: " + JSON.stringify({
          banner:banner?.outerHTML,
          handles:Array.from(d.querySelectorAll("[data-homepage-resize-handle]")).map(item=>item.getAttribute("data-homepage-resize-handle-for")),
        }));
        const handleRect = resizeHandle.getBoundingClientRect();
        const pointer = 404;
        const beforeCancel = banner.getBoundingClientRect().width;
        resizeHandle.dispatchEvent(new PointerEvent("pointerdown", {
          bubbles:true, cancelable:true, pointerId:pointer, pointerType:"mouse",
          button:0, buttons:1, clientX:handleRect.x+5, clientY:handleRect.y+5
        }));
        const moveAfterCancel = new PointerEvent("pointermove", {
          bubbles:true, cancelable:true, pointerId:pointer, pointerType:"mouse",
          buttons:1, clientX:handleRect.x+25, clientY:handleRect.y+25
        });
        banner.dispatchEvent(moveAfterCancel);
        await sleep(50);
        const duringResize = banner.getBoundingClientRect().width;
        banner.dispatchEvent(new PointerEvent("pointercancel", {
          bubbles:true, pointerId:pointer, pointerType:"mouse", buttons:0
        }));
        const afterCancel = banner.getBoundingClientRect().width;
        banner.dispatchEvent(moveAfterCancel);
        const afterExtraMove = banner.getBoundingClientRect().width;
        if (!(duringResize > beforeCancel)) throw new Error("The resize handle did not start a resize");
        document.querySelector("#hsSave").click();
        await waitFor(
          () => document.querySelector("#hsStatusText")?.textContent.trim() === "Borrador guardado",
          "independent English geometry save"
        );
        const config = await fetch("/api/admin/book-studio/homepage-studio/config").then(r=>r.json());
        language.value = "es";
        language.dispatchEvent(new Event("change", {bubbles:true}));
        await waitFor(() => {
          const d = frame.contentDocument;
          return d?.documentElement.lang === "es" &&
            !document.querySelector("#hsOverlay").classList.contains("visible");
        }, "Spanish layout after English save");
        const spanishAfterSave = capture();
        const spanishHeroSubtextAfterSave = probeHeroSubtext();
        return {
          spanish, englishBefore, englishAfterEdit, spanishAfterSave,
          spanishManualLineBreaks, englishManualLineBreaks,
          spanishHeroSubtext, englishHeroSubtext, spanishHeroSubtextAfterSave,
          spanishExpressDescription, englishExpressDescription,
          localizedGeometry: (config.config||config.draft||{}).localized_geometry||{},
          localizedGeometryVersion: (config.config||config.draft||{}).localized_geometry_version,
          editedX,
          resizeRelease:{beforeCancel,duringResize,afterCancel,afterExtraMove},
        };
      })()`);
      process.stdout.write(`${JSON.stringify(heroAnchorResult)}\n`);
      return;
    } else if (flowMode === "cta-buttons") {
      const ctaButtonResult = await evaluate(`(async () => {
        const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
        const waitFor = async (check, label, timeout = 20000) => {
          const start = Date.now();
          while (Date.now() - start < timeout) {
            const value = check();
            if (value) return value;
            await sleep(100);
          }
          throw new Error("Timed out waiting for " + label);
        };
        const readConfig = async () => {
          const response = await fetch("/api/admin/book-studio/homepage-studio/config");
          if (!response.ok) throw new Error("Could not read homepage draft");
          return response.json();
        };
        const setField = async (selector, value) => {
          const field = await waitFor(() => document.querySelector(selector), selector);
          field.value = value;
          field.dispatchEvent(new Event("input", { bubbles: true }));
          field.dispatchEvent(new Event("change", { bubbles: true }));
          await sleep(150);
        };
        const waitPreview = () => waitFor(() => {
          const frame = document.querySelector("#hsStage");
          return frame?.contentDocument?.querySelector("#homepageHero") &&
            !document.querySelector("#hsOverlay").classList.contains("visible");
        }, "updated preview");
        const original = await readConfig();
        const originalLayout = original.config.page_elements.desktop;
        const expectedKeys = [
          "how-it-works-button-express", "how-it-works-button-photomagic",
          "final-cta-express-button", "final-cta-photomagic-button",
        ];
        const originalGeometry = Object.fromEntries(expectedKeys.map(key => [key, originalLayout[key]]));
        const card = original.config.product_cards.find(item => item.id === "home-card-furry-love");
        if (!card) throw new Error("Furry Love image-only card was not seeded for this browser test");
        const originalButtonLayout = card.button_layout;
        const originalHref = card.href;
        const selectProduct = await waitFor(
          () => document.querySelector('[data-select-product="home-card-furry-love"]'),
          "Furry Love in the product list",
        );
        selectProduct.click();
        const buttonPart = await waitFor(
          () => document.querySelector('[data-select-product-part="button"]'),
          "the Furry Love button part",
        );
        buttonPart.click();
        const htmlOption = await waitFor(
          () => document.querySelector('[data-product-button-mode] option[value="html"]'),
          "the HTML button option",
        );
        const htmlOptionLabel = htmlOption.textContent.trim();
        await setField("[data-product-button-mode]", "html");
        await waitPreview();
        const frame = document.querySelector("#hsStage");
        const preview = frame.contentDocument;
        const furryButton = preview.querySelector(
          '[data-homepage-product-id="home-card-furry-love"] .homepage-html-cta-photomagic',
        );
        if (!furryButton) throw new Error("Furry Love HTML button did not appear in the preview");
        const furryRendered = {
          label: furryButton.textContent.replace(/\\s+/g, " ").trim(),
          href: furryButton.getAttribute("href"),
          hasImage: Boolean(furryButton.querySelector("img")),
        };
        const selectPageLayer = async key => {
          const activePreview = document.querySelector("#hsStage").contentDocument;
          const layer = activePreview.querySelector('[data-homepage-movable-key="' + key + '"]');
          if (!layer) throw new Error("Missing preview layer " + key);
          const selectableText=layer.querySelector(".homepage-html-cta-label")||layer;
          selectableText.dispatchEvent(new PointerEvent("pointerdown", {
            bubbles: true, button: 0, pointerId: 79, clientX: 30, clientY: 30,
          }));
          selectableText.dispatchEvent(new PointerEvent("pointerup", {
            bubbles: true, pointerId: 79, clientX: 30, clientY: 30,
          }));
          await waitFor(
            () => document.querySelector("#hsInspector [data-axis='x']"),
            "selected layer inspector " + key,
          );
        };
        for (const [key, label] of [
          ["how-it-works-button-photomagic", "Mi texto PhotoMagic"],
          ["how-it-works-button-express", "Mi texto Express"],
        ]) {
          await selectPageLayer(key);
          await setField("[data-how-it-works-button-mode]", "html");
          await selectPageLayer(key);
          if(!document.querySelector('[data-how-it-works-label="es"]')||
             !document.querySelector('[data-product-style="font_size"]')||
             !document.querySelector('[data-product-style="font_weight"]')){
            throw new Error("Clicking the CTA text did not expose its label, size, and weight controls");
          }
          if(!window.__approvedHowDefaults)window.__approvedHowDefaults=[];
          window.__approvedHowDefaults.push({
            key,
            spanishLabel:document.querySelector('[data-how-it-works-label="es"]')?.value,
            englishLabel:document.querySelector('[data-how-it-works-label="en"]')?.value,
          });
          await setField('[data-how-it-works-label="es"]', label);
          await setField('[data-how-it-works-label="en"]', key.endsWith("photomagic")
            ? "My personalized PhotoMagic story"
            : "My Express text");
          await setField('[data-product-style="font_size"]', "18");
          await setField('[data-product-style="font_weight"]', "600");
          await setField('[data-product-style="text_align"]', "left");
        }
        for (const [key, label] of [
          ["final-cta-express-button", "Regalo Express"],
          ["final-cta-photomagic-button", "Regalo FotoMágico"],
        ]) {
          await selectPageLayer(key);
          await setField("[data-final-cta-button-mode]", "html");
          await selectPageLayer(key);
          if(!document.querySelector('[data-final-cta-button-label="es"]')||
             !document.querySelector('[data-product-style="font_size"]')||
             !document.querySelector('[data-product-style="font_weight"]')){
            throw new Error("Clicking the final CTA text did not expose its label, size, and weight controls");
          }
          await setField('[data-final-cta-button-label="es"]', label);
          await setField('[data-final-cta-button-label="en"]', "Magic " + label);
          await setField('[data-product-style="font_size"]', "18");
          await setField('[data-product-style="font_weight"]', "600");
        }
        window.confirm = () => true;
        document.querySelector("#hsSave").click();
        await waitFor(() => document.querySelector("#hsStatusText")?.textContent.trim() === "Borrador guardado", "saved draft");
        const saved = await readConfig();
        const currentPreview = document.querySelector("#hsStage").contentDocument;
        const buttonAppearance = button => {
          const root = currentPreview.defaultView.getComputedStyle(button);
          const arrow = currentPreview.defaultView.getComputedStyle(
            button.querySelector(".homepage-html-cta-arrow"),
          );
          return [
            root.display, root.aspectRatio, root.borderRadius, root.backgroundImage, root.boxShadow,
            root.fontFamily, root.fontWeight, root.gap, root.lineHeight, root.textAlign,
            arrow.backgroundColor, arrow.borderRadius, arrow.display,
            arrow.placeItems, arrow.fontFamily, arrow.fontWeight,
          ];
        };
        const buttonTextMetrics = button => {
          const label=button?.querySelector(".homepage-html-cta-label");
          if(!label)return null;
          const rootRect=button.getBoundingClientRect(),labelRect=label.getBoundingClientRect();
          const range=button.ownerDocument.createRange();range.selectNodeContents(label);
          const lineTops=new Set(Array.from(range.getClientRects()).map(rect=>Math.round(rect.top)));
          return {
            widthFraction:labelRect.width/rootRect.width,
            lineCount:lineTops.size,
          };
        };
        const approvedPhotoButton=currentPreview.querySelector(
          '[data-homepage-product-id="home-card-furry-love"] .homepage-html-cta-photomagic',
        );
        const approvedExpressButton=currentPreview.querySelector(
          '[data-homepage-product-id="express"] .homepage-html-cta-express',
        );
        const renderedHow = ["photomagic", "express"].map(key => {
          const button = currentPreview.querySelector('[data-homepage-how-it-works-button="' + key + '"]');
          const approved=key==="photomagic"?approvedPhotoButton:approvedExpressButton;
          const label=button?.querySelector(".homepage-html-cta-label");
          const arrow=button?.querySelector(".homepage-html-cta-arrow");
          const labelStyle=label?currentPreview.defaultView.getComputedStyle(label):null;
          const buttonRect=button?.getBoundingClientRect(),arrowRect=arrow?.getBoundingClientRect();
          const approvedArrow=approved?.querySelector(".homepage-html-cta-arrow");
          const approvedRect=approved?.getBoundingClientRect(),approvedArrowRect=approvedArrow?.getBoundingClientRect();
          return {
            key, label: button?.textContent.replace(/\\s+/g, " ").trim(),
            href: button?.getAttribute("href"), html: button?.classList.contains("homepage-html-cta"),
            sharesApprovedAppearance:Boolean(button&&approved&&
              JSON.stringify(buttonAppearance(button))===JSON.stringify(buttonAppearance(approved))),
            textStyle:labelStyle?{
              fontSize:labelStyle.fontSize,
              fontWeight:labelStyle.fontWeight,
              textAlign:labelStyle.textAlign,
            }:null,
            copiedFrom:button?.dataset.homepageApprovedCtaCopy||"",
            textMetrics:buttonTextMetrics(button),
            labelIsIndependent:Boolean(label&&!label.querySelector('[data-homepage-page-text-key]')),
            arrowRightInset:buttonRect&&arrowRect?(buttonRect.right-arrowRect.right)/buttonRect.width:null,
            approvedArrowRightInset:approvedRect&&approvedArrowRect?(approvedRect.right-approvedArrowRect.right)/approvedRect.width:null,
            labelIsOverlay:Boolean(button?.querySelector(".homepage-html-cta-label")?.parentElement===button),
          };
        });
        const renderedFinal = ["express", "photomagic"].map(key => {
          const button = currentPreview.querySelector('[data-homepage-final-cta-button="' + key + '"]');
          const approved=key==="photomagic"?approvedPhotoButton:approvedExpressButton;
          const buttonRect=button?.getBoundingClientRect(),arrowRect=button?.querySelector(".homepage-html-cta-arrow")?.getBoundingClientRect();
          const approvedRect=approved?.getBoundingClientRect(),approvedArrowRect=approved?.querySelector(".homepage-html-cta-arrow")?.getBoundingClientRect();
          return {
            key,label:button?.textContent.replace(/\\s+/g," ").trim(),href:button?.getAttribute("href"),
            html:button?.classList.contains("homepage-html-cta"),copiedFrom:button?.dataset.homepageApprovedCtaCopy||"",
            sharesApprovedAppearance:Boolean(button&&approved&&JSON.stringify(buttonAppearance(button))===JSON.stringify(buttonAppearance(approved))),
            textMetrics:buttonTextMetrics(button),
            labelIsIndependent:Boolean(button?.querySelector(".homepage-html-cta-label")&&!button.querySelector(".homepage-html-cta-label [data-homepage-page-text-key]")),
            arrowRightInset:buttonRect&&arrowRect?(buttonRect.right-arrowRect.right)/buttonRect.width:null,
            approvedArrowRightInset:approvedRect&&approvedArrowRect?(approvedRect.right-approvedArrowRect.right)/approvedRect.width:null,
          };
        });
        const approvedSourceMarkupBeforeLanguageChange={
          express:approvedExpressButton?.outerHTML||"",
          photomagic:approvedPhotoButton?.outerHTML||"",
        };
        await setField("#hsLanguage", "en");
        await waitPreview();
        const englishPreview = document.querySelector("#hsStage").contentDocument;
        const renderedEnglish = {
          furry: englishPreview.querySelector(
            '[data-homepage-product-id="home-card-furry-love"] .homepage-html-cta-photomagic',
          )?.textContent.replace(/\\s+/g, " ").trim(),
          photoAdventure: (() => {
            const button=englishPreview.querySelector('[data-homepage-product-id="home-card-photo-adventures"] .homepage-image-only-cta');
            return {label:button?.textContent.replace(/\\s+/g," ").trim(),href:button?.getAttribute("href")};
          })(),
          expressAdventure: (() => {
            const button=englishPreview.querySelector('[data-homepage-product-id="home-card-adventures"] .homepage-image-only-cta');
            return {label:button?.textContent.replace(/\\s+/g," ").trim(),href:button?.getAttribute("href")};
          })(),
          how: ["photomagic", "express"].map(key =>
            englishPreview.querySelector('[data-homepage-how-it-works-button="' + key + '"]')
              ?.textContent.replace(/\\s+/g, " ").trim()
          ),
          final: ["express", "photomagic"].map(key =>
            englishPreview.querySelector('[data-homepage-final-cta-button="' + key + '"]')
              ?.textContent.replace(/\\s+/g, " ").trim()
          ),
          howLineCounts:["photomagic","express"].map(key=>buttonTextMetrics(
            englishPreview.querySelector('[data-homepage-how-it-works-button="'+key+'"]')
          )?.lineCount),
          howMetrics:["photomagic","express"].map(key=>buttonTextMetrics(
            englishPreview.querySelector('[data-homepage-how-it-works-button="'+key+'"]')
          )),
        };
        await setField("#hsLanguage", "es");
        await waitPreview();
        const spanishAfterLanguage=document.querySelector("#hsStage").contentDocument;
        const photoAdventureButton=spanishAfterLanguage.querySelector('[data-homepage-product-id="home-card-photo-adventures"] .homepage-image-only-cta');
        const expressAdventureButton=spanishAfterLanguage.querySelector('[data-homepage-product-id="home-card-adventures"] .homepage-image-only-cta');
        await selectPageLayer("how-it-works-button-photomagic");
        const buttonInspector = {
          buttonMode:document.querySelector('[data-how-it-works-button-mode]')?.value,
          spanishLabel:document.querySelector('[data-how-it-works-label="es"]')?.value,
          englishLabel:document.querySelector('[data-how-it-works-label="en"]')?.value,
        };
        return {
          htmlOptionLabel,
          furryRendered,
          approvedHowDefaults:window.__approvedHowDefaults,
          furrySaved: saved.config.product_cards.find(item => item.id === "home-card-furry-love"),
          howSaved: saved.config.how_it_works_buttons,
          finalSaved: saved.config.final_cta_buttons,
          approvedSourceMarkupBeforeLanguageChange,
          approvedSourceMarkupAfterLanguageChange:{
            express:spanishAfterLanguage.querySelector('[data-homepage-product-id="express"] .homepage-html-cta-express')?.outerHTML||"",
            photomagic:spanishAfterLanguage.querySelector('[data-homepage-product-id="home-card-furry-love"] .homepage-html-cta-photomagic')?.outerHTML||"",
          },
          originalGeometry,
          savedGeometry: Object.fromEntries(expectedKeys.map(key => [key, saved.config.page_elements.desktop[key]])),
          originalButtonLayout,
          originalHref,
          renderedHow,
          renderedFinal,
          renderedEnglish,
          photoAdventureSpanishButton:{
            label:photoAdventureButton?.textContent.replace(/\\s+/g," ").trim(),
            href:photoAdventureButton?.getAttribute("href"),
          },
          expressAdventureSpanishButton:{
            label:expressAdventureButton?.textContent.replace(/\\s+/g," ").trim(),
            href:expressAdventureButton?.getAttribute("href"),
          },
          photoAdventureEnglishButton:renderedEnglish.photoAdventure,
          expressAdventureEnglishButton:renderedEnglish.expressAdventure,
          buttonInspector,
        };
      })()`);
      process.stdout.write(`${JSON.stringify(ctaButtonResult)}\n`);
      return;
    } else if (flowMode === "products") {
    const productSetup = await evaluate(`(async () => {
      const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
      const waitFor = async (check, label, timeout = 20000) => {
        const start = Date.now();
        while (Date.now() - start < timeout) {
          const value = check();
          if (value) return value;
          await sleep(100);
        }
        throw new Error("Timed out waiting for " + label);
      };
      const waitForDraftSave = async () => {
        const start = Date.now();
        while (Date.now() - start < 20000) {
          const status = document.querySelector("#hsStatusText")?.textContent.trim();
          if (status === "Borrador guardado") return;
          if (status === "Error al guardar") {
            throw new Error("Draft save failed: " +
              (document.querySelector("#hsFeedback")?.textContent.trim() || "unknown error"));
          }
          await sleep(100);
        }
        throw new Error("Timed out waiting for draft save");
      };
      const readConfig = async () => {
        const response = await fetch("/api/admin/book-studio/homepage-studio/config");
        if (!response.ok) throw new Error("Could not read homepage draft");
        return response.json();
      };
      const initial = await readConfig();
      const initialPreview = document.querySelector("#hsStage").contentDocument;
      const publishedTitle = initialPreview.querySelector('[data-homepage-product-id="express"] [data-homepage-product-part="title"]');
      const initialPublishedStyle = {
        fontFamily: publishedTitle.style.fontFamily,
        fontSize: publishedTitle.style.fontSize,
        color: publishedTitle.style.color,
      };
      const legacyPhotoCard = initialPreview.querySelector('[data-homepage-product-id="photomagic"]');
      const legacyBackground = legacyPhotoCard.querySelector('.homepage-card-independent-background');
      const legacyCardBackground = {
        panelHeight: parseFloat(legacyBackground.style.height),
        naturalCardHeight: legacyPhotoCard.getBoundingClientRect().height,
      };
      const initialCommercial = initial.config.product_cards.map(card => ({
        id: card.id,
        href: card.href,
        price: card.price,
        price_details: card.price_details,
      }));
      window.confirm = () => true;
      const setField = async (selector, value) => {
        const field = await waitFor(() => document.querySelector(selector), selector);
        field.value = value;
        field.dispatchEvent(new Event("input", { bubbles: true }));
        field.dispatchEvent(new Event("change", { bubbles: true }));
        await sleep(100);
      };
      const selectProduct = async id => {
        const button = await waitFor(
          () => document.querySelector('[data-select-product="' + id + '"]'),
          "product " + id,
        );
        button.click();
        await waitFor(() => document.querySelector("#hsInspector [data-axis='x']"), "product inspector");
      };
      const selectPart = async part => {
        const button = await waitFor(
          () => document.querySelector('[data-select-product-part="' + part + '"]'),
          part + " component",
        );
        button.click();
      };
      const waitForSave = async () => {
    await waitFor(() => {
      const status = document.querySelector("#hsStatusText")?.textContent.trim();
      return status && (
        status.startsWith("Guardando") ||
        status.startsWith("Esperando la traducción")
      );
    }, "draft save to start");
    await waitFor(() => {
      const status = document.querySelector("#hsStatusText")?.textContent.trim();
      if (status === "Error al guardar") {
        throw new Error("Draft save failed: " +
          (document.querySelector("#hsFeedback")?.textContent.trim() || "unknown error"));
      }
      return status && !["Guardando…", "Esperando la traducción al inglés…"].includes(status);
    }, "draft save response");
    await waitFor(
      () => document.querySelector("#hsSave")?.disabled === false,
      "draft save completion",
    );
    const saved = await readConfig();
    if (!saved.draft) throw new Error("Draft save response did not include the saved draft");
      };

      const pointerPreview = document.querySelector("#hsStage").contentDocument;
      const pointerErrors = [];
      pointerPreview.defaultView.addEventListener("error", event => pointerErrors.push(event.message));
      const pointerTarget = pointerPreview.querySelector(
        '[data-homepage-product-id="express"] [data-homepage-product-part="title"]',
      );
      pointerTarget.dispatchEvent(new PointerEvent("pointerdown", {
        bubbles: true, button: 0, pointerId: 17,
      }));
      pointerPreview.dispatchEvent(new PointerEvent("pointerup", {
        bubbles: true, pointerId: 17,
      }));
      await sleep(50);

      document.querySelector("#hsAddProductSelect").value = "express";
      document.querySelector("#hsAddProduct").click();
      const addedButton = await waitFor(
        () => document.querySelector("#hsProductList .active [data-select-product]"),
        "created product card",
      );
      const addedId = addedButton.dataset.selectProduct;
      document.querySelector('[data-duplicate-product="' + addedId + '"]').click();
      const duplicateButton = await waitFor(() => {
        const active = document.querySelector("#hsProductList .active [data-select-product]");
        return active && active.dataset.selectProduct !== addedId ? active : null;
      }, "duplicated product card");
      const duplicateId = duplicateButton.dataset.selectProduct;

      await selectPart("title");
      await setField('[data-product-field="title"]', "Tarjeta duplicada editada");
      await setField('[data-product-style="font_family"]', "Georgia");
      await setField('[data-product-style="font_size"]', "28");
      await setField('[data-product-style="color"]', "#123456");
      const preview = document.querySelector("#hsStage").contentDocument;
      const titleStylePreview = {
        fontFamily: preview.querySelector('[data-homepage-product-id="' + duplicateId + '"] [data-homepage-product-part="title"]').style.fontFamily,
        fontSize: preview.querySelector('[data-homepage-product-id="' + duplicateId + '"] [data-homepage-product-part="title"]').style.fontSize,
        color: preview.querySelector('[data-homepage-product-id="' + duplicateId + '"] [data-homepage-product-part="title"]').style.color,
      };
      await selectPart("image");
      const photoLayerKey = "product-image-" + duplicateId;
      const photoLayer = await waitFor(
        () => preview.querySelector('[data-homepage-movable-key="' + photoLayerKey + '"]'),
        "independently editable product photo",
      );
      const photoCard = photoLayer.closest('[data-homepage-product-id]');
      const photoBefore = {
        width: photoLayer.getBoundingClientRect().width,
        height: photoLayer.getBoundingClientRect().height,
        cardWidth: photoCard.getBoundingClientRect().width,
        bodyTop: photoCard.querySelector(".product-story-body, .p-7").getBoundingClientRect().top
          - photoCard.getBoundingClientRect().top,
        hasResizeHandle: !!Array.from(preview.querySelectorAll("[data-homepage-resize-handle-for]"))
          .find(item => item.getAttribute("data-homepage-resize-handle-for") === photoLayerKey),
      };
      await setField('#hsInspector [data-axis="width"]', "310");
      await setField('#hsInspector [data-axis="height"]', "150");
      const photoAfter = {
        width: photoLayer.getBoundingClientRect().width,
        height: photoLayer.getBoundingClientRect().height,
        cardWidth: photoCard.getBoundingClientRect().width,
        bodyTop: photoCard.querySelector(".product-story-body, .p-7").getBoundingClientRect().top
          - photoCard.getBoundingClientRect().top,
      };
      const photoHandleResize = (() => {
        const frame = document.querySelector("#hsStage");
        const handle = Array.from(preview.querySelectorAll("[data-homepage-resize-handle-for]"))
          .find(item => item.getAttribute("data-homepage-resize-handle-for") === photoLayerKey);
        if (!handle) throw new Error("Independent product photo resize handle is missing");
        const beforeWidth = photoLayer.getBoundingClientRect().width;
        const beforeHeight = photoLayer.getBoundingClientRect().height;
        const scale = frame.getBoundingClientRect().width / 1440;
        const handleRect = handle.getBoundingClientRect();
        const startX = handleRect.left + handleRect.width / 2;
        const startY = handleRect.top + handleRect.height / 2;
        const event = (type, x, y) => new preview.defaultView.PointerEvent(type, {
          bubbles: true, cancelable: true, pointerId: 87, button: 0,
          clientX: x, clientY: y,
        });
        handle.dispatchEvent(event("pointerdown", startX, startY));
        photoLayer.dispatchEvent(event("pointermove", startX + 30 * scale, startY + 20 * scale));
        photoLayer.dispatchEvent(event("pointerup", startX + 30 * scale, startY + 20 * scale));
        return {
          widthDelta: photoLayer.getBoundingClientRect().width - beforeWidth,
          heightDelta: photoLayer.getBoundingClientRect().height - beforeHeight,
          cardWidth: photoCard.getBoundingClientRect().width,
          bodyTop: photoCard.querySelector(".product-story-body, .p-7").getBoundingClientRect().top
            - photoCard.getBoundingClientRect().top,
        };
      })();
      await selectPart("description");
      await setField('[data-product-field="description"]', "Descripción editada desde el navegador.");
      const descriptionBeforeStyle = (() => {
        const element = preview.querySelector('[data-homepage-product-id="' + duplicateId + '"] [data-homepage-product-part="description"]');
        return { lineHeight: parseFloat(preview.defaultView.getComputedStyle(element).lineHeight) };
      })();
      await setField('[data-product-style="font_weight"]', "600");
      await setField('[data-product-style="font_size"]', "22");
      await setField('[data-product-style="color"]', "#654321");
      const descriptionStylePreview = (() => {
        const element = preview.querySelector('[data-homepage-product-id="' + duplicateId + '"] [data-homepage-product-part="description"]');
        const style = preview.defaultView.getComputedStyle(element);
        return { fontSize: style.fontSize, fontWeight: style.fontWeight, lineHeight: parseFloat(style.lineHeight) };
      })();
      await selectPart("features");
      await setField('[data-product-field="features"]', "Primera característica\\nSegunda característica");
      await setField('[data-product-style="text_align"]', "center");
      await selectPart("button");
      await setField('[data-product-field="button"]', "Ver historia editada");
      await setField('[data-product-button-mode]', "html");
      await setField('[data-overlay-axis="width"]', "45");
      const previewFrame = document.querySelector("#hsStage");
      const smallButtonFontSize = previewFrame.contentWindow.getComputedStyle(
        previewFrame.contentDocument.querySelector(
          '[data-homepage-product-id="' + duplicateId + '"] .homepage-html-cta-label'
        )
      ).fontSize;
      await setField('[data-overlay-axis="width"]', "72");

      await selectProduct(duplicateId);
      const duplicateButtonElement = document.querySelector("#hsStage").contentDocument
        .querySelector('[data-homepage-product-id="' + duplicateId + '"] .homepage-html-cta');
      const buttonGeometryAfterResize = {
        width: duplicateButtonElement.style.width,
        movableKey: duplicateButtonElement.getAttribute('data-homepage-movable-key'),
        smallFontSize: smallButtonFontSize,
        largeFontSize: previewFrame.contentWindow.getComputedStyle(
          duplicateButtonElement.querySelector('.homepage-html-cta-label')
        ).fontSize,
      };
      const photoSizeBeforeBackgroundResize = (() => {
        const rect = document.querySelector('#hsStage').contentDocument.querySelector(
          '[data-homepage-product-id="' + duplicateId + '"] .product-card-img',
        ).getBoundingClientRect();
        return { width: rect.width, height: rect.height };
      })();
      const backgroundHandleResize = (() => {
        const frame = document.querySelector("#hsStage");
        const preview = frame.contentDocument;
        const card = preview.querySelector('[data-homepage-product-id="' + duplicateId + '"]');
        const key = card.getAttribute("data-homepage-movable-key");
        const handle = Array.from(preview.querySelectorAll("[data-homepage-resize-handle-for]"))
          .find(item => item.getAttribute("data-homepage-resize-handle-for") === key);
        if (!handle) throw new Error("Independent card background resize handle is missing");
        const beforePhoto = card.querySelector(".product-card-img").getBoundingClientRect();
        const background = card.querySelector(".homepage-card-independent-background");
        const beforeWidth = parseFloat(background.style.width);
        const beforeHeight = parseFloat(background.style.height);
        const naturalHeight = card.getBoundingClientRect().height;
        const scale = frame.getBoundingClientRect().width / 1440;
        const handleRect = handle.getBoundingClientRect();
        const startX = handleRect.left + handleRect.width / 2;
        const startY = handleRect.top + handleRect.height / 2;
        const event = (type, x, y) => new preview.defaultView.PointerEvent(type, {
          bubbles: true, cancelable: true, pointerId: 86, button: 0,
          clientX: x, clientY: y,
        });
        handle.dispatchEvent(event("pointerdown", startX, startY));
        card.dispatchEvent(event("pointermove", startX + 40 * scale, startY + 30 * scale));
        card.dispatchEvent(event("pointerup", startX + 40 * scale, startY + 30 * scale));
        const afterPhoto = card.querySelector(".product-card-img").getBoundingClientRect();
        return {
          widthDelta: parseFloat(background.style.width) - beforeWidth,
          heightDelta: parseFloat(background.style.height) - beforeHeight,
          initialHeightMatchesNaturalCard: Math.abs(beforeHeight - naturalHeight) < 1,
          photoUnchanged: beforePhoto.width === afterPhoto.width && beforePhoto.height === afterPhoto.height,
          fixedHandle: handle.parentElement === preview.body,
        };
      })();
      await setField('#hsInspector [data-axis="background_width"]', "360");
      await setField('#hsInspector [data-axis="background_height"]', "300");
      const photoSizeAfterBackgroundResize = (() => {
        const preview = document.querySelector('#hsStage').contentDocument;
        const rect = preview.querySelector(
          '[data-homepage-product-id="' + duplicateId + '"] .product-card-img',
        ).getBoundingClientRect();
        const background = preview.querySelector('[data-homepage-product-id="' + duplicateId + '"] .homepage-card-independent-background');
        return { width: rect.width, height: rect.height, backgroundWidth: background.style.width, backgroundHeight: background.style.height };
      })();
      await selectPart("title");
      await setField('#hsInspector [data-axis="x"]', "18");
      await setField('#hsInspector [data-axis="y"]', "12");
      const textLayerGeometry = (() => {
        const key = 'product-text-' + duplicateId + '-title-0';
        const preview = document.querySelector('#hsStage').contentDocument;
        const title = preview.querySelector('[data-homepage-movable-key="' + key + '"]');
        return { key, translate: title.style.translate };
      })();

      const positions = [
        { id: initial.config.product_cards[0].id, x: 100, y: 110 },
        { id: initial.config.product_cards[1].id, x: 200, y: 210 },
        { id: addedId, x: 300, y: 310 },
        { id: duplicateId, x: 400, y: 410 },
      ];
      for (const position of positions) {
        await selectProduct(position.id);
        await setField('#hsInspector [data-axis="x"]', String(position.x));
        await setField('#hsInspector [data-axis="y"]', String(position.y));
      }

      document.querySelector("#hsSave").click();
      await waitForSave();
      const beforeDelete = await readConfig();
      const layoutBeforeDelete = beforeDelete.draft.page_elements.desktop;
      document.querySelector('[data-delete-product="' + addedId + '"]').click();
      await waitFor(
        () => !document.querySelector('[data-select-product="' + addedId + '"]'),
        "removal of the created product card",
      );
      document.querySelector("#hsSave").click();
      await waitForSave();
      const afterDelete = await readConfig();
      return {
        addedId,
        duplicateId,
        pointerErrors,
        initialCommercial,
        initialPublishedStyle,
        titleStylePreview,
        legacyCardBackground,
        buttonGeometryAfterResize,
        photoSizeBeforeBackgroundResize,
        photoSizeAfterBackgroundResize,
        photoLayerGeometry: {
          key: photoLayerKey,
          before: photoBefore,
          after: photoAfter,
          handleResize: photoHandleResize,
          saved: (await readConfig()).draft.page_elements.desktop[photoLayerKey],
        },
        descriptionBeforeStyle,
        descriptionStylePreview,
        backgroundHandleResize,
        textLayerGeometry,
        addedStillExists: beforeDelete.draft.product_cards.some(card => card.id === addedId),
        layoutBeforeDelete,
        layoutAfterDelete: afterDelete.draft.page_elements.desktop,
        remainingCards: afterDelete.draft.product_cards.map(card => ({
          id: card.id,
          href: card.href,
          price: card.price,
          price_details: card.price_details,
        })),
      };
    })()`);

    await cdp("Page.reload");
    await waitFor(
      () => evaluate(`(() => {
        const frame = document.querySelector("#hsStage");
        const preview = frame && frame.contentDocument;
        return !!(
          document.querySelector("#hsSave") &&
          !document.querySelector("#hsSave").disabled &&
          preview &&
          preview.querySelector("#homepageHero") &&
          !document.querySelector("#hsOverlay").classList.contains("visible")
        );
      })()`),
      "the editor after reload",
    );
    const productReloadResult = await evaluate(`(async () => {
      const response = await fetch("/api/admin/book-studio/homepage-studio/config");
      if (!response.ok) throw new Error("Could not read homepage draft after reload");
      const saved = await response.json();
      const draft = saved.draft;
      if (!draft) throw new Error("Reload lost the saved homepage draft");
      const duplicate = draft.product_cards.find(card => card.id === ${JSON.stringify(productSetup.duplicateId)});
      if (!duplicate) throw new Error("The duplicated card was not restored after reload");
      const preview = document.querySelector("#hsStage").contentDocument;
      const renderedTitle = preview.querySelector('[data-homepage-product-id="' + duplicate.id + '"] [data-homepage-product-part="title"]');
      const duplicateSnapshot = {
        title: duplicate.title.es,
        description: duplicate.description.es,
        features: duplicate.features.es,
        button: duplicate.button.es,
        button_layout: duplicate.button_layout,
        text_styles: duplicate.text_styles,
        renderedDescriptionStyle: (() => {
          const element = preview.querySelector('[data-homepage-product-id="' + duplicate.id + '"] [data-homepage-product-part="description"]');
          const style = preview.defaultView.getComputedStyle(element);
          return { fontSize: style.fontSize, fontWeight: style.fontWeight, lineHeight: parseFloat(style.lineHeight) };
        })(),
        renderedTitleStyle: {
          fontFamily: renderedTitle.style.fontFamily,
          fontSize: renderedTitle.style.fontSize,
          color: renderedTitle.style.color,
        },
        href: duplicate.href,
        price: duplicate.price,
        price_details: duplicate.price_details,
      };
      return {
        ...${JSON.stringify(productSetup)},
        duplicateSnapshot,
        reloadedTitleGeometry: draft.page_elements.desktop["product-text-" + duplicate.id + "-title-0"],
        reloadedBackgroundGeometry: draft.page_elements.desktop["product-card-" + draft.product_cards.indexOf(duplicate)],
        layoutAfterDelete: draft.page_elements.desktop,
        remainingCards: draft.product_cards.map(card => ({
          id: card.id,
          href: card.href,
          price: card.price,
          price_details: card.price_details,
        })),
      };
    })()`);

    process.stdout.write(`${JSON.stringify(productReloadResult)}\n`);
    return;
    }

    const editorResult = await evaluate(`(async () => {
      const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
      const waitFor = async (check, label, timeout = 20000) => {
        const start = Date.now();
        while (Date.now() - start < timeout) {
          const value = check();
          if (value) return value;
          await sleep(100);
        }
        throw new Error("Timed out waiting for " + label);
      };
      const waitForDraftSave = async () => {
        const start = Date.now();
        while (Date.now() - start < 20000) {
          const status = document.querySelector("#hsStatusText")?.textContent.trim();
          if (status === "Borrador guardado") return;
          if (status === "Error al guardar") {
            throw new Error("Draft save failed: " +
              (document.querySelector("#hsFeedback")?.textContent.trim() || "unknown error"));
          }
          await sleep(100);
        }
        throw new Error("Timed out waiting for draft save");
      };
      const frame = document.querySelector("#hsStage");
      const frameDocument = frame.contentDocument;
      const captureDestinations = doc => Object.fromEntries(
        ["help", "express", "photomagic"].map(id => [
          id,
          doc.querySelector('[data-homepage-layer="' + id + '"] a')?.getAttribute("href") || ""
        ])
      );
      const originalDestinations = captureDestinations(frameDocument);
      window.confirm = () => true;
      const setField = async (selector, value) => {
        const field = await waitFor(() => document.querySelector(selector), selector);
        field.value = value;
        field.dispatchEvent(new Event("input", { bubbles: true }));
        field.dispatchEvent(new Event("change", { bubbles: true }));
        await sleep(100);
      };
      const layerKeys = () => Array.from(
        document.querySelectorAll("#hsElements [data-layer-select]")
      ).map(element => element.dataset.layerSelect);
      const waitForPreview = () => waitFor(() => {
        const currentFrame = document.querySelector("#hsStage");
        return currentFrame &&
          currentFrame.contentDocument &&
          currentFrame.contentDocument.querySelector("#homepageHero") &&
          !document.querySelector("#hsOverlay").classList.contains("visible");
      }, "the selected preview");

      document.querySelector('[data-add-block="button"]').click();
      await waitFor(() => document.querySelector('[data-block-field="href"]'), "button editor");
      const blockId = document.querySelector("[data-homepage-block-id]")?.dataset.homepageBlockId ||
        Array.from(document.querySelectorAll("#hsElements [data-layer-select]"))
          .map(element => element.dataset.layerSelect)
          .find(key => key.startsWith("block:"))?.slice(6);
      if (!blockId) throw new Error("The added button was not selectable in the layer list");
      await setField('[data-block-field="name"]', "CTA de prueba");
      await setField('[data-block-field="content"]', "Descubre historias");
      await setField('[data-block-field="href"]', "/express-catalog");

      document.querySelector('[data-add-block="text"]').click();
      await waitFor(() => document.querySelector('[data-block-field="content"]'), "text block editor");
      const removedText = "Este bloque se elimina";
      await setField('[data-block-field="content"]', removedText);
      document.querySelector("#hsDeleteBlock").click();
      await waitFor(() => !Array.from(
        document.querySelectorAll("#hsElements [data-layer-select]")
      ).some(element => element.dataset.layerSelect.startsWith("block:") &&
        element.closest(".hs-element-row")?.textContent.includes("Texto nuevo")),
      "removal of the temporary text block");

      const blockKey = "block:" + blockId;
      const initialLayerOrder = layerKeys();
      let blockIndex = initialLayerOrder.indexOf(blockKey);
      if (blockIndex < 0) throw new Error("The edited button disappeared from the layer list");
      while (blockIndex > 2) {
        const action = Array.from(document.querySelectorAll('[data-layer-action="down"]'))
          .find(button => button.dataset.layerKey === blockKey);
        if (!action || action.disabled) throw new Error("Could not reorder the edited button");
        action.click();
        await sleep(60);
        blockIndex = layerKeys().indexOf(blockKey);
      }
      const layerOrder = layerKeys();
      document.querySelector("#hsSave").click();
      await waitForDraftSave();

      document.querySelector("#hsGenerate").click();
      await waitFor(
        () => Array.from(document.querySelectorAll("#hsReviewList .hs-review-status"))
          .every(status => status.textContent.trim() === "Lista para revisar"),
        "responsive view generation",
      );
      for (const [mode, index] of [
        ["tablet", 0],
        ["tablet_large", 1],
        ["mobile_large", 2],
        ["mobile_small", 3],
      ]) {
        document.querySelector('[data-mode="' + mode + '"]').click();
        await waitForPreview();
        await waitFor(
          () => !document.querySelector("#hsApprove").disabled,
          mode + " approval",
        );
        document.querySelector("#hsApprove").click();
        const approvalResult = await waitFor(() => {
          const status = document.querySelectorAll("#hsReviewList .hs-review-status")[index]
            ?.textContent.trim();
          if (status === "Aprobada") return { approved: true };
          const feedback = document.querySelector("#hsFeedback");
          if (feedback?.classList.contains("error")) {
            return { error: feedback.textContent.trim() };
          }
          return null;
        }, mode + " review completion");
        if (approvalResult.error) {
          throw new Error(mode + " approval failed: " + approvalResult.error);
        }
      }
      if (document.querySelector("#hsPublish").disabled) {
        throw new Error("Publishing remained disabled after all responsive views were approved");
      }
      document.querySelector("#hsPublish").click();
      await waitFor(
        () => document.querySelector("#hsStatusText")?.textContent.trim() === "Publicado",
        "homepage publication",
      );

      return {
        blockId,
        blockKey,
        removedText,
        initialLayerOrder,
        layerOrder,
        originalDestinations,
      };
    })()`);

    await cdp("Emulation.setDeviceMetricsOverride", {
      width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false,
    });
    await cdp("Page.navigate", { url: `${origin}/` });
    const publicResult = await waitFor(
      () => evaluate(`(() => {
        const block = document.querySelector('[data-homepage-block-id="' + ${JSON.stringify(editorResult.blockId)} + '"]');
        const hero = document.querySelector("#homepageHero");
        if (!block || !hero || !hero.querySelector('[data-homepage-layer="headline"]')) return null;
        const destinations = Object.fromEntries(
          ["help", "express", "photomagic"].map(id => [
            id,
            hero.querySelector('[data-homepage-layer="' + id + '"] a')?.getAttribute("href") || ""
          ])
        );
        const elements = new Map();
        document.querySelectorAll("[data-homepage-layer], [data-homepage-block-id]").forEach(element => {
          const key = element.dataset.homepageBlockId ?
            "block:" + element.dataset.homepageBlockId : element.dataset.homepageLayer;
          if (!elements.has(key)) elements.set(key, Number(getComputedStyle(element).zIndex));
        });
        return {
          publicLayerOrder: Array.from(elements.entries())
            .sort((a, b) => a[1] - b[1])
            .map(([key]) => key),
          publishedDestinations: destinations,
          publicBlock: {
            tag: block.tagName,
            text: block.textContent.trim(),
            href: block.getAttribute("href"),
          },
          publicBlockZIndex: Number(getComputedStyle(block).zIndex),
          publicHeadlineZIndex: Number(getComputedStyle(hero.querySelector('[data-homepage-layer="headline"]')).zIndex),
        };
      })()`),
      "the published button on the public homepage",
    );
    const result = { ...editorResult, ...publicResult };
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } finally {
    if (socket) socket.close();
    browser.kill("SIGTERM");
    await Promise.race([
      new Promise(resolve => browser.once("exit", resolve)),
      sleep(5000),
    ]);
    if (browser.exitCode === null && browser.signalCode === null) browser.kill("SIGKILL");
  }
}

main().catch((error) => {
  process.stderr.write(`${error.stack || error}\n`);
  process.exitCode = 1;
});

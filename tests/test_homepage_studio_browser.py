"""Headless browser checks for the published homepage's responsive layouts."""

import json
import html as html_module
import os
import re
import shutil
import subprocess
import threading
from copy import deepcopy
from pathlib import Path

import pytest
from werkzeug.serving import make_server

from services import homepage_studio


CHROMIUM = os.environ.get("CHROMIUM_BIN") or shutil.which("chromium") or "/repl/tools/bin/chromium"
VIEWPORT_MODES = {
    320: "mobile_small",
    390: "mobile_large",
    768: "tablet",
    1024: "tablet_large",
    1440: "desktop",
}


def _chromium_binary():
    if Path(CHROMIUM).is_file():
        return CHROMIUM
    pytest.skip("Chromium is required for homepage responsive browser coverage.")


def _probe_page(html, width, path):
    probe = """
<pre id="homepage-browser-probe"></pre>
<script>
setTimeout(function() {
  const headline = document.querySelector('[data-homepage-layer="headline"]');
  const block = document.querySelector('[data-homepage-block-id="browser-responsive-block"]');
  const card = document.querySelector('[data-homepage-movable-key="product-card-0"]');
  const gallery = document.querySelector('[data-homepage-movable-key="gallery-item-0"]');
  const galleryLink = gallery && gallery.querySelector('a');
  const result = {
    viewport: window.innerWidth,
    mode: document.documentElement.dataset.homepageLayoutMode || "",
    headline: headline ? {translate: headline.style.translate, width: headline.style.width} : null,
    block: block ? {left: block.style.left, top: block.style.top, width: block.style.width} : null,
    card: card ? {translate: card.style.translate, width: card.style.width} : null,
    gallery: gallery ? {
      translate: gallery.style.translate,
      width: gallery.style.width,
      renderedWidth: galleryLink ? Math.round(galleryLink.getBoundingClientRect().width) : null
    } : null
  };
  parent.postMessage(result, '*');
}, 100);
</script>
"""
    page = html.replace("</body>", probe + "</body>")
    wrapper = (
        '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">'
        '<pre id="homepage-browser-probe"></pre>'
        f'<iframe id="viewport-frame" title="Homepage viewport" '
        f'style="display:block;width:{width}px;height:1000px;border:0" '
        f'srcdoc="{html_module.escape(page, quote=True)}"></iframe>'
        '<script>'
        'window.addEventListener("message",function(event){'
        'if(event.source===document.getElementById("viewport-frame").contentWindow)'
        'document.getElementById("homepage-browser-probe").textContent=JSON.stringify(event.data);'
        '});'
        '</script>'
    )
    path.write_text(wrapper, encoding="utf-8")
    result = subprocess.run(
        [
            _chromium_binary(),
            "--headless=new",
            "--no-sandbox",
            "--disable-gpu",
            "--disable-dev-shm-usage",
            "--disable-background-networking",
            "--no-first-run",
            "--window-size=500,1100",
            "--virtual-time-budget=1500",
            "--dump-dom",
            path.resolve().as_uri(),
        ],
        check=True,
        capture_output=True,
        text=True,
        timeout=35,
    )
    match = re.search(
        r'<pre id="homepage-browser-probe">(.*?)</pre>',
        result.stdout,
        re.DOTALL,
    )
    assert match, result.stderr[-2000:] or result.stdout[-2000:]
    return json.loads(match.group(1))


def _probe_gallery_card_bounds(html, width, path):
    probe = """
<pre id="homepage-browser-probe"></pre>
<script>
const style = document.createElement('style');
style.textContent = '.marquee-track{animation:none!important}.gallery-item:hover{transform:none!important}';
document.head.appendChild(style);
setTimeout(function() {
  const cards = Array.from(document.querySelectorAll('.gallery-item')).map(function(card, index) {
    const rect = card.getBoundingClientRect();
    const samplePoints = [[0.1, 0.1], [0.5, 0.5], [0.9, 0.1], [0.1, 0.9], [0.9, 0.9]];
    const blockedAt = samplePoints.flatMap(function(point) {
      const x = rect.left + rect.width * point[0];
      const y = rect.top + rect.height * point[1];
      const topmost = document.elementFromPoint(x, y);
      return topmost && !card.contains(topmost) ? [{
        x: Math.round(x), y: Math.round(y),
        topmost: topmost.tagName.toLowerCase() +
          (topmost.id ? '#' + topmost.id : '') +
          (topmost.className && typeof topmost.className === 'string'
            ? '.' + topmost.className.trim().split(/\\s+/).join('.') : '')
      }] : [];
    });
    const style = getComputedStyle(card);
    return {
      index: index,
      key: card.getAttribute('data-homepage-movable-key') || '',
      left: Math.round(rect.left),
      right: Math.round(rect.right),
      top: Math.round(rect.top),
      bottom: Math.round(rect.bottom),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      displayed: style.display !== 'none' && style.visibility !== 'hidden' &&
        Number(style.opacity) > 0 && rect.width > 0 && rect.height > 0,
      blockedAt: blockedAt
    };
  });
  parent.postMessage({viewport: window.innerWidth, cards: cards}, '*');
}, 120);
</script>
"""
    page = html.replace("</body>", probe + "</body>")
    wrapper = (
        '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">'
        '<pre id="homepage-browser-probe"></pre>'
        f'<iframe id="viewport-frame" title="Homepage viewport" '
        f'style="display:block;width:{width}px;height:12000px;border:0" '
        f'srcdoc="{html_module.escape(page, quote=True)}"></iframe>'
        '<script>'
        'window.addEventListener("message",function(event){'
        'if(event.source===document.getElementById("viewport-frame").contentWindow)'
        'document.getElementById("homepage-browser-probe").textContent=JSON.stringify(event.data);'
        '});'
        '</script>'
    )
    path.write_text(wrapper, encoding="utf-8")
    result = subprocess.run(
        [
            _chromium_binary(),
            "--headless=new",
            "--no-sandbox",
            "--disable-gpu",
            "--disable-dev-shm-usage",
            "--disable-background-networking",
            "--no-first-run",
            "--window-size=500,1100",
            "--virtual-time-budget=2500",
            "--dump-dom",
            path.resolve().as_uri(),
        ],
        check=True,
        capture_output=True,
        text=True,
        timeout=35,
    )
    match = re.search(
        r'<pre id="homepage-browser-probe">(.*?)</pre>',
        result.stdout,
        re.DOTALL,
    )
    assert match, result.stderr[-2000:] or result.stdout[-2000:]
    return json.loads(match.group(1))


def _probe_responsive_transitions(html, widths, path):
    probe = """
<script>
(function() {
  let captureTimer;
  let captureIndex = 0;
  const capture = () => {
    clearTimeout(captureTimer);
    captureTimer = setTimeout(function() {
      const headline = document.querySelector('[data-homepage-layer="headline"]');
      const block = document.querySelector('[data-homepage-block-id="browser-responsive-block"]');
      const movable = {};
      ['product-card-0', 'gallery-item-0'].forEach(function(key) {
        const element = document.querySelector('[data-homepage-movable-key="' + key + '"]');
        movable[key] = element ? {
          translate: element.style.translate,
          width: element.style.width,
          renderedWidth: key === 'gallery-item-0' && element.querySelector('a')
            ? Math.round(element.querySelector('a').getBoundingClientRect().width)
            : null
        } : null;
      });
      parent.postMessage({
        viewport: window.innerWidth,
        mode: document.documentElement.dataset.homepageLayoutMode || "",
        headline: headline ? {translate: headline.style.translate, width: headline.style.width} : null,
        block: block ? {left: block.style.left, top: block.style.top, width: block.style.width} : null,
        movable: movable,
        captureIndex: captureIndex
      }, '*');
    }, 80);
  };
  window.addEventListener('resize', capture);
  window.addEventListener('message', function(event) {
    if (event.data && event.data.type === 'capture-after-resize') {
      captureIndex = event.data.index;
      window.dispatchEvent(new Event('resize'));
    }
  });
  capture();
})();
</script>
"""
    page = html.replace("</body>", probe + "</body>")
    wrapper = (
        '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">'
        '<pre id="homepage-browser-probe"></pre>'
        f'<iframe id="viewport-frame" title="Homepage viewport" '
        f'style="display:block;width:{widths[0]}px;height:1000px;border:0" '
        f'srcdoc="{html_module.escape(page, quote=True)}"></iframe>'
        '<script>'
        f'const widths={json.dumps(widths)};let index=0;const results=[];'
        'const frame=document.getElementById("viewport-frame");'
        'window.addEventListener("message",function(event){'
        'if(event.source!==frame.contentWindow||!event.data||event.data.captureIndex!==index)return;'
        'results.push(event.data);index++;'
        'document.getElementById("homepage-browser-probe").textContent=JSON.stringify(results);'
        'if(index<widths.length){'
        'frame.style.width=widths[index]+"px";'
        'setTimeout(function(){frame.contentWindow.postMessage({type:"capture-after-resize",index:index},"*");},80);'
        '}'
        '});'
        '</script>'
    )
    path.write_text(wrapper, encoding="utf-8")
    result = subprocess.run(
        [
            _chromium_binary(),
            "--headless=new",
            "--no-sandbox",
            "--disable-gpu",
            "--disable-dev-shm-usage",
            "--disable-background-networking",
            "--no-first-run",
            "--window-size=500,1100",
            "--virtual-time-budget=5000",
            "--dump-dom",
            path.resolve().as_uri(),
        ],
        check=True,
        capture_output=True,
        text=True,
        timeout=35,
    )
    match = re.search(
        r'<pre id="homepage-browser-probe">(.*?)</pre>',
        result.stdout,
        re.DOTALL,
    )
    assert match, result.stderr[-2000:] or result.stdout[-2000:]
    return json.loads(match.group(1))


def _expected_translate(position):
    x = f'{position["x"]}px'
    y = f'{position["y"]}px'
    return x if position["y"] == 0 else f"{x} {y}"


def _expected_width(position):
    return f'{position["width"]}px' if position["width"] is not None else ""


def _pause_background_jobs(app_module):
    scheduler = getattr(app_module, "scheduler", None)
    if scheduler is not None and scheduler.running:
        scheduler.pause()


def test_editor_preview_and_published_homepage_match_at_saved_viewports(tmp_path, monkeypatch):
    import app as app_module

    monkeypatch.setattr(homepage_studio, "_path", lambda: str(tmp_path / "homepage-studio.json"))
    monkeypatch.setattr(app_module, "check_admin_auth", lambda: True)

    document = homepage_studio._default_layout()
    document["desktop"]["headline"] = {"x": 137, "y": 83, "width": 700}
    document["page_elements"] = {
        "desktop": {
            "product-card-0": {"x": 27, "y": 41, "width": 415},
            # A fixed book-cover card keeps this fixture independent of optional
            # testimonial uploads while exercising gallery placement and sizing.
            "gallery-item-0": {"x": 713, "y": 251, "width": 960},
        }
    }
    document["blocks"] = [{
        "id": "browser-responsive-block",
        "type": "text",
        "name": "Browser responsive check",
        "content": {"es": "Bloque de prueba", "en": "Browser test block"},
        "layout": {"desktop": {"x": 130, "y": 90, "width": 320, "height": 110}},
    }]

    saved = homepage_studio.save_draft(document)["draft"]
    generated = homepage_studio.generate_adaptations(saved)
    for mode in homepage_studio.RESPONSIVE_MODES:
        generated = homepage_studio.approve_adaptation(mode, generated["draft"])
    published = homepage_studio.publish(generated["draft"])["published"]

    client = app_module.app.test_client()
    pages = {}
    responsive_gallery_widths = []
    for width, mode in VIEWPORT_MODES.items():
        public_response = client.get("/")
        preview_response = client.get(
            f"/admin/book-studio/homepage-studio/preview?mode={mode}&lang=es",
            follow_redirects=True,
        )
        assert public_response.status_code == 200
        assert preview_response.status_code == 200
        pages[(width, "public")] = public_response.get_data(as_text=True)
        pages[(width, "preview")] = preview_response.get_data(as_text=True)

    for width, mode in VIEWPORT_MODES.items():
        public = _probe_page(pages[(width, "public")], width, tmp_path / f"public-{width}.html")
        preview = _probe_page(pages[(width, "preview")], width, tmp_path / f"preview-{width}.html")
        expected_headline = published[mode]["headline"]
        expected_block = next(
            block for block in published["blocks"] if block["id"] == "browser-responsive-block"
        )["layout"][mode]
        expected_card = published["page_elements"][mode]["product-card-0"]
        expected_gallery = published["page_elements"][mode]["gallery-item-0"]

        for rendering in (public, preview):
            assert rendering["viewport"] == width
            assert rendering["mode"] == mode
            assert rendering["headline"] == {
                "translate": _expected_translate(expected_headline),
                "width": _expected_width(expected_headline),
            }
            assert rendering["block"] == {
                "left": f'{expected_block["x"]}px',
                "top": f'{expected_block["y"]}px',
                "width": f'{expected_block["width"]}px',
            }
            assert rendering["card"] == {
                "translate": _expected_translate(expected_card),
                "width": _expected_width(expected_card),
            }
            assert rendering["gallery"]["translate"] == _expected_translate(expected_gallery)
            assert rendering["gallery"]["width"] == _expected_width(expected_gallery)
            assert 0 < rendering["gallery"]["renderedWidth"] <= width
        assert preview == public
        responsive_gallery_widths.append(public["gallery"]["renderedWidth"])

    assert len(set(responsive_gallery_widths)) > 1


def test_editor_preview_and_public_homepage_switch_layouts_while_resizing(tmp_path, monkeypatch):
    import app as app_module

    monkeypatch.setattr(homepage_studio, "_path", lambda: str(tmp_path / "homepage-studio.json"))
    monkeypatch.setattr(app_module, "check_admin_auth", lambda: True)

    document = homepage_studio._default_layout()
    document["desktop"]["headline"] = {"x": 100, "y": 30, "width": 300}
    document["page_elements"] = {
        "desktop": {
            "product-card-0": {"x": 27, "y": 41, "width": 415},
            "gallery-item-0": {"x": 713, "y": 251, "width": 960},
        }
    }
    document["blocks"] = [{
        "id": "browser-responsive-block",
        "type": "text",
        "name": "Browser responsive check",
        "content": {"es": "Bloque de prueba", "en": "Browser test block"},
        "layout": {"desktop": {"x": 130, "y": 90, "width": 320, "height": 110}},
    }]
    saved = homepage_studio.save_draft(document)["draft"]
    generated = homepage_studio.generate_adaptations(saved)
    for mode in homepage_studio.RESPONSIVE_MODES:
        generated = homepage_studio.approve_adaptation(mode, generated["draft"])
    published = homepage_studio.publish(generated["draft"])["published"]

    client = app_module.app.test_client()
    public_response = client.get("/")
    preview_response = client.get(
        "/admin/book-studio/homepage-studio/preview?mode=desktop&lang=es",
        follow_redirects=True,
    )
    assert public_response.status_code == 200
    assert preview_response.status_code == 200

    widths = [359, 360, 599, 600, 899, 900, 901, 1024, 1100, 1101, 900, 600, 599, 360, 359]
    mode_by_width = {
        359: "mobile_small",
        360: "mobile_large",
        599: "mobile_large",
        600: "tablet",
        899: "tablet",
        900: "tablet_large",
        901: "tablet_large",
        1024: "tablet_large",
        1100: "tablet_large",
        1101: "desktop",
    }
    for view_name, response in (
        ("public", public_response),
        ("preview", preview_response),
    ):
        sequence = _probe_responsive_transitions(
            response.get_data(as_text=True),
            widths,
            tmp_path / f"{view_name}-responsive-transitions.html",
        )
        assert len(sequence) == len(widths)
        for width, rendering in zip(widths, sequence):
            mode = mode_by_width[width]
            expected_headline = published[mode]["headline"]
            expected_block = next(
                block for block in published["blocks"]
                if block["id"] == "browser-responsive-block"
            )["layout"][mode]
            expected_movable = published["page_elements"][mode]
            assert rendering["viewport"] == width
            assert rendering["mode"] == mode
            assert rendering["headline"] == {
                "translate": _expected_translate(expected_headline),
                "width": _expected_width(expected_headline),
            }
            assert rendering["block"] == {
                "left": f'{expected_block["x"]}px',
                "top": f'{expected_block["y"]}px',
                "width": f'{expected_block["width"]}px',
            }
            for key in ("product-card-0", "gallery-item-0"):
                expected = expected_movable[key]
                observed = rendering["movable"][key]
                assert observed["translate"] == _expected_translate(expected)
                assert observed["width"] == _expected_width(expected)
                if key == "gallery-item-0":
                    assert 0 < observed["renderedWidth"] <= width


def test_positioned_cover_gallery_cards_stay_visible_on_supported_phone_widths(
    tmp_path, monkeypatch
):
    import app as app_module

    monkeypatch.setattr(
        homepage_studio, "_path", lambda: str(tmp_path / "homepage-gallery-bounds.json")
    )
    monkeypatch.setattr(app_module, "check_admin_auth", lambda: True)

    document = homepage_studio._default_layout()
    # Use the homepage's built-in cover marquee, not optional testimonial uploads.
    document["page_elements"] = {
        "desktop": {"gallery-item-0": {"x": 713, "y": 0, "width": 960}}
    }
    saved = homepage_studio.save_draft(document)["draft"]
    generated = homepage_studio.generate_adaptations(saved)
    for mode in homepage_studio.RESPONSIVE_MODES:
        generated = homepage_studio.approve_adaptation(mode, generated["draft"])
    homepage_studio.publish(generated["draft"])

    client = app_module.app.test_client()
    for width, mode in ((320, "mobile_small"), (390, "mobile_large")):
        responses = {
            "public": client.get("/"),
            "preview": client.get(
                f"/admin/book-studio/homepage-studio/preview?mode={mode}&lang=es",
                follow_redirects=True,
            ),
        }
        for view_name, response in responses.items():
            assert response.status_code == 200
            result = _probe_gallery_card_bounds(
                response.get_data(as_text=True),
                width,
                tmp_path / f"{view_name}-gallery-cards-{width}.html",
            )
            assert result["viewport"] == width
            cards = result["cards"]
            assert len(cards) >= 17, (
                f"Expected deterministic cover gallery cards at {width}px; "
                f"found {len(cards)} in the {view_name} page."
            )

            problems = []
            for card in cards:
                if not card["displayed"]:
                    problems.append(f'{card["key"] or card["index"]}: hidden or zero-sized')
                if card["left"] < 0 or card["right"] > width:
                    problems.append(
                        f'{card["key"] or card["index"]}: off-screen '
                        f'({card["left"]}–{card["right"]}px of {width}px)'
                    )
                if card["blockedAt"]:
                    problems.append(
                        f'{card["key"] or card["index"]}: obstructed at '
                        f'{card["blockedAt"]}'
                    )
            assert not problems, (
                f"Homepage cover gallery has off-screen or obstructed cards "
                f"at {width}px in {view_name}: {'; '.join(problems)}"
            )


def test_admin_can_edit_review_publish_and_render_hero_blocks_in_browser(
    tmp_path, monkeypatch
):
    import app as app_module

    _pause_background_jobs(app_module)
    chromium = _chromium_binary()
    config_path = tmp_path / "homepage-studio.json"
    monkeypatch.setattr(homepage_studio, "_path", lambda: str(config_path))
    monkeypatch.setitem(app_module.app.config, "TESTING", True)

    anonymous_client = app_module.app.test_client()
    assert anonymous_client.get("/admin/book-studio/homepage-studio").status_code == 302

    client = app_module.app.test_client()
    csrf_token = "homepage-studio-browser-test"
    with client.session_transaction() as session:
        session["admin_logged_in"] = True
        session["_csrf_token"] = csrf_token
        session["lang"] = "es"
    editor_response = client.get("/admin/book-studio/homepage-studio")
    assert editor_response.status_code == 200
    session_cookie = client.get_cookie(
        app_module.app.config.get("SESSION_COOKIE_NAME", "session")
    )
    assert session_cookie

    server = make_server("127.0.0.1", 0, app_module.app, threaded=True)
    server_thread = threading.Thread(target=server.serve_forever, daemon=True)
    server_thread.start()
    try:
        origin = f"http://127.0.0.1:{server.server_port}"
        runner = Path(__file__).with_name("homepage_studio_browser_flow.cjs")
        browser = subprocess.run(
            [
                "node",
                str(runner),
                chromium,
                origin,
                session_cookie.value,
                str(tmp_path / "chromium-profile"),
            ],
            check=False,
            capture_output=True,
            text=True,
            timeout=120,
        )
        if browser.returncode:
            raise AssertionError(browser.stderr or browser.stdout)
    finally:
        server.shutdown()
        server_thread.join(timeout=10)
        server.server_close()

    result = json.loads(browser.stdout.strip().splitlines()[-1])
    published = homepage_studio.get_config()["published"]
    assert result["removedText"] not in [block["content"]["es"] for block in published["blocks"]]
    assert result["layerOrder"] == published["layer_order"]
    assert result["layerOrder"].index(result["blockKey"]) < result["initialLayerOrder"].index(
        result["blockKey"]
    )
    assert result["layerOrder"] == result["publicLayerOrder"]

    saved_block = next(block for block in published["blocks"] if block["id"] == result["blockId"])
    assert saved_block["name"] == "CTA de prueba"
    assert saved_block["content"]["es"] == "Descubre historias"
    assert saved_block["href"] == "/express-catalog"
    assert result["publicBlock"] == {
        "tag": "A",
        "text": "Descubre historias",
        "href": "/express-catalog",
    }
    assert result["publicBlockZIndex"] < result["publicHeadlineZIndex"]
    assert result["originalDestinations"] == result["publishedDestinations"]
    assert all(
        published["responsive_reviews"][mode]["status"] == "approved"
        for mode in homepage_studio.RESPONSIVE_MODES
    )
    assert all(
        saved_block["layout"][mode]["width"] > 0
        for mode in ("tablet", "mobile_large", "mobile_small")
    )


def test_admin_can_create_duplicate_edit_and_delete_product_cards_in_browser(
    tmp_path, monkeypatch
):
    import json
    from types import SimpleNamespace

    import app as app_module
    from services import ai_service

    chromium = _chromium_binary()
    config_path = tmp_path / "homepage-studio-products.json"
    monkeypatch.setattr(homepage_studio, "_path", lambda: str(config_path))
    monkeypatch.setitem(app_module.app.config, "TESTING", True)

    def translate_for_browser_test(**kwargs):
        request_payload = json.loads(kwargs["messages"][-1]["content"])
        content = json.dumps(
            {"translation": request_payload["spanish_source"]},
            ensure_ascii=False,
        )
        return SimpleNamespace(
            choices=[SimpleNamespace(message=SimpleNamespace(content=content))]
        )

    monkeypatch.setattr(
        ai_service,
        "get_openai_client",
        lambda: SimpleNamespace(
            chat=SimpleNamespace(
                completions=SimpleNamespace(create=translate_for_browser_test)
            )
        ),
    )
    published_document = homepage_studio._default_layout()
    published_document["product_cards"] = homepage_studio.get_product_catalog()
    published_document["product_cards"][0]["button_mode"] = "html"
    published_document["product_cards"][0]["button_layout"] = {
        "x": 32, "y": 82, "width": 64,
    }
    published_document.setdefault("page_elements", {}).setdefault(
        "desktop", {}
    ).setdefault("product-card-1", {})["height"] = 712
    published_document["product_cards"][0]["text_styles"] = {
        "title": {"font_family": "Georgia", "font_size": 24, "color": "#135724"},
    }
    generated = homepage_studio.generate_adaptations(
        homepage_studio.save_draft(published_document)["draft"]
    )
    for mode in homepage_studio.RESPONSIVE_MODES:
        generated = homepage_studio.approve_adaptation(mode, generated["draft"])
    homepage_studio.publish(generated["draft"])

    client = app_module.app.test_client()
    csrf_token = "homepage-product-cards-browser-test"
    with client.session_transaction() as session:
        session["admin_logged_in"] = True
        session["_csrf_token"] = csrf_token
        session["lang"] = "es"
    assert client.get("/admin/book-studio/homepage-studio").status_code == 200
    session_cookie = client.get_cookie(
        app_module.app.config.get("SESSION_COOKIE_NAME", "session")
    )
    assert session_cookie

    server = make_server("127.0.0.1", 0, app_module.app, threaded=True)
    server_thread = threading.Thread(target=server.serve_forever, daemon=True)
    server_thread.start()
    try:
        origin = f"http://127.0.0.1:{server.server_port}"
        runner = Path(__file__).with_name("homepage_studio_browser_flow.cjs")
        browser = subprocess.run(
            [
                "node",
                str(runner),
                chromium,
                origin,
                session_cookie.value,
                str(tmp_path / "chromium-products-profile"),
                "products",
            ],
            check=False,
            capture_output=True,
            text=True,
            timeout=120,
        )
        if browser.returncode:
            raise AssertionError(browser.stderr or browser.stdout)
    finally:
        server.shutdown()
        server_thread.join(timeout=10)
        server.server_close()

    result = json.loads(browser.stdout.strip().splitlines()[-1])
    assert result["pointerErrors"] == []
    initial_commercial = {card["id"]: card for card in result["initialCommercial"]}
    express_original = initial_commercial["express"]
    saved_duplicate = next(
        card for card in result["remainingCards"] if card["id"] == result["duplicateId"]
    )
    assert result["addedStillExists"] is True
    assert result["initialPublishedStyle"] == {
        "fontFamily": "Georgia, sans-serif",
        "fontSize": "24px",
        "color": "rgb(19, 87, 36)",
    }
    assert result["titleStylePreview"] == {
        "fontFamily": "Georgia, sans-serif",
        "fontSize": "28px",
        "color": "rgb(18, 52, 86)",
    }
    assert abs(result["legacyCardBackground"]["panelHeight"] - 712) > 1
    assert abs(
        result["legacyCardBackground"]["panelHeight"]
        - result["legacyCardBackground"]["naturalCardHeight"]
    ) < 1
    button_geometry = result["buttonGeometryAfterResize"]
    assert button_geometry["width"] == "72%"
    assert button_geometry["movableKey"] is None
    assert float(button_geometry["largeFontSize"].removesuffix("px")) > float(
        button_geometry["smallFontSize"].removesuffix("px")
    )
    assert result["photoSizeAfterBackgroundResize"]["width"] == result["photoSizeBeforeBackgroundResize"]["width"]
    assert result["photoSizeAfterBackgroundResize"]["height"] == result["photoSizeBeforeBackgroundResize"]["height"]
    assert result["photoSizeAfterBackgroundResize"]["backgroundWidth"] == "360px"
    assert result["photoSizeAfterBackgroundResize"]["backgroundHeight"] == "300px"
    assert abs(result["backgroundHandleResize"]["widthDelta"] - 40) < 1
    assert abs(result["backgroundHandleResize"]["heightDelta"] - 30) < 1
    assert result["backgroundHandleResize"]["initialHeightMatchesNaturalCard"] is True
    assert result["backgroundHandleResize"]["photoUnchanged"] is True
    assert result["backgroundHandleResize"]["fixedHandle"] is True
    photo_geometry = result["photoLayerGeometry"]
    assert photo_geometry["key"] == f"product-image-{result['duplicateId']}"
    assert photo_geometry["before"]["hasResizeHandle"] is True
    assert photo_geometry["after"]["width"] == 310
    assert photo_geometry["after"]["height"] == 150
    assert photo_geometry["after"]["cardWidth"] == photo_geometry["before"]["cardWidth"]
    assert abs(photo_geometry["after"]["bodyTop"] - photo_geometry["before"]["bodyTop"]) < 1
    assert abs(photo_geometry["handleResize"]["widthDelta"] - 30) < 1
    assert abs(photo_geometry["handleResize"]["heightDelta"] - 20) < 1
    assert photo_geometry["handleResize"]["cardWidth"] == photo_geometry["before"]["cardWidth"]
    assert abs(photo_geometry["handleResize"]["bodyTop"] - photo_geometry["before"]["bodyTop"]) < 1
    assert photo_geometry["saved"]["width"] == 340
    assert photo_geometry["saved"]["height"] == 170
    assert result["descriptionStylePreview"]["fontSize"] == "22px"
    assert result["descriptionStylePreview"]["fontWeight"] == "600"
    assert abs(
        result["descriptionStylePreview"]["lineHeight"]
        - result["descriptionBeforeStyle"]["lineHeight"]
    ) <= 1
    assert result["textLayerGeometry"] == {
        "key": f"product-text-{result['duplicateId']}-title-0",
        "translate": "18px 12px",
    }
    assert result["duplicateSnapshot"]["title"] == "Tarjeta duplicada editada"
    assert result["duplicateSnapshot"]["description"] == "Descripción editada desde el navegador."
    assert result["duplicateSnapshot"]["features"] == ["Primera característica", "Segunda característica"]
    assert result["duplicateSnapshot"]["button"] == "Ver historia editada"
    assert result["duplicateSnapshot"]["button_layout"]["width"] == 72
    styles = result["duplicateSnapshot"]["text_styles"]
    assert styles["title"]["font_family"] == "Georgia"
    assert styles["title"]["font_size"] == 28
    assert styles["title"]["color"] == "#123456"
    assert 0.8 <= styles["title"]["line_height"] <= 3
    assert styles["description"]["font_size"] == 22
    assert styles["description"]["font_weight"] == "600"
    assert styles["description"]["color"] == "#654321"
    assert styles["description"]["line_height"] == pytest.approx(
        result["descriptionBeforeStyle"]["lineHeight"] / 22, abs=0.05
    )
    assert styles["features"] == {"text_align": "center"}
    assert result["duplicateSnapshot"]["renderedTitleStyle"] == {
        "fontFamily": "Georgia, sans-serif",
        "fontSize": "28px",
        "color": "rgb(18, 52, 86)",
    }
    assert result["duplicateSnapshot"]["href"] == express_original["href"]
    assert result["duplicateSnapshot"]["price"] == express_original["price"]
    assert result["duplicateSnapshot"]["price_details"] == express_original["price_details"]
    assert result["reloadedTitleGeometry"]["x"] == 18
    assert result["reloadedTitleGeometry"]["y"] == 12
    assert result["reloadedBackgroundGeometry"]["background_width"] == 360
    assert result["reloadedBackgroundGeometry"]["background_height"] == 300
    assert result["addedId"] not in [card["id"] for card in result["remainingCards"]]
    assert saved_duplicate["href"] == express_original["href"]
    assert saved_duplicate["price"] == express_original["price"]
    assert saved_duplicate["price_details"] == express_original["price_details"]
    assert result["layoutBeforeDelete"]["product-card-0"]["x"] == 100
    assert result["layoutBeforeDelete"]["product-card-1"]["x"] == 200
    assert result["layoutBeforeDelete"]["product-card-2"]["x"] == 300
    assert result["layoutBeforeDelete"]["product-card-3"]["x"] == 400
    assert result["layoutAfterDelete"]["product-card-0"]["x"] == 100
    assert result["layoutAfterDelete"]["product-card-0"]["y"] == 110
    assert result["layoutAfterDelete"]["product-card-1"]["x"] == 200
    assert result["layoutAfterDelete"]["product-card-1"]["y"] == 210
    assert result["layoutAfterDelete"]["product-card-2"]["x"] == 400
    assert result["layoutAfterDelete"]["product-card-2"]["y"] == 410

    config = homepage_studio.get_config()
    assert config["draft"]["product_cards"][-1]["id"] == result["duplicateId"]
    assert all(
        config["published"]["product_cards"][index]["href"] == initial_commercial[card_id]["href"]
        and config["published"]["product_cards"][index]["price"]
        == initial_commercial[card_id]["price"]
        for index, card_id in enumerate(("express", "photomagic"))
    )


def test_admin_can_edit_and_save_five_independent_promo_layers_in_browser(
    tmp_path, monkeypatch
):
    import app as app_module

    chromium = _chromium_binary()
    config_path = tmp_path / "homepage-studio-promo-layers.json"
    monkeypatch.setattr(homepage_studio, "_path", lambda: str(config_path))
    monkeypatch.setitem(app_module.app.config, "TESTING", True)
    source = homepage_studio._default_layout()
    source["section_scenes"] = {
        "promo_gallery": {
            "canvas": {"width": 1180, "height": 760, "background": ""},
            "layers": [
                {
                    "id": f"promo-{index}",
                    "name": f"Imagen {index}",
                    "src": "/static/images/logo.png",
                    "x": 24 + index * 140,
                    "y": 40 + index * 12,
                    "width": 120,
                    "height": 120,
                    "originalWidth": 300,
                    "originalHeight": 300,
                    "zIndex": index,
                    "visible": True,
                    "locked": False,
                    "aspectLocked": True,
                }
                for index in range(5)
            ],
        }
    }
    homepage_studio.save_draft(source)

    client = app_module.app.test_client()
    with client.session_transaction() as session:
        session["admin_logged_in"] = True
        session["_csrf_token"] = "homepage-promo-layers-browser-test"
        session["lang"] = "es"
    assert client.get("/admin/book-studio/homepage-studio").status_code == 200
    session_cookie = client.get_cookie(
        app_module.app.config.get("SESSION_COOKIE_NAME", "session")
    )
    assert session_cookie

    server = make_server("127.0.0.1", 0, app_module.app, threaded=True)
    server_thread = threading.Thread(target=server.serve_forever, daemon=True)
    server_thread.start()
    try:
        browser = subprocess.run(
            [
                "node",
                str(Path(__file__).with_name("homepage_studio_browser_flow.cjs")),
                chromium,
                f"http://127.0.0.1:{server.server_port}",
                session_cookie.value,
                str(tmp_path / "chromium-promo-profile"),
                "promo",
            ],
            check=False,
            capture_output=True,
            text=True,
            timeout=120,
        )
        if browser.returncode:
            raise AssertionError(browser.stderr or browser.stdout)
    finally:
        server.shutdown()
        server_thread.join(timeout=10)
        server.server_close()

    result = json.loads(browser.stdout.strip().splitlines()[-1])
    assert result["layerCount"] == 5
    assert result["savedX"] == result["before"] + 12


def test_admin_can_switch_requested_homepage_buttons_without_moving_them_in_browser(
    tmp_path, monkeypatch
):
    import app as app_module

    chromium = _chromium_binary()
    config_path = tmp_path / "homepage-studio-cta-buttons.json"
    monkeypatch.setattr(homepage_studio, "_path", lambda: str(config_path))
    monkeypatch.setitem(app_module.app.config, "TESTING", True)

    source = homepage_studio._default_layout()
    furry = dict(homepage_studio.get_product_catalog()[1])
    furry.update({
        "id": "home-card-furry-love",
        "title": {"es": "PhotoMagic · Furry Love", "en": "PhotoMagic · Furry Love"},
        "description": {"es": "Cuento personalizado", "en": "Personalized story"},
        "image_only": True,
        "image_url": "/static/uploads/homepage_studio/634a2374460248c08c3b4d683fd4bd6b.png",
        "image_url_en": "/static/uploads/homepage_studio/634a2374460248c08c3b4d683fd4bd6b.png",
        "button_mode": "image",
        "button": {"es": "", "en": ""},
        "button_image_url": "/static/uploads/homepage_studio/634a2374460248c08c3b4d683fd4bd6b.png",
        "button_layout": {"x": 43.2157, "y": 80.7752, "width": 43.2157},
        "href": "/furry-love",
    })
    photo_adventures = dict(homepage_studio.get_product_catalog()[1])
    photo_adventures.update({
        "id": "home-card-photo-adventures",
        "name": "PhotoMagic · Grandes Aventuras a tu Medida",
        "title": {
            "es": "PhotoMagic · Grandes Aventuras a tu Medida",
            "en": "PhotoMagic · Personalized Great Adventures",
        },
        "description": {"es": "", "en": ""},
        "image_only": True,
        "image_url": "/static/images/homepage_photomagic_child_dog.jpg",
        "button_mode": "html",
        "button": {"es": "", "en": ""},
        "button_layout": {"x": 42, "y": 82, "width": 52},
        "href": "/universos-catalog",
    })
    express_adventures = dict(homepage_studio.get_product_catalog()[0])
    express_adventures.update({
        "id": "home-card-adventures",
        "name": "Grandes Aventuras",
        "title": {"es": "Grandes Aventuras", "en": "Great Adventures"},
        "description": {"es": "", "en": ""},
        "image_only": True,
        "image_url": "/static/images/homepage_express_dragon.png",
        "button_mode": "html",
        "button": {"es": "", "en": ""},
        "button_layout": {"x": 38, "y": 82, "width": 52},
        "href": "/express-catalog#aventuras",
    })
    source["product_cards"] = [
        *homepage_studio.get_product_catalog(), photo_adventures, express_adventures, furry
    ]
    approved_express = next(card for card in source["product_cards"] if card["id"] == "express")
    approved_express["button_mode"] = "html"
    approved_express["button"] = {
        "es": "Crear mi cuento express",
        "en": "Create my express stories",
    }
    source["how_it_works_buttons"] = {
        "photomagic": {
            "mode": "image",
            "label": {
                "es": "Crear mi Cuento FotoMágico",
                "en": "Create my Photo Magic Story",
            },
        },
        "express": {
            "mode": "image",
            "label": {
                "es": "Crear mi cuento express",
                "en": "Create my express stories",
            },
        },
    }
    source["how_it_works_desktop_image_url"] = "/static/images/how_step1.jpg"
    source["final_cta_images"] = {
        "heading": "",
        "express_button": "/static/uploads/homepage_studio/3db513ed20664753a88344b6a0525771.png",
        "photomagic_button": "/static/uploads/homepage_studio/634a2374460248c08c3b4d683fd4bd6b.png",
    }
    source.setdefault("page_elements", {})["desktop"] = {
        "how-it-works-button-express": {"x": 1215, "y": 840, "width": 205},
        "how-it-works-button-photomagic": {"x": 1000, "y": 840, "width": 205},
        "final-cta-express-button": {"x": 238, "y": -2706, "width": 487, "height": 221},
        "final-cta-photomagic-button": {"x": 132, "y": -2710, "width": 514, "height": 224},
    }
    homepage_studio.save_draft(source)

    client = app_module.app.test_client()
    with client.session_transaction() as session:
        session["admin_logged_in"] = True
        session["_csrf_token"] = "homepage-cta-buttons-browser-test"
        session["lang"] = "es"
    assert client.get("/admin/book-studio/homepage-studio").status_code == 200
    session_cookie = client.get_cookie(
        app_module.app.config.get("SESSION_COOKIE_NAME", "session")
    )
    assert session_cookie

    server = make_server("127.0.0.1", 0, app_module.app, threaded=True)
    server_thread = threading.Thread(target=server.serve_forever, daemon=True)
    server_thread.start()
    try:
        browser = subprocess.run(
            [
                "node",
                str(Path(__file__).with_name("homepage_studio_browser_flow.cjs")),
                chromium,
                f"http://127.0.0.1:{server.server_port}",
                session_cookie.value,
                str(tmp_path / "chromium-cta-buttons-profile"),
                "cta-buttons",
            ],
            check=False,
            capture_output=True,
            text=True,
            timeout=120,
        )
        if browser.returncode:
            raise AssertionError(browser.stderr or browser.stdout)
    finally:
        server.shutdown()
        server_thread.join(timeout=10)
        server.server_close()

    result = json.loads(browser.stdout.strip().splitlines()[-1])
    assert "morado a dorado" in result["htmlOptionLabel"]
    assert result["furryRendered"] == {
        "label": "Crear mi cuento Furry Love→",
        "href": "/furry-love",
        "hasImage": False,
    }
    assert result["furrySaved"]["button_mode"] == "html"
    assert result["furrySaved"]["button"] == {
        "es": "Crear mi cuento Furry Love",
        "en": "Create my Furry Love Story",
    }
    assert result["furrySaved"]["button_layout"] == result["originalButtonLayout"]
    assert result["furrySaved"]["href"] == result["originalHref"] == "/furry-love"
    assert result["savedGeometry"] == result["originalGeometry"]
    assert result["photoAdventureSpanishButton"] == {
        "label": "Crear cuento PhotoMagic Aventuras→",
        "href": "/universos-catalog",
    }
    assert result["photoAdventureEnglishButton"] == {
        "label": "Create a PhotoMagic Adventure Story→",
        "href": "/universos-catalog",
    }
    assert result["expressAdventureSpanishButton"] == {
        "label": "Crear cuento de aventuras→",
        "href": "/express-catalog#aventuras",
    }
    assert result["expressAdventureEnglishButton"] == {
        "label": "Create an adventure story→",
        "href": "/express-catalog#aventuras",
    }
    for language, path, expected_heading in (
        ("es", "/universos-catalog", "Cuentos FotoMágicos"),
        ("en", "/universos-catalog", "Photo Magic Stories"),
        ("es", "/express-catalog", "Grandes Aventuras"),
        ("en", "/express-catalog", "Great Adventures"),
    ):
        with client.session_transaction() as session:
            session["lang"] = language
        response = client.get(path)
        assert response.status_code == 200
        assert expected_heading.encode("utf-8") in response.data
        if path == "/express-catalog":
            assert b'id="aventuras"' in response.data
    assert result["approvedHowDefaults"] == [
        {
            "key": "how-it-works-button-photomagic",
            "spanishLabel": "Crear mi Cuento FotoMágico",
            "englishLabel": "Create my Photo Magic Story",
        },
        {
            "key": "how-it-works-button-express",
            "spanishLabel": "Crear mi cuento express",
            "englishLabel": "Create my express stories",
        },
    ]
    assert all(button["mode"] == "html" for button in result["howSaved"].values())
    assert result["howSaved"]["photomagic"]["label"] == {
        "es": "Mi texto PhotoMagic",
        "en": "My personalized PhotoMagic story",
    }
    assert result["howSaved"]["express"]["label"] == {
        "es": "Mi texto Express",
        "en": "My Express text",
    }
    for button in result["howSaved"].values():
        assert button["text_style"]["font_size"] == 18
        assert button["text_style"]["font_weight"] == "600"
        assert button["text_style"]["text_align"] == "left"
    assert all(button["mode"] == "html" for button in result["finalSaved"].values())
    assert result["finalSaved"]["express"]["label"] == {
        "es": "Regalo Express",
        "en": "Magic Regalo Express",
    }
    assert result["finalSaved"]["photomagic"]["label"] == {
        "es": "Regalo FotoMágico",
        "en": "Magic Regalo FotoMágico",
    }
    for button in result["finalSaved"].values():
        assert button["text_style"]["font_size"] == 18
        assert button["text_style"]["font_weight"] == "600"
    assert [button["html"] for button in result["renderedHow"]] == [True, True]
    assert [button["href"] for button in result["renderedHow"]] == [
        "/universos-catalog", "/express-catalog",
    ]
    assert [button["html"] for button in result["renderedFinal"]] == [True, True]
    assert [button["href"] for button in result["renderedFinal"]] == [
        "/express-catalog", "/universos-catalog",
    ]
    assert {key: value for key, value in result["renderedEnglish"].items() if key not in {
        "howLineCounts", "howMetrics", "photoAdventure", "expressAdventure"
    }} == {
        "furry": "Create my Furry Love Story→",
        "how": [
            "My personalized PhotoMagic story→",
            "My Express text→",
        ],
        "final": [
            "Magic Regalo Express→",
            "Magic Regalo FotoMágico→",
        ],
    }
    assert all(button["sharesApprovedAppearance"] for button in result["renderedHow"]), json.dumps(result["renderedHow"])
    assert all(button["textStyle"] == {"fontSize": "18px", "fontWeight": "600", "textAlign": "left"} for button in result["renderedHow"])
    assert [button["copiedFrom"] for button in result["renderedHow"]] == ["photomagic", "express"]
    assert all(button["textMetrics"]["widthFraction"] >= 0.70 for button in result["renderedHow"]), json.dumps(result["renderedHow"])
    # The browser's loaded font can fit the PhotoMagic phrase on one or two
    # lines; both English button labels must remain present and compact.
    assert all(count in (1, 2) for count in result["renderedEnglish"]["howLineCounts"]), result["renderedEnglish"]["howMetrics"]
    assert all(button["sharesApprovedAppearance"] for button in result["renderedFinal"]), json.dumps(result["renderedFinal"])
    assert [button["copiedFrom"] for button in result["renderedFinal"]] == ["express", "photomagic"]
    assert all(button["textMetrics"]["widthFraction"] >= 0.70 for button in result["renderedFinal"]), json.dumps(result["renderedFinal"])
    assert all(button["labelIsIndependent"] for button in result["renderedHow"] + result["renderedFinal"])
    assert all(
        abs(button["arrowRightInset"] - button["approvedArrowRightInset"]) <= 0.02
        for button in result["renderedHow"] + result["renderedFinal"]
    )
    assert result["approvedSourceMarkupAfterLanguageChange"] == result["approvedSourceMarkupBeforeLanguageChange"]
    assert all(button["labelIsOverlay"] for button in result["renderedHow"])
    assert result["buttonInspector"] == {
        "buttonMode": "html",
        "spanishLabel": "Mi texto PhotoMagic",
        "englishLabel": "My personalized PhotoMagic story",
    }


def test_editor_keeps_spanish_geometry_when_english_is_moved_and_saved(tmp_path, monkeypatch):
    import app as app_module

    chromium = _chromium_binary()
    config_path = tmp_path / "homepage-studio-localized-geometry.json"
    source = json.loads(
        Path("data/homepage_studio_config.json").read_text(encoding="utf-8")
    )["draft"]
    monkeypatch.setattr(homepage_studio, "_path", lambda: str(config_path))
    monkeypatch.setitem(app_module.app.config, "TESTING", True)
    homepage_studio.save_draft(source)

    client = app_module.app.test_client()
    with client.session_transaction() as session:
        session["admin_logged_in"] = True
        session["_csrf_token"] = "homepage-hero-anchor-browser-test"
        session["lang"] = "es"
    assert client.get("/admin/book-studio/homepage-studio").status_code == 200
    session_cookie = client.get_cookie(
        app_module.app.config.get("SESSION_COOKIE_NAME", "session")
    )
    assert session_cookie

    server = make_server("127.0.0.1", 0, app_module.app, threaded=True)
    server_thread = threading.Thread(target=server.serve_forever, daemon=True)
    server_thread.start()
    try:
        browser = subprocess.run(
            [
                "node",
                str(Path(__file__).with_name("homepage_studio_browser_flow.cjs")),
                chromium,
                f"http://127.0.0.1:{server.server_port}",
                session_cookie.value,
                str(tmp_path / "chromium-localized-geometry-profile"),
                "locale-geometry",
            ],
            check=False,
            capture_output=True,
            text=True,
            timeout=120,
        )
        if browser.returncode:
            raise AssertionError(browser.stderr or browser.stdout)
    finally:
        server.shutdown()
        server_thread.join(timeout=10)
        server.server_close()

    result = json.loads(browser.stdout.strip().splitlines()[-1])
    assert result["localizedGeometryVersion"] == 2
    assert result["englishAfterEdit"]["title"]["x"] - result["englishBefore"]["title"]["x"] == 36
    assert result["spanishAfterSave"]["title"] == result["spanish"]["title"]
    assert result["spanishExpressDescription"] == (
        "Haz tu aventura personalizada sin necesidad de fotografía. "
        "Tienes más de 10 aventuras que puedes escoger, unisex para niños entre 3 y 9 años."
    )
    assert result["englishExpressDescription"] == (
        "Create a personalized adventure—no photo needed. Choose from over 10 "
        "gender-neutral adventures for children ages 3–9."
    )
    assert result["spanishHeroSubtext"]["whiteSpace"] == "pre", result["spanishHeroSubtext"]
    assert result["spanishHeroSubtext"]["singleLineCount"] == 1, result["spanishHeroSubtext"]
    assert result["spanishHeroSubtext"]["manualLineCount"] >= 2, result["spanishHeroSubtext"]
    assert result["englishHeroSubtext"]["whiteSpace"] != "pre", result["englishHeroSubtext"]
    assert result["spanishHeroSubtextAfterSave"]["whiteSpace"] == "pre"
    assert result["spanishHeroSubtextAfterSave"]["singleLineCount"] == 1
    assert result["spanishHeroSubtextAfterSave"]["manualLineCount"] >= 2
    assert result["localizedGeometry"]["es"]["desktop"]["subtext"] == {
        "x": 23, "y": 661, "width": 640
    }
    assert result["localizedGeometry"]["es"]["text_styles"]["hero-text:subtext:text"][
        "white_space"
    ] == "pre"
    assert result["localizedGeometry"]["en"]["desktop"]["subtext"] == {
        "x": 80, "y": 680, "width": 540
    }
    for locale in ("spanishManualLineBreaks", "englishManualLineBreaks"):
        assert len(result[locale]) == 3
        assert all(sample["whiteSpace"] == "pre-line" and sample["lineCount"] >= 2
                   for sample in result[locale][:2])
        assert result[locale][2]["whiteSpace"] == "pre"
        assert result[locale][2]["lineCount"] == 1
        assert result[locale][2]["manualLineCount"] >= 2
    assert result["resizeRelease"]["duringResize"] > result["resizeRelease"]["beforeCancel"]
    assert result["resizeRelease"]["afterExtraMove"] == result["resizeRelease"]["afterCancel"]
    spanish_title = result["localizedGeometry"]["es"]["block_layouts"]["hero-title-image"]["desktop"]
    english_title = result["localizedGeometry"]["en"]["block_layouts"]["hero-title-image"]["desktop"]
    assert spanish_title["x"] != english_title["x"]
    assert english_title["x"] == result["editedX"]


def test_christmas_ornament_english_geometry_survives_studio_save(
    tmp_path, monkeypatch,
):
    import app as app_module

    chromium = _chromium_binary()
    config_path = tmp_path / "homepage-studio-christmas-locales.json"
    ornament_id = "christmas-ornament-locale-save-test"
    image_url = "/static/uploads/homepage_studio/test-ornament.png"
    document = homepage_studio._normalize_document(homepage_studio._default_layout())
    document["blocks"] = homepage_studio._normalize_blocks([{
        "id": ornament_id,
        "type": "image",
        "name": "Adorno de prueba",
        "image_url": image_url,
        "localized_image_urls": {"es": image_url, "en": image_url},
        "layout": {"desktop": {"x": 120, "y": 6529, "width": 240, "height": 182}},
    }])
    button_key = "hero-christmas-express-button"
    document["page_elements"]["desktop"][button_key] = {
        "x": 140, "y": 320, "width": 430, "height": None, "button_y": 0,
    }
    source_path = (
        Path(homepage_studio.__file__).resolve().parent.parent
        / "data"
        / "homepage_studio_config.json"
    )
    source_config = json.loads(source_path.read_text(encoding="utf-8"))
    source_layout = source_config.get("draft") or source_config["published"]
    for field in (
        "gallery_canvases", "gallery_media", "gallery_additions",
        "gallery_separators", "gallery_invite",
    ):
        document[field] = deepcopy(source_layout.get(field))
    document["page_elements"] = deepcopy(source_layout["page_elements"])
    document["page_elements"]["desktop"][button_key] = {
        "x": 140, "y": 320, "width": 430, "height": None, "button_y": 0,
    }
    document = homepage_studio._normalize_document(document)
    for locale in ("es", "en"):
        document["localized_geometry"][locale]["gallery_canvases"] = deepcopy(
            source_layout["localized_geometry"][locale]["gallery_canvases"]
        )
        document["localized_geometry"][locale]["page_elements"] = deepcopy(
            source_layout["localized_geometry"][locale]["page_elements"]
        )
    document["localized_geometry"]["en"]["block_layouts"][ornament_id]["desktop"][
        "x"
    ] = 730
    document["localized_geometry"]["en"]["page_elements"]["desktop"][button_key] = dict(
        document["localized_geometry"]["es"]["page_elements"]["desktop"][button_key]
    )
    document["localized_geometry"]["en"]["page_elements"]["desktop"][button_key][
        "x"
    ] = 680
    document["localized_geometry_version"] = 2
    document = homepage_studio._normalize_document(document)

    monkeypatch.setattr(homepage_studio, "_path", lambda: str(config_path))
    monkeypatch.setitem(app_module.app.config, "TESTING", True)
    homepage_studio.save_draft(document)

    client = app_module.app.test_client()
    with client.session_transaction() as session:
        session["admin_logged_in"] = True
        session["_csrf_token"] = "homepage-christmas-locale-browser-test"
        session["lang"] = "es"
    assert client.get("/admin/book-studio/homepage-studio").status_code == 200
    session_cookie = client.get_cookie(
        app_module.app.config.get("SESSION_COOKIE_NAME", "session")
    )
    assert session_cookie

    server = make_server("127.0.0.1", 0, app_module.app, threaded=True)
    server_thread = threading.Thread(target=server.serve_forever, daemon=True)
    server_thread.start()
    try:
        browser = subprocess.run(
            [
                "node",
                str(Path(__file__).with_name("homepage_studio_browser_flow.cjs")),
                chromium,
                f"http://127.0.0.1:{server.server_port}",
                session_cookie.value,
                str(tmp_path / "chromium-christmas-locale-profile"),
                "christmas-locale-geometry",
            ],
            check=False,
            capture_output=True,
            text=True,
            timeout=120,
        )
        if browser.returncode:
            raise AssertionError(browser.stderr or browser.stdout)
    finally:
        server.shutdown()
        server_thread.join(timeout=10)
        server.server_close()

    result = json.loads(browser.stdout.strip().splitlines()[-1])
    assert result["id"] == ornament_id
    assert result["statusOnLoad"] == "Borrador guardado"
    assert result["englishBefore"]["x"] == 730
    assert result["englishAfter"]["x"] == result["englishBefore"]["x"] + 73
    assert result["spanishAfter"] == result["spanishBefore"]
    assert result["buttonBefore"]["english"]["x"] == 680
    assert result["buttonEnglishAfter"]["x"] == result["buttonBefore"]["english"]["x"] + 61
    assert result["buttonSpanishAfter"] == result["buttonBefore"]["spanish"]


def test_christmas_ornaments_are_editable_per_language_in_tablet_studio(
    tmp_path, monkeypatch,
):
    import app as app_module

    chromium = _chromium_binary()
    config_path = tmp_path / "homepage-studio-christmas-tablet.json"
    source_path = (
        Path(homepage_studio.__file__).resolve().parent.parent
        / "data"
        / "homepage_studio_config.json"
    )
    source_config = json.loads(source_path.read_text(encoding="utf-8"))
    source_layout = source_config.get("draft") or source_config["published"]
    document = homepage_studio._normalize_document(deepcopy(source_layout))
    reset_prefixes = (
        "product-card-",
        "product-image-",
        "product-text-",
        "product-button:",
    )
    reset_keys = {
        "personalization-banner",
        "help-button",
        "tablet-family-photo-background",
    }
    for locale in ("es", "en"):
        for mode in ("tablet", "tablet_large"):
            positions = document["localized_geometry"][locale]["page_elements"][mode]
            for key in list(positions):
                if key in reset_keys or key.startswith(reset_prefixes):
                    positions.pop(key)
    document["page_elements"]["tablet"] = deepcopy(
        document["localized_geometry"]["es"]["page_elements"]["tablet"]
    )
    document["page_elements"]["tablet_large"] = deepcopy(
        document["localized_geometry"]["es"]["page_elements"]["tablet_large"]
    )
    def tablet_base(width):
        hero_height = max(500, min(620, width * 0.60))
        return {
            "title": {
                "x": round(width * 0.04),
                "y": round(hero_height * 0.07),
                "width": round(width * 0.42),
                "height": round(width * 0.42 / 3),
            },
            "subtitle": {
                "x": round(width * 0.04),
                "y": round(hero_height * 0.31),
                "width": round(width * 0.43),
                "height": 48,
            },
            "subtitle_style": {
                "font_size": round(max(14, min(22, width * 0.02)) * 100) / 100,
                "text_align": "center",
                "line_height": 1.2,
            },
        }
    for locale in ("es", "en"):
        geometry = document["localized_geometry"][locale]
        for mode, width in (("tablet", 768), ("tablet_large", 1024)):
            base = tablet_base(width)
            geometry["block_layouts"]["hero-title-image"][mode] = deepcopy(base["title"])
            geometry["block_layouts"]["hero-subtitle"][mode] = deepcopy(base["subtitle"])
            geometry.setdefault("responsive_text_styles", {}).setdefault(mode, {}).setdefault(
                "block:hero-subtitle", {}
            ).update(base["subtitle_style"])
    root_blocks = {block["id"]: block for block in document["blocks"]}
    for mode, width in (("tablet", 768), ("tablet_large", 1024)):
        base = tablet_base(width)
        root_blocks["hero-title-image"]["layout"][mode] = deepcopy(base["title"])
        root_blocks["hero-subtitle"]["layout"][mode] = deepcopy(base["subtitle"])
        document.setdefault("responsive_text_styles", {}).setdefault(mode, {}).setdefault(
            "block:hero-subtitle", {}
        ).update(base["subtitle_style"])
    ornament = next(
        block for block in document["blocks"]
        if block["id"].startswith("christmas-ornament-")
    )
    ornament_id = ornament["id"]
    spanish_layout = deepcopy(
        document["localized_geometry"]["es"]["block_layouts"][ornament_id]
    )
    english_layout = deepcopy(
        document["localized_geometry"]["en"]["block_layouts"][ornament_id]
    )
    spanish_layout["tablet"]["x"] = 110
    english_layout["tablet"]["x"] = 410
    spanish_layout["tablet_large"]["x"] = 180
    english_layout["tablet_large"]["x"] = 620
    document["localized_geometry"]["es"]["block_layouts"][ornament_id] = spanish_layout
    document["localized_geometry"]["en"]["block_layouts"][ornament_id] = english_layout
    ornament["layout"] = deepcopy(spanish_layout)
    document["localized_geometry_version"] = 2
    for mode in ("tablet", "tablet_large"):
        document["responsive_reviews"][mode]["status"] = "review"

    monkeypatch.setattr(homepage_studio, "_path", lambda: str(config_path))
    monkeypatch.setitem(app_module.app.config, "TESTING", True)
    homepage_studio.save_draft(document)
    stored_config = json.loads(config_path.read_text(encoding="utf-8"))
    for mode in ("tablet", "tablet_large"):
        stored_config["draft"]["responsive_reviews"][mode]["status"] = "review"
    config_path.write_text(json.dumps(stored_config), encoding="utf-8")

    client = app_module.app.test_client()
    with client.session_transaction() as session:
        session["admin_logged_in"] = True
        session["_csrf_token"] = "homepage-christmas-tablet-browser-test"
        session["lang"] = "es"
    assert client.get("/admin/book-studio/homepage-studio").status_code == 200
    session_cookie = client.get_cookie(
        app_module.app.config.get("SESSION_COOKIE_NAME", "session")
    )
    assert session_cookie

    server = make_server("127.0.0.1", 0, app_module.app, threaded=True)
    server_thread = threading.Thread(target=server.serve_forever, daemon=True)
    server_thread.start()
    try:
        browser = subprocess.run(
            [
                "node",
                str(Path(__file__).with_name("homepage_studio_browser_flow.cjs")),
                chromium,
                f"http://127.0.0.1:{server.server_port}",
                session_cookie.value,
                str(tmp_path / "chromium-christmas-tablet-profile"),
                "christmas-tablet-editor",
            ],
            check=False,
            capture_output=True,
            text=True,
            timeout=120,
        )
        if browser.returncode:
            raise AssertionError(browser.stderr or browser.stdout)
    finally:
        server.shutdown()
        server_thread.join(timeout=10)
        server.server_close()

    result = json.loads(browser.stdout.strip().splitlines()[-1])
    assert result["id"] == ornament_id
    assert result["tabletTitle"]["display"] != "none"
    assert result["tabletTitle"]["left"] <= 60
    assert result["tabletTitle"]["width"] >= 300
    assert result["tabletSubtitle"]["left"] <= 60
    assert result["tabletSubtitle"]["width"] >= 300
    assert abs(float(result["subtitleFontSize"].replace("px", "")) - 15.36) < 0.1
    assert result["tabletBanner"]["display"] != "none"
    assert result["tabletBanner"]["left"] <= 100
    assert result["tabletHelp"]["display"] != "none"
    assert result["tabletHelp"]["left"] <= 100
    assert len(result["tabletCards"]) >= 2
    assert result["tabletCards"][0]["right"] <= result["tabletCards"][1]["left"] + 2
    assert result["tabletCards"][0]["width"] >= 200
    assert result["tabletCards"][1]["width"] >= 200
    assert result["photoPanel"]["display"] != "none"
    assert result["photoPanel"]["right"] >= 750
    assert not result["photoBackgroundActive"]
    large = result["tabletLargeLayout"]
    assert large["viewport"] == 1024
    assert large["title"]["display"] != "none"
    assert large["title"]["left"] <= 70
    assert large["title"]["width"] >= 400
    assert large["subtitle"]["left"] <= 70
    assert large["subtitle"]["width"] >= 400
    assert abs(float(large["subtitle"]["fontSize"].replace("px", "")) - 20.48) < 0.1
    assert large["banner"]["left"] <= 100
    assert large["help"]["left"] <= 100
    assert large["photo"]["display"] != "none"
    assert large["photo"]["right"] >= 1000
    assert not large["photoBackgroundActive"]
    assert large["cards"][0]["right"] <= large["cards"][1]["left"] + 2
    assert large["cards"][0]["width"] >= 300
    assert large["cards"][1]["width"] >= 300
    assert result["resizeHandle"] is True
    assert result["spanishAfter"] == result["spanishBefore"]
    assert result["englishAfter"] == result["englishBefore"] + 37


def test_tablet_product_text_and_image_layers_are_editable_and_independent(
    tmp_path, monkeypatch,
):
    import app as app_module

    chromium = _chromium_binary()
    config_path = tmp_path / "homepage-studio-tablet-product-layers.json"
    source_path = (
        Path(homepage_studio.__file__).resolve().parent.parent
        / "data"
        / "homepage_studio_config.json"
    )
    source_config = json.loads(source_path.read_text(encoding="utf-8"))
    source_layout = source_config.get("draft") or source_config["published"]
    document = homepage_studio._normalize_document(deepcopy(source_layout))
    for mode in ("tablet", "tablet_large"):
        document["responsive_reviews"][mode]["status"] = "review"

    monkeypatch.setattr(homepage_studio, "_path", lambda: str(config_path))
    monkeypatch.setitem(app_module.app.config, "TESTING", True)
    homepage_studio.save_draft(document)
    stored_config = json.loads(config_path.read_text(encoding="utf-8"))
    for mode in ("tablet", "tablet_large"):
        stored_config["draft"]["responsive_reviews"][mode]["status"] = "review"
    config_path.write_text(json.dumps(stored_config), encoding="utf-8")

    client = app_module.app.test_client()
    with client.session_transaction() as session:
        session["admin_logged_in"] = True
        session["_csrf_token"] = "homepage-tablet-product-layer-test"
        session["lang"] = "es"
    assert client.get("/admin/book-studio/homepage-studio").status_code == 200
    session_cookie = client.get_cookie(
        app_module.app.config.get("SESSION_COOKIE_NAME", "session")
    )
    assert session_cookie

    server = make_server("127.0.0.1", 0, app_module.app, threaded=True)
    server_thread = threading.Thread(target=server.serve_forever, daemon=True)
    server_thread.start()
    try:
        browser = subprocess.run(
            [
                "node",
                str(Path(__file__).with_name("homepage_studio_browser_flow.cjs")),
                chromium,
                f"http://127.0.0.1:{server.server_port}",
                session_cookie.value,
                str(tmp_path / "chromium-tablet-product-layers-profile"),
                "tablet-card-layer-editing",
            ],
            check=False,
            capture_output=True,
            text=True,
            timeout=150,
        )
        if browser.returncode:
            raise AssertionError(browser.stderr or browser.stdout)
    finally:
        server.shutdown()
        server_thread.join(timeout=10)
        server.server_close()

    result = json.loads(browser.stdout.strip().splitlines()[-1])
    assert result["spanishTitleAfter"]["y"] < result["spanishTitleBefore"]["y"] - 15
    assert result["spanishTitleTopAfter"] < result["spanishTitleTopBefore"] - 15
    assert result["spanishImage"]["x"] > 0
    assert result["spanishImage"]["y"] > 0
    assert result["spanishImageDelta"]["x"] > 0
    assert result["spanishImageDelta"]["y"] > 0
    assert result["imagePickerVisible"] is True
    assert result["spanishLargeTitleAfter"]["y"] < result["spanishLargeTitleBefore"]["y"] - 15
    assert result["englishTitleAfter"]["x"] > result["englishTitleBefore"]["x"] + 8
    assert result["englishTitleEdited"] == "Tablet English edit verified"
    assert result["englishInputAfterTyping"] == "Tablet English edit verified"
    assert result["spanishTabletLargeY"] == result["spanishLargeTitleAfter"]["y"]
    assert result["englishTabletLargeY"] == result["englishTitleAfter"]["y"]
    assert result["reloadedCopy"] == "Tablet English edit verified"
    assert result["reloadedY"] == result["englishTitleAfter"]["y"]

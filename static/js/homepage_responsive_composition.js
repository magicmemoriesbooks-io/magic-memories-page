(() => {
  "use strict";

  const responsiveModes = new Set([
    "tablet",
    "tablet_large",
    "mobile_large",
    "mobile_small",
  ]);
  const slots = new Map();
  const originalHiddenStates = new WeakMap();

  function saveOriginalPosition(key, node) {
    if (!node || slots.has(key) || !node.parentNode) return;
    const marker = document.createComment(`homepage-responsive-${key}`);
    node.parentNode.insertBefore(marker, node);
    slots.set(key, marker);
  }

  function restoreOriginalPosition(key, node) {
    const marker = slots.get(key);
    if (!node || !marker || !marker.parentNode) return;
    marker.parentNode.insertBefore(node, marker);
    marker.remove();
    slots.delete(key);
  }

  function moveTo(node, key, parent) {
    if (!node || !parent) return;
    saveOriginalPosition(key, node);
    if (node.parentNode !== parent) parent.appendChild(node);
  }

  function setHowItWorksVisibleForMobilePreview(node, visible) {
    if (!node) return;
    if (visible) {
      if (!originalHiddenStates.has(node)) originalHiddenStates.set(node, node.hidden);
      setSectionVisible(node, true);
      return;
    }
    if (!originalHiddenStates.has(node)) return;
    const wasHidden = originalHiddenStates.get(node);
    setSectionVisible(node, !wasHidden);
    originalHiddenStates.delete(node);
  }

  function setSectionVisible(section, visible) {
    if (!section) return;
    section.hidden = !visible;
    if (visible) section.removeAttribute("aria-hidden");
    else section.setAttribute("aria-hidden", "true");
  }

  function installProductCardRefresh() {
    const host = document.getElementById("homepageProductCards");
    const original = window.applyHomepageProductCards;
    if (!host || typeof original !== "function" || original.responsiveCompositionWrapped) return;

    const wrapped = function (cards, locale) {
      // A selection/drag repaints the editor with identical cards. Moving the
      // gallery out and back on every repaint triggers browser scroll anchoring
      // and cancels real pointer capture on cards inside that gallery.
      const signature = JSON.stringify({ cards: cards || [], locale: locale });
      if (host.dataset.homepageProductSnapshot === signature) {
        requestAnimationFrame(applyResponsiveComposition);
        return;
      }
      const discovery = document.getElementById("homepageResponsiveDiscovery");
      const oldGallery = discovery?.querySelector(".homepage-custom-card-gallery");
      if (oldGallery) {
        const marker = slots.get("gallery");
        if (marker?.parentNode) marker.parentNode.insertBefore(oldGallery, marker);
        else host.appendChild(oldGallery);
        marker?.remove();
        slots.delete("gallery");
      }
      const result = original.call(this, cards, locale);
      requestAnimationFrame(applyResponsiveComposition);
      return result;
    };
    wrapped.responsiveCompositionWrapped = true;
    window.applyHomepageProductCards = wrapped;
  }

  function applyResponsiveComposition() {
    const mode = document.documentElement.dataset.homepageLayoutMode || "desktop";
    const responsive = responsiveModes.has(mode);
    const hero = document.getElementById("homepageHero");
    const promo = document.getElementById("homepageResponsivePromo");
    const discovery = document.getElementById("homepageResponsiveDiscovery");
    const howItWorks = document.getElementById("homepage-how-it-works-mockup");
    const trust = document.querySelector(".trust-bar");
    const image = hero?.querySelector(".hero-img-mobile");
    const help = hero?.querySelector('[data-homepage-layer="help"]');
    const galleryHost = document.getElementById("homepageProductCards");
    const gallery = galleryHost?.querySelector(".homepage-custom-card-gallery");
    const promoMedia = promo?.querySelector("[data-responsive-promo-media]");
    const promoCopy = promo?.querySelector("[data-responsive-promo-copy]");
    const mobileStudioComposition = document.body?.dataset.homepageStudioPreview === "true" &&
      (mode === "mobile_large" || mode === "mobile_small");
    const tabletComposition = mode === "tablet" || mode === "tablet_large";
    const publicTabletSource = tabletComposition && document.body?.dataset.homepageStudioPreview !== "true";

    installProductCardRefresh();
    if (!responsive || publicTabletSource) {
      restoreOriginalPosition("image", image);
      restoreOriginalPosition("help", help);
      restoreOriginalPosition("how-it-works", howItWorks);
      setHowItWorksVisibleForMobilePreview(howItWorks, false);
      restoreOriginalPosition("gallery", discovery?.querySelector(".homepage-custom-card-gallery") || gallery);
      restoreOriginalPosition("trust", trust);
      promo?.classList.remove("homepage-responsive-promo-how-it-works");
      setSectionVisible(promo, false);
      setSectionVisible(discovery, false);
      return;
    }

    setSectionVisible(promo, true);
    setSectionVisible(discovery, true);
    if (tabletComposition) {
      promo?.classList.remove("homepage-responsive-promo-how-it-works");
      restoreOriginalPosition("image", image);
      restoreOriginalPosition("help", help);
      restoreOriginalPosition("how-it-works", howItWorks);
      setHowItWorksVisibleForMobilePreview(howItWorks, false);
      setSectionVisible(promo, false);
    } else if (mobileStudioComposition) {
      restoreOriginalPosition("image", image);
      restoreOriginalPosition("help", help);
      restoreOriginalPosition("how-it-works", howItWorks);
      moveTo(howItWorks, "how-it-works", promo);
      setHowItWorksVisibleForMobilePreview(howItWorks, true);
      promo?.classList.add("homepage-responsive-promo-how-it-works");
    } else {
      promo?.classList.remove("homepage-responsive-promo-how-it-works");
      restoreOriginalPosition("how-it-works", howItWorks);
      setHowItWorksVisibleForMobilePreview(howItWorks, false);
      moveTo(image, "image", promoMedia);
      moveTo(help, "help", promoCopy);
    }
    moveTo(gallery, "gallery", discovery);

    if (trust && promo) {
      saveOriginalPosition("trust", trust);
      if (promo.nextElementSibling !== trust) promo.insertAdjacentElement("afterend", trust);
      if (discovery && trust.nextElementSibling !== discovery) trust.insertAdjacentElement("afterend", discovery);
    }
  }

  function start() {
    applyResponsiveComposition();
    window.addEventListener("resize", applyResponsiveComposition, { passive: true });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start, { once: true });
  } else {
    start();
  }
})();

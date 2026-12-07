(() => {
  "use strict";

  const DEPOSIT_RATE = 0.30;
  const CUTOFF_MINUTES = 20 * 60; // 8:00 PM
  const AVAILABILITY_ENDPOINT =
    "https://script.google.com/macros/s/AKfycbyeeEsM8iBLe8EzR-l9tRHXeiDRi8PZGFjAmR1Udctg7b-gziLVpEBqzD6ju8j0ZWR11w/exec";
  const BOOKING_ENDPOINT =
    "https://script.google.com/macros/s/AKfycbyeeEsM8iBLe8EzR-l9tRHXeiDRi8PZGFjAmR1Udctg7b-gziLVpEBqzD6ju8j0ZWR11w/exec";

  const MIX_AND_MATCH_RULES = {
    2: { base: 40, perExtraHour: 15 },
    3: { base: 75, perExtraHour: 20 },
    4: { base: 110, perExtraHour: 30 },
  };

  const ULTIMATE_TIER_ID = "UY2NGHEPAPLRZK4DIJG7E3V5";
  const SLIME_TIER_BASE_CHILDREN = {
    VIRT45TXDHO42DAFBKF25BF4: 10, // Mini
    TUW7OTUNNWO5YB6J3JQGQZR6: 15, // Signature
    CPZILJE3XYKK5IOAJFFU5WU7: 20, // Luxe
    [ULTIMATE_TIER_ID]: 25, // Ultimate
  };
  const SLIME_MAX_TOTAL_CHILDREN_CAP = 100;
  const SLIME_DEFAULT_EXTRA_CHILDREN_MAX = 4;

  const SLUG_TO_KEY = {
    "slime-bar": "slime",
    "nerf-battle-station": "nerf",
    "foldable-table": "table",
    "foldable-chair": "chair",
    "giant-connect-4": "connect4",
    "corn-hole": "cornhole",
    "basket-pong": "basketpong",
    "giant-jenga": "jenga",
  };

  const cart = new Map();
  let currentBookingId = null;
  let selectedSlot = null; // { date: 'YYYY-MM-DD', startTime: 'HH:MM', special: boolean }
  let picker = null;
  let isSubmitting = false;

  // Delivery quote state
  let deliveryCents = null;
  let deliveryDistanceMiles = null;
  let quotedAddress = "";
  let quoteError = "";
  let isFetchingQuote = false;
  let quoteRequestSeq = 0;

  const formatMoney = (amount) =>
    new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "USD",
    }).format(Math.max(0, amount));

  const parseTimeToMinutes = (hhmm) => {
    if (!hhmm || !hhmm.includes(":")) return null;
    const [hours, minutes] = hhmm.split(":").map(Number);
    return hours * 60 + minutes;
  };

  const formatMinutesTo12Hour = (totalMinutes) => {
    const normalized = ((totalMinutes % (24 * 60)) + 24 * 60) % (24 * 60);
    const hours24 = Math.floor(normalized / 60);
    const minutes = normalized % 60;
    const period = hours24 >= 12 ? "PM" : "AM";
    const hours12 = hours24 % 12 === 0 ? 12 : hours24 % 12;
    return `${hours12}:${String(minutes).padStart(2, "0")} ${period}`;
  };

  const formatPrettyDate = (yyyyMmDd) => {
    const [y, m, d] = yyyyMmDd.split("-").map(Number);
    return new Date(y, m - 1, d, 12, 0, 0).toLocaleDateString("en-US", {
      weekday: "short",
      month: "short",
      day: "numeric",
      year: "numeric",
    });
  };

  const isUltimateTierSelected = (tierSelect) => {
    if (!tierSelect) return false;
    const selectedOpt = tierSelect.selectedOptions?.[0];
    const labelText = (selectedOpt?.textContent || selectedOpt?.dataset?.label || "").toLowerCase();
    return tierSelect.value === ULTIMATE_TIER_ID && labelText.includes("ultimate");
  };

  const syncSlimeHeadcountUI = () => {
    const tierSelect = document.getElementById("slime-tier");
    const childrenInput = document.getElementById("slime-extra-children");
    const overflowGroup = document.getElementById("slime-higher-headcount-group");
    const overflowInput = document.getElementById("slime-higher-headcount-request");
    if (!tierSelect || !childrenInput) return;

    const tierId = tierSelect.value;
    const isUltimate = isUltimateTierSelected(tierSelect);
    const baseChildren = SLIME_TIER_BASE_CHILDREN[tierId] ?? 10;
    const maxExtra = isUltimate
      ? Math.max(0, SLIME_MAX_TOTAL_CHILDREN_CAP - baseChildren)
      : SLIME_DEFAULT_EXTRA_CHILDREN_MAX;

    childrenInput.max = String(maxExtra);
    const currentExtra = Math.min(maxExtra, Math.max(0, Number(childrenInput.value) || 0));
    childrenInput.value = String(currentExtra);

    if (overflowGroup) {
      overflowGroup.hidden = !isUltimate;
    }
    if (!isUltimate && overflowInput) {
      overflowInput.value = "";
    }
  };

  const getGiantGamesBundleConfig = (giantGameCount) => {
    const group = document.getElementById("giant-games-bundle-duration");
    const select = document.getElementById("giant-games-extra-time");
    const rateTextEl = document.getElementById("giant-games-bundle-rate-text");
    const rule = MIX_AND_MATCH_RULES[giantGameCount] || null;

    if (!rule) {
      if (group) group.hidden = true;
      if (select) {
        select.disabled = true;
        select.value = "";
      }
      if (rateTextEl) rateTextEl.textContent = "";
      return {
        active: false,
        extraHours: 0,
        totalHours: 2,
        choiceId: null,
      };
    }

    if (group) group.hidden = false;
    if (select) {
      select.disabled = false;
      Array.from(select.options).forEach((opt) => {
        const extraHrs = Math.min(2, Math.max(0, Number(opt.dataset.extraHours) || 0));
        const totalHrs = 2 + extraHrs;
        if (extraHrs === 0) {
          opt.textContent = "2 hours total (Included)";
        } else {
          const addCost = extraHrs * rule.perExtraHour;
          const hrWord = extraHrs === 1 ? "hour" : "hours";
          opt.textContent = `+${extraHrs} ${hrWord} (${totalHrs} hours total) — +${formatMoney(addCost)}`;
        }
      });
    }
    if (rateTextEl) {
      rateTextEl.textContent = ` (+${formatMoney(rule.perExtraHour)}/hr for ${giantGameCount} games)`;
    }

    const selectedOpt = select?.selectedOptions?.[0] || null;
    const extraHours = Math.min(2, Math.max(0, Number(selectedOpt?.dataset.extraHours) || 0));
    const totalHours = Math.min(4, 2 + extraHours);

    return {
      active: true,
      extraHours,
      totalHours,
      choiceId: selectedOpt?.value || null,
    };
  };

  const getOrCreateRequestModal = () => {
    let overlay = document.getElementById("special-request-confirmation");
    if (!overlay) {
      overlay = document.createElement("div");
      overlay.id = "special-request-confirmation";
      overlay.className = "request-modal-backdrop";
      overlay.setAttribute("role", "dialog");
      overlay.setAttribute("aria-modal", "true");
      overlay.setAttribute("aria-labelledby", "request-modal-title");
      overlay.innerHTML = `
        <div class="request-modal-card">
          <button
            type="button"
            class="request-modal-close"
            aria-label="Close confirmation message"
          >&times;</button>
          <h3 id="request-modal-title">Sending your request</h3>
          <p class="request-modal-body"></p>
        </div>
      `;
      document.body.appendChild(overlay);

      const closeModal = () => {
        if (isSubmitting) return;
        overlay.hidden = true;
        delete overlay.dataset.sending;
        const form = document.getElementById("rental-booking-form");
        form?.reset();
        deliveryCents = null;
        deliveryDistanceMiles = null;
        quotedAddress = "";
        quoteError = "";
        syncSlimeHeadcountUI();
        renderCartAndSummary();
        renderDeliveryQuoteStatus();
        syncSubmitButtonState();
      };

      overlay
        .querySelector(".request-modal-close")
        ?.addEventListener("click", closeModal);

      overlay.addEventListener("click", (e) => {
        if (e.target === overlay) closeModal();
      });

      document.addEventListener("keydown", (e) => {
        if (e.key === "Escape" && !overlay.hidden) closeModal();
      });
    }
    return overlay;
  };

  const showSendingRequestModal = () => {
    const overlay = getOrCreateRequestModal();
    const titleEl = overlay.querySelector("#request-modal-title");
    const bodyEl = overlay.querySelector(".request-modal-body");
    const closeBtn = overlay.querySelector(".request-modal-close");

    overlay.dataset.sending = "true";
    if (titleEl) titleEl.textContent = "Sending your request";
    if (bodyEl) bodyEl.textContent = "";
    if (closeBtn) closeBtn.hidden = true;

    overlay.hidden = false;
  };

  const hideRequestModal = () => {
    const overlay = document.getElementById("special-request-confirmation");
    if (!overlay) return;
    delete overlay.dataset.sending;
    overlay.hidden = true;
  };

  const renderSpecialRequestMessage = (result) => {
    const fallbackDeposit = computeTotals().deposit;

    // Clear active cart & booking state once the request completes
    cart.clear();
    currentBookingId = null;
    selectedSlot = null;
    picker?.clearCache();
    document.querySelectorAll(".neu-card").forEach((card) => setDrawerOpen(card, false));
    renderCartAndSummary();

    const overlay = getOrCreateRequestModal();
    delete overlay.dataset.sending;

    const depositAmount =
      typeof result.depositCents === "number"
        ? (result.depositCents / 100).toFixed(2)
        : fallbackDeposit.toFixed(2);

    const titleEl = overlay.querySelector("#request-modal-title");
    if (titleEl) {
      titleEl.textContent = "Booking Request Sent!";
    }

    const bodyEl = overlay.querySelector(".request-modal-body");
    if (bodyEl) {
      bodyEl.textContent =
        "Sheila will review your request. Once she confirms, " +
        `you'll get an email with your deposit invoice (30%, $${depositAmount}).`;
    }

    const closeBtn = overlay.querySelector(".request-modal-close");
    if (closeBtn) {
      closeBtn.hidden = false;
      closeBtn.focus();
    }

    overlay.hidden = false;
  };

  const syncSubmitButtonState = () => {
    const form = document.getElementById("rental-booking-form");
    const submitBtn = form?.querySelector('button[type="submit"]') || document.getElementById("btn-reserve");
    const addressInput = document.getElementById("event-address");
    const policyAgree = document.getElementById("policy-agree");
    if (!submitBtn) return;

    if (isSubmitting) {
      submitBtn.disabled = true;
      return;
    }

    const policyChecked = policyAgree ? Boolean(policyAgree.checked) : true;
    const currentAddr = (addressInput?.value || "").trim();
    const hasValidQuote =
      !isFetchingQuote &&
      !quoteError &&
      typeof deliveryCents === "number" &&
      Number.isFinite(deliveryCents) &&
      currentAddr.length > 0 &&
      currentAddr === quotedAddress;

    submitBtn.disabled = !policyChecked || !hasValidQuote;
  };

  const renderDeliveryQuoteStatus = () => {
    const statusEl =
      document.getElementById("delivery-quote-status") ||
      document.getElementById("delivery-status");
    if (!statusEl) return;

    const addressInput = document.getElementById("event-address");
    const currentAddr = (addressInput?.value || "").trim();

    if (!currentAddr) {
      statusEl.textContent = "Enter a Tucson event address to calculate delivery fee.";
      return;
    }
    if (isFetchingQuote) {
      statusEl.textContent = "Calculating delivery distance and fee...";
      return;
    }
    if (quoteError) {
      statusEl.textContent = quoteError;
      return;
    }
    if (typeof deliveryCents === "number" && currentAddr === quotedAddress) {
      const distText =
        typeof deliveryDistanceMiles === "number" && Number.isFinite(deliveryDistanceMiles)
          ? ` (${deliveryDistanceMiles.toFixed(1)} mi)`
          : "";
      statusEl.textContent = `Delivery${distText}: ${formatMoney(deliveryCents / 100)}`;
      return;
    }

    statusEl.textContent = "Address changed — updating delivery quote...";
  };

  const getDeliveryQuote = async (address) => {
    const trimmed = String(address || "").trim();
    if (!trimmed) {
      return { ok: false, error: "Please enter an event address." };
    }

    const res = await fetch(BOOKING_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({
        action: "quote",
        address: trimmed,
        event: { address: trimmed },
      }),
    });

    if (!res.ok) {
      throw new Error(`Delivery quote request failed (${res.status}).`);
    }

    const data = await res.json();
    if (!data || data.ok === false) {
      throw new Error(data?.error || "Unable to calculate delivery quote for this address.");
    }

    const cents =
      typeof data.deliveryCents === "number"
        ? data.deliveryCents
        : typeof data.feeCents === "number"
          ? data.feeCents
          : typeof data.deliveryFeeCents === "number"
            ? data.deliveryFeeCents
            : typeof data.deliveryFee === "number"
              ? Math.round(data.deliveryFee * 100)
              : null;

    if (typeof cents !== "number" || !Number.isFinite(cents) || cents < 0) {
      throw new Error("Invalid delivery fee returned from server.");
    }

    const milesRaw =
      data.distanceMiles ?? data.miles ?? data.distance?.miles ?? null;
    const miles =
      milesRaw !== null && milesRaw !== undefined && Number.isFinite(Number(milesRaw))
        ? Number(milesRaw)
        : null;

    return {
      ok: true,
      deliveryCents: Math.round(cents),
      distanceMiles: miles,
      raw: data,
    };
  };

  const refreshDeliveryQuote = async (rawAddress) => {
    const trimmed = String(rawAddress || "").trim();
    const seq = ++quoteRequestSeq;

    deliveryCents = null;
    deliveryDistanceMiles = null;
    quotedAddress = "";
    quoteError = "";

    if (!trimmed) {
      isFetchingQuote = false;
      renderDeliveryQuoteStatus();
      renderCartAndSummary();
      syncSubmitButtonState();
      return;
    }

    isFetchingQuote = true;
    renderDeliveryQuoteStatus();
    renderCartAndSummary();
    syncSubmitButtonState();

    try {
      const q = await getDeliveryQuote(trimmed);
      if (seq !== quoteRequestSeq) return; // Ignore stale response

      deliveryCents = q.deliveryCents;
      deliveryDistanceMiles = q.distanceMiles;
      quotedAddress = trimmed;
      quoteError = "";
    } catch (err) {
      if (seq !== quoteRequestSeq) return;
      deliveryCents = null;
      deliveryDistanceMiles = null;
      quotedAddress = "";
      quoteError = err?.message || "Could not verify delivery quote for this address.";
    } finally {
      if (seq === quoteRequestSeq) {
        isFetchingQuote = false;
        renderDeliveryQuoteStatus();
        renderCartAndSummary();
        syncSubmitButtonState();
      }
    }
  };

  const setDrawerOpen = (card, isOpen) => {
    const trigger = card.querySelector(".neu-card-trigger");
    const drawer = card.querySelector(".neu-card-drawer");
    if (!trigger || !drawer) return;

    trigger.setAttribute("aria-expanded", String(isOpen));
    drawer.hidden = !isOpen;
    if (isOpen && card.dataset.itemKey === "slime-bar") {
      syncSlimeHeadcountUI();
    }
  };

  const readCardConfiguration = (card) => {
    const key = card.dataset.itemKey;
    const maxHours = Number(card.dataset.maxHours) || 4;

    if (key === "slime-bar") {
      syncSlimeHeadcountUI();
      const tierSelect = document.getElementById("slime-tier");
      const timeSelect = document.getElementById("slime-extra-time");
      const childrenInput = document.getElementById("slime-extra-children");
      const overflowInput = document.getElementById("slime-higher-headcount-request");

      const tierOption = tierSelect.selectedOptions[0];
      const timeOption = timeSelect.selectedOptions[0];
      const isUltimate = isUltimateTierSelected(tierSelect);
      const baseChildren = SLIME_TIER_BASE_CHILDREN[tierOption.value] ?? 10;
      const maxExtra = isUltimate
        ? Math.max(0, SLIME_MAX_TOTAL_CHILDREN_CAP - baseChildren)
        : SLIME_DEFAULT_EXTRA_CHILDREN_MAX;
      const extraChildren = Math.min(maxExtra, Math.max(0, Number(childrenInput.value) || 0));
      const childUnitPrice = Number(childrenInput.dataset.unitPrice) || 10;

      const basePrice = Number(tierOption.dataset.price) || 0;
      const extraTimePrice = Number(timeOption.dataset.price) || 0;
      const extraChildrenPrice = extraChildren * childUnitPrice;
      const hours = Math.min(maxHours, Number(timeOption.dataset.totalHours) || 2);
      const higherHeadcountRequest = isUltimate && overflowInput ? overflowInput.value.trim() : "";

      const parts = [tierOption.dataset.label];
      if (hours > 2) parts.push(`${hours} hrs total`);
      if (extraChildren > 0) {
        parts.push(`+${extraChildren} extra ${extraChildren === 1 ? "child" : "children"} (${baseChildren + extraChildren} total)`);
      }
      if (higherHeadcountRequest) {
        parts.push(`Higher headcount request: ${higherHeadcountRequest}`);
      }

      return {
        key,
        name: "Slime Bar",
        isGiantGame: false,
        hours,
        rawPrice: basePrice + extraTimePrice + extraChildrenPrice,
        summaryText: parts.join(" • "),
        higherHeadcountRequest,
        payload: {
          parentId: card.dataset.parentId,
          itemId: tierOption.value,
          extraTimeChoiceId: timeOption.value || null,
          extraChildrenChoiceId: extraChildren > 0 ? childrenInput.dataset.choiceId : null,
          extraChildrenQty: extraChildren,
          higherHeadcountRequest: higherHeadcountRequest || null,
        },
      };
    }

    if (key === "nerf-battle-station") {
      const tierSelect = document.getElementById("nerf-tier");
      const timeSelect = document.getElementById("nerf-extra-time");
      const childrenInput = document.getElementById("nerf-extra-children");

      const tierOption = tierSelect.selectedOptions[0];
      const timeOption = timeSelect.selectedOptions[0];
      const extraChildren = childrenInput ? Math.max(0, Number(childrenInput.value) || 0) : 0;
      const childUnitPrice = childrenInput ? Number(childrenInput.dataset.unitPrice) || 10 : 10;

      const basePrice = Number(tierOption.dataset.price) || 0;
      const extraTimePrice = Number(timeOption.dataset.price) || 0;
      const extraChildrenPrice = extraChildren * childUnitPrice;
      const hours = Math.min(maxHours, Number(timeOption.dataset.totalHours) || 2);

      const parts = [tierOption.dataset.label];
      if (hours > 2) parts.push(`${hours} hrs total`);
      if (extraChildren > 0) {
        parts.push(`+${extraChildren} extra ${extraChildren === 1 ? "child" : "children"}`);
      }

      return {
        key,
        name: "Nerf Battle Station",
        isGiantGame: false,
        hours,
        rawPrice: basePrice + extraTimePrice + extraChildrenPrice,
        summaryText: parts.join(" • "),
        payload: {
          parentId: card.dataset.parentId,
          itemId: tierOption.value,
          extraTimeChoiceId: timeOption.value || null,
          extraChildrenChoiceId: extraChildren > 0 && childrenInput ? childrenInput.dataset.choiceId : null,
          extraChildrenQty: extraChildren,
        },
      };
    }

    if (key === "foldable-table") {
      const tableQty = Math.min(
        5,
        Math.max(1, Number(document.getElementById("table-qty").value) || 1)
      );
      const timeSelect = document.getElementById("table-extra-time");
      const timeOption = timeSelect.selectedOptions[0];

      const baseUnitPrice = Number(card.dataset.basePrice) || 12;
      const extraTimePrice = Number(timeOption.dataset.price) || 0;
      const hours = Math.min(maxHours, Number(timeOption.dataset.totalHours) || 2);

      const totalTablesPrice = baseUnitPrice * tableQty;
      const parts = [`${tableQty} ${tableQty === 1 ? "Table" : "Tables"}`];
      if (hours > 2) parts.push(`${hours} hrs total`);

      return {
        key,
        name: "Almond Foldable Table",
        isGiantGame: false,
        hours,
        rawPrice: totalTablesPrice + extraTimePrice,
        summaryText: parts.join(" • "),
        payload: {
          parentId: card.dataset.parentId,
          itemId: card.dataset.itemId,
          tableQty,
          extraTimeChoiceId: timeOption.value || null,
        },
      };
    }

    if (key === "foldable-chair") {
      const chairQty = Math.min(
        40,
        Math.max(8, Number(document.getElementById("chair-qty").value) || 8)
      );
      const timeSelect = document.getElementById("chair-extra-time");
      const timeOption = timeSelect.selectedOptions[0];

      const baseUnitPrice = Number(card.dataset.basePrice) || 1.75;
      const extraTimePrice = Number(timeOption.dataset.price) || 0;
      const hours = Math.min(maxHours, Number(timeOption.dataset.totalHours) || 2);

      const totalChairsPrice = baseUnitPrice * chairQty;
      const parts = [`${chairQty} ${chairQty === 1 ? "Chair" : "Chairs"}`];
      if (hours > 2) parts.push(`${hours} hrs total`);

      return {
        key,
        name: "White Foldable Chair",
        isGiantGame: false,
        hours,
        rawPrice: totalChairsPrice + extraTimePrice,
        summaryText: parts.join(" • "),
        payload: {
          parentId: card.dataset.parentId || null,
          itemId: card.dataset.itemId,
          chairQty,
          extraTimeChoiceId: timeOption.value || null,
        },
      };
    }

    // Giant Games (4-hour max)
    const timeSelect = card.querySelector("select[name$='_extra_time']");
    const timeOption = timeSelect.selectedOptions[0];
    const basePrice = Number(card.dataset.basePrice) || 0;
    const extraTimePrice = Number(timeOption.dataset.price) || 0;
    const hours = Math.min(maxHours, Number(timeOption.dataset.totalHours) || 2);
    const title = card.querySelector("h3").textContent.trim();

    return {
      key,
      name: title,
      isGiantGame: true,
      hours,
      rawPrice: basePrice + extraTimePrice,
      summaryText: `${hours} ${hours === 1 ? "hr" : "hrs"} total`,
      payload: {
        parentId: card.dataset.parentId,
        itemId: card.dataset.itemId,
        extraTimeChoiceId: timeOption.value || null,
      },
    };
  };

  const extractTier = (entry) => {
    if (entry.tier) return entry.tier;
    const firstChunk = (entry.summaryText || "").split("•")[0].trim();
    const candidate = firstChunk.split(/\s+/)[0];
    return ["Mini", "Signature", "Luxe", "Ultimate"].includes(candidate) ? candidate : null;
  };

  const cartMapToItems = (cartMap, defaultHours) => {
    const items = [];
    const giantGameCount = Array.from(cartMap.values()).filter((v) => v.isGiantGame).length;
    const bundleConfig = getGiantGamesBundleConfig(giantGameCount);

    for (const [slug, v] of cartMap) {
      const key = SLUG_TO_KEY[slug] || SLUG_TO_KEY[v.key];
      if (!key) throw new Error("Unknown cart item: " + slug);
      const effectiveHours =
        v.isGiantGame && bundleConfig.active
          ? bundleConfig.totalHours
          : Number(v.hours || defaultHours);
      const item = { key, hours: effectiveHours };
      const payload = v.payload || {};

      if (v.isGiantGame && bundleConfig.active) {
        item.bundleCount = giantGameCount;
        item.bundleExtraHours = bundleConfig.extraHours;
        if (bundleConfig.choiceId) {
          item.bundleExtraTimeChoiceId = bundleConfig.choiceId;
        }
      }
      if (key === "slime" || key === "nerf") item.tier = extractTier(v);
      if (key === "slime" || key === "nerf") {
        const extraKids = Number(v.extraChildren ?? payload.extraChildrenQty ?? 0);
        if (extraKids) item.extraChildren = extraKids;
      }
      if (key === "table") {
        item.quantity = Number(v.quantity ?? payload.tableQty ?? 1);
      }
      if (key === "chair") {
        item.quantity = Number(v.quantity ?? payload.chairQty ?? 8);
      }
      items.push(item);
    }
    return items;
  };

  const submitBooking = async (items, customer, event, expectedTotalCents) => {
    if (!Array.isArray(items)) {
      throw new Error("submitBooking needs cartMapToItems(cart, hours), not the raw cart.");
    }
    if (!currentBookingId) currentBookingId = crypto.randomUUID();

    const payload = {
      bookingId: currentBookingId,
      customer: {
        givenName: customer.firstName,
        familyName: customer.lastName,
        email: customer.email,
        phone: customer.phone,
      },
      event: {
        date: event.date,
        startTime: event.startTime,
        hours: event.hours,
        address: event.address,
        specialRequests: event.specialRequests || "",
      },
      items,
      deliveryCents,
      expectedTotalCents,
    };

    const res = await fetch(BOOKING_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      throw new Error(`Booking request failed (${res.status}).`);
    }

    const data = await res.json();

    if (!data.ok) throw new Error(data.error || "Booking failed.");
    currentBookingId = null;
    return data;
  };

  const computeTotals = () => {
    const items = Array.from(cart.values());
    const giantGameItems = items.filter((item) => item.isGiantGame);
    const otherItems = items.filter((item) => !item.isGiantGame);

    const otherSubtotal = otherItems.reduce((sum, item) => sum + item.rawPrice, 0);
    const giantGamesRawTotal = giantGameItems.reduce((sum, item) => sum + item.rawPrice, 0);

    let giantGamesFinalTotal = giantGamesRawTotal;
    let mixMatchDiscount = 0;
    let bundleTotalHours = 2;

    const rule = MIX_AND_MATCH_RULES[giantGameItems.length];
    if (rule) {
      const bundleCfg = getGiantGamesBundleConfig(giantGameItems.length);
      bundleTotalHours = bundleCfg.totalHours;
      giantGamesFinalTotal = rule.base + bundleCfg.extraHours * rule.perExtraHour;
      mixMatchDiscount = Math.max(0, giantGamesRawTotal - giantGamesFinalTotal);
    } else {
      getGiantGamesBundleConfig(giantGameItems.length);
    }

    const itemsSubtotal = otherSubtotal + giantGamesFinalTotal;
    const activeDeliveryCents = typeof deliveryCents === "number" ? deliveryCents : 0;
    const subtotal = itemsSubtotal + activeDeliveryCents / 100;
    const deposit = subtotal * DEPOSIT_RATE;
    const remainingBalance = Math.max(0, subtotal - deposit);

    const effectiveHoursList = [
      ...otherItems.map((item) => item.hours),
      ...(rule ? [bundleTotalHours] : giantGameItems.map((item) => item.hours)),
    ];
    const maxDurationHours =
      effectiveHoursList.length > 0 ? Math.max(...effectiveHoursList) : 2;

    return {
      items,
      giantGameCount: giantGameItems.length,
      mixMatchDiscount,
      itemsSubtotal,
      deliveryCents: activeDeliveryCents,
      subtotal,
      deposit,
      remainingBalance,
      maxDurationHours,
    };
  };

  const renderEventWindow = (maxDurationHours) => {
    const windowEl = document.getElementById("calculated-window");
    if (!windowEl) return;

    const startMinutes = parseTimeToMinutes(selectedSlot?.startTime);
    if (!selectedSlot?.date || startMinutes === null) {
      windowEl.textContent = "Select a date & start time";
      return;
    }

    const durationMinutes = maxDurationHours * 60;
    const endMinutes = startMinutes + durationMinutes;

    const dateLabel = `${formatPrettyDate(selectedSlot.date)} • `;
    const specialTag = selectedSlot.special ? " • Special request" : "";
    const cutoffWarning =
      endMinutes > CUTOFF_MINUTES ? " (Past 8:00 PM cutoff)" : "";

    windowEl.textContent = `${dateLabel}${formatMinutesTo12Hour(startMinutes)} – ${formatMinutesTo12Hour(endMinutes)}${specialTag}${cutoffWarning}`;
  };

  const renderCartAndSummary = () => {
    const {
      items,
      giantGameCount,
      mixMatchDiscount,
      deliveryCents: activeDeliveryCents,
      subtotal,
      deposit,
      remainingBalance,
      maxDurationHours,
    } = computeTotals();

    // Update card badges
    document.querySelectorAll(".neu-card").forEach((card) => {
      const inCart = cart.has(card.dataset.itemKey);
      card.classList.toggle("is-in-cart", inCart);
      const badge = card.querySelector(".card-status-badge");
      const removeBtn = card.querySelector(".btn-remove-cart");
      if (badge) badge.hidden = !inCart;
      if (removeBtn) removeBtn.hidden = !inCart;
    });

    // Update Mix & Match banner
    const mixMatchBanner = document.getElementById("mix-match-status");
    const bundleSelect = document.getElementById("giant-games-extra-time");
    if (mixMatchBanner) {
      if (giantGameCount >= 2 && MIX_AND_MATCH_RULES[giantGameCount]) {
        const r = MIX_AND_MATCH_RULES[giantGameCount];
        const extraHrs = Math.min(2, Math.max(0, Number(bundleSelect?.selectedOptions?.[0]?.dataset.extraHours) || 0));
        const bundleTotal = r.base + extraHrs * r.perExtraHour;
        mixMatchBanner.textContent = `Mix & Match active (${giantGameCount} Giant Games): ${formatMoney(bundleTotal)} (${formatMoney(r.base)} base + ${extraHrs} extra hr @ ${formatMoney(r.perExtraHour)}/hr; saving ${formatMoney(mixMatchDiscount)}).`;
      } else {
        mixMatchBanner.textContent =
          "Select 2+ Giant Games to activate Mix & Match bundle savings.";
      }
    }

    // Update Cart Line List
    const emptyMsg = document.querySelector(".empty-cart-msg");
    const lineList = document.getElementById("cart-line-list");
    if (emptyMsg && lineList) {
      if (items.length === 0) {
        emptyMsg.hidden = false;
        lineList.hidden = true;
        lineList.innerHTML = "";
      } else {
        emptyMsg.hidden = true;
        lineList.hidden = false;
        lineList.innerHTML = items
          .map(
            (item) => `
          <li class="cart-line-item" style="display:flex;justify-content:space-between;align-items:baseline;gap:0.75rem;font-size:0.88rem;">
            <div>
              <strong>${item.name}</strong>
              <span style="color:var(--ink-muted);"> — ${item.summaryText}</span>
            </div>
            <strong style="white-space:nowrap;">${formatMoney(item.rawPrice)}</strong>
          </li>
        `
          )
          .join("");
      }
    }

    // Update Breakdown Rows
    const durationEl = document.getElementById("summary-duration");
    const discountRow = document.getElementById("mix-match-discount-row");
    const discountEl = document.getElementById("summary-discount");
    const deliveryRow = document.getElementById("delivery-fee-row");
    const deliveryLabelEl = document.getElementById("summary-delivery-label");
    const deliveryEl = document.getElementById("summary-delivery");
    const subtotalEl = document.getElementById("summary-subtotal");
    const depositEl = document.getElementById("summary-deposit");
    const balanceEl = document.getElementById("summary-balance");

    if (durationEl) {
      const hrs = Math.max(2, Number(maxDurationHours) || 2);
      const calcText = document.getElementById("calculated-window")?.textContent || "";
      const match = calcText.match(/(.+?)\s*•\s*(\d{1,2}):(\d{2})\s*(AM|PM)/i);

      if (match) {
        const [, dateLabel, rawH, rawM, meridiem] = match;
        let startH = Number(rawH) % 12;
        if (meridiem.toUpperCase() === "PM") startH += 12;
        const startM = Number(rawM);

        const fmt = (h24, mins) => {
          const wrapped = ((h24 % 24) + 24) % 24;
          const period = wrapped >= 12 ? "PM" : "AM";
          const h12 = wrapped % 12 || 12;
          return `${h12}:${String(mins).padStart(2, "0")} ${period}`;
        };

        durationEl.textContent = `${hrs} hours • ${dateLabel.trim()} • ${fmt(startH, startM)} – ${fmt(startH + hrs, startM)}`;
      } else {
        durationEl.textContent =
          items.length > 0
            ? `${hrs} ${hrs === 1 ? "hour" : "hours"}`
            : "2 hours (min)";
      }
    }

    if (discountRow && discountEl) {
      if (mixMatchDiscount > 0) {
        discountRow.hidden = false;
        discountEl.textContent = `−${formatMoney(mixMatchDiscount)}`;
      } else {
        discountRow.hidden = true;
      }
    }

    if (deliveryEl) {
      const distPart =
        typeof deliveryDistanceMiles === "number" && Number.isFinite(deliveryDistanceMiles)
          ? ` (${deliveryDistanceMiles.toFixed(1)} mi)`
          : "";
      if (deliveryLabelEl) {
        deliveryLabelEl.textContent = `Delivery${distPart}`;
      }
      if (typeof deliveryCents === "number") {
        if (deliveryRow) deliveryRow.hidden = false;
        deliveryEl.textContent = formatMoney(activeDeliveryCents / 100);
      } else {
        if (deliveryRow) deliveryRow.hidden = true;
        deliveryEl.textContent = "—";
      }
    }

    if (subtotalEl) subtotalEl.textContent = formatMoney(subtotal);
    if (depositEl) depositEl.textContent = formatMoney(deposit);
    if (balanceEl) balanceEl.textContent = formatMoney(remainingBalance);

    picker?.refresh();
    renderEventWindow(maxDurationHours);
  };

  // 1. Card Dropdown Toggle
  document.querySelectorAll(".neu-card-trigger").forEach((trigger) => {
    trigger.addEventListener("click", () => {
      const card = trigger.closest(".neu-card");
      if (!card) return;
      const isExpanded = trigger.getAttribute("aria-expanded") === "true";
      setDrawerOpen(card, !isExpanded);
    });
  });

  // 2. Steppers (- / +)
  document.querySelectorAll(".stepper-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const targetId = btn.dataset.target;
      const action = btn.dataset.action;
      const input = document.getElementById(targetId);
      if (!input) return;

      const min = Number(input.min) || 0;
      const max = Number(input.max) || Infinity;
      const current = Number(input.value) || 0;
      const next = action === "increment" ? current + 1 : current - 1;

      input.value = String(Math.min(max, Math.max(min, next)));
      if (targetId === "slime-extra-children") {
        syncSlimeHeadcountUI();
      }
    });
  });

  document.getElementById("slime-tier")?.addEventListener("change", () => {
    syncSlimeHeadcountUI();
  });

  // 3. Add to Cart & Collapse Drawer
  document.querySelectorAll(".btn-add-cart").forEach((btn) => {
    btn.addEventListener("click", () => {
      const card = btn.closest(".neu-card");
      if (!card) return;
      const config = readCardConfiguration(card);
      cart.set(config.key, config);
      setDrawerOpen(card, false);
      renderCartAndSummary();
    });
  });

  // 4. Remove From Cart
  document.querySelectorAll(".btn-remove-cart").forEach((btn) => {
    btn.addEventListener("click", () => {
      const card = btn.closest(".neu-card");
      if (!card) return;
      cart.delete(card.dataset.itemKey);
      renderCartAndSummary();
    });
  });

  // 4b. Giant Games Bundle Extra Hours Change
  document.getElementById("giant-games-extra-time")?.addEventListener("change", () => {
    renderCartAndSummary();
  });

  // 5. Availability Picker
  const pickerEl = document.getElementById("mlp-picker");
  if (pickerEl && typeof createAvailabilityPicker === "function") {
    picker = createAvailabilityPicker(pickerEl, {
      endpoint: AVAILABILITY_ENDPOINT,
      getHours: () => computeTotals().maxDurationHours,
      onChange: (sel) => {
        selectedSlot = sel;
        renderEventWindow(computeTotals().maxDurationHours);
      },
    });
  }

  // 6. Address Changes -> Delivery Quote
  const addressInput = document.getElementById("event-address");
  addressInput?.addEventListener("input", () => {
    const val = addressInput.value.trim();
    if (val !== quotedAddress) {
      deliveryCents = null;
      deliveryDistanceMiles = null;
      quoteError = "";
      renderDeliveryQuoteStatus();
      renderCartAndSummary();
      syncSubmitButtonState();
    }
  });
  addressInput?.addEventListener("change", (e) => {
    refreshDeliveryQuote(e.target.value);
  });

  // 6b. Cancellation Policy Checkbox -> Reserve Button State
  const policyAgree = document.getElementById("policy-agree");
  policyAgree?.addEventListener("change", () => {
    syncSubmitButtonState();
  });
  window.addEventListener("pageshow", () => {
    syncSubmitButtonState();
  });

  // 7. Form Submit -> Square Order/Invoice or Special Request via Apps Script
  document.getElementById("rental-booking-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (isSubmitting) return;

    const {
      items: cartItems,
      itemsSubtotal,
      deliveryCents: activeDeliveryCents,
      maxDurationHours,
    } = computeTotals();

    if (!cartItems.length) {
      alert("Please add at least one item to your cart before booking.");
      return;
    }

    if (!selectedSlot?.date || !selectedSlot?.startTime) {
      alert("Please select an event date and start time.");
      return;
    }

    if (!document.getElementById("policy-agree")?.checked) {
      alert("Please agree to the booking and cancellation policy before continuing.");
      return;
    }

    const fullName = document.getElementById("customer-name")?.value.trim() || "";
    const nameParts = fullName.split(/\s+/).filter(Boolean);
    const firstName = nameParts[0] || "";
    const lastName = nameParts.slice(1).join(" ");

    const address = document.getElementById("event-address")?.value.trim() || "";
    if (!address) {
      alert("Please enter an event address to calculate your delivery quote.");
      return;
    }

    if (isFetchingQuote) {
      alert("Please wait while we finish calculating your delivery quote.");
      return;
    }

    if (address !== quotedAddress || typeof deliveryCents !== "number") {
      await refreshDeliveryQuote(address);
    }

    if (quoteError || typeof deliveryCents !== "number" || address !== quotedAddress) {
      alert(quoteError || "Please enter a valid Tucson event address within 30 miles.");
      syncSubmitButtonState();
      return;
    }

    const baseSpecialRequests =
      document.getElementById("special-requests")?.value.trim() || "";
    const slimeItem = cart.get("slime-bar");
    const tierSelect = document.getElementById("slime-tier");
    const overflowInput = document.getElementById("slime-higher-headcount-request");
    const higherHeadcountText =
      slimeItem?.higherHeadcountRequest ||
      (isUltimateTierSelected(tierSelect) ? overflowInput?.value.trim() || "" : "");
    const combinedSpecialRequests = [
      baseSpecialRequests,
      higherHeadcountText
        ? `[Higher headcount request (100+ children): ${higherHeadcountText}]`
        : "",
    ]
      .filter(Boolean)
      .join("\n");

    const customer = {
      firstName,
      lastName,
      email: document.getElementById("customer-email")?.value.trim() || "",
      phone: document.getElementById("customer-phone")?.value.trim() || "",
      address,
    };
    const eventInfo = {
      date: selectedSlot.date,
      startTime: selectedSlot.startTime,
      hours: maxDurationHours,
      address,
      specialRequests: combinedSpecialRequests,
    };

    isSubmitting = true;
    syncSubmitButtonState();
    showSendingRequestModal();

    try {
      const items = cartMapToItems(cart, eventInfo.hours);
      const expectedTotalCents =
        Math.round(itemsSubtotal * 100) + activeDeliveryCents;
      const result = await submitBooking(items, customer, eventInfo, expectedTotalCents);

      isSubmitting = false;
      syncSubmitButtonState();

      if (result.invoiceUrl && !result.awaitingApproval && !result.specialRequest) {
        hideRequestModal();
        window.location.href = result.invoiceUrl;
      } else {
        renderSpecialRequestMessage(result);
      }
    } catch (err) {
      isSubmitting = false;
      hideRequestModal();
      syncSubmitButtonState();

      const msg = err?.message || "Could not submit your booking.";
      if (/taken|booked|unavailable|conflict|slot/i.test(msg)) {
        selectedSlot = null;
        picker?.clearCache();
        renderEventWindow(maxDurationHours);
      }
      alert(msg);
    }
  });

  // 8. Center Hash Target Vertically in Viewport on Load & Hash Change
  const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const scrollToHashCenter = (smooth = false) => {
    const hash = window.location.hash;
    if (!hash || hash.length < 2) return;

    const target = document.getElementById(hash.slice(1));
    if (!target) return;

    if (target.matches(".neu-card")) {
      const trigger = target.querySelector(".neu-card-trigger");
      const drawer = target.querySelector(".neu-card-drawer");
      if (trigger && drawer && drawer.hidden) {
        trigger.setAttribute("aria-expanded", "true");
        drawer.hidden = false;
      }
    }

    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        target.scrollIntoView({
          behavior: smooth && !prefersReducedMotion ? "smooth" : "auto",
          block: "center",
          inline: "nearest",
        });
      });
    });
  };

  const runInitialHashScroll = () => {
    scrollToHashCenter(false);
    setTimeout(() => scrollToHashCenter(false), 120);
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", runInitialHashScroll, { once: true });
  } else {
    runInitialHashScroll();
  }
  window.addEventListener("load", () => scrollToHashCenter(false), { once: true });
  window.addEventListener("hashchange", () => scrollToHashCenter(true));

  // Include <script src="js/availability-picker.js" defer></script> and <script src="js/booking.js" defer></script>
  syncSlimeHeadcountUI();
  renderCartAndSummary();
  renderDeliveryQuoteStatus();
  syncSubmitButtonState();
  if (addressInput?.value.trim()) {
    refreshDeliveryQuote(addressInput.value.trim());
  }
})();
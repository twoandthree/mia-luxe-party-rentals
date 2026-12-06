const SLUG_TO_KEY = {
  "slime-bar": "slime",
  "nerf-battle-station": "nerf",
  "foldable-table": "table",
  "giant-connect-4": "connect4",
  "corn-hole": "cornhole",
  "basket-pong": "basketpong",
  "giant-jenga": "jenga",
};

function extractTierFromSummary(summaryText = "") {
  const firstPart = summaryText.split("•")[0].trim();
  const tier = firstPart.split(/\s+/)[0];
  return ["Mini", "Signature", "Luxe", "Ultimate"].includes(tier) ? tier : null;
}

function cartMapToItems(cartMap, defaultHours) {
  const items = [];
  for (const [slug, v] of cartMap) {
    const key = SLUG_TO_KEY[slug];
    if (!key) throw new Error("Unknown cart item: " + slug);

    const item = { key, hours: Number(v.hours || defaultHours) };
    const payload = v.payload || {};

    if (key === "slime" || key === "nerf") {
      item.tier = v.tier || extractTierFromSummary(v.summaryText);
    }
    if (key === "slime") {
      const extraKids = Number(v.extraChildren ?? payload.extraChildrenQty ?? 0);
      if (extraKids > 0) item.extraChildren = extraKids;
    }
    if (key === "table") {
      item.quantity = Number(v.quantity ?? payload.tableQty ?? 1);
      item.extraChairs = Number(v.extraChairs ?? payload.extraChairsQty ?? 0);
    }

    items.push(item);
  }
  return items;
}
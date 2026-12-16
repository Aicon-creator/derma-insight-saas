// Merchant page: buyer check-ins per product and the Verified badge.
requireAuth();

(function () {
  const rows = document.getElementById("checkinsRows");
  const table = document.querySelector(".checkins-table");
  const status = document.getElementById("checkinsStatus");

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function cell(content) {
    const td = document.createElement("td");
    if (content instanceof Node) td.append(content); else td.textContent = content;
    return td;
  }

  async function downloadLinks(product, button) {
    button.disabled = true;
    status.textContent = `Preparing check-in links for ${product.title}…`;
    try {
      const response = await fetch(`/api/checkins/products/${product.productId}/links.csv`, {
        headers: { Authorization: `Bearer ${getMerchantToken()}` }
      });
      if (response.status === 401) { window.location.replace("./index.html"); return; }
      if (!response.ok) throw new Error("The links couldn't be created. Please try again.");
      const count = Number(response.headers.get("X-Check-In-Links") || 0);
      const blob = await response.blob();
      const match = /filename="([^"]+)"/.exec(response.headers.get("Content-Disposition") || "");
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = match ? match[1] : "derma-insight-check-in-links.csv";
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      status.textContent = count
        ? `Downloaded ${count} check-in ${count === 1 ? "link" : "links"} for ${product.title}. Buyers without an email address are left out.`
        : `None of the buyers of ${product.title} have an email address on record, so there are no links to send.`;
    } catch (error) {
      status.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  }

  async function copyBadge(product, button) {
    try {
      await navigator.clipboard.writeText(product.badgeUrl);
      status.textContent = `Badge link for ${product.title} copied. Add it to the product page as a link.`;
    } catch {
      status.textContent = `Badge link for ${product.title}: ${product.badgeUrl}`;
    }
    button.focus();
  }

  function render(products) {
    rows.replaceChildren();
    for (const product of products) {
      const { score } = product;
      const tr = document.createElement("tr");
      tr.append(cell(el("span", "checkins-product", product.title)));
      tr.append(cell(product.buyers.toLocaleString("en-GB")));
      tr.append(cell(score.buyers.toLocaleString("en-GB")));
      tr.append(cell(score.satisfaction == null ? "–" : `${score.satisfaction.toFixed(1)} / 5`));
      tr.append(cell(score.wouldBuyAgainPercent == null ? "–" : `${score.wouldBuyAgainPercent}%`));
      if (score.earned && !product.badgeUrl) {
        // Sample products show the score but never get a public page.
        tr.append(cell(el("span", "checkins-badge earned", "Verified (sample)")));
      } else if (score.earned) {
        const link = el("a", "checkins-badge earned", "Verified");
        link.href = product.badgeUrl;
        link.target = "_blank";
        link.rel = "noopener";
        tr.append(cell(link));
      } else {
        tr.append(cell(el("span", "checkins-badge", `${Math.max(score.minimumBuyers - score.buyers, 0)} more ${score.minimumBuyers - score.buyers === 1 ? "buyer" : "buyers"} to go`)));
      }
      const actions = el("div", "checkins-actions");
      const download = el("button", "btn btn-secondary", "Download links");
      download.type = "button";
      download.setAttribute("aria-label", `Download check-in links for ${product.title}`);
      download.addEventListener("click", () => downloadLinks(product, download));
      actions.append(download);
      if (score.earned && product.badgeUrl) {
        const copy = el("button", "btn btn-secondary", "Copy badge link");
        copy.type = "button";
        copy.setAttribute("aria-label", `Copy badge link for ${product.title}`);
        copy.addEventListener("click", () => copyBadge(product, copy));
        actions.append(copy);
      }
      tr.append(cell(actions));
      rows.append(tr);
    }
  }

  async function load() {
    try {
      const data = await apiRequest("/api/checkins/products");
      const products = Array.isArray(data.products) ? data.products : [];
      if (!products.length) {
        status.textContent = "No products have recorded buyers yet. Connect Shopify or import purchases to start check-ins.";
        return;
      }
      render(products);
      table.hidden = false;
      const earned = products.filter((product) => product.score.earned).length;
      status.textContent = earned
        ? `${earned} of ${products.length} products ${earned === 1 ? "has" : "have"} the Verified badge.`
        : `${products.length} ${products.length === 1 ? "product has" : "products have"} recorded buyers. Send check-in links to start earning the badge.`;
    } catch (error) {
      status.textContent = error.message || "Check-ins couldn't be loaded.";
    }
  }

  load();
})();

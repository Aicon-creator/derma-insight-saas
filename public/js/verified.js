// Public badge page for one product's buyer check-in score.
(function () {
  const productId = new URLSearchParams(window.location.search).get("p") || "";
  const status = document.getElementById("verifiedStatus");
  const section = document.getElementById("verifiedScore");
  const set = (id, value) => { document.getElementById(id).textContent = value; };

  async function load() {
    if (!/^[a-f0-9]{24}$/.test(productId)) { status.textContent = "This link doesn't point to a product."; return; }
    try {
      const response = await fetch(`/api/checkins/badge/${productId}`);
      const data = await response.json().catch(() => ({}));
      if (!response.ok) { status.textContent = data.message || "No verified score for this product yet."; return; }
      const { score } = data;
      status.textContent = `${data.productTitle} from ${data.shopName}: check-ins from ${score.buyers.toLocaleString("en-GB")} verified buyers.`;
      set("verifiedSatisfaction", score.satisfaction.toFixed(1));
      set("verifiedFeel", score.feel.toFixed(1));
      set("verifiedRebuy", `${score.wouldBuyAgainPercent}%`);
      section.hidden = false;
      document.title = `${data.productTitle}: Derma Insight Verified buyer check-ins`;
    } catch {
      status.textContent = "The score couldn't be loaded. Please try again later.";
    }
  }
  load();
})();

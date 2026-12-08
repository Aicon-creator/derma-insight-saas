// Public buyer check-in page. Opened from a signed link the shop sent.
(function () {
  const fromLink = new URLSearchParams(window.location.search).get("t");
  let token = fromLink || "";
  try {
    if (fromLink) sessionStorage.setItem("di_checkin_token", fromLink);
    else token = sessionStorage.getItem("di_checkin_token") || "";
  } catch { /* storage blocked: the link still works until reload */ }
  const intro = document.getElementById("checkinIntro");
  const form = document.getElementById("checkinForm");
  const submit = document.getElementById("checkinSubmit");
  const errorText = document.getElementById("checkinError");

  // Keep the personal link out of the address bar and browser history.
  if (fromLink && window.history?.replaceState) window.history.replaceState(null, "", window.location.pathname);

  document.querySelectorAll("[data-scale]").forEach((group) => {
    const name = group.dataset.scale;
    for (let value = 1; value <= 5; value += 1) {
      const label = document.createElement("label");
      const input = document.createElement("input");
      input.type = "radio"; input.name = name; input.value = String(value); input.required = true;
      const text = document.createElement("span");
      text.textContent = String(value);
      label.append(input, text);
      group.append(label);
    }
  });

  function fill(selector, value) {
    document.querySelectorAll(selector).forEach((node) => { node.textContent = value; });
  }

  async function call(url, options) {
    const response = await fetch(url, options);
    let data = {};
    try { data = await response.json(); } catch { /* keep empty */ }
    if (!response.ok) {
      const error = new Error(data.message || "Something went wrong. Please try again.");
      error.status = response.status;
      throw error;
    }
    return data;
  }

  async function load() {
    if (!token) { intro.textContent = "This check-in link is incomplete. Please open the full link from the shop's email."; return; }
    try {
      const data = await call(`/api/checkins/form?t=${encodeURIComponent(token)}`);
      fill("[data-product]", data.productTitle);
      fill("[data-shop]", data.shopName);
      if (!data.stage) {
        intro.textContent = `Thanks for buying ${data.productTitle} from ${data.shopName}. Check-ins open two weeks after purchase, so please come back to this link then.`;
        return;
      }
      if (data.alreadySubmitted) {
        intro.textContent = `You've already sent your ${data.stage}-week check-in for ${data.productTitle}. Thank you! You can check in again at the next stage.`;
        return;
      }
      intro.textContent = `${data.shopName} would like to know how ${data.productTitle} is going for you, ${data.stage} weeks in. It takes about 20 seconds.`;
      form.hidden = false;
    } catch (error) {
      intro.textContent = error.message;
    }
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    errorText.textContent = "";
    const values = new FormData(form);
    const body = { t: token, satisfaction: values.get("satisfaction"), feel: values.get("feel"), wouldBuyAgain: values.get("wouldBuyAgain") };
    if (!body.satisfaction || !body.feel || !body.wouldBuyAgain) {
      errorText.textContent = "Please answer all three questions.";
      return;
    }
    submit.disabled = true;
    try {
      const data = await call("/api/checkins", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      form.hidden = true;
      intro.textContent = data.message;
    } catch (error) {
      if (error.status === 409) { form.hidden = true; intro.textContent = error.message; }
      else { errorText.textContent = error.message; submit.disabled = false; }
    }
  });

  load();
})();

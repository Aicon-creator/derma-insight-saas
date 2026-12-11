// site-info.js - business details shown on the legal and contact pages.
// Fill these in once; every page that shows them reads from here.
// A blank value shows the element's data-fallback text instead.
(function () {
  const SITE_INFO = {
    legalName: "",          // e.g. "Derma Insight Ltd"
    companyNumber: "",      // Companies House number, if incorporated
    registeredAddress: "",  // registered office or trading address
    icoNumber: "",          // ICO data protection fee registration number
    supportEmail: "",       // e.g. "support@dermainsight.co.uk"
    bookingUrl: ""          // e.g. a Calendly or Cal.com link for a setup call
  };
  window.DI_SITE_INFO = SITE_INFO;

  const isHttps = (value) => /^https:\/\/[^\s"'<>]+$/.test(value);
  const isEmail = (value) => /^[^\s@"'<>]+@[^\s@"'<>]+\.[^\s@"'<>]+$/.test(value);

  function fill() {
    document.querySelectorAll("[data-site]").forEach((el) => {
      const key = el.dataset.site;
      const value = String(SITE_INFO[key] || "").trim();
      const fallback = el.dataset.fallback || "";
      if (!value) {
        el.textContent = fallback;
        if (el.tagName === "A") { el.removeAttribute("href"); el.classList.add("site-info-missing"); }
        el.closest("[data-site-optional]")?.setAttribute("hidden", "");
        return;
      }
      el.textContent = value;
      if (el.tagName !== "A") return;
      if (key === "supportEmail" && isEmail(value)) el.href = `mailto:${value}`;
      else if (key === "bookingUrl" && isHttps(value)) {
        el.href = value;
        el.target = "_blank";
        el.rel = "noopener noreferrer";
        if (el.dataset.label) el.textContent = el.dataset.label;
      } else el.removeAttribute("href");
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", fill);
  else fill();
})();

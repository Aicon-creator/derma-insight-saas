requireAuth();

function formatCurrency(value) {
  return `£${Number(value || 0).toFixed(2)}`;
}

function formatCount(value) {
  return Number(value || 0).toLocaleString("en-GB");
}

function setText(elementId, value) {
  const element = document.getElementById(elementId);

  if (element) {
    element.textContent = value;
  }
}

function escapeHtml(value) {
  if (value == null) {
    return "";
  }

  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function formatUtcDate(dateValue) {
  if (!dateValue) {
    return null;
  }

  const parsed = new Date(dateValue);

  if (Number.isNaN(parsed.getTime())) {
    return null;
  }

  return parsed.toLocaleDateString("en-GB", {
    timeZone: "UTC",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

function capitalizeWords(value) {
  return String(value || "")
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

function formatCountLabel(count, singular, plural = `${singular}s`) {
  const normalizedCount = Number(count || 0);
  return `${formatCount(normalizedCount)} ${normalizedCount === 1 ? singular : plural}`;
}

function renderSegmentBreakdown(containerId, segments, coverage) {
  const container = document.getElementById(containerId);

  if (!container) {
    return;
  }

  const entries = Object.entries(segments || {});
  // coverage = { known, total }: customers with a supplied value / all customers.
  const coverageNote = coverage && coverage.total
    ? `<p class="segment-coverage">Provided for ${formatCount(coverage.known)} of ${formatCount(coverage.total)} customers. The rest are "not provided" and aren't counted in any group.</p>`
    : "";

  if (!entries.length) {
    container.innerHTML = coverage && coverage.total
      ? `<p class="empty-text">No values provided yet.</p>${coverageNote}`
      : `<p class="empty-text">No segment data available yet.</p>`;
    return;
  }

  container.innerHTML = coverageNote + entries
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .map(
      ([label, count]) => `
        <div class="segment-row">
          <span>${escapeHtml(label)}</span>
          <strong>${formatCount(count)}</strong>
        </div>
      `
    )
    .join("");
}

function renderCustomerList(containerId, customers, emptyMessage, badgeLabel) {
  const container = document.getElementById(containerId);

  if (!container) {
    return;
  }

  if (!Array.isArray(customers) || customers.length === 0) {
    container.innerHTML = `<p class="empty-text">${escapeHtml(emptyMessage)}</p>`;
    return;
  }

  container.innerHTML = customers
    .slice(0, 8)
    .map((customer) => {
      const name = escapeHtml(customer.name || "Unnamed Customer");
      const email = escapeHtml(customer.email || "No email available");
      const skinType = escapeHtml(customer.skinType || "Skin type not provided");
      const concern = escapeHtml(customer.concern || "Concern not provided");
      const lastActivity = formatUtcDate(customer.lastActivityAt);
      const metaParts = [
        `${skinType} · ${concern}`,
        customer.viewCount > 0 ? formatCountLabel(customer.viewCount, "view") : null,
        customer.purchaseCount > 0
          ? formatCountLabel(customer.purchaseCount, "purchase event")
          : null,
        lastActivity ? `Last activity ${lastActivity}` : null,
      ].filter(Boolean);

      return `
        <div class="customer-segment-card">
          <div class="primary">
            <h4>${name}</h4>
            <p>${email}</p>
            <p>${escapeHtml(metaParts.join(" · "))}</p>
          </div>

          <div class="customer-segment-meta">
            <span>${escapeHtml(badgeLabel)}</span>
            <strong>${formatCurrency(customer.totalSpent)}</strong>
          </div>
        </div>
      `;
    })
    .join("");
}

function getTopSegments(segments) {
  const entries = Object.entries(segments || {}).sort(
    (left, right) => right[1] - left[1] || left[0].localeCompare(right[0])
  );

  if (!entries.length) {
    return [];
  }

  const highestCount = entries[0][1];
  return entries.filter((entry) => entry[1] === highestCount);
}

function percentOf(part, whole) {
  if (!whole) {
    return 0;
  }

  return Math.round((part / whole) * 100);
}

function tallyBy(customers, field) {
  return (customers || []).reduce((accumulator, customer) => {
    // Missing values are "not provided": they never form a group or lead one.
    const key = customer[field];
    if (key) accumulator[key] = (accumulator[key] || 0) + 1;
    return accumulator;
  }, {});
}

function renderSegmentInsight(data) {
  const insightText = document.getElementById("segmentInsightText");

  if (!insightText) {
    return;
  }

  const summary = data.summary || {};
  const totalCustomers = Number(summary.totalCustomers || 0);
  const activeCustomers = Number(summary.activeCustomers || 0);
  const inactiveCustomers = Number(summary.inactiveCustomers || 0);
  const noActivityCustomers = Number(summary.noActivityCustomers || 0);
  const viewedNoPurchaseCustomers = Number(summary.viewedNoPurchaseCustomers || 0);
  const highValueCustomers = Number(summary.highValueCustomers || 0);
  const repeatBuyers = Number(summary.repeatBuyers || 0);
  const topSkinTypes = getTopSegments(data.skinTypeSegments);
  const topConcerns = getTopSegments(data.concernSegments);

  const coverage = data.profileCoverage || {};
  const skinTypeKnown = Number(coverage.skinTypeKnown ?? totalCustomers);
  const concernKnown = Number(coverage.concernKnown ?? totalCustomers);

  if (!totalCustomers) {
    insightText.textContent =
      "There is not enough customer data yet to generate reliable segment insights.";
    return;
  }

  // Profile values are optional. Describe only supplied values, name ties as
  // ties, and keep the activity insights below whether or not profiles exist.
  const profileSentences = [];
  if (topSkinTypes.length) {
    const topSkinTypeLabel =
      topSkinTypes.length === 1
        ? `${capitalizeWords(topSkinTypes[0][0])} is your largest skin-type group`
        : `${topSkinTypes.map((entry) => capitalizeWords(entry[0])).join(" and ")} are your joint largest skin-type groups`;
    const topSkinTypeShare = percentOf(topSkinTypes[0][1], skinTypeKnown);
    profileSentences.push(
      `${topSkinTypeLabel} (${topSkinTypeShare}% of the ${formatCountLabel(skinTypeKnown, "customer")} with a skin type provided${topSkinTypes.length > 1 ? ", each" : ""}).`
    );
  } else {
    profileSentences.push(`No skin types were provided for your ${formatCountLabel(totalCustomers, "customer")}, so there are no skin-type groups.`);
  }
  if (topConcerns.length === 1) {
    profileSentences.push(
      `${capitalizeWords(topConcerns[0][0])} is the most common recorded concern (${formatCount(concernKnown)} of ${formatCountLabel(totalCustomers, "customer")} provided one).`
    );
  } else if (topConcerns.length > 1) {
    profileSentences.push(
      `No single recorded concern is most common: ${topConcerns.map((entry) => entry[0]).join(", ")} are tied (${formatCount(concernKnown)} of ${formatCountLabel(totalCustomers, "customer")} provided one).`
    );
  } else {
    profileSentences.push("No concerns were provided, so there are no concern groups.");
  }

  const paragraphs = [
    profileSentences.join(" "),
    `${formatCountLabel(activeCustomers, "customer")} ${activeCustomers === 1 ? "is" : "are"} active inside the selected window, ${formatCountLabel(inactiveCustomers, "customer")} ${inactiveCustomers === 1 ? "has" : "have"} historical activity outside it, and ${formatCountLabel(noActivityCustomers, "customer")} ${noActivityCustomers === 1 ? "has" : "have"} no recorded event history yet.`,
  ];

  if (viewedNoPurchaseCustomers > 0) {
    paragraphs.push(
      viewedNoPurchaseCustomers === 1
        ? "1 customer has viewed products without purchasing, which may be your clearest conversion follow-up opportunity."
        : `${formatCount(viewedNoPurchaseCustomers)} customers have viewed products without purchasing, which may be your clearest conversion follow-up opportunity.`
    );
  }

  if (repeatBuyers > 0) {
    paragraphs.push(
      `${formatCountLabel(repeatBuyers, "customer")} ${repeatBuyers === 1 ? "qualifies" : "qualify"} as repeat ${repeatBuyers === 1 ? "buyer" : "buyers"} under the existing 2+ purchase-event definition.`
    );
  }

  if (highValueCustomers > 0) {
    const highValueSkinTypes = getTopSegments(tallyBy(data.highValueCustomers, "skinType"));
    const threshold = `${formatCountLabel(highValueCustomers, "customer")} ${highValueCustomers === 1 ? "sits" : "sit"} above the selected high-value threshold`;

    paragraphs.push(
      highValueSkinTypes.length === 1
        ? `${threshold}, led by ${capitalizeWords(highValueSkinTypes[0][0])} skin types among those with a skin type provided.`
        : `${threshold}.`
    );
  }

  insightText.textContent = "";

  paragraphs.forEach((paragraph) => {
    const paragraphElement = document.createElement("p");
    paragraphElement.textContent = paragraph;
    insightText.appendChild(paragraphElement);
  });
}

let loadedSegments = null;

function setExportButtonsEnabled(enabled) {
  document.querySelectorAll?.("[data-export]").forEach((button) => {
    button.disabled = !enabled;
  });
}

function downloadSegment(segmentKey) {
  const exporter = window.SegmentExport;
  if (!loadedSegments || !exporter) return;
  const { csv, exported, skipped } = exporter.segmentCsv(loadedSegments[segmentKey]);
  const status = document.querySelector(`[data-export-status="${segmentKey}"]`);
  document.querySelectorAll("[data-export-status]").forEach((node) => { node.textContent = ""; });
  if (!exported) {
    if (status) status.textContent = "No customers in this list have an email address, so there is nothing to export.";
    return;
  }
  // The byte-order mark makes Excel read the file as UTF-8.
  const blob = new Blob(["\ufeff", csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = exporter.segmentFileName(segmentKey);
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
  if (status) {
    status.textContent = `Exported ${formatCountLabel(exported, "customer")}` +
      (skipped ? `. ${formatCountLabel(skipped, "customer")} without an email address left out.` : ".");
  }
}

document.querySelectorAll?.("[data-export]").forEach((button) => {
  button.addEventListener("click", () => downloadSegment(button.dataset.export));
});

async function loadSegments() {
  loadedSegments = null;
  setExportButtonsEnabled(false);
  try {
    const inactiveDays = document.getElementById("inactiveDaysFilter")?.value || 30;
    const highValue = document.getElementById("highValueFilter")?.value || 100;

    const data = await apiRequest(
      `/api/segments?inactiveDays=${inactiveDays}&highValue=${highValue}`
    );
    const summary = data.summary || {};
    const filters = data.filters || {};
    const definitions = data.definitions || {};

    setText("segmentTotalCustomers", formatCount(summary.totalCustomers));
    setText("segmentActiveCustomers", formatCount(summary.activeCustomers));
    setText("segmentInactiveCustomers", formatCount(summary.inactiveCustomers));
    setText("segmentNoActivityCustomers", formatCount(summary.noActivityCustomers));
    setText(
      "segmentViewedNoPurchaseCustomers",
      formatCount(summary.viewedNoPurchaseCustomers)
    );
    setText("segmentRepeatBuyers", formatCount(summary.repeatBuyers));
    setText("segmentHighValueCustomers", formatCount(summary.highValueCustomers));
    setText(
      "segmentHighValueLabel",
      `Customers with recorded purchase revenue of ${formatCurrency(
        filters.highValueThreshold
      )}+`
    );
    setText(
      "segmentDefinitionText",
      definitions.overlapNotes ||
        "Activity buckets are mutually exclusive. Viewed-no-purchase, repeat-buyer, and high-value lists can overlap with them."
    );

    const profileCoverage = data.profileCoverage;
    renderSegmentBreakdown("skinTypeSegmentsList", data.skinTypeSegments,
      profileCoverage && { known: profileCoverage.skinTypeKnown, total: profileCoverage.total });
    renderSegmentBreakdown("concernSegmentsList", data.concernSegments,
      profileCoverage && { known: profileCoverage.concernKnown, total: profileCoverage.total });

    renderCustomerList(
      "activeCustomersList",
      data.activeCustomers,
      "No customers have recent recorded activity inside the selected window.",
      "Recent activity"
    );
    renderCustomerList(
      "repeatBuyersList",
      data.repeatBuyers,
      "No repeat buyers yet.",
      "2+ purchase events"
    );
    renderCustomerList(
      "viewedNoPurchaseCustomersList",
      data.viewedNoPurchaseCustomers,
      "No customers currently have views without purchases.",
      "Viewed only"
    );
    renderCustomerList(
      "highValueCustomersList",
      data.highValueCustomers,
      "No customers meet the selected high-value threshold yet.",
      `${formatCurrency(filters.highValueThreshold)}+`
    );
    renderCustomerList(
      "inactiveCustomersList",
      data.inactiveCustomers,
      "No historically active customers fall outside the selected window.",
      "Historical activity"
    );
    renderCustomerList(
      "noActivityCustomersList",
      data.noActivityCustomers,
      "Every customer has at least one recorded event.",
      "No event history"
    );

    renderSegmentInsight(data);
    loadedSegments = data;
    setExportButtonsEnabled(true);
  } catch (error) {
    console.error("SEGMENTS PAGE ERROR:", error);
    alert(error.message || "Failed to load customer segments.");
  }
}

const inactiveDaysFilter = document.getElementById("inactiveDaysFilter");
const highValueFilter = document.getElementById("highValueFilter");

if (inactiveDaysFilter) {
  inactiveDaysFilter.addEventListener("change", loadSegments);
}

if (highValueFilter) {
  highValueFilter.addEventListener("change", loadSegments);
}

loadSegments();

// What the average purchase value can honestly be called. "order" only when
// every purchase line carries a source order ID; CSV rows have no order
// grouping, so their average is per purchase line.
function purchaseValueBasis(purchaseLines, orderLinkedLines) {
  if (!purchaseLines) return "none";
  if (orderLinkedLines === purchaseLines) return "order";
  if (orderLinkedLines === 0) return "line";
  return "mixed";
}

module.exports = purchaseValueBasis;

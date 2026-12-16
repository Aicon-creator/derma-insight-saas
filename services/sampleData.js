// Sample data: a fictional UK skincare shop that shows every part of the
// product working. Every record is marked sampleData: true so it can be
// removed in one step, and it is only ever added to an account with no data.
const crypto = require("node:crypto");
const { stageFor } = require("./checkIns");

const DAY = 86400000;
const HISTORY_DAYS = 120;
const CUSTOMER_COUNT = 180;
const SAMPLE_BRAND = "Sample Skincare Co.";

// Product names describe the product only: no claims about results.
const PRODUCTS = [
  ["Gentle Oat Cream Cleanser", "cleanser", "sensitive", "hydration", 14],
  ["Foaming Green Tea Cleanser", "cleanser", "oily", "acne", 13],
  ["Balancing Gel Cleanser", "cleanser", "combination", "texture", 13.5],
  ["Rose Water Hydrating Toner", "toner", "dry", "hydration", 12],
  ["Glycolic Glow Toner 5%", "toner", "normal", "dullness", 16],
  ["Daily Barrier Moisturiser", "moisturizer", "dry", "hydration", 22],
  ["Lightweight Water Gel Moisturiser", "moisturizer", "oily", "hydration", 20],
  ["Rich Ceramide Night Cream", "moisturizer", "dry", "aging", 28],
  ["Niacinamide 10% Serum", "serum", "oily", "acne", 18],
  ["Vitamin C 15% Brightening Serum", "serum", "normal", "hyperpigmentation", 26],
  ["Hyaluronic Acid Plumping Serum", "serum", "all", "hydration", 19],
  ["Peptide Firming Serum", "serum", "all", "aging", 32],
  ["Azelaic Acid 10% Booster", "treatment", "combination", "hyperpigmentation", 21],
  ["Retinal 0.05% Night Treatment", "treatment", "normal", "aging", 34],
  ["Salicylic Acid 2% Spot Gel", "treatment", "oily", "acne", 11],
  ["Mineral SPF 50 Daily Fluid", "sunscreen", "sensitive", "hyperpigmentation", 24],
  ["Invisible SPF 30 Gel Cream", "sunscreen", "all", "none", 21],
  ["Pink Clay Smoothing Mask", "mask", "combination", "texture", 17],
  ["Overnight Hydration Sleeping Mask", "mask", "dry", "hydration", 23],
  ["Travel Minis Discovery Set", "other", "all", "none", 25]
];

const FIRST_NAMES = ["Amelia", "Sophie", "Maya", "Olivia", "Isla", "Charlotte", "Grace", "Chloe", "Emily", "Ava", "Mia", "Ella", "Lily",
  "Freya", "Poppy", "Ruby", "Daniel", "James", "Oliver", "Jack", "Harry", "Thomas", "George", "Noah", "Leo", "Priya", "Aisha", "Zara",
  "Layla", "Nadia", "Mei", "Ana", "Sofia", "Elena", "Marcus", "David", "Ryan", "Ben", "Samuel", "Ibrahim", "Hannah", "Megan", "Tolu",
  "Chioma", "Kemi", "Siobhan", "Rhiannon", "Ffion", "Callum", "Ewan"];
const LAST_NAMES = ["Roberts", "Carter", "Johnson", "Hughes", "Smith", "Brown", "Taylor", "Wilson", "Evans", "Thomas", "Walker", "White",
  "Edwards", "Green", "Baker", "Hall", "Wright", "King", "Scott", "Adams", "Mitchell", "Turner", "Campbell", "Parker", "Collins", "Bell",
  "Murphy", "Cook", "Bailey", "Cooper", "Ward", "Gray", "Watson", "Brooks", "Price", "Bennett", "Foster", "Reid", "Shaw", "Ali", "Khan",
  "Okafor", "Adeyemi", "Patel", "Jones", "Davies", "Morgan", "Lewis", "Llewellyn", "Chen"];
const SKIN_TYPES = ["oily", "dry", "combination", "normal", "sensitive"];
const CONCERNS = ["acne", "hyperpigmentation", "aging", "dullness", "texture", "hydration"];

// Small seeded generator, so each account's sample shop is stable for a seed.
function generator(seed) {
  let state = crypto.createHash("sha256").update(String(seed)).digest().readUInt32LE(0) || 1;
  const next = () => {
    state |= 0; state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (min, max) => min + Math.floor(next() * (max - min + 1)),
    pick: (list) => list[Math.floor(next() * list.length)],
    chance: (p) => next() < p
  };
}

const slugify = (value) => value.toLowerCase().replace(/%/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

// Builds the whole sample shop in memory. ObjectIds are assigned here so the
// records can reference each other before anything is written.
function buildSampleShop(merchantId, { now = Date.now(), seed = String(merchantId) } = {}) {
  const ObjectId = require("mongoose").Types.ObjectId;
  const rand = generator(seed);
  const base = { merchantId, sampleData: true };

  const products = PRODUCTS.map(([title, category, skinType, concern, price], index) => ({
    _id: new ObjectId(), ...base, title, handle: `sample-${slugify(title)}`, brand: SAMPLE_BRAND,
    category, skinType, concern, price, currency: "GBP", isActive: index !== PRODUCTS.length - 3, imageUrl: null
  }));
  // A few products sell much more than others, like a real catalogue.
  const popularity = products.map((_, index) => [0, 5, 8, 9, 10].includes(index) ? 3 : [3, 6, 15].includes(index) ? 2 : 1);

  const usedEmails = new Set();
  const customers = [];
  for (let i = 0; i < CUSTOMER_COUNT; i += 1) {
    const firstName = rand.pick(FIRST_NAMES);
    const lastName = rand.pick(LAST_NAMES);
    let email = `${firstName}.${lastName}`.toLowerCase();
    while (usedEmails.has(email)) email = `${firstName}.${lastName}${rand.int(2, 999)}`.toLowerCase();
    usedEmails.add(email);
    // About 60% of customers have shared a skin type and concern, as from a quiz.
    const profiled = rand.chance(0.6);
    customers.push({
      _id: new ObjectId(), ...base, firstName, lastName, email: `${email}@example.com`,
      skinType: profiled ? rand.pick(SKIN_TYPES) : null,
      concern: profiled ? rand.pick(CONCERNS) : null,
      lastSeenAt: null
    });
  }

  function chooseProduct(customer) {
    // Shoppers lean towards products made for their skin type and concern.
    const weights = products.map((product, index) => {
      let weight = popularity[index];
      if (product.skinType === customer.skinType || product.skinType === "all") weight *= 1.6;
      if (product.concern === customer.concern) weight *= 2.4;
      if (!product.isActive) weight *= 0.3;
      return weight;
    });
    let target = rand.next() * weights.reduce((sum, weight) => sum + weight, 0);
    for (let index = 0; index < products.length; index += 1) {
      target -= weights[index];
      if (target <= 0) return products[index];
    }
    return products[products.length - 1];
  }

  // Sessions are spread over the last 120 days and grow towards today, so the
  // weekly comparison and trends have something to show.
  function sessionTime() {
    const ageDays = HISTORY_DAYS * Math.pow(rand.next(), 1.35);
    const at = now - ageDays * DAY - rand.int(0, 8) * 3600000;
    return new Date(Math.min(at, now - 5 * 60000));
  }

  const events = [];
  const purchasesByProduct = new Map();
  customers.forEach((customer, index) => {
    // Roughly a third come back several times; some only browse.
    const loyal = index % 3 === 0;
    const sessions = loyal ? rand.int(3, 7) : rand.int(1, 3);
    const buyer = loyal || rand.chance(0.55);
    let latest = 0;
    for (let s = 0; s < sessions; s += 1) {
      const start = sessionTime();
      const sessionId = `sample-${customer._id}-${s}`;
      const browsed = rand.int(1, 4);
      for (let v = 0; v < browsed; v += 1) {
        const product = chooseProduct(customer);
        const at = new Date(start.getTime() + v * 90000);
        events.push({ ...base, customerId: customer._id, productId: product._id, type: "view", quantity: 1,
          price: product.price, currency: "GBP", sessionId, occurredAt: at });
        latest = Math.max(latest, at.getTime());
        if (!rand.chance(buyer ? 0.45 : 0.15)) continue;
        const cartAt = new Date(at.getTime() + 60000);
        const quantity = rand.chance(0.15) ? 2 : 1;
        events.push({ ...base, customerId: customer._id, productId: product._id, type: "add_to_cart", quantity,
          price: product.price, currency: "GBP", sessionId, occurredAt: cartAt });
        latest = Math.max(latest, cartAt.getTime());
        if (!buyer || !rand.chance(0.7)) continue;
        const paidAt = new Date(cartAt.getTime() + 120000);
        events.push({ ...base, customerId: customer._id, productId: product._id, type: "purchase", quantity,
          price: product.price, currency: "GBP", sessionId, occurredAt: paidAt });
        latest = Math.max(latest, paidAt.getTime());
        const key = String(product._id);
        const previous = purchasesByProduct.get(key)?.get(String(customer._id));
        if (!purchasesByProduct.has(key)) purchasesByProduct.set(key, new Map());
        if (!previous || previous < paidAt) purchasesByProduct.get(key).set(String(customer._id), paidAt);
      }
    }
    if (latest) customer.lastSeenAt = new Date(latest);
  });

  // Buyer check-ins on the two best-selling products, enough for one to earn
  // the Verified score and one still collecting answers.
  const ranked = [...purchasesByProduct.entries()].sort((a, b) => b[1].size - a[1].size);
  const checkIns = [];
  ranked.slice(0, 2).forEach(([productId, buyers], rank) => {
    const target = rank === 0 ? 14 : 6;
    for (const [customerId, purchasedAt] of buyers) {
      if (checkIns.filter((item) => String(item.productId) === productId).length >= target) break;
      const stage = stageFor(purchasedAt, now);
      if (!stage) continue;
      const happy = rand.chance(0.8);
      checkIns.push({
        ...base, productId: products.find((product) => String(product._id) === productId)._id,
        customerId: customers.find((customer) => String(customer._id) === customerId)._id,
        stage, purchasedAt,
        satisfaction: happy ? rand.int(4, 5) : rand.int(2, 3),
        feel: happy ? rand.int(4, 5) : rand.int(2, 4),
        wouldBuyAgain: happy ? (rand.chance(0.9) ? "yes" : "unsure") : rand.pick(["no", "unsure"]),
        createdAt: new Date(Math.min(now - 60000, purchasedAt.getTime() + stage * 7 * DAY + rand.int(0, 3) * DAY))
      });
    }
  });

  return { products, customers, events, checkIns };
}

module.exports = { buildSampleShop, SAMPLE_BRAND, HISTORY_DAYS, CUSTOMER_COUNT };

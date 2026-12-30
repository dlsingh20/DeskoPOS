const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

/**
 * A bill for one item of `price`, the same way the server works it out (orders/pricing.py):
 * the service charge is on the price before tax, and is taxed only when the restaurant says so.
 */
export const exampleBill = ({ price, taxRate, serviceRate, pricesIncludeTax, serviceTaxed = true }) => {
  const base = pricesIncludeTax ? price * 100 / (100 + taxRate) : price;
  const service = round2(base * serviceRate / 100);
  const taxOnBase = round2(base * taxRate / 100);
  const taxOnService = serviceTaxed ? round2((base * serviceRate / 100) * taxRate / 100) : 0;
  const tax = round2(taxOnBase + taxOnService);
  const total = round2((pricesIncludeTax ? price + taxOnService : price + taxOnBase + taxOnService) + service);
  return { base: round2(base), service, tax, total };
};

/**
 * Percentage taxes of a typical dish: the set most menu categories use, so a bar's liquor VAT
 * is not added to the GST on food. Every active tax when no category has one.
 */
export const typicalTaxes = (taxes, categories = []) => {
  const percent = taxes.filter((t) => t.is_active !== false && t.type === 'percentage');
  const sets = new Map();
  categories.forEach((category) => {
    const used = percent.filter((t) => (category.tax_ids || []).includes(t.id));
    if (!used.length) return;
    const key = used.map((t) => t.id).join(',');
    sets.set(key, { used, count: (sets.get(key)?.count || 0) + 1 });
  });
  const total = ({ used }) => used.reduce((sum, t) => sum + (parseFloat(t.rate) || 0), 0);
  // As many food as bar categories: food, which has the lower tax
  const [most] = [...sets.values()].sort((a, b) => b.count - a.count || total(a) - total(b));
  return most ? most.used : percent;
};

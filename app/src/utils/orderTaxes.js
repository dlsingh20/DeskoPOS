/**
 * The tax lines of one bill, from the server's tax_breakdown: every tax with its rate and what it
 * was charged on ("CGST 2.5% on 680.00"), so liquor VAT never hides inside GST.
 *
 * A tax saved without a name of its own ("GST 5%", or a category with only a rate) follows the
 * print settings: India prints it as half CGST and half SGST.
 */
import { buildTaxLines } from './taxProfiles';

const num = (value) => {
  const n = parseFloat(value);
  return Number.isFinite(n) ? n : 0;
};
const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

// "Tax", "GST", "GST 5%", "GST @ 18 %"
const UNNAMED = /^(tax|gst)\b[\s@()\d.%]*$/i;
// Only these are GST rates: a category taxed 20% without a name is not CGST 10% + SGST 10%
const INDIA_GST_RATES = [0.25, 3, 5, 12, 18, 28, 40];

const splitsInto = (entry, tax) => {
  const components = (tax?.components || []).filter((c) => c.label && num(c.share) > 0);
  if (tax?.mode !== 'split' || components.length < 2) return null;
  if (entry.type === 'fixed' || !UNNAMED.test(String(entry.name || 'Tax').trim())) return null;
  if (tax.profile === 'IN' && !INDIA_GST_RATES.includes(num(entry.rate))) return null;
  return components;
};

/**
 * @param {Object} order - with tax_amount and (DeskoPOS) tax_breakdown
 * @param {Object} tax - print settings tax block: { profile, mode, singleLabel, components }
 * @returns {Array<{label: string, rate?: number|null, taxable?: number|null, amount: number}>}
 */
export const buildOrderTaxLines = (order, tax) => {
  const total = round2(num(order?.tax_amount));
  const breakdown = (Array.isArray(order?.tax_breakdown) ? order.tax_breakdown : []).filter((t) => num(t.amount) !== 0);
  const covered = round2(breakdown.reduce((sum, t) => sum + num(t.amount), 0));
  // Older servers send only the total
  if (!breakdown.length || Math.abs(covered - total) > 0.01) {
    return buildTaxLines(total, tax);
  }

  const lines = new Map();
  const add = (label, rate, taxable, amount) => {
    const key = `${label}|${rate ?? ''}`;
    const line = lines.get(key) || { label, rate, taxable: null, amount: 0 };
    line.amount = round2(line.amount + amount);
    if (taxable !== null) line.taxable = round2((line.taxable || 0) + taxable);
    lines.set(key, line);
  };
  breakdown.forEach((entry) => {
    const rate = entry.rate === null || entry.rate === undefined || entry.type === 'fixed' ? null : num(entry.rate);
    const taxable = entry.taxable === null || entry.taxable === undefined ? null : num(entry.taxable);
    const amount = round2(num(entry.amount));
    const components = splitsInto(entry, tax);
    if (!components) {
      const name = String(entry.name || '').trim();
      add(!name || /^tax$/i.test(name) ? (tax?.mode === 'single' && tax?.singleLabel) || 'Tax' : name, rate, taxable, amount);
      return;
    }
    let given = 0;
    components.forEach((c, i) => {
      const part = i === components.length - 1 ? round2(amount - given) : round2((amount * num(c.share)) / 100);
      given = round2(given + part);
      add(c.label, rate === null ? null : Math.round(rate * num(c.share) * 10) / 1000, taxable, part);
    });
  });
  return [...lines.values()];
};

/** "CGST 2.5%"; the rate isn't repeated when the tax is already called "VAT 20%" */
export const taxName = ({ label, rate }) => (rate === null || rate === undefined || label.includes('%')
  ? label
  : `${label} ${Number(rate.toFixed(3))}%`);

/** "CGST 2.5% on 680.00" */
export const taxLabel = (line, fmt) => (line.taxable === null || line.taxable === undefined
  ? taxName(line)
  : `${taxName(line)} on ${fmt(line.taxable)}`);

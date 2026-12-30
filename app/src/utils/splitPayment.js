/**
 * One bill paid in parts: some cash, some UPI, two cards…
 * Each row: { key, methodKey, amount, reference, cardType, received }.
 * The last row left empty takes whatever is still to pay.
 */
export const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

const parse = (value) => {
  if (value === '' || value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : NaN;
};

let nextKey = 0;
export const newRow = (methodKey = 'cash') => {
  nextKey += 1;
  return { key: nextKey, methodKey, amount: '', reference: '', cardType: 'credit', received: '' };
};

/**
 * The amount of every row. A single empty row gets the rest of the bill.
 * @returns {{ amounts: Array<number|null>, entered: number, remaining: number }}
 */
export const splitAmounts = (rows, amountDue) => {
  const typed = rows.map((row) => parse(row.amount));
  const entered = round2(typed.reduce((sum, n) => sum + (n || 0), 0));
  const rest = round2(amountDue - entered);
  const empty = typed.filter((n) => n === null).length;
  const amounts = typed.map((n) => (n === null && empty === 1 && rest > 0 ? rest : n));
  const covered = round2(amounts.reduce((sum, n) => sum + (n || 0), 0));
  return { amounts, entered: covered, remaining: round2(amountDue - covered) };
};

/** Cash the guest gets back for a cash row (less a cash tip); null until the cash received is entered */
export const cashBack = (row, amount, cashTip = 0) => {
  const received = parse(row.received);
  if (row.methodKey !== 'cash' || received === null || Number.isNaN(received) || amount === null) return null;
  return round2(received - amount - cashTip);
};

/** A tip given in cash is kept from the first cash payment */
const tipFor = (rows, i, cashTip) => (i === rows.findIndex((r) => r.methodKey === 'cash') ? cashTip : 0);

const looksLikeCardNumber = (value) => /^\d{13,19}$/.test(value.replace(/[\s-]/g, ''));

/**
 * @param {Array} methods - SETTLEMENT_METHODS
 * @returns {{ rows: Array<Object>, total: string|null }} messages per row ({} when fine)
 */
export const validateSplit = (rows, amountDue, methods, { formatPrice = (n) => n.toFixed(2), cashTip = 0 } = {}) => {
  const { amounts, remaining } = splitAmounts(rows, amountDue);
  const messages = rows.map((row, i) => {
    const e = {};
    const amount = amounts[i];
    if (amount === null) e.amount = 'Enter the amount.';
    else if (Number.isNaN(amount) || amount <= 0) e.amount = 'Enter more than 0.';
    else if (round2(amount) !== amount) e.amount = 'Use at most 2 decimals.';
    const method = methods.find((m) => m.key === row.methodKey);
    if (method?.needsReference) {
      const reference = row.reference.trim();
      if (reference.length < 4) e.reference = 'Enter the reference (at least 4 characters).';
      else if (row.methodKey === 'card' && looksLikeCardNumber(reference)) e.reference = 'Enter the approval code, not the card number.';
    }
    if (row.methodKey === 'cash' && row.received !== '') {
      const back = cashBack(row, amount, tipFor(rows, i, cashTip));
      if (back === null) e.received = 'Enter a valid amount.';
      else if (back < 0) e.received = `${formatPrice(-back)} short.`;
    }
    return e;
  });
  let total = null;
  if (Math.abs(remaining) >= 0.005) {
    total = remaining > 0 ? `${formatPrice(remaining)} still to pay.` : `${formatPrice(-remaining)} more than the bill.`;
  }
  return { rows: messages, total };
};

/** The payments for the settle request */
export const toPayments = (rows, amountDue, methods, cashTip = 0) => {
  const { amounts } = splitAmounts(rows, amountDue);
  return rows.map((row, i) => {
    const method = methods.find((m) => m.key === row.methodKey);
    const back = cashBack(row, amounts[i], tipFor(rows, i, cashTip));
    return {
      method,
      amount: amounts[i],
      reference: method.needsReference ? row.reference.trim() : '',
      cardType: row.methodKey === 'card' ? row.cardType : null,
      cash: back === null ? null : { received: Number(row.received), change: Math.max(0, back) },
    };
  });
};

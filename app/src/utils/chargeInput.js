const MAX_CHARGE = 100000;

/** Message for a typed packing or delivery charge, or null when it is fine */
export const chargeError = (text, decimals = 2) => {
  const value = String(text).trim();
  if (value === '') return 'Enter an amount, or 0 for none.';
  if (!/^\d+(\.\d+)?$/.test(value) || Number(value) > MAX_CHARGE) return `Enter a number from 0 to ${MAX_CHARGE}.`;
  if ((value.split('.')[1] || '').length > decimals) return decimals ? `Use at most ${decimals} decimals.` : 'Use whole numbers.';
  return null;
};

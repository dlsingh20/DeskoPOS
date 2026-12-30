/**
 * Bills (tax per rate, packing, delivery, split payments), kitchen rounds and cancel tickets,
 * the Cancellations and tax reports, and cash in and out.
 */
import { buildOrderTaxLines, taxLabel } from './orderTaxes';
import { taxSettingsFromProfile } from './taxProfiles';
import { defaultPrintSettings } from '../services/PrintSettingsService';
import { buildBillModel, buildKotModel, renderBillHtml, renderKotHtml } from './printTemplates';
import { cashBack, newRow, splitAmounts, toPayments, validateSplit } from './splitPayment';
import { SETTLEMENT_METHODS, TIP_METHODS } from '../services/SettlementService';
import settlementService from '../services/SettlementService';
import orderService from '../services/OrderService';
import outstandingService, { matchesOutstanding } from '../services/OutstandingService';
import cashCounterService from '../services/CashCounterService';
import ApiClient from '../services/ApiClient';
import { buildCancelTickets, buildKOTTickets, getKitchenLines, getOrderPlace, hasUnsentItems } from './fineDineUtils';
import { buildShiftReportHtml, movementReason, shiftFigures } from './cashCounterUtils';
import { classifyBill } from './historyUtils';
import { REPORTS } from './reportUtils';
import { guestErrors, toGuestBody } from './guestDetails';
import { chargeError } from './chargeInput';
import { PERMISSIONS, resolveAccess } from './posAccess';

jest.mock('../services/ApiClient', () => ({ __esModule: true, default: { get: jest.fn(), post: jest.fn(), patch: jest.fn(), delete: jest.fn() } }));

beforeEach(() => jest.clearAllMocks());

const IN = taxSettingsFromProfile('IN');
const fmt = (n) => Number(n).toFixed(2);
const tax = (name, rate, taxable, amount, extra = {}) => ({ id: null, name, type: 'percentage', rate, taxable, amount, ...extra });

describe('tax lines', () => {
  test('GST splits into CGST and SGST with the rate and the taxable value; liquor VAT stays on its own', () => {
    const lines = buildOrderTaxLines({
      tax_amount: '234.00',
      tax_breakdown: [tax('GST 5%', '5.000', '680.00', '34.00'), tax('Liquor VAT', '20.000', '1000.00', '200.00')],
    }, IN);
    expect(lines.map((l) => `${taxLabel(l, fmt)} = ${l.amount}`)).toEqual([
      'CGST 2.5% on 680.00 = 17', 'SGST 2.5% on 680.00 = 17', 'Liquor VAT 20% on 1000.00 = 200',
    ]);
  });

  test('an odd paisa goes to the last half, and two GST rates stay apart', () => {
    const lines = buildOrderTaxLines({
      tax_amount: '95.01',
      tax_breakdown: [tax('Tax', '5.000', '100.10', '5.01'), tax('GST 18%', '18.000', '500.00', '90.00')],
    }, IN);
    expect(lines.map((l) => [l.label, l.rate, l.amount])).toEqual([
      ['CGST', 2.5, 2.51], ['SGST', 2.5, 2.5], ['CGST', 9, 45], ['SGST', 9, 45],
    ]);
  });

  test('a rate that is not a GST rate is never called CGST, and named CGST/SGST taxes print as they are', () => {
    expect(buildOrderTaxLines({ tax_amount: '20.00', tax_breakdown: [tax('Tax', '20.000', '100.00', '20.00')] }, IN)
      .map((l) => taxLabel(l, fmt))).toEqual(['Tax 20% on 100.00']);
    expect(buildOrderTaxLines({
      tax_amount: '5.00', tax_breakdown: [tax('CGST', '2.500', '100.00', '2.50'), tax('SGST', '2.500', '100.00', '2.50')],
    }, IN).map((l) => taxLabel(l, fmt))).toEqual(['CGST 2.5% on 100.00', 'SGST 2.5% on 100.00']);
  });

  test('one-line countries use their own tax name; a server without a breakdown prints the total as before', () => {
    const vat = { ...taxSettingsFromProfile('TH'), singleLabel: 'VAT', mode: 'single' };
    expect(buildOrderTaxLines({ tax_amount: '7.00', tax_breakdown: [tax('Tax', '7.000', '100.00', '7.00')] }, vat)
      .map((l) => taxLabel(l, fmt))).toEqual(['VAT 7% on 100.00']);
    expect(buildOrderTaxLines({ tax_amount: '54.01' }, IN)).toEqual([{ label: 'CGST', amount: 27.01 }, { label: 'SGST', amount: 27 }]);
    // A breakdown that does not add up to the bill's tax is not trusted
    expect(buildOrderTaxLines({ tax_amount: '54.00', tax_breakdown: [tax('Tax', '5.000', '100.00', '5.00')] }, IN)).toHaveLength(2);
    expect(buildOrderTaxLines({ tax_amount: '0.00', tax_breakdown: [] }, IN)).toEqual([]);
  });
});

const deliveryOrder = {
  id: 9, order_number: 'ORD-9', restaurant: 1, type: 'delivery', status: 'completed', table_number: null, order_time: '2026-12-30T08:00:00Z',
  customer_name: 'Asha', customer_phone: '9876543210', delivery_address: '12 MG Road\nNear <park>',
  subtotal: '600.00', discount_amount: '0.00', packing_charge: '20.00', delivery_charge: '30.00', service_charge: '0.00', tax_amount: '32.50',
  round_off: '0.50', total_amount: '683.00', tax_breakdown: [tax('Tax', '5.000', '650.00', '32.50')],
  items: [{ id: 1, menu_item_name: 'Thali', quantity: 2, unit_price: '300.00', total_price: '600.00', status: 'served' }], payments: [],
};

describe('printed bill', () => {
  test.each(['thermal80', 'thermal58', 'sheet'])('%s shows packing, delivery, tax rates, rounding and the address', (format) => {
    const html = renderBillHtml(buildBillModel(deliveryOrder, { settings: { ...defaultPrintSettings('IN') }, currency: 'INR' }), format);
    ['Packing charge', 'Delivery charge', 'CGST 2.5% on ', 'SGST 2.5% on ', 'Round off', '12 MG Road<br>Near &lt;park&gt;'].forEach((text) => expect(html).toContain(text));
    expect(html).not.toContain('Service charge');
  });
});

describe('cash on the bill', () => {
  const pay = (payments) => buildBillModel({ order_number: '1', items: [], subtotal: '300.00', total_amount: '300.00', payments: payments.map((p) => ({ status: 'completed', method: 'cash', ...p })) }, { settings: defaultPrintSettings('IN') });

  test('two cash payments add up', () => {
    const model = pay([{ amount: '200.00', amount_received: '500.00', change_returned: '300.00' }, { amount: '100.00', amount_received: '100.00', change_returned: '0.00' }]);
    expect(model.cash).toEqual({ received: 600, change: 300 });
  });

  test('a cash tip kept from the change is printed, so the figures add up', () => {
    const model = pay([{ amount: '300.00', amount_received: '500.00', change_returned: '150.00' }]);
    expect(model.cash).toEqual({ received: 500, change: 150, tip: 50 });
    expect(renderBillHtml(model, 'thermal80')).toMatch(/Tip[\s\S]*50\.00[\s\S]*Cash received[\s\S]*500\.00[\s\S]*Change returned[\s\S]*150\.00/);
  });
});

describe('split payment', () => {
  const upi = { ...newRow('upi'), reference: '4231' };

  test('the empty row takes the rest of the bill', () => {
    const rows = [{ ...newRow('cash'), amount: '300' }, upi];
    expect(splitAmounts(rows, 683)).toEqual({ amounts: [300, 383], entered: 683, remaining: 0 });
    expect(validateSplit(rows, 683, TIP_METHODS)).toEqual({ rows: [{}, {}], total: null });
    expect(toPayments(rows, 683, TIP_METHODS).map((p) => [p.method.key, p.amount, p.reference, p.cash])).toEqual([
      ['cash', 300, '', null], ['upi', 383, '4231', null],
    ]);
  });

  test('messages: too much, too little, missing reference, card number, short cash', () => {
    const rows = [{ ...newRow('cash'), amount: '300', received: '200' }, { ...newRow('card'), amount: '500', reference: '4111 1111 1111 1111' }, { ...newRow('upi'), amount: '-1' }];
    const result = validateSplit(rows, 683, TIP_METHODS);
    expect(result.rows[0].received).toBe('100.00 short.');
    expect(result.rows[1].reference).toMatch(/not the card number/);
    expect(result.rows[2]).toMatchObject({ amount: 'Enter more than 0.', reference: expect.any(String) });
    expect(result.total).toBe('116.00 more than the bill.');
    expect(validateSplit([{ ...newRow('cash'), amount: '100' }, { ...upi, amount: '100' }], 683, TIP_METHODS).total).toBe('483.00 still to pay.');
    expect(validateSplit([newRow('cash'), upi], 683, TIP_METHODS).rows[0].amount).toBe('Enter the amount.');
  });

  test('change is per cash row, and a cash tip is kept from the first one', () => {
    const rows = [{ ...newRow('cash'), amount: '300', received: '500' }, upi];
    expect(cashBack(rows[0], 300)).toBe(200);
    expect(toPayments(rows, 683, TIP_METHODS, 50)[0].cash).toEqual({ received: 500, change: 150 });
    expect(validateSplit([{ ...rows[0], received: '320' }, upi], 683, TIP_METHODS, { cashTip: 50 }).rows[0].received).toBe('30.00 short.');
  });

  test('settle sends every part', async () => {
    ApiClient.post.mockResolvedValue({ data: { order: { id: 9, status: 'completed' }, payments: [], tip: null } });
    ApiClient.get.mockResolvedValue({ data: deliveryOrder });
    const rows = [{ ...newRow('cash'), amount: '300', received: '500' }, { ...newRow('card'), cardType: 'debit', reference: ' 004512 ' }];
    await settlementService.settle({
      orderId: 9, expectedAmountDue: 683, method: SETTLEMENT_METHODS[0], reference: '', cardType: 'credit', guest: null,
      customer: { name: '', phone: '' }, notes: 'Paid in parts', parts: toPayments(rows, 683, TIP_METHODS), idempotencyKey: 'k1',
    });
    const [url, body] = ApiClient.post.mock.calls[0];
    expect(url).toBe('/api/pos/api/orders/9/settle/');
    expect(body.payments).toEqual([
      { method: 'cash', amount: '300.00', reference: '', channel: null, card_type: null, amount_received: '500.00', change_returned: '200.00' },
      { method: 'debit_card', amount: '383.00', reference: '004512', channel: null, card_type: 'debit', amount_received: null, change_returned: null },
    ]);
  });
});

describe('kitchen', () => {
  const line = (id, name, quantity, kot, sentAt, extra = {}) => ({
    id, menu_item_name: name, quantity, voided_quantity: 0, status: 'pending', kot_number: kot, kot_sent_at: sentAt, table_number: '4', ...extra,
  });
  const T1 = '2026-12-30T08:00:00Z';
  const T2 = '2026-12-30T08:25:00Z';
  const base = { id: 1, order_number: 'ORD-1', restaurant: 1, type: 'dine_in', status: 'confirmed', table_number: '4', created_at: T1 };

  test('the first round is not marked; the second one is, and starts its own clock', () => {
    const first = { ...base, items: [line(1, 'Soup', 2, 11, T1), line(2, 'Naan', 4, 11, T1)] };
    expect(getKitchenLines(first)).toMatchObject({ newSince: null, lines: [{ isNew: false }, { isNew: false }] });
    const second = { ...base, items: [line(3, 'Dal', 1, 15, T2), ...first.items] };
    const { lines, newSince } = getKitchenLines(second);
    expect(lines.map((l) => [l.item.menu_item_name, l.isNew])).toEqual([['Soup', false], ['Naan', false], ['Dal', true]]);
    expect(newSince).toBe(T2);
  });

  test('a merged bill sending one KOT per table at once is one round', () => {
    const order = { ...base, items: [line(1, 'Soup', 1, 11, T1), line(2, 'Naan', 1, 12, '2026-12-30T08:00:01Z', { table_number: '5' })] };
    expect(getKitchenLines(order).lines.some((l) => l.isNew)).toBe(false);
  });

  test('a dish taken off after sending is shown as cancelled; one removed before sending is not shown', () => {
    const order = { ...base, items: [line(1, 'Soup', 0, 11, T1, { voided_quantity: 2, status: 'cancelled' }), line(2, 'Naan', 0, null, null, { status: 'cancelled' }), line(3, 'Dal', 1, 11, T1)] };
    expect(getKitchenLines(order).lines.map((l) => [l.item.menu_item_name, l.quantity, l.isCancelled])).toEqual([['Dal', 1, false], ['Soup', 2, true]]);
  });

  test('a first KOT is not "NEW ITEMS", a later one is, and both carry the number', () => {
    const items = [line(1, 'Soup', 2, 11, T1)];
    expect(buildKOTTickets({ ...base, items }, items)[0]).toMatchObject({ isAddition: false, kotNumber: 11 });
    const later = [line(3, 'Dal', 1, 15, T2)];
    expect(buildKOTTickets({ ...base, items: [...items, ...later] }, later)[0]).toMatchObject({ isAddition: true, kotNumber: 15 });
    expect(hasUnsentItems({ ...base, items: [line(4, 'Rice', 1, null, null)] })).toBe(true);
    expect(hasUnsentItems({ ...base, items })).toBe(false);
  });

  test('the first round of two merged tables is not "NEW ITEMS" on either ticket', () => {
    const items = [line(1, 'Soup', 1, 11, T1), line(2, 'Naan', 1, 12, T1, { table_number: '5' })];
    expect(buildKOTTickets({ ...base, items }, items).map((t) => t.isAddition)).toEqual([false, false]);
    const later = [line(3, 'Dal', 1, 15, T2), line(4, 'Rice', 1, 16, T2, { table_number: '5' })];
    expect(buildKOTTickets({ ...base, items: [...items, ...later] }, later).map((t) => t.isAddition)).toEqual([true, true]);
  });

  test('cancel ticket: only dishes on a KOT, one ticket per table, with the reason', () => {
    const order = { ...base, items: [line(1, 'Soup', 2, 11, T1), line(2, 'Naan', 4, 12, T1, { table_number: '5' }), line(3, 'Dal', 1, null, null)] };
    const tickets = buildCancelTickets(order, order.items.map((item) => ({ item, quantity: 1 })), 'Guest left');
    expect(tickets.map((t) => [t.tableNumber, t.kotNumber, t.items.length, t.cancelled, t.isAddition])).toEqual([['4', 11, 1, true, false], ['5', 12, 1, true, false]]);
    const html = renderKotHtml(buildKotModel(tickets[0], { settings: defaultPrintSettings('IN') }), 'thermal80');
    expect(html).toContain('CANCELLED');
    expect(html).toContain('KOT #11 - DO NOT MAKE');
    expect(html).toContain('Reason: Guest left');
    expect(buildCancelTickets(order, [{ item: order.items[2], quantity: 1 }])).toEqual([]);
  });

  test('delivery tickets say DELIVERY', () => {
    expect(buildKOTTickets({ ...base, table_number: null, type: 'delivery', items: [line(1, 'Soup', 1, 3, T1, { table_number: null })] })[0].tableNumber).toBe('DELIVERY');
    expect([getOrderPlace({ type: 'delivery' }), getOrderPlace({ type: 'takeaway' }), getOrderPlace(base)]).toEqual(['Delivery', 'Takeaway', 'Table 4']);
  });
});

describe('reports', () => {
  const ctx = { timeZone: 'Asia/Kolkata', staffName: String, itemCategory: () => '', taxSettings: IN, describePayments: () => '', filters: {} };
  const report = (key, orders) => REPORTS.find((r) => r.key === key).compute(orders.map(classifyBill), ctx);
  const bar = {
    ...deliveryOrder, id: 10, type: 'dine_in', table_number: '2', packing_charge: '0.00', delivery_charge: '0.00', service_charge: '100.00', round_off: '0.00',
    subtotal: '1680.00', tax_amount: '234.00', total_amount: '2014.00',
    tax_breakdown: [tax('GST 5%', '5.000', '680.00', '34.00'), tax('Liquor VAT', '20.000', '1000.00', '200.00')],
    items: [
      { id: 5, menu_item_name: 'Soup', quantity: 0, voided_quantity: 2, unit_price: '150.00', total_price: '0.00', status: 'cancelled',
        voids: [{ id: 1, quantity: 2, amount: '300.00', reason: 'Not available', voided_by: { id: 3, name: 'Ravi' }, approved_by: { id: 4, name: 'Meena' }, voided_at: '2026-12-30T08:10:00Z' }] },
      { id: 6, menu_item_name: 'Beer', quantity: 4, voided_quantity: 0, voids: [], unit_price: '250.00', total_price: '1000.00', status: 'served' },
    ],
  };

  test('Cancellations: who took the dish off, who approved it, when and why, listed once', () => {
    const { rows } = report('cancellations', [bar]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'Item voided', detail: 'Soup', qty: 2, value: 300, by: 'Ravi', approvedBy: 'Meena', note: 'Not available', orderTime: '2026-12-30T08:10:00Z' });
  });

  test('a cancelled order shows its reason and approver', () => {
    const { rows } = report('cancellations', [{ ...bar, status: 'cancelled', items: [{ id: 7, menu_item_name: 'Naan', quantity: 2, unit_price: '60.00', total_price: '120.00', status: 'cancelled' }], cancel_reason: 'Guest left', cancelled_by: { name: 'Ravi' }, cancel_approved_by: { name: 'Meena' }, cancelled_at: '2026-12-30T09:00:00Z' }]);
    expect(rows).toEqual([expect.objectContaining({ kind: 'Bill cancelled', by: 'Ravi', approvedBy: 'Meena', note: 'Guest left', orderTime: '2026-12-30T09:00:00Z' }),
      expect.objectContaining({ kind: 'Item cancelled', detail: 'Naan', by: 'Ravi', approvedBy: 'Meena', note: 'Guest left', excluded: true })]);
  });

  test('tax summary keeps liquor VAT apart from GST; Tax by rate has the taxable values', () => {
    const summary = report('tax', [bar, deliveryOrder]);
    expect(summary.columns.map((c) => c.label)).toEqual(['Date', 'Bills', 'Value before tax', 'CGST 2.5%', 'SGST 2.5%', 'Liquor VAT 20%', 'Total tax', 'Bill total']);
    expect(summary.rows[0]).toMatchObject({ bills: 2, 'tax_CGST 2.5%': 33.25, 'tax_Liquor VAT 20%': 200, tax: 266.5, total: 2697, taxable: 2430 });
    expect(report('taxrate', [bar, deliveryOrder]).rows.map((r) => [r.tax, r.rate, r.bills, r.taxable, r.amount])).toEqual([
      ['CGST', 2.5, 2, 1330, 33.25], ['Liquor VAT', 20, 1, 1000, 200], ['SGST', 2.5, 2, 1330, 33.25],
    ]);
  });

  test('sales summary lists packing and delivery next to the service charge', () => {
    const rows = report('summary', [bar, deliveryOrder]).rows;
    const value = (metric) => rows.find((r) => r.metric === metric)?.value;
    expect([value('Service charge'), value('Packing charge'), value('Delivery charge')]).toEqual([100, 20, 30]);
  });
});

describe('cash in and out', () => {
  const shift = {
    status: 'closed', opened_at: '2026-12-30T04:00:00Z', closed_at: '2026-12-30T17:00:00Z', opening_balance: '1000.00', cash_payments: '300.00', physical_count: '5150.00', calculated_closing: '5250.00', variance: '-100.00',
    notes: 'Float from the safe', close_notes: 'Change given twice',
    totals: { expected_cash: '5250.00', cash_in: '500.00', cash_out: '300.00', cash_tips: '50.00', by_method: [{ payment_method: 'cash', total: '4000.00', count: 3 }] },
    movements: [{ id: 1, type: 'out', amount: '300.00', reason: 'supplier', note: 'Vegetables', created_by: { name: 'Ravi' } }, { id: 2, type: 'in', amount: '500.00', reason: 'float_top_up', note: '' }],
  };

  test('the shift report has cash put in, tips, each movement and both notes', () => {
    expect(shiftFigures(shift)).toMatchObject({ opening: 1000, received: 4000, cashIn: 500, cashTips: 50, paidOut: 300, expected: 5250 });
    const html = buildShiftReportHtml({ shift, kind: 'Z', counterName: 'Main', formatPrice: fmt, formatTime: String });
    ['Cash put in', 'Cash tips', 'Paid a supplier (Vegetables)', 'Ravi', '-300.00', '+500.00', 'Opening note: Float from the safe', 'Closing note: Change given twice'].forEach((text) => expect(html).toContain(text));
    expect(movementReason({ reason: 'safe_drop' })).toBe('Moved to the safe or bank');
  });

  test('a shift with no cash bill yet: the lines still add up to the expected cash', () => {
    const f = shiftFigures({
      status: 'open', opening_balance: '1000.00', cash_payments: '200.00',
      totals: { expected_cash: '1350.00', cash_in: '500.00', cash_out: '200.00', cash_tips: '50.00', by_method: [{ payment_method: 'mobile_payment', total: '263.00', count: 1 }] },
    });
    expect(f).toMatchObject({ received: 0, cashIn: 500, cashTips: 50, paidOut: 200, expected: 1350 });
    expect(f.opening + f.received + f.cashTips + f.cashIn - f.paidOut).toBe(f.expected);
  });

  test('saving one sends the approval', async () => {
    ApiClient.post.mockResolvedValue({ data: { id: 3 } });
    await cashCounterService.addMovement(7, { type: 'out', amount: '300.00', reason: 'supplier', note: ' Vegetables ', approvalId: 12 });
    expect(ApiClient.post).toHaveBeenCalledWith('/api/accounting/cash-register/7/movements/', { type: 'out', amount: '300.00', reason: 'supplier', note: 'Vegetables', approval_id: 12 });
  });

  test('managers keep the cancel and cash permissions the server sends', () => {
    const access = resolveAccess({ role: 'manager', pos_access: { role: 'manager', permissions: PERMISSIONS.map((p) => p.key) } });
    expect(access.permissions.has('order.cancel')).toBe(true);
    expect(access.permissions.has('cash.movement')).toBe(true);
    const cashier = resolveAccess({ role: 'front_desk_agent', pos_access: { role: 'cashier', permissions: ['bill.settle'] } });
    expect(cashier.permissions.has('order.cancel')).toBe(false);
  });
});

describe('outstanding bills', () => {
  test('search works when phone or room is missing', () => {
    const row = { customer_name: 'Asha', order_number: 'ORD-9', customer_phone: null, room_number: null };
    expect(matchesOutstanding(row, 'ash')).toBe(true);
    expect(matchesOutstanding(row, '555')).toBe(false);
    expect(matchesOutstanding(row, '  ')).toBe(true);
  });

  test('loads every page of unpaid bills', async () => {
    ApiClient.get.mockImplementation(async (url) => {
      const params = new URLSearchParams(url.split('?')[1]);
      if (params.get('resolved') === 'true') return { data: { results: [{ id: 99 }, { id: 1 }], next: 'more' } };
      return { data: { results: [{ id: Number(params.get('page')) }], next: params.get('page') === '3' ? null : 'more' } };
    });
    expect((await outstandingService.list()).map((r) => r.id)).toEqual([1, 2, 3, 99]);
  });
});

describe('order screens', () => {
  test('a delivery needs a phone number and an address', () => {
    expect(guestErrors({ name: '', phone: '', address: ' ' }, true)).toEqual({ phone: 'Enter the phone number.', address: 'Enter the delivery address.' });
    expect(guestErrors({ name: '', phone: '', address: '' }, false)).toEqual({});
    expect(guestErrors({ name: '', phone: 'abc', address: '' }, false)).toEqual({ phone: 'Enter a valid phone number.' });
    expect(toGuestBody({ name: ' Asha ', phone: '9876543210', address: ' 12 MG Road ' }, true)).toEqual({ customer_name: 'Asha', customer_phone: '9876543210', delivery_address: '12 MG Road' });
  });

  test('packing and delivery charge input', () => {
    expect([chargeError('0'), chargeError('12.50'), chargeError(''), chargeError('1.234'), chargeError('200000'), chargeError('1.5', 0)].map(Boolean)).toEqual([false, false, true, true, true, true]);
  });

  test('service charge, charges and QR reject calls', async () => {
    ['post', 'patch', 'delete'].forEach((verb) => ApiClient[verb].mockResolvedValue({ data: { id: 1 } }));
    await orderService.setServiceCharge(1, false);
    await orderService.setServiceCharge(1, true);
    await orderService.updateCharges(1, { packing_charge: '20' });
    await orderService.rejectQrItems(1, [5, 6]);
    expect(ApiClient.delete.mock.calls[0][0]).toBe('/api/pos/api/orders/1/service_charge/');
    expect(ApiClient.patch).toHaveBeenCalledWith('/api/pos/api/orders/1/charges/', { packing_charge: '20' });
    expect(ApiClient.post.mock.calls).toEqual([['/api/pos/api/orders/1/service_charge/', {}], ['/api/pos/api/orders/1/reject_qr/', { item_ids: [5, 6] }]]);
  });
});

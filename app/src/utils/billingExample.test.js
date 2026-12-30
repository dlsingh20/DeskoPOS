import { exampleBill, typicalTaxes } from './billingExample';

describe('exampleBill', () => {
  it('Method 1: price without tax, service charge added and taxed', () => {
    expect(exampleBill({ price: 100, taxRate: 7, serviceRate: 10, pricesIncludeTax: false }))
      .toEqual({ base: 100, service: 10, tax: 7.7, total: 117.7 });
  });

  it('Method 2: price including tax, service charge on the price before tax', () => {
    expect(exampleBill({ price: 107, taxRate: 7, serviceRate: 10, pricesIncludeTax: true }))
      .toEqual({ base: 100, service: 10, tax: 7.7, total: 117.7 });
  });

  it('Method 3: price including tax, no service charge', () => {
    expect(exampleBill({ price: 107, taxRate: 7, serviceRate: 0, pricesIncludeTax: true }))
      .toEqual({ base: 100, service: 0, tax: 7, total: 107 });
  });

  it('service charge without tax on it', () => {
    expect(exampleBill({ price: 100, taxRate: 5, serviceRate: 10, serviceTaxed: false, pricesIncludeTax: false }))
      .toEqual({ base: 100, service: 10, tax: 5, total: 115 });
  });
});

test('the example uses the taxes most categories have, not every tax added up', () => {
  const taxes = [{ id: 1, type: 'percentage', rate: '2.5' }, { id: 2, type: 'percentage', rate: '2.5' }, { id: 3, type: 'percentage', rate: '20' }, { id: 4, type: 'fixed' }];
  const ids = (categories) => typicalTaxes(taxes, categories).map((t) => t.id);
  expect(ids([{ tax_ids: [3] }, { tax_ids: [1, 2] }, { tax_ids: [2, 1, 4] }, { tax_ids: [] }])).toEqual([1, 2]);
  expect(ids([{ tax_ids: [3] }, { tax_ids: [1, 2] }])).toEqual([1, 2]);
  expect(ids([])).toEqual([1, 2, 3]);
});

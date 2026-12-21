import React from 'react';
import { ChakraProvider } from '@chakra-ui/react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import RestaurantsCard from '../components/RestaurantsCard';

const json = (status, body) => Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) });
const COUNTS = { orders: 42, open_orders: 1, invoices: 38, kots: 50, payments: 38, refunds: 1, credit_pay: 0, shifts: 3, open_shifts: 1 };
const EMPTY = Object.fromEntries(Object.keys(COUNTS).map((k) => [k, 0]));
const OUTLET = {
  id: 7, name: 'Spice Garden', went_live_at: null, counts: COUNTS, first_order_date: '2026-12-01', last_order_date: '2026-12-03', backups: [],
};
const PATH = '/api/platform/tenants/101/outlets/';

let calls;
const mock = (outlets, post) => {
  calls = [];
  global.fetch = vi.fn((url, init = {}) => {
    const path = new URL(url).pathname;
    if (init.method === 'POST') {
      calls.push({ path, body: JSON.parse(init.body) });
      return post();
    }
    return json(200, typeof outlets === 'function' ? outlets() : outlets);
  });
};
const show = (manage = true) => render(
  <ChakraProvider><RestaurantsCard tenant={{ id: 101, name: 'Spice' }} manage={manage} /></ChakraProvider>,
);

beforeEach(() => { calls = []; });

describe('restaurants card', () => {
  it('shows what goes, needs the name, and sends the numbers seen', async () => {
    mock([OUTLET], () => json(200, { ...OUTLET, counts: EMPTY, backups: [{ id: 1, created_at: '2026-12-21T10:00:00Z', counts: COUNTS }] }));
    show();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Clear test data' }));
    expect(await screen.findByText('42 orders')).toBeInTheDocument();
    expect(screen.getByText('1 refund')).toBeInTheDocument();
    expect(screen.queryByText(/Credit Pay bill/)).not.toBeInTheDocument();
    const confirm = screen.getAllByRole('button', { name: 'Clear test data' }).at(-1);
    await user.type(screen.getByLabelText(/type the restaurant name/i), 'Spice');
    expect(confirm).toBeDisabled();
    await user.type(screen.getByLabelText(/type the restaurant name/i), ' garden');
    await user.click(confirm);
    expect(await screen.findByText(/42 test orders cleared/)).toBeInTheDocument();
    expect(calls).toEqual([{ path: `${PATH}7/clear-test-data/`, body: { confirm_name: 'Spice garden', expected: COUNTS } }]);
  });

  it('reloads the numbers when an order came in meanwhile', async () => {
    let orders = 42;
    mock(() => [{ ...OUTLET, counts: { ...COUNTS, orders } }], () => {
      orders = 43;
      return json(409, { code: 'data_changed', detail: 'Something changed since you looked.' });
    });
    show();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Clear test data' }));
    await user.type(await screen.findByLabelText(/type the restaurant name/i), 'Spice Garden');
    await user.click(screen.getAllByRole('button', { name: 'Clear test data' }).at(-1));
    expect(await screen.findByText('Something changed since you looked.')).toBeInTheDocument();
    expect(await screen.findByText('43 orders')).toBeInTheDocument();
    expect(screen.getByLabelText(/type the restaurant name/i)).toHaveValue('');
  });

  it('marks a restaurant live and then offers no clearing', async () => {
    mock([{ ...OUTLET, counts: EMPTY }], () => json(200, { ...OUTLET, counts: EMPTY, went_live_at: '2026-12-21T10:00:00Z' }));
    show();
    const user = userEvent.setup();
    expect(await screen.findByRole('button', { name: 'Clear test data' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Mark as live' }));
    await user.type(await screen.findByLabelText(/type the restaurant name/i), 'Spice Garden');
    await user.click(screen.getAllByRole('button', { name: 'Mark as live' }).at(-1));
    expect(await screen.findByText('Live')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Clear test data' })).not.toBeInTheDocument());
    expect(calls[0].path).toBe(`${PATH}7/go-live/`);
  });

  it('support staff only look', async () => {
    mock([OUTLET]);
    show(false);
    expect(await screen.findByText('Not live')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});

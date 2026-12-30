/** Bills to be paid later (Credit Pay): every one still open, and the latest that were collected. */
import ApiClient from './ApiClient';

const BASE = '/api/pos/api/outstanding-orders';
const PAGE_SIZE = 200;
const MAX_PAGES = 25;
export const COLLECTED_LIMIT = PAGE_SIZE;

const loadPages = async (params, maxPages) => {
  const rows = [];
  for (let page = 1; page <= maxPages; page += 1) {
    const { data } = await ApiClient.get(`${BASE}/?${new URLSearchParams({ ...params, page_size: PAGE_SIZE, page })}`);
    rows.push(...(data.results || data || []));
    if (Array.isArray(data) || !data.next) break;
  }
  return rows;
};

class OutstandingService {
  async stats() {
    return (await ApiClient.get(`${BASE}/dashboard_stats/`)).data;
  }

  /** Every unpaid bill, then the latest collected ones */
  async list() {
    const [open, collected] = await Promise.all([
      loadPages({ resolved: 'false' }, MAX_PAGES),
      loadPages({ resolved: 'true' }, 1),
    ]);
    const seen = new Set(open.map((row) => row.id));
    return [...open, ...collected.filter((row) => !seen.has(row.id))];
  }
}

export const matchesOutstanding = (row, query) => {
  const wanted = String(query || '').trim().toLowerCase();
  if (!wanted) return true;
  return [row.customer_name, row.order_number, row.customer_phone, row.room_number]
    .some((value) => String(value ?? '').toLowerCase().includes(wanted));
};

const outstandingService = new OutstandingService();
export default outstandingService;

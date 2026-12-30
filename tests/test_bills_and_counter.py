"""Taxes on the bill, bill numbers, service and other charges, QR orders turned down, unpaid bills."""
from decimal import Decimal
from types import SimpleNamespace

import pytest

from orders.models import Order, OrderEvent, OrderItemTax
from orders.pricing import calculate
from outlets.models import TenantSettings
from payments.services import format_number, outlet_prefixes

from .conftest import sign_in
from .test_guest_ordering import order as guest_order
from .test_orders import POS, VAT, approve, cashier, place, shop, table_status  # noqa: F401  (fixtures)
from .test_payments import cash, open_counter, settle, staff  # noqa: F401  (staff is a fixture)

D = Decimal
GST = [{'key': 1, 'name': 'CGST', 'type': 'percentage', 'rate': '2.5', 'amount': None, 'fixed_basis': None},
       {'key': 2, 'name': 'SGST', 'type': 'percentage', 'rate': '2.5', 'amount': None, 'fixed_basis': None}]


def line(price, quantity=1, taxes=GST):
    return {'unit_price': price, 'quantity': quantity, 'taxes': taxes}


# ---- What each tax was charged on ----

def test_the_taxable_value_adds_up_to_the_bill():
    # Prices before tax: the food after the discount, with the service charge when it is taxed
    results, totals = calculate([line('100')], decimals=2, discount_amount=D('10'), service_charge_rate=D('10'))
    assert results[0]['taxable_amounts'] == [D('99.00')] * 2 and totals['service_charge'] == D('9.00')
    results, totals = calculate([line('100')], decimals=2, discount_amount=D('10'), service_charge_rate=D('10'),
                                service_charge_taxed=False)
    assert results[0]['taxable_amounts'] == [D('90.00')] * 2
    assert (totals['service_charge'], totals['tax_amount'], totals['total_amount']) == (D('9.00'), D('4.50'), D('103.50'))
    # Prices including tax: taxable value + tax is exactly the menu price
    results, totals = calculate([line('99')], decimals=2, prices_include_tax=True)
    assert results[0]['taxable_amounts'][0] + results[0]['tax_amount'] == D('99.00') == totals['total_amount']


def test_untaxed_service_charge_with_prices_including_tax():
    _, totals = calculate([line('107', taxes=VAT)], decimals=2, prices_include_tax=True,
                          service_charge_rate=D('10'), service_charge_taxed=False)
    assert (totals['service_charge'], totals['tax_amount'], totals['total_amount']) == (D('10.00'), D('7.00'), D('117.00'))


def test_packing_and_delivery_carry_the_foods_tax():
    liquor = [{'key': 3, 'name': 'VAT', 'type': 'percentage', 'rate': '20', 'amount': None, 'fixed_basis': None}]
    results, totals = calculate([line('300'), line('100', taxes=liquor)], decimals=2, charges=D('40'),
                                service_charge_rate=D('10'), service_charge_taxed=False)
    # 40 is spread 30 / 10; no service charge on it
    assert [r['taxable_amounts'][0] for r in results] == [D('330.00'), D('110.00')]
    assert (totals['service_charge'], totals['tax_amount'], totals['total_amount']) == (D('40.00'), D('38.50'), D('518.50'))
    # Prices including tax: the charge includes its tax too
    _, totals = calculate([line('105')], decimals=2, prices_include_tax=True, charges=D('21'))
    assert (totals['tax_amount'], totals['total_amount']) == (D('6.00'), D('126.00'))
    # A bill discounted to nothing still pays for the packing; an empty one doesn't
    _, totals = calculate([line('100')], decimals=2, discount_amount=D('100'), charges=D('20'))
    assert (totals['tax_amount'], totals['total_amount']) == (D('1.00'), D('21.00'))
    _, totals = calculate([line('100', 0)], decimals=2, charges=D('20'))
    assert totals['total_amount'] == D('0')


def test_the_bill_shows_the_rate_and_taxable_value_of_each_tax(shop):  # noqa: F811
    api, outlet, table, paneer, naan = shop
    vat = api.post(f'{POS}/taxes/', {'name': 'VAT', 'type': 'percentage', 'rate': '20'}, format='json').data
    bar = api.post(f'{POS}/menu-categories/', {'name': 'Bar', 'restaurant': outlet['id'], 'tax_ids': [vat['id']]},
                   format='json').data
    beer = api.post(f'{POS}/menu-items/', {'name': 'Beer', 'category': bar['id'], 'price': '300'}, format='json').data
    order = place(api, outlet, table, (paneer, 2, ''), (beer, 1, ''))
    lines = [(t['name'], t['rate'], t['taxable'], t['amount']) for t in order['tax_breakdown']]
    assert lines == [('CGST', '2.500', '500.00', '12.50'), ('SGST', '2.500', '500.00', '12.50'),
                     ('VAT', '20.000', '300.00', '60.00')]

    # A bill from before the taxable value was kept: worked out from its lines
    OrderItemTax.objects.update(taxable_amount=None)
    again = api.get(f"{POS}/orders/{order['id']}/").data['tax_breakdown']
    assert [(t['name'], t['taxable']) for t in again] == [('CGST', '500.00'), ('SGST', '500.00'), ('VAT', '300.00')]


# ---- Bill numbers ----

def test_bill_numbers_fit_in_16_characters_in_india():
    main, second = SimpleNamespace(id=1, code='MAIN'), SimpleNamespace(id=2, code='O2')
    default, typed = '{outlet}/{fy}/{seq:06}', 'SPICEGARDEN/{fy}/{seq:06}'

    def number(kind, fmt, outlet, seq, ids=(1, 2), longest=16):
        return format_number(kind, fmt, outlet, list(ids), '26-27', seq, longest)

    assert number('invoice', default, main, 124) == 'MAIN/2627/000124'
    assert number('invoice', default, second, 124) == 'O2/26-27/000124'
    assert number('credit_note', default, main, 4) == 'CNMAIN/2627/0004'
    assert number('credit_note', default, second, 4) == 'CNO2/2627/000004'
    # A prefix typed by the client: the second restaurant gets its own
    assert number('invoice', 'SG/{fy}/{seq:06}', main, 7) == 'SG/26-27/000007'
    assert number('invoice', 'SG/{fy}/{seq:06}', second, 7) == 'SG2/26-27/000007'
    assert number('invoice', typed, main, 7) == 'SPIC/2627/000007'
    assert number('invoice', typed, second, 7) == 'SPI2/2627/000007'
    # Other countries keep the format as it is, still without repeating a number
    assert number('invoice', default, main, 124, longest=None) == 'MAIN/26-27/000124'
    assert number('credit_note', typed, second, 4, longest=None) == 'CN/SPICEGARDEN2/26-27/000004'
    for kind in ('invoice', 'credit_note'):
        for fmt in (default, typed, 'SG/{fy}/{seq:06}'):
            numbers = {number(kind, fmt, o, seq) for o in (main, second) for seq in (1, 999, 9999, 99999)}
            assert len(numbers) == 8 and all(len(n) <= 16 for n in numbers), numbers


def test_prefixes_never_repeat():
    prefixes = outlet_prefixes('SG', range(1, 13), longest=4)
    assert (prefixes[1], prefixes[2], prefixes[12]) == ('SG', 'SG2', 'SG12')
    many = outlet_prefixes('AB12', range(1, 40), longest=4)
    assert len(set(many.values())) == 39 and max(map(len, many.values())) <= 4


def test_two_restaurants_with_one_prefix_print_different_numbers(shop):  # noqa: F811
    api, outlet, table, paneer, _ = shop
    TenantSettings.objects.update(invoice_format='SG/{fy}/{seq:06}')
    other = api.post(f'{POS}/restaurants/', {'name': 'Spice Garden Mall'}, format='json')
    assert other.status_code == 201, other.data
    drinks = api.post(f'{POS}/menu-categories/', {'name': 'Drinks', 'restaurant': other.data['id'], 'tax_ids': []},
                      format='json').data
    cola = api.post(f'{POS}/menu-items/', {'name': 'Cola', 'category': drinks['id'], 'price': '50'}, format='json').data
    numbers = []
    for where, item, due in ((outlet, paneer, '263.00'), (other.data, cola, '50.00')):
        order = place(api, where, None, (item, 1, ''))
        r = settle(api, order, [cash(due)])
        assert r.status_code == 200, r.data
        numbers.append(r.data['order']['invoice_number'])
    assert numbers[0].startswith('SG/') and numbers[1].startswith('SG2/') and numbers[0][-6:] == numbers[1][-6:] == '000001'

    # Before the restaurants had their own prefixes the second one also used SG/…: those numbers are skipped
    Order.objects.filter(outlet_id=other.data['id']).update(invoice_number=numbers[0][:-1] + '2')
    order = place(api, outlet, None, (paneer, 1, ''))
    assert settle(api, order, [cash('263.00')]).data['order']['invoice_number'] == numbers[0][:-1] + '3'


def test_a_shared_prefix_goes_past_thousands_of_bills_in_one_step(shop, django_assert_max_num_queries):  # noqa: F811
    api, outlet, table, paneer, _ = shop
    TenantSettings.objects.update(invoice_format='SG/{fy}/{seq:06}')
    other = api.post(f'{POS}/restaurants/', {'name': 'Spice Garden Mall'}, format='json').data
    first = settle(api, place(api, outlet, None, (paneer, 1, '')), [cash('263.00')]).data['order']['invoice_number']
    head, day = first[:-6], Order.objects.get(invoice_number=first).business_date
    Order.objects.bulk_create([Order(
        outlet_id=other['id'], tenant_id=Order.objects.first().tenant_id, business_date=day, order_number=f'OLD{n}',
        type='takeaway', status='completed', invoice_number=f'{head}{n:06}') for n in range(2, 3001)])
    order = place(api, outlet, None, (paneer, 1, ''))
    with django_assert_max_num_queries(80):
        r = settle(api, order, [cash('263.00')])
    assert r.data['order']['invoice_number'] == f'{head}003001'
    order = place(api, outlet, None, (paneer, 1, ''))
    assert settle(api, order, [cash('263.00')]).data['order']['invoice_number'] == f'{head}003002'


# ---- Service charge ----

def test_the_service_charge_comes_off_one_bill(shop, cashier):  # noqa: F811
    api, outlet, table, paneer, _ = shop
    assert api.get(f'{POS}/settings/').data['service_charge_taxed'] is False  # India
    api.patch(f'{POS}/settings/', {'service_charge_rate': '10', 'service_charge_taxed': True}, format='json')
    order = place(api, outlet, table, (paneer, 2, ''))
    assert (order['service_charge'], order['tax_amount'], order['service_charge_removed']) == ('50.00', '27.50', False)

    url = f"{POS}/orders/{order['id']}/service_charge/"
    r = cashier.delete(url)  # the guest's choice: no manager needed
    assert r.status_code == 200, r.data
    assert (r.data['service_charge'], r.data['tax_amount'], r.data['total_amount']) == ('0.00', '25.00', '525.00')
    assert r.data['service_charge_removed'] and r.data['service_charge_removed_by']['name'] == 'sg_cash'
    assert cashier.delete(url).status_code == 200  # pressing it twice changes nothing
    assert OrderEvent.objects.filter(order_id=order['id'], type='service_charge_removed').count() == 1
    # Dishes added later don't bring it back
    r = api.post(f'{POS}/order-items/', {'order': order['id'], 'menu_item': paneer['id'], 'quantity': 1}, format='json')
    assert r.status_code == 201 and api.get(f"{POS}/orders/{order['id']}/").data['service_charge'] == '0.00'
    r = cashier.post(url, {}, format='json')
    assert r.data['service_charge'] == '75.00' and not r.data['service_charge_removed']

    api.patch(f'{POS}/settings/', {'service_charge_rate': '0'}, format='json')
    plain = place(api, outlet, None, (paneer, 1, ''))
    assert cashier.delete(f"{POS}/orders/{plain['id']}/service_charge/").data['code'] == 'no_service_charge'


def test_a_closed_bill_keeps_its_service_charge(staff):  # noqa: F811
    (api, outlet, table, paneer, _), cashier_api, _ = staff
    api.patch(f'{POS}/settings/', {'service_charge_rate': '10'}, format='json')
    open_counter(cashier_api, api)
    order = place(cashier_api, outlet, table, (paneer, 2, ''))
    assert settle(cashier_api, order, [cash('575.00')]).status_code == 200
    r = cashier_api.delete(f"{POS}/orders/{order['id']}/service_charge/")
    assert r.status_code == 409
    assert api.get(f"{POS}/orders/{order['id']}/").data['service_charge'] == '50.00'


# ---- Packing, delivery ----

def test_delivery_orders_need_an_address_and_carry_the_charges(shop, cashier):  # noqa: F811
    api, outlet, table, paneer, naan = shop
    assert api.patch(f'{POS}/settings/', {'packing_charge': '20', 'delivery_charge': '40'}, format='json').status_code == 200
    assert api.patch(f'{POS}/settings/', {'packing_charge': '-1'}, format='json').status_code == 400
    body = {'restaurant': outlet['id'], 'type': 'delivery', 'items': [{'menu_item': paneer['id'], 'quantity': 2}]}
    r = api.post(f'{POS}/orders/', body, format='json')
    assert r.status_code == 400 and set(r.data['fields']) == {'customer_phone', 'delivery_address'}
    r = api.post(f'{POS}/orders/', {**body, 'customer_name': 'Priya', 'customer_phone': '98765 43210',
                                    'delivery_address': '12 MG Road'}, format='json')
    assert r.status_code == 201, r.data
    assert (r.data['type'], r.data['delivery_address'], r.data['packing_charge'], r.data['delivery_charge']) == \
        ('delivery', '12 MG Road', '20.00', '40.00')
    # 500 + 60, GST 5% of 560
    assert (r.data['subtotal'], r.data['tax_amount'], r.data['total_amount']) == ('500.00', '28.00', '588.00')

    takeaway = place(api, outlet, None, (paneer, 1, ''))
    assert (takeaway['packing_charge'], takeaway['delivery_charge']) == ('20.00', '0.00')
    dine_in = place(api, outlet, table, (paneer, 1, ''))
    assert (dine_in['packing_charge'], dine_in['total_amount']) == ('0.00', '263.00')

    url = f"{POS}/orders/{r.data['id']}/charges/"
    changed = cashier.patch(url, {'packing_charge': '0', 'delivery_charge': '50'}, format='json')
    assert changed.status_code == 200 and changed.data['total_amount'] == '578.00'  # 550 + 27.50, rounded
    assert cashier.patch(url, {'delivery_charge': '-5'}, format='json').status_code == 400
    wrong = cashier.patch(f"{POS}/orders/{takeaway['id']}/charges/", {'delivery_charge': '10'}, format='json')
    assert wrong.status_code == 400 and 'delivery_charge' in wrong.data['fields']
    moved = cashier.patch(f"{POS}/orders/{r.data['id']}/", {'delivery_address': '14 MG Road'}, format='json')
    assert moved.status_code == 200 and moved.data['delivery_address'] == '14 MG Road'


# ---- Voids ----

def test_the_order_says_who_removed_a_dish_and_who_approved(shop, cashier):  # noqa: F811
    api, outlet, table, paneer, _ = shop
    order = place(api, outlet, table, (paneer, 3, ''))
    api.post(f"{POS}/orders/{order['id']}/send_kot/", {}, format='json')
    item = order['items'][0]
    assert item['voids'] == []
    r = cashier.post(f"{POS}/order-items/{item['id']}/void/", {
        'quantity': 2, 'reason': 'Changed mind', 'approval_id': approve(cashier, 'order.void_items', order)}, format='json')
    assert r.status_code == 200 and r.data['item']['kot_number'] == 1  # for the cancel ticket
    [void] = api.get(f"{POS}/orders/{order['id']}/").data['items'][0]['voids']
    assert (void['quantity'], void['amount'], void['reason']) == (2, '500.00', 'Changed mind')
    assert (void['voided_by']['name'], void['approved_by']['name']) == ('sg_cash', 'sg_mgr') and void['voided_at']


# ---- QR orders turned down ----

def reject(api, order_id, **body):
    return api.post(f'{POS}/orders/{order_id}/reject_qr/', body, format='json')


def test_a_cashier_turns_down_a_qr_order_without_a_manager(shop, cashier):  # noqa: F811
    api, outlet, table, paneer, naan = shop
    assert guest_order(table['qr_code'], (paneer, 1), (naan, 2)).status_code == 201
    order = Order.objects.get(outlet_id=outlet['id'])
    r = reject(cashier, order.id)
    assert r.status_code == 200, r.data
    assert r.data['status'] == 'cancelled' and r.data['cancel_reason'] == 'QR order rejected'
    assert table_status(api, table) == 'available'
    assert OrderEvent.objects.filter(order=order, type='qr_rejected').exists()


def test_turning_down_a_second_round_keeps_the_rest_of_the_bill(shop, cashier):  # noqa: F811
    api, outlet, table, paneer, naan = shop
    order = place(api, outlet, table, (paneer, 1, ''))
    api.post(f"{POS}/orders/{order['id']}/send_kot/", {}, format='json')
    guest_order(table['qr_code'], (naan, 2))
    guest_order(table['qr_code'], (paneer, 1))
    lines = api.get(f"{POS}/orders/{order['id']}/").data['items']
    assert reject(cashier, order['id'], item_ids='all').status_code == 400
    r = reject(cashier, order['id'], item_ids=[lines[1]['id']])
    assert r.status_code == 200, r.data
    assert [i['menu_item_name'] for i in r.data['items']] == ['Paneer Tikka', 'Paneer Tikka']
    assert r.data['subtotal'] == '500.00' and r.data['status'] == 'confirmed'
    # Once the kitchen has it, it needs a void
    api.post(f"{POS}/orders/{order['id']}/send_kot/", {}, format='json')
    late = reject(cashier, order['id'])
    assert late.status_code == 409 and late.data['code'] == 'nothing_to_reject'


def test_a_part_paid_qr_order_is_not_turned_down(shop):  # noqa: F811
    api, outlet, table, paneer, naan = shop
    open_counter(api, api)
    guest_order(table['qr_code'], (paneer, 1))
    order = Order.objects.get(outlet_id=outlet['id'])
    r = api.post(f'{POS}/order-payments/create_flexible_payment/', {'order_id': order.id, **cash('100.00')}, format='json')
    assert r.status_code in (200, 201), r.data
    r = reject(api, order.id)
    assert r.status_code == 409 and r.data['code'] == 'has_payments'
    # With another dish on the bill, the rest must still cover the payment
    api.post(f'{POS}/order-items/', {'order': order.id, 'menu_item': naan['id'], 'quantity': 1}, format='json')
    r = reject(api, order.id)
    assert r.status_code == 409 and r.data['code'] == 'below_paid'
    assert len(api.get(f'{POS}/orders/{order.id}/').data['items']) == 2  # nothing was taken off


# ---- Unpaid bills ----

def test_unpaid_bills_can_be_listed_on_their_own(staff):  # noqa: F811
    (api, outlet, _, paneer, _), _, _ = staff
    ids = []
    for name in ('Ravi', 'Meera'):
        order = place(api, outlet, None, (paneer, 1, ''))
        r = settle(api, order, credit={'customer_name': name, 'customer_phone': '9876543210'})
        assert r.status_code == 200, r.data
        ids.append(order['id'])
    listed = api.get(f'{POS}/outstanding-orders/', {'resolved': 'false'}).data
    assert listed['count'] == 2
    ravi = next(a for a in listed['results'] if a['customer_name'] == 'Ravi')
    r = api.post(f"{POS}/outstanding-orders/{ravi['id']}/resolve/", {
        'resolution_action': 'payment_collected', 'payment_method': 'cash'}, format='json')
    assert r.status_code == 200, r.data
    names = lambda **q: [a['customer_name'] for a in  # noqa: E731
                         api.get(f'{POS}/outstanding-orders/', q).data['results']]
    assert names(resolved='false') == ['Meera'] and names(resolved='true') == ['Ravi'] and len(names()) == 2


# ---- A second round ----

def test_a_new_round_on_a_served_table_is_kitchen_work_again(shop):  # noqa: F811
    api, outlet, table, paneer, _ = shop
    order = place(api, outlet, table, (paneer, 1, ''))
    url = f"{POS}/orders/{order['id']}"
    api.post(f'{url}/send_kot/', {}, format='json')
    for status in ('preparing', 'ready', 'served'):
        r = api.patch(f'{url}/update_status/', {'status': status}, format='json')
        assert r.status_code == 200, r.data
    api.post(f'{POS}/order-items/', {'order': order['id'], 'menu_item': paneer['id'], 'quantity': 2}, format='json')
    assert api.get(f'{url}/').data['status'] == 'served'  # nothing in the kitchen yet
    assert api.post(f'{url}/send_kot/', {}, format='json').status_code == 200
    assert api.get(f'{url}/').data['status'] == 'confirmed'

    # Cooking the new dish doesn't take back the one on the table
    for status, expected in (('preparing', ['served', 'preparing']), ('ready', ['served', 'ready']), ('served', ['served', 'served'])):
        r = api.patch(f'{url}/update_status/', {'status': status}, format='json')
        assert r.status_code == 200, r.data
        items = sorted(api.get(f'{url}/').data['items'], key=lambda i: i['id'])
        assert [i['status'] for i in items] == expected


def test_more_of_a_dish_the_kitchen_has_goes_on_the_next_kot(shop):  # noqa: F811
    api, outlet, table, paneer, _ = shop
    order = place(api, outlet, table, (paneer, 1, 'Less spicy'))
    url = f"{POS}/orders/{order['id']}"
    line = f"{POS}/order-items/{order['items'][0]['id']}/"
    assert api.patch(line, {'quantity': 2}, format='json').data['quantity'] == 2  # not sent yet: the same line
    api.post(f'{url}/send_kot/', {}, format='json')
    for quantity in (3, 4):  # + pressed twice on the sent line, which stays at 2
        assert api.patch(line, {'quantity': 3}, format='json').data['quantity'] == 2, quantity
    bill = api.get(f'{url}/').data
    assert bill['subtotal'] == '1000.00' and bill['tax_amount'] == '50.00'
    assert [(i['quantity'], i['kot_number'] is None, i['special_instructions']) for i in
            sorted(bill['items'], key=lambda i: i['id'])] == [(2, False, 'Less spicy'), (2, True, 'Less spicy')]
    sent = api.post(f'{url}/send_kot/', {}, format='json')
    assert sent.status_code == 200 and [i['quantity'] for i in sent.data['items']] == [2]


# ---- Cash tips and merged tables ----

def test_a_cash_tip_comes_out_of_the_change(staff):  # noqa: F811
    (api, outlet, _, paneer, _), _, _ = staff
    order = place(api, outlet, None, (paneer, 1, ''))  # 263.00
    r = settle(api, order, [cash('163.00', '170.00'), cash('100.00', '200.00')], tip={'amount': '50.00', 'method': 'cash'})
    assert r.status_code == 200, r.data
    assert [p['change_returned'] for p in r.data['payments']] == ['0.00', '57.00']  # 107 less the tip
    order = place(api, outlet, None, (paneer, 1, ''))
    r = settle(api, order, [cash('263.00', '300.00')], tip={'amount': '50.00', 'method': 'mobile_payment'})
    assert r.data['payments'][0]['change_returned'] == '37.00'


def test_a_refused_service_charge_stays_off_when_tables_merge(shop):  # noqa: F811
    api, outlet, table, paneer, naan = shop
    api.patch(f'{POS}/settings/', {'service_charge_rate': '10'}, format='json')
    second = api.post(f'{POS}/tables/', {'restaurant': outlet['id'], 'table_number': '2'}, format='json').data
    place(api, outlet, table, (paneer, 1, ''))
    other = place(api, outlet, second, (naan, 1, ''))
    api.delete(f"{POS}/orders/{other['id']}/service_charge/")
    r = api.post(f'{POS}/orders/merge/', {'target_table_id': table['id'], 'source_table_ids': [second['id']]}, format='json')
    assert r.status_code == 200, r.data
    assert r.data['service_charge'] == '0.00' and r.data['service_charge_removed']
    r = api.post(f"{POS}/orders/{r.data['id']}/service_charge/", {}, format='json')
    assert float(r.data['service_charge']) == float(r.data['subtotal']) / 10

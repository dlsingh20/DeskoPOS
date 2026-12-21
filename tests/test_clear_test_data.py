"""Clearing a restaurant's test orders before go-live, from the Super Admin console."""
import json
from types import SimpleNamespace

import pyotp
import pytest
from django.apps import apps
from django.core import serializers
from django.db import connection

from accounts.models import AuditLog
from console import test_data
from console.models import PlatformAuditLog, PlatformUser, TestDataBackup
from core import tenancy
from orders.models import NumberSequence, Order
from outlets.models import Outlet
from payments.models import IdempotencyRecord

from .conftest import platform_api_for
from .test_orders import place, shop, table_status  # noqa: F401  (shop is a fixture)
from .test_payments import POS, approve, cash, open_counter, settle, staff  # noqa: F401  (staff is a fixture)


@pytest.fixture
def demo(staff, client_admin):  # noqa: F811
    """After a demo: a bill settled with a tip and part refunded, a Credit Pay bill, and two merged tables still open."""
    (api, outlet, table, paneer, naan), cashier, manager = staff
    second = api.post(f'{POS}/tables/', {'restaurant': outlet['id'], 'table_number': '2'}, format='json').data
    shift = open_counter(cashier, api)

    paid = place(cashier, outlet, table, (paneer, 2, ''))
    r = settle(cashier, paid, [cash('525.00')], cash_register=shift['id'], idempotency_key='k-1')
    assert r.status_code == 200, r.data
    payment = r.data['payments'][0]['id']
    open_counter_of_manager = api.post('/api/accounting/cash-counters/', {'name': 'Counter 2'}, format='json')
    assert open_counter_of_manager.status_code == 201, open_counter_of_manager.data
    r = manager.post('/api/accounting/cash-register/open/', {'counter_id': open_counter_of_manager.data['id'],
                                                             'opening_balance': '1000'}, format='json')
    assert r.status_code == 201, r.data
    r = manager.post(f"{POS}/orders/{paid['id']}/refund/", {
        'refunds': [{'payment_id': payment, 'amount': '100.00'}], 'reason': 'food_quality', 'idempotency_key': 'k-2'},
        format='json')
    assert r.status_code == 200, r.data

    credit = place(cashier, outlet, None, (naan, 1, ''))
    r = settle(cashier, credit, credit={'customer_name': 'R. Kumar', 'customer_phone': '+91 98765 43210'},
               approval_id=approve(cashier, 'payment.credit', credit))
    assert r.status_code == 200, r.data

    running = place(cashier, outlet, table, (naan, 2, ''))
    other = place(cashier, outlet, second, (paneer, 1, ''))
    r = api.post(f'{POS}/orders/merge/', {'target_table_id': table['id'], 'source_table_ids': [second['id']]}, format='json')
    assert r.status_code == 200, r.data
    return SimpleNamespace(tenant=client_admin[0]['id'], api=api, cashier=cashier, outlet=outlet, tables=[table, second],
                           paneer=paneer, naan=naan, orders=[paid, credit, running, other])


def base(demo):
    return f'/api/platform/tenants/{demo.tenant}/outlets/'


def preview(platform_api, demo):
    r = platform_api.get(base(demo))
    assert r.status_code == 200, r.data
    return r.data[0]


def clear(platform_api, demo, **changes):
    seen = preview(platform_api, demo)
    return platform_api.post(f"{base(demo)}{demo.outlet['id']}/clear-test-data/",
                             {'confirm_name': seen['name'], 'expected': seen['counts'], **changes}, format='json')


def go_live(platform_api, demo, name=None):
    return platform_api.post(f"{base(demo)}{demo.outlet['id']}/go-live/",
                             {'confirm_name': name or demo.outlet['name']}, format='json')


def left_in(tenant_id):
    """Rows of every cleared table still held by the client."""
    with tenancy.platform_scope(tenant_id):
        return {m.__name__: m.objects.filter(tenant_id=tenant_id).count() for m, _ in test_data.CLEARED}


def test_preview_counts_what_would_go(platform_api, demo):
    seen = preview(platform_api, demo)
    assert seen['went_live_at'] is None and seen['backups'] == []
    c = seen['counts']
    assert (c['orders'], c['invoices'], c['payments'], c['refunds'], c['credit_pay'], c['shifts'], c['open_shifts']) == \
        (4, 2, 1, 1, 1, 2, 2)
    assert c['open_orders'] == 1  # the merged one is closed
    assert seen['first_order_date'] == seen['last_order_date'] is not None


def test_clear_removes_the_trading_data_and_keeps_the_setup(platform_api, demo):
    def setup():
        params = {'restaurant_id': demo.outlet['id']}
        return {path: demo.api.get(f'{POS}/{path}/', params).data['count'] for path in
                ('menu-items', 'menu-categories', 'taxes', 'tables')}

    kept = setup()
    r = clear(platform_api, demo)
    assert r.status_code == 200, r.data
    assert not any(r.data['counts'].values()) and len(r.data['backups']) == 1
    assert not any(left_in(demo.tenant).values()), left_in(demo.tenant)
    assert setup() == kept
    assert [table_status(demo.api, t) for t in demo.tables] == ['available', 'available']
    with tenancy.platform_scope(demo.tenant):
        assert not IdempotencyRecord.objects.filter(tenant_id=demo.tenant).exists()
        assert PlatformAuditLog.objects.filter(action='outlet.clear_test_data', tenant_id=demo.tenant).count() == 1
        logged = AuditLog.objects.filter(tenant_id=demo.tenant)
        assert logged.filter(action='outlet.clear_test_data').count() == 1
        assert logged.filter(action='order.settle').exists()  # who did what stays


def test_the_pos_starts_again_from_one(platform_api, demo):
    assert clear(platform_api, demo).status_code == 200
    shift = open_counter(demo.cashier, demo.api, opening='500')
    order = place(demo.cashier, demo.outlet, demo.tables[0], (demo.paneer, 1, ''))
    assert order['order_number'].endswith('001')
    r = settle(demo.cashier, order, [cash('263.00')], cash_register=shift['id'], idempotency_key='k-1')
    assert r.status_code == 200, r.data
    assert r.data['order']['id'] == order['id']  # the old k-1 answer isn't replayed
    assert r.data['order']['invoice_number'].endswith('/000001')


def test_wrong_name_or_changed_numbers_clear_nothing(platform_api, demo):
    before = left_in(demo.tenant)
    r = clear(platform_api, demo, confirm_name='Spice')
    assert r.status_code == 400 and r.data['code'] == 'name_mismatch'

    stale = preview(platform_api, demo)['counts']
    place(demo.cashier, demo.outlet, None, (demo.naan, 1, ''))
    r = clear(platform_api, demo, expected=stale)
    assert r.status_code == 409 and r.data['code'] == 'data_changed' and r.data['counts']['orders'] == stale['orders'] + 1
    assert left_in(demo.tenant)['Order'] == before['Order'] + 1
    with tenancy.platform_scope():
        assert not TestDataBackup.objects.exists()


def test_a_failure_part_way_keeps_everything(platform_api, demo, monkeypatch):
    before = left_in(demo.tenant)

    def broken(**kwargs):
        raise RuntimeError('disk full')

    monkeypatch.setattr(test_data.AuditLog.objects, 'create', broken)  # the last step
    platform_api.raise_request_exception = False
    platform_api.handler.raise_request_exception = False
    assert clear(platform_api, demo).status_code == 500
    assert left_in(demo.tenant) == before


def test_live_restaurants_cannot_be_cleared(platform_api, demo):
    assert go_live(platform_api, demo, 'Something else').data['code'] == 'name_mismatch'
    r = go_live(platform_api, demo)
    assert r.status_code == 200 and r.data['went_live_at']
    assert go_live(platform_api, demo).data['went_live_at'] == r.data['went_live_at']
    before = left_in(demo.tenant)
    r = clear(platform_api, demo)
    assert r.status_code == 409 and r.data['code'] == 'outlet_live'
    assert left_in(demo.tenant) == before


def test_only_the_chosen_outlet_and_client_are_cleared(platform_api, demo, make_client):
    other_client = make_client(name='Beans', admin_login_id='bn_admin', admin_email='a@beans.example')
    second = demo.api.post(f'{POS}/restaurants/', {'name': 'Rooftop', 'type': 'bar'}, format='json')
    assert second.status_code == 201, second.data
    category = demo.api.post(f'{POS}/menu-categories/', {'name': 'Drinks', 'restaurant': second.data['id']}, format='json').data
    cola = demo.api.post(f'{POS}/menu-items/', {'name': 'Cola', 'category': category['id'], 'price': '50'}, format='json').data
    kept = place(demo.api, second.data, None, (cola, 1, ''))

    wrong = platform_api.post(f"/api/platform/tenants/{other_client['id']}/outlets/{demo.outlet['id']}/clear-test-data/",
                              {'confirm_name': demo.outlet['name'], 'expected': {}}, format='json')
    assert wrong.status_code == 404
    assert clear(platform_api, demo).status_code == 200
    with tenancy.platform_scope(demo.tenant):
        assert list(Order.objects.filter(tenant_id=demo.tenant).values_list('id', flat=True)) == [kept['id']]
        assert set(NumberSequence.objects.filter(tenant_id=demo.tenant).values_list('outlet_id', flat=True)) == \
            {second.data['id']}


def test_split_tables_go_and_nothing_left_is_refused(platform_api, demo):
    split = demo.api.post(f"{POS}/tables/{demo.tables[0]['id']}/split/", {}, format='json').data
    place(demo.cashier, demo.outlet, split, (demo.naan, 1, ''))
    assert clear(platform_api, demo).status_code == 200
    numbers = {t['table_number'] for t in demo.api.get(f'{POS}/tables/').data['results']}
    assert numbers == {'1', '2'}
    r = clear(platform_api, demo)
    assert r.status_code == 409 and r.data['code'] == 'nothing_to_clear'


def test_the_backup_can_put_every_row_back(platform_api, demo):
    before = left_in(demo.tenant)
    backup = clear(platform_api, demo).data['backups'][0]
    r = platform_api.get(f"/api/platform/tenants/{demo.tenant}/test-data-backups/{backup['id']}/")
    assert r.status_code == 200 and 'attachment' in r['Content-Disposition']
    data = json.loads(r.content)
    with tenancy.platform_scope(demo.tenant):
        for obj in serializers.deserialize('json', json.dumps(data)):
            obj.save()
        with connection.cursor() as cursor:
            cursor.execute('SET CONSTRAINTS ALL IMMEDIATE')
    assert left_in(demo.tenant) == before


def test_support_staff_cannot_clear_or_download(platform_api, demo):
    backup = clear(platform_api, demo).data['backups'][0]
    with tenancy.platform_scope():
        support = PlatformUser(email='help@appdesko.com', full_name='Help', role='support', mfa_secret=pyotp.random_base32())
        support.set_password('support-pass-123')
        support.save()
    api = platform_api_for(support, 'support-pass-123')
    assert api.get(base(demo)).status_code == 200
    assert api.get(f"/api/platform/tenants/{demo.tenant}/test-data-backups/{backup['id']}/").status_code == 403
    assert clear(api, demo).status_code == 403
    assert go_live(api, demo).status_code == 403
    assert demo.api.get(base(demo)).status_code in (401, 403)  # nor the client itself


def test_closed_clients_keep_their_records(platform_api, demo):
    platform_api.post(f'/api/platform/tenants/{demo.tenant}/close/', {}, format='json')
    r = clear(platform_api, demo)
    assert r.status_code == 409 and r.data['code'] == 'client_closed'


def test_every_table_hanging_off_orders_and_shifts_is_listed():
    """A new model pointing at a cleared table must be cleared too (add it to console.test_data.CLEARED)."""
    listed = [m for m, _ in test_data.CLEARED]
    for model in apps.get_models():
        for field in model._meta.concrete_fields:
            if field.is_relation and field.related_model in listed:
                assert model in listed, f'{model.__name__}.{field.name} points at {field.related_model.__name__}'
    # Parents come first, so the backup loads in order
    for i, model in enumerate(listed):
        for field in model._meta.concrete_fields:
            if field.is_relation and field.related_model in listed:
                assert listed.index(field.related_model) <= i, f'{model.__name__} is before {field.related_model.__name__}'
    assert Outlet not in listed

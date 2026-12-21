"""
Clearing a restaurant's test data before it goes live (Super Admin console).

Setting a client up usually means placing test orders. Before go-live they are cleared: every
order, payment and cash counter shift of one outlet, and its order, KOT and invoice numbering.
The setup (menu, taxes, tables, staff, counters, print settings) and the audit log stay.

Once an outlet is marked live its bills are tax records, so clearing is refused from then on.
"""
import json
import time

from django.core import serializers as django_serializers
from django.db import OperationalError, connection, transaction
from django.db.models import Max, Min, Q
from django.http import HttpResponse
from django.utils import timezone
from rest_framework import serializers
from rest_framework.generics import get_object_or_404
from rest_framework.response import Response
from rest_framework.views import APIView

from accounts.models import AuditLog
from core.exceptions import ApiError, Conflict
from core.permissions import IsPlatformUser, PlatformRole
from floor.models import DiningTable
from orders.models import (
    OPEN_STATUSES, ItemVoid, Kot, NumberSequence, Order, OrderEvent, OrderItem, OrderItemTax, OrderTable,
)
from outlets.models import Outlet
from payments.models import (
    CashMovement, IdempotencyRecord, OutstandingAccount, OutstandingNote, Payment, Refund, RefundLine, Shift, Tip,
)

from .models import PlatformAuditLog, Tenant, TestDataBackup
from .views import PlatformView, client_ip

LOCK_TIMEOUT = '10s'
LOCK_ATTEMPTS = 10
LOCK_RETRY_SECONDS = 0.3

# What is cleared, parents first (the order the rows can be put back in) → how a row belongs to the outlet.
# tests/test_clear_test_data.py fails when a new table points at orders or shifts and isn't listed.
CLEARED = [
    (NumberSequence, 'outlet'),
    (Shift, 'outlet'),
    (CashMovement, 'shift__outlet'),
    (Order, 'outlet'),
    (OrderTable, 'order__outlet'),
    (Kot, 'order__outlet'),
    (OrderItem, 'order__outlet'),
    (OrderItemTax, 'item__order__outlet'),
    (ItemVoid, 'item__order__outlet'),
    (OrderEvent, 'order__outlet'),
    (Payment, 'order__outlet'),
    (Tip, 'order__outlet'),
    (Refund, 'order__outlet'),
    (RefundLine, 'refund__order__outlet'),
    (OutstandingAccount, 'order__outlet'),
    (OutstandingNote, 'account__order__outlet'),
]


def rows(model, path, outlet):
    return model.objects.filter(tenant_id=outlet.tenant_id, **{path: outlet})


def counts(outlet):
    """What clearing would remove, as shown in the preview."""
    orders = Order.objects.filter(tenant_id=outlet.tenant_id, outlet=outlet)
    of_order = {'tenant_id': outlet.tenant_id, 'order__outlet': outlet}
    shifts = Shift.objects.filter(tenant_id=outlet.tenant_id, outlet=outlet)
    return {
        'orders': orders.count(),
        'open_orders': orders.filter(status__in=OPEN_STATUSES).count(),
        'invoices': orders.exclude(invoice_number='').count(),
        'kots': Kot.objects.filter(**of_order).count(),
        'payments': Payment.objects.filter(**of_order).count(),
        'refunds': Refund.objects.filter(**of_order).count(),
        'credit_pay': OutstandingAccount.objects.filter(**of_order).count(),
        'shifts': shifts.count(),
        'open_shifts': shifts.filter(status='open').count(),
    }


def outlet_payload(outlet):
    dates = (Order.objects.filter(tenant_id=outlet.tenant_id, outlet=outlet)
             .aggregate(first=Min('business_date'), last=Max('business_date')))
    return {
        'id': outlet.id, 'code': outlet.code, 'name': outlet.name, 'is_active': outlet.is_active,
        'went_live_at': outlet.went_live_at,
        'counts': counts(outlet), 'first_order_date': dates['first'], 'last_order_date': dates['last'],
        'backups': [
            {'id': b.id, 'created_at': b.created_at, 'created_by': b.created_by.email if b.created_by_id else None,
             'counts': b.counts}
            for b in TestDataBackup.objects.filter(outlet_id=outlet.id).select_related('created_by').defer('data')],
    }


def check_name(outlet, typed):
    if ' '.join(typed.split()).lower() != ' '.join(outlet.name.split()).lower():
        raise ApiError(f'Type the restaurant name exactly: {outlet.name}', code='name_mismatch')


def _lock(outlet):
    """
    Hold off the POS while clearing. NOWAIT: waiting for a row while holding others could deadlock
    with a cashier settling a bill, and the database might then fail the cashier's request. A row in
    use makes us give everything back and try again (clear_test_data), so the POS always goes first.
    Orders are locked again after the numbering, which every new order needs.
    """
    of_outlet = {'tenant_id': outlet.tenant_id, 'outlet': outlet}
    for model in (Order, DiningTable, Shift, NumberSequence, Order):
        list(model.objects.select_for_update(nowait=True).filter(**of_outlet).order_by('id').values_list('id', flat=True))


def _backup(outlet, before, user):
    objects = [obj for model, path in CLEARED for obj in rows(model, path, outlet).order_by('id')]
    return TestDataBackup.objects.create(
        tenant_id=outlet.tenant_id, outlet_id=outlet.id, outlet_name=outlet.name, counts=before, created_by=user,
        data=json.loads(django_serializers.serialize('json', objects)))


def _clear(outlet, expected, user, ip):
    outlet = Outlet.objects.select_for_update(no_key=True, nowait=True).get(id=outlet.id)
    if outlet.went_live_at:
        raise Conflict(f"{outlet.name} is live, so its bills are tax records and can't be cleared. "
                       'Cancel or refund a bill instead.', code='outlet_live')
    _lock(outlet)

    before = counts(outlet)
    if before != expected:
        raise Conflict('Something changed since you looked (an order may just have been placed). '
                       'Check the new numbers and try again.', code='data_changed', counts=before)
    if not any(before.values()) and not NumberSequence.objects.filter(tenant_id=outlet.tenant_id, outlet=outlet).exists():
        raise Conflict('There is nothing to clear.', code='nothing_to_clear')

    backup = _backup(outlet, before, user)
    order_ids = list(rows(Order, 'outlet', outlet).values_list('id', flat=True))

    # The merged-into and carried-from links are inside the set being deleted
    rows(Order, 'outlet', outlet).update(merged_into=None)
    rows(Shift, 'outlet', outlet).update(carried_from=None)
    for model, path in reversed(CLEARED):
        rows(model, path, outlet).delete()
    # Stored answers for retried requests (payments.services.remember)
    IdempotencyRecord.objects.filter(tenant_id=outlet.tenant_id).filter(
        Q(endpoint__in=[f'{kind}:{i}' for kind in ('settle', 'refund') for i in order_ids])
        | Q(endpoint='payment', response_body__order__in=order_ids)).delete()

    now = timezone.now()
    tables = DiningTable.objects.filter(tenant_id=outlet.tenant_id, outlet=outlet, is_active=True)
    tables.filter(split_from__isnull=False).update(is_active=False, status='available', updated_at=now)
    tables.filter(status='occupied').update(status='available', updated_at=now)

    details = {'outlet_id': outlet.id, 'outlet': outlet.name, 'counts': before, 'backup_id': backup.id}
    PlatformAuditLog.objects.create(platform_user=user, tenant_id=outlet.tenant_id, action='outlet.clear_test_data',
                                    details=details, ip_address=ip)
    # In the client's own audit log too: their Administrator should see why the bills are gone
    AuditLog.objects.create(tenant_id=outlet.tenant_id, outlet=outlet, action='outlet.clear_test_data',
                            entity_type='outlet', entity_id=outlet.id, before_data=before)
    return outlet


def clear_test_data(outlet, *, expected, user, ip=None):
    """All or nothing: any failure leaves every row in place."""
    for attempt in range(LOCK_ATTEMPTS):
        try:
            with transaction.atomic():
                with connection.cursor() as cursor:
                    cursor.execute(f"SET LOCAL lock_timeout = '{LOCK_TIMEOUT}'")
                cleared = _clear(outlet, expected, user, ip)
                with connection.cursor() as cursor:
                    # Report a leftover reference here, not at commit where it can't be answered
                    cursor.execute('SET CONSTRAINTS ALL IMMEDIATE')
                    cursor.execute('SET CONSTRAINTS ALL DEFERRED')
                return cleared
        except OperationalError:  # a row was in use; the rollback above gave our locks back
            if attempt < LOCK_ATTEMPTS - 1:
                time.sleep(LOCK_RETRY_SECONDS)
    raise Conflict('The restaurant is using the POS right now. Nothing was cleared; try again in a minute.',
                   code='outlet_busy')


# ---- API -----------------------------------------------------------------------

class CountsField(serializers.DictField):
    child = serializers.IntegerField(min_value=0)


class ClearSerializer(serializers.Serializer):
    confirm_name = serializers.CharField()
    expected = CountsField()


class GoLiveSerializer(serializers.Serializer):
    confirm_name = serializers.CharField()


def find_outlet(pk, outlet_id):
    tenant = get_object_or_404(Tenant, pk=pk)
    outlet = get_object_or_404(Outlet, tenant_id=tenant.id, pk=outlet_id)
    if tenant.status == Tenant.Status.CLOSED:
        raise Conflict("This client is closed. Its data is kept for records and can't be changed.", code='client_closed')
    return outlet


class OutletList(PlatformView, APIView):
    """Each outlet with its live status and what clearing would remove (the preview)."""

    def get(self, request, pk):
        tenant = get_object_or_404(Tenant, pk=pk)
        return Response([outlet_payload(o) for o in Outlet.objects.filter(tenant_id=tenant.id)])


class ClearTestData(PlatformView, APIView):
    def post(self, request, pk, outlet_id):
        outlet = find_outlet(pk, outlet_id)
        body = ClearSerializer(data=request.data)
        body.is_valid(raise_exception=True)
        check_name(outlet, body.validated_data['confirm_name'])
        outlet = clear_test_data(outlet, expected=body.validated_data['expected'], user=request.user,
                                 ip=client_ip(request))
        return Response(outlet_payload(outlet))


class GoLive(PlatformView, APIView):
    """Mark the outlet live. One way: from here its bills are real."""

    def post(self, request, pk, outlet_id):
        outlet = find_outlet(pk, outlet_id)
        body = GoLiveSerializer(data=request.data)
        body.is_valid(raise_exception=True)
        check_name(outlet, body.validated_data['confirm_name'])
        outlet = Outlet.objects.select_for_update(no_key=True).get(id=outlet.id)
        if outlet.went_live_at is None:
            outlet.went_live_at = timezone.now()
            outlet.save(update_fields=['went_live_at', 'updated_at'])
            PlatformAuditLog.objects.create(platform_user=request.user, tenant_id=outlet.tenant_id, action='outlet.go_live',
                                            details={'outlet_id': outlet.id, 'outlet': outlet.name},
                                            ip_address=client_ip(request))
        return Response(outlet_payload(outlet))


class CanManage(PlatformRole):
    """Backups hold customer names and phone numbers: not for support or read-only staff, even to read."""

    def has_permission(self, request, view):
        return getattr(request.user, 'role', None) in self.allowed


class BackupDownload(PlatformView, APIView):
    permission_classes = [IsPlatformUser, CanManage]

    def get(self, request, pk, backup_id):
        backup = get_object_or_404(TestDataBackup, tenant_id=pk, pk=backup_id)
        response = HttpResponse(json.dumps(backup.data, ensure_ascii=False, indent=1), content_type='application/json')
        response['Content-Disposition'] = f'attachment; filename="test-data-{pk}-{backup.outlet_id}-{backup.id}.json"'
        response['Cache-Control'] = 'no-store'
        return response
